/**
 * Regression test: student-coordinator-workflow-stabilization-v1, task 4.11 (issue 11, Req 2.15).
 * Source test, no database. The SMVDU logo comes from the local asset src/assets/SMVDU_Logo.png,
 * imported through Vite (fingerprinted, honours the configured base), never an external URL.
 *
 * Run: node --test server/studentCoordinatorStabilization.issue11.mocked.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
const LOGO_FILES = ['src/pages/Home.tsx', 'src/components/SiteLayout.tsx'];

test('MOCKED: the local logo asset exists', () => {
  assert.ok(fs.existsSync(new URL('../src/assets/SMVDU_Logo.png', import.meta.url)));
});

test('MOCKED: the .brand-logo class is defined in the global stylesheet', () => {
  assert.match(read('src/index.css'), /\.brand-logo\s*\{/);
});

test('MOCKED: no https:// logo URL remains in Home or SiteLayout', () => {
  for (const file of LOGO_FILES) {
    const source = read(file);
    assert.doesNotMatch(source, /gdgjammu/, `${file} has no external logo host`);
    assert.doesNotMatch(source, /smvdu\.png/i, `${file} has no smvdu.png reference`);
    // The campus photo in Home is a separate external image and out of scope; check logo tags only.
    const logoTags = (source.match(/<img\b[^>]*>/gs) ?? []).filter(tag => /alt="SMVDU Logo"/.test(tag));
    assert.equal(logoTags.length, 1, `${file} renders exactly one logo`);
    assert.doesNotMatch(logoTags[0], /https?:\/\//, `${file} logo has no external URL`);
  }
});

test('MOCKED: both usages import the local asset and render it with the unchanged alt and the brand-logo sizing class', () => {
  for (const file of LOGO_FILES) {
    const source = read(file);
    // The header may import the 144 px variant (spec lighthouse-fixes, task 2.4).
    assert.match(source, /^import smvduLogo from '\.\.\/assets\/SMVDU_Logo(_144)?\.png';$/m, `${file} imports the asset`);
    assert.match(source, /<img[^>]*src=\{smvduLogo\}[^>]*alt="SMVDU Logo"/s, `${file} renders the imported logo`);
    // Sizing moved from inline 150 x 150 to the .brand-logo class (coordinator-dates-logo-and-pending-schema-fixes, task 3.1).
    assert.match(source, /<img[^>]*src=\{smvduLogo\}[^>]*className="brand-logo"/s, `${file} sizes the logo with .brand-logo`);
    assert.doesNotMatch(source, /width: 150, height: 150/, `${file} has no inline 150 px sizing`);
  }
});
