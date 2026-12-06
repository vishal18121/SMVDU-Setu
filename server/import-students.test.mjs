import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCsv, parseStudentCsv } from './import-students.mjs';

test('parses quoted commas, escaped quotes, CRLF, and embedded newlines', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b,c\r\n"one, two","say ""hello""","line 1\nline 2"\r\n'), [
    ['a', 'b', 'c'],
    ['one, two', 'say "hello"', 'line 1\nline 2'],
  ]);
});

test('normalizes and validates a student import row', () => {
  const students = parseStudentCsv([
    'entry_number,name,college_email,school,password',
    '24bcs090,"Student, Example",24BCS090@smvdu.ac.in,School,secure-password',
  ].join('\n'));

  assert.deepEqual(students, [{
    rowNumber: 2,
    entryNumber: '24BCS090',
    name: 'Student, Example',
    collegeEmail: '24BCS090@smvdu.ac.in',
    school: 'School',
    password: 'secure-password',
    year: null,
  }]);
});

test('rejects invalid entries, duplicate students, and malformed CSV', () => {
  assert.throws(
    () => parseStudentCsv('entry_number,name,college_email,school,password\n24BCS90,Name,24BCS90@smvdu.ac.in,School,password123'),
    /entry_number/,
  );
  assert.throws(
    () => parseStudentCsv([
      'entry_number,name,college_email,school,password',
      '24BCS090,First,24BCS090@smvdu.ac.in,School,password123',
      '24BCS090,Second,24BCS090@smvdu.ac.in,School,password456',
    ].join('\n')),
    /duplicate entry_number/,
  );
  assert.throws(() => parseCsv('a,b\n"unfinished,b'), /inside a quoted field/);
});

test('normalizes email-prefix capitalization to match the entry number', () => {
  const [student] = parseStudentCsv([
    'entry_number,name,college_email,school,password',
    '24BCS090,Student,24bcs090@smvdu.ac.in,School,password123',
  ].join('\n'));

  assert.equal(student.collegeEmail, '24BCS090@smvdu.ac.in');
});
