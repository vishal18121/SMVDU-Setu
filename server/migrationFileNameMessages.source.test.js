// MOCKED source test (no database): user-facing server responses must not name migration files.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const serverDir = fileURLToPath(new URL('./', import.meta.url));
const MIGRATION_NAME = /\.sql\b|\b\d{8}_\d{3}\b|add_project_mentor_allocation/;
const STRING_LITERAL = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

function sourceFiles() {
  return readdirSync(serverDir).filter(name => /\.(js|mjs)$/.test(name) && !/\.test\.m?js$/.test(name));
}

// String literals outside comments and outside console.* log lines.
function responseLiterals(source) {
  const found = [];
  let inBlockComment = false;
  source.split('\n').forEach((line, index) => {
    let text = line;
    if (inBlockComment) {
      const end = text.indexOf('*/');
      if (end === -1) return;
      inBlockComment = false;
      text = text.slice(end + 2);
    }
    text = text.replace(/\/\*.*?\*\//g, '');
    const open = text.indexOf('/*');
    if (open !== -1) { inBlockComment = true; text = text.slice(0, open); }
    text = text.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/\s.*$/, '');
    if (/\bconsole\.(log|warn|error|info)\b/.test(text)) return;
    for (const match of text.matchAll(STRING_LITERAL)) found.push({ line: index + 1, literal: match[0] });
  });
  return found;
}

test('MOCKED source: no non-test server file puts a migration file name in a string literal', () => {
  const offenders = [];
  for (const name of sourceFiles()) {
    for (const { line, literal } of responseLiterals(readFileSync(`${serverDir}${name}`, 'utf8'))) {
      if (MIGRATION_NAME.test(literal)) offenders.push(`${name}:${line} ${literal.slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('MOCKED source: the scanner flags a message that names a migration file', () => {
  const sample = "res.status(503).json({ error: 'pending (apply 20261201_003_x.sql).' });\n// '20261201_001_a.sql'\nconsole.error('20261201_001_a.sql');";
  const hits = responseLiterals(sample).filter(({ literal }) => MIGRATION_NAME.test(literal));
  assert.equal(hits.length, 1);
});
