import pg from 'pg';

const { Pool } = pg;

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set in the environment.`);
  return value;
}

const config = {
  host: requiredEnv('DB_HOST'),
  port: Number(requiredEnv('DB_PORT')),
  database: requiredEnv('DB_NAME'),
  user: requiredEnv('DB_USER'),
  password: requiredEnv('DB_PASSWORD'),
  connectionTimeoutMillis: 5000,
};

const tasks = {
  'panel-metadata': async pool => {
    const sql = `
      SELECT table_name, column_name, data_type, character_maximum_length
      FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = ANY($2::text[])
      ORDER BY table_name, ordinal_position
    `;
    const { rows } = await pool.query(sql, [
      'public',
      ['notifications', 'professor_role_assignments', 'professor_login', 'student_login', 'panel_table_list'],
    ]);
    for (const row of rows)
      console.log([row.table_name, row.column_name, row.data_type, row.character_maximum_length].join('\t'));
  },
  'mentor-schema': async pool => {
    const tables = await pool.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name ILIKE ANY($1::text[])
        ORDER BY table_name`,
      [['%project%', '%mentor%', '%submission%']],
    );
    console.log('TABLES', tables.rows.map(row => row.table_name).join(', '));

    const columns = await pool.query(
      `SELECT table_name, column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        ORDER BY table_name, ordinal_position`,
      [['project_submission_form1', 'mentor_table', 'project_form1_windows', 'project_teams', 'project_team_members']],
    );
    for (const row of columns.rows)
      console.log([row.table_name, row.column_name, row.data_type, row.character_maximum_length, row.is_nullable].join('\t'));

    const counts = await pool.query(`
      SELECT 'project_submission_form1' AS table_name, COUNT(*)::int AS row_count
        FROM public.project_submission_form1
      UNION ALL
      SELECT 'mentor_table', COUNT(*)::int FROM public.mentor_table
    `);
    console.log('COUNTS', JSON.stringify(counts.rows));
  },
  'form-columns': async pool => {
    const { rows } = await pool.query(
      `SELECT table_name, column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        ORDER BY table_name, ordinal_position`,
      [['project_submission_form1', 'project_submission_form2', 'project_submission', 'project_form1_windows']],
    );
    for (const row of rows)
      console.log([row.table_name, row.column_name, row.data_type, row.character_maximum_length, row.is_nullable].join('\t'));
  },
  'submission-schema': async pool => {
    const { rows } = await pool.query(
      `SELECT table_name, column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        ORDER BY table_name, ordinal_position`,
      [['submission', 'project_submission', 'project_submission_form1', 'project_form1_windows']],
    );
    for (const row of rows)
      console.log([row.table_name, row.column_name, row.data_type, row.character_maximum_length, row.is_nullable].join('\t'));

    const domains = await pool.query(`
      SELECT DISTINCT trim(domain) AS domain
        FROM public.mentor_table m
        CROSS JOIN LATERAL regexp_split_to_table(coalesce(m.domains, ''), ',') AS domain
       WHERE trim(domain) <> ''
       ORDER BY domain
    `);
    console.log('DOMAINS', domains.rows.map(row => row.domain).join(' | '));
  },
};

const taskName = process.argv[2];
if (!tasks[taskName]) {
  console.error(`Unknown inspection task "${taskName}". Choose one of: ${Object.keys(tasks).join(', ')}.`);
  process.exitCode = 1;
} else {
  const pool = new Pool(config);
  try {
    await tasks[taskName](pool);
  } catch (error) {
    console.error('Database inspection failed:', error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
