import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const { Pool } = pg;
const BCRYPT_ROUNDS = 10;
const REQUIRED_HEADERS = ['entry_number', 'name', 'college_email', 'school', 'password'];
const ALLOWED_HEADERS = new Set([...REQUIRED_HEADERS, 'year']);

export function parseCsv(content) {
  if (typeof content !== 'string') throw new TypeError('CSV content must be text.');
  const text = content.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false;

  const finishRow = () => {
    row.push(field);
    if (row.some(value => value.trim() !== '')) rows.push(row);
    row = [];
    field = '';
    afterQuote = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (afterQuote) {
      if (character === ',') {
        row.push(field);
        field = '';
        afterQuote = false;
      } else if (character === '\r' || character === '\n') {
        finishRow();
        if (character === '\r' && text[index + 1] === '\n') index += 1;
      } else if (character !== ' ' && character !== '\t') {
        throw new Error(`Unexpected character after a quoted CSV field at position ${index + 1}.`);
      }
      continue;
    }

    if (character === '"') {
      if (field.length !== 0) throw new Error(`Unexpected quote in an unquoted CSV field at position ${index + 1}.`);
      inQuotes = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\r' || character === '\n') {
      finishRow();
      if (character === '\r' && text[index + 1] === '\n') index += 1;
    } else {
      field += character;
    }
  }

  if (inQuotes) throw new Error('CSV ends inside a quoted field.');
  if (afterQuote || field.length > 0 || row.length > 0) finishRow();
  return rows;
}

export function parseStudentCsv(content) {
  const rows = parseCsv(content);
  if (rows.length < 2) throw new Error('CSV must include a header and at least one student row.');

  const headers = rows[0].map(header => header.trim().toLowerCase());
  if (headers.some(header => !header)) throw new Error('CSV headers cannot be empty.');
  if (new Set(headers).size !== headers.length) throw new Error('CSV contains duplicate headers.');
  const unknownHeaders = headers.filter(header => !ALLOWED_HEADERS.has(header));
  if (unknownHeaders.length) throw new Error(`Unsupported CSV header: ${unknownHeaders[0]}.`);
  const missingHeaders = REQUIRED_HEADERS.filter(header => !headers.includes(header));
  if (missingHeaders.length) throw new Error(`Missing required CSV header: ${missingHeaders.join(', ')}.`);

  const seenEntries = new Set();
  const seenEmails = new Set();
  const emailPattern = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

  return rows.slice(1).map((values, index) => {
    const rowNumber = index + 2;
    if (values.length !== headers.length)
      throw new Error(`CSV row ${rowNumber} has ${values.length} fields; expected ${headers.length}.`);

    const raw = Object.fromEntries(headers.map((header, column) => [header, values[column]]));
    const entryNumber = raw.entry_number.trim().toUpperCase();
    const name = raw.name.trim().replace(/\0/g, '');
    const rawCollegeEmail = raw.college_email.trim();
    const school = raw.school.trim().replace(/\0/g, '');
    const password = raw.password.trim().replace(/\0/g, '');
    const yearText = raw.year?.trim() ?? '';

    if (!/^\d{2}[A-Z]{2,6}\d{3,5}$/.test(entryNumber) || entryNumber.length > 10)
      throw new Error(`CSV row ${rowNumber}: entry_number must be a valid format such as 24BCS090 and no longer than 10 characters.`);
    if (!name || name.length > 100) throw new Error(`CSV row ${rowNumber}: name is required and must be at most 100 characters.`);
    if (!emailPattern.test(rawCollegeEmail) || rawCollegeEmail.length > 150 ||
        !rawCollegeEmail.toLowerCase().startsWith(entryNumber.toLowerCase()) ||
        !rawCollegeEmail.toLowerCase().endsWith('@smvdu.ac.in'))
      throw new Error(`CSV row ${rowNumber}: college_email must start with the entry_number and end with @smvdu.ac.in.`);
    const collegeEmail = `${entryNumber}${rawCollegeEmail.slice(entryNumber.length)}`;
    if (!school || school.length > 100) throw new Error(`CSV row ${rowNumber}: school is required and must be at most 100 characters.`);
    if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72)
      throw new Error(`CSV row ${rowNumber}: password must be at least 8 characters and no more than 72 UTF-8 bytes.`);

    let year = null;
    if (yearText) {
      if (!/^\d{4}$/.test(yearText))
        throw new Error(`CSV row ${rowNumber}: year must be a four-digit year between 1900 and 2200.`);
      year = Number(yearText);
      if (!Number.isInteger(year) || year < 1900 || year > 2200)
        throw new Error(`CSV row ${rowNumber}: year must be a four-digit year between 1900 and 2200.`);
    }

    if (seenEntries.has(entryNumber)) throw new Error(`CSV row ${rowNumber}: duplicate entry_number in the import file.`);
    const emailKey = collegeEmail.toLowerCase();
    if (seenEmails.has(emailKey)) throw new Error(`CSV row ${rowNumber}: duplicate college_email in the import file.`);
    seenEntries.add(entryNumber);
    seenEmails.add(emailKey);

    return { rowNumber, entryNumber, name, collegeEmail, school, password, year };
  });
}

function databaseConfig() {
  const requiredEnv = name => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} must be set in the environment.`);
    return value;
  };

  return {
    host: requiredEnv('DB_HOST'),
    port: Number(requiredEnv('DB_PORT')),
    database: requiredEnv('DB_NAME'),
    user: requiredEnv('DB_USER'),
    password: requiredEnv('DB_PASSWORD'),
    connectionTimeoutMillis: 5000,
  };
}

async function findExistingStudents(client, students) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS conflict_count
       FROM public.student_login
      WHERE UPPER(entry_number) = ANY($1::text[])
         OR LOWER(college_email) = ANY($2::text[])`,
    [
      students.map(student => student.entryNumber),
      students.map(student => student.collegeEmail),
    ],
  );
  if (rows[0].conflict_count > 0)
    throw new Error(`${rows[0].conflict_count} entry number(s) or email address(es) already exist in student_login.`);
}

async function hashStudentPasswords(students) {
  const hashed = [];
  for (const student of students) {
    const passwordHash = await bcrypt.hash(student.password, BCRYPT_ROUNDS);
    student.password = '';
    const { password: _password, ...details } = student;
    hashed.push({ ...details, passwordHash });
  }
  return hashed;
}

function usage() {
  return [
    'Usage: node server/import-students.mjs <students.csv> [--dry-run]',
    'Required CSV headers: entry_number,name,college_email,school,password',
    'Optional CSV header: year',
  ].join('\n');
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage());
    return;
  }

  const dryRun = args.includes('--dry-run');
  const paths = args.filter(argument => argument !== '--dry-run');
  if (paths.length !== 1) throw new Error(usage());

  const csvPath = resolve(paths[0]);
  const content = await readFile(csvPath, 'utf8');
  const students = parseStudentCsv(content);
  const pool = new Pool(databaseConfig());
  let client;
  let transactionOpen = false;

  try {
    client = await pool.connect();
    await findExistingStudents(client, students);

    if (dryRun) {
      console.log(`Dry run passed: ${students.length} student rows validated; no rows were inserted.`);
      return;
    }

    console.log(`Hashing passwords for ${students.length} student rows...`);
    const hashedStudents = await hashStudentPasswords(students);
    await client.query('BEGIN');
    transactionOpen = true;
    await findExistingStudents(client, hashedStudents);

    for (const student of hashedStudents) {
      await client.query(
        `INSERT INTO public.student_login
           (name, password, college_email, entry_number, school, year)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6, EXTRACT(YEAR FROM CURRENT_DATE)::integer))`,
        [student.name, student.passwordHash, student.collegeEmail, student.entryNumber, student.school, student.year],
      );
    }

    await client.query('COMMIT');
    transactionOpen = false;
    console.log(`Imported ${hashedStudents.length} students. Passwords were stored as bcrypt hashes.`);
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505')
      throw new Error('A student entry number or college email already exists. The import was rolled back.');
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`Student import failed: ${error.message}`);
    process.exitCode = 1;
  });
}
