import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import { ROOT } from './support/env';
import { S, signIn, studentToken } from './support';

/**
 * BROWSER, repo-cleanup-and-guide-sanitization task 4 (Requirements 2.2 to 2.5, 2.7).
 * (a) helper behaviour in page context, (b) both real guides keep their structure,
 * (c) both Guide tabs render for a seeded student, (d) both sinks are fed by the helper.
 * The helper is imported through the Vite dev server, so the test exercises the shipped module.
 */

type Audit = { out: string; violations: string[] };

/** Runs sanitizeGuideHtml in the page and audits each output for active content. */
async function sanitizeAll(page: Page, inputs: string[]): Promise<Audit[]> {
  return page.evaluate(async (list) => {
    const load = new Function('p', 'return import(p)') as (p: string) => Promise<{ sanitizeGuideHtml: (h: string) => string }>;
    const { sanitizeGuideHtml } = await load('/src/utils/sanitizeGuideHtml.ts');
    const BAD_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'STYLE', 'SVG', 'MATH', 'LINK', 'META', 'BASE']);
    const URL_ATTRS = ['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background'];
    const SAFE_IMG = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/i;
    return list.map(input => {
      const out = sanitizeGuideHtml(input);
      const tpl = document.createElement('template');
      tpl.innerHTML = out;
      const violations: string[] = [];
      for (const el of Array.from(tpl.content.querySelectorAll('*'))) {
        if (BAD_TAGS.has(el.tagName.toUpperCase())) violations.push(`tag ${el.tagName}`);
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on')) violations.push(`attr ${name}`);
          if (name === 'style' || name === 'srcset') violations.push(`attr ${name}`);
          if (URL_ATTRS.includes(name)) {
            const v = attr.value.replace(/[\u0000-\u0020\u007f-\u009f]/g, '').toLowerCase();
            if (/^(javascript|vbscript):/.test(v)) violations.push(`${name}=${v.slice(0, 20)}`);
            if (v.startsWith('data:') && !(el.tagName === 'IMG' && name === 'src' && SAFE_IMG.test(v))) violations.push(`${name}=${v.slice(0, 20)}`);
          }
        }
      }
      return { out, violations };
    });
  }, inputs);
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const MALICIOUS: Array<[string, string]> = [
  ['script tag', '<p>a</p><script>window.__xss=1</script>'],
  ['img onerror', '<img src=x onerror="window.__xss=1">'],
  ['a onclick', '<a href="#" onclick="window.__xss=1">x</a>'],
  ['p onmouseover', '<p onmouseover="window.__xss=1">hover</p>'],
  ['javascript: href', '<a href="javascript:window.__xss=1">x</a>'],
  ['mixed-case javascript:', '<a href="JaVaScRiPt:window.__xss=1">x</a>'],
  ['entity-encoded javascript:', '<a href="&#106;avascript:window.__xss=1">x</a>'],
  ['hex-entity javascript:', '<a href="&#x6a;avascript:window.__xss=1">x</a>'],
  ['tab inside scheme', '<a href="java\tscript:window.__xss=1">x</a>'],
  ['newline inside scheme', '<a href="java&#10;script:window.__xss=1">x</a>'],
  ['leading spaces', '<a href="   javascript:window.__xss=1">x</a>'],
  ['leading control chars', '<a href="&#1;&#2;javascript:window.__xss=1">x</a>'],
  ['vbscript: href', '<a href="vbscript:msgbox(1)">x</a>'],
  ['data:text/html on a', '<a href="data:text/html,<script>window.__xss=1</script>">x</a>'],
  ['data:text/html on iframe', '<iframe src="data:text/html,<script>window.__xss=1</script>"></iframe>'],
  ['data:image/svg+xml on img', '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+">'],
  ['data:image/png on a', `<a href="${PNG}">x</a>`],
  ['svg onload', '<svg onload="window.__xss=1"><circle r="1"/></svg>'],
  ['svg script', '<svg><script>window.__xss=1</script></svg>'],
  ['math', '<math><mtext><img src=x onerror="window.__xss=1"></mtext></math>'],
  ['iframe', '<iframe src="https://example.com"></iframe>'],
  ['iframe srcdoc', '<iframe srcdoc="<script>window.__xss=1</script>"></iframe>'],
  ['object', '<object data="https://example.com/x.swf"></object>'],
  ['embed', '<embed src="https://example.com/x.swf">'],
  ['form and input', '<form action="javascript:window.__xss=1"><input name=x><button formaction="javascript:window.__xss=1">go</button></form>'],
  ['style tag', '<style>body{display:none}</style><p>x</p>'],
  ['style attribute', '<p style="background:url(javascript:window.__xss=1)">x</p>'],
  ['srcset', '<img src="https://example.com/a.png" srcset="javascript:window.__xss=1 1x">'],
  ['noscript mutation', '<noscript><p title="</noscript><img src=x onerror=window.__xss=1>"></noscript>'],
  ['nested form mutation', '<form><math><mtext></form><form><mglyph><style></math><img src onerror=window.__xss=1>'],
  ['link and meta', '<link rel="stylesheet" href="https://example.com/x.css"><meta http-equiv="refresh" content="0;url=javascript:window.__xss=1">'],
  ['base', '<base href="https://evil.example/"><a href="x">x</a>'],
];

test.describe('sanitizeGuideHtml: malicious input', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/'); });

  test('every payload is reduced to inert HTML', async ({ page }) => {
    const results = await sanitizeAll(page, MALICIOUS.map(([, html]) => html));
    results.forEach((r, i) => expect.soft(r.violations, `${MALICIOUS[i][0]} -> ${r.out}`).toEqual([]));
  });

  test('payloads would execute unsanitized, and never execute once sanitized (detached element)', async ({ page }) => {
    // Control: the same payloads set the flag when inserted raw, so the probe can detect execution.
    const control = await page.evaluate(async (payloads) => {
      const w = window as unknown as { __xss?: number };
      const host = document.createElement('div');
      document.body.appendChild(host);
      host.innerHTML = payloads.join('');
      await new Promise(r => setTimeout(r, 400));
      const fired = w.__xss;
      host.remove();
      delete w.__xss;
      return fired;
    }, ['<img src=x onerror="window.__xss=1">']);
    expect(control).toBe(1);

    const results = await sanitizeAll(page, MALICIOUS.map(([, html]) => html));
    const fired = await page.evaluate(async (outs) => {
      const w = window as unknown as { __xss?: number };
      for (const out of outs) {
        const host = document.createElement('div');
        document.body.appendChild(host);
        host.innerHTML = out;
        // Activate links and let handlers and image loads run.
        host.querySelectorAll('a').forEach(a => a.addEventListener('click', e => e.preventDefault()));
        host.querySelectorAll('a').forEach(a => a.click());
      }
      await new Promise(r => setTimeout(r, 600));
      return w.__xss;
    }, results.map(r => r.out));
    expect(fired).toBeUndefined();
  });

  test('no link in the output can open a window that keeps a reference to the guide', async ({ page }) => {
    // DOMPurify's default attribute list has no `target`, so the attribute is removed. The rel hook is a second
    // layer: if `target="_blank"` is ever allowed, the link still carries rel="noopener noreferrer".
    const results = await sanitizeAll(page, [
      '<a target="_blank" href="https://example.com">x</a>',
      '<a target="_blank" rel="opener" href="https://example.com">y</a>',
    ]);
    for (const r of results) {
      expect(r.out).toContain('href="https://example.com"');
      expect(r.out).not.toContain('target=');
      const blank = r.out.includes('target="_blank"');
      if (blank) expect(r.out).toContain('rel="noopener noreferrer"');
    }
  });

  test('javascript: link keeps its text, loses its href', async ({ page }) => {
    const [r] = await sanitizeAll(page, ['<p><a href="javascript:alert(1)">click me</a></p>']);
    expect(r.out).toContain('click me');
    expect(r.out).not.toMatch(/href/i);
  });
});

test.describe('sanitizeGuideHtml: safe input', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/'); });

  test('safe link schemes are kept', async ({ page }) => {
    const hrefs = [
      'https://example.com/a?b=1#c', 'http://example.com', 'mailto:someone@example.com', 'tel:+911234567890',
      'relative/path.html', '/absolute/path', '#_Toc12345', '#top', '../up', '?q=1',
    ];
    const results = await sanitizeAll(page, hrefs.map(h => `<a href="${h}">t</a>`));
    results.forEach((r, i) => {
      expect.soft(r.violations).toEqual([]);
      expect.soft(r.out, hrefs[i]).toContain(`href="${hrefs[i]}"`);
    });
  });

  test('data:image png, jpeg, gif and webp base64 images are kept; others are dropped', async ({ page }) => {
    const kinds = ['png', 'jpeg', 'gif', 'webp'];
    const keep = await sanitizeAll(page, kinds.map(k => `<img src="data:image/${k};base64,AAAA" alt="a">`));
    keep.forEach((r, i) => expect.soft(r.out, kinds[i]).toContain(`src="data:image/${kinds[i]};base64,AAAA"`));
    const drop = await sanitizeAll(page, ['x-emf', 'svg+xml', 'bmp', 'tiff'].map(k => `<img src="data:image/${k};base64,AAAA" alt="a">`));
    drop.forEach(r => expect.soft(r.out).not.toContain('src='));
    const notBase64 = await sanitizeAll(page, ['<img src="data:image/png,abc" alt="a">']);
    expect(notBase64[0].out).not.toContain('src=');
  });

  test('structure, formatting and ids are kept', async ({ page }) => {
    const html =
      '<h1 id="a">H1</h1><h2>H2</h2><h3>H3</h3><h4>H4</h4><p><strong>b</strong> <em>i</em> <sup>2</sup><sub>3</sub><br></p>' +
      '<ul><li>one</li><li>two</li></ul><ol><li>first</li></ol>' +
      '<table><tbody><tr><td rowspan="2" colspan="3">cell</td><td>x</td></tr><tr><td>y</td></tr></tbody></table>' +
      '<p><a id="_Toc1"></a>anchor</p>';
    const [r] = await sanitizeAll(page, [html]);
    expect(r.violations).toEqual([]);
    for (const part of ['<h1 id="a">H1</h1>', '<h2>H2</h2>', '<h3>H3</h3>', '<h4>H4</h4>', '<strong>b</strong>', '<em>i</em>',
      '<sup>2</sup>', '<sub>3</sub>', '<li>one</li>', '<ol><li>first</li></ol>', 'rowspan="2"', 'colspan="3"', '<a id="_Toc1"></a>']) {
      expect.soft(r.out, part).toContain(part);
    }
  });

  test('data-* attributes are removed', async ({ page }) => {
    const [r] = await sanitizeAll(page, ['<p data-x="1">t</p>']);
    expect(r.out).toBe('<p>t</p>');
  });
});

test.describe('sanitizeGuideHtml: the two real guides', () => {
  const GUIDES = [
    { name: 'internship', file: 'public/assets/Format for Internship Report.docx', emfImages: 0 },
    { name: 'project synopsis', file: 'public/assets/Project/Project_Synopsis_Format.docx', emfImages: 1 },
  ];

  for (const guide of GUIDES) {
    test(`${guide.name}: sanitized output keeps the structure and text of the Mammoth output`, async ({ page }) => {
      await page.goto('/');
      // Mammoth runs in Node here; the same library and version the app loads in the browser.
      const html = (await mammoth.convertToHtml({ buffer: fs.readFileSync(path.join(ROOT, guide.file)) })).value;
      expect(html.length).toBeGreaterThan(1000);

      const result = await page.evaluate(async (raw) => {
        const load = new Function('p', 'return import(p)') as (p: string) => Promise<{ sanitizeGuideHtml: (h: string) => string }>;
        const { sanitizeGuideHtml } = await load('/src/utils/sanitizeGuideHtml.ts');
        const clean = sanitizeGuideHtml(raw);
        const parse = (h: string) => { const t = document.createElement('template'); t.innerHTML = h; return t.content; };
        const SELECTORS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'ul', 'ol', 'table', 'tr', 'td', 'th', 'strong', 'em', 'sup', 'sub', 'br',
          'a', 'a[href]', 'a[href^="#_Toc"]', 'a[id]', '[id]', 'img', 'img[src]', '[rowspan]', '[colspan]'];
        const counts = (frag: DocumentFragment) => Object.fromEntries(SELECTORS.map(s => [s, frag.querySelectorAll(s).length]));
        const a = parse(raw); const b = parse(clean);
        const norm = (f: DocumentFragment) => (f.textContent ?? '').replace(/\s+/g, ' ').trim();
        const rawImgs = Array.from(a.querySelectorAll('img')).map(i => i.getAttribute('src') ?? '');
        const cleanImgs = Array.from(b.querySelectorAll('img')).map(i => i.getAttribute('src'));
        // Can the browser decode each raw image source?
        const decodable = await Promise.all(rawImgs.map(src => new Promise<boolean>(resolve => {
          const img = new Image();
          img.onload = () => resolve(true);
          img.onerror = () => resolve(false);
          img.src = src;
        })));
        return {
          raw: counts(a), clean: counts(b),
          sameText: norm(a) === norm(b), textLength: norm(a).length,
          rawImgTypes: rawImgs.map(s => s.slice(0, s.indexOf(';'))), cleanImgSrcPresent: cleanImgs.map(s => s !== null), decodable,
        };
      }, html);

      expect(result.sameText).toBe(true);
      expect(result.textLength).toBeGreaterThan(500);
      expect(result.raw.h1).toBeGreaterThan(0);

      // Everything is identical except the images' src.
      const { img: _ri, ['img[src]']: rawSrc, ...rawRest } = result.raw;
      const { img: _ci, ['img[src]']: cleanSrc, ...cleanRest } = result.clean;
      expect(cleanRest).toEqual(rawRest);
      expect(result.clean.img).toBe(result.raw.img);

      // Images: JPEG/PNG sources survive; the Windows-metafile image is dropped, and it never rendered in a browser anyway.
      const dropped = result.rawImgTypes.filter(t => !/^data:image\/(png|jpeg|gif|webp)$/i.test(t));
      expect(dropped.length).toBe(guide.emfImages);
      dropped.forEach(t => expect(t).toBe('data:image/x-emf'));
      expect(rawSrc - cleanSrc).toBe(guide.emfImages);
      result.rawImgTypes.forEach((t, i) => {
        const safe = /^data:image\/(png|jpeg|gif|webp)$/i.test(t);
        expect(result.cleanImgSrcPresent[i]).toBe(safe);
        if (!safe) expect(result.decodable[i]).toBe(false);
      });

      if (guide.name === 'internship') {
        // 116 anchors: 50 TOC links (#_Toc...) and 66 id-only anchors.
        expect(result.raw.a).toBe(116);
        expect(result.clean.a).toBe(116);
        expect(result.raw['a[href^="#_Toc"]']).toBe(50);
        expect(result.clean['a[href^="#_Toc"]']).toBe(50);
        expect(result.clean.img).toBe(2);
        expect(result.clean['img[src]']).toBe(2);
        expect(result.raw['[rowspan]'] + result.raw['[colspan]']).toBeGreaterThan(0);
      }
    });
  }
});

test.describe('Guide tabs render for a student (BROWSER)', () => {
  const student = S.buildStudent(S.SCHOOL_A, 2026, 1);

  /** The rendered guide has no script elements and no inline event handler attributes. */
  async function expectInert(page: Page) {
    const found = await page.locator('main').evaluate(main => {
      const issues: string[] = [];
      main.querySelectorAll('script').forEach(() => issues.push('script'));
      main.querySelectorAll('*').forEach(el => {
        for (const a of Array.from(el.attributes)) if (a.name.toLowerCase().startsWith('on')) issues.push(`${el.tagName}.${a.name}`);
        for (const n of ['href', 'src']) if (/^\s*(javascript|vbscript):/i.test(el.getAttribute(n) ?? '')) issues.push(`${el.tagName}.${n}`);
      });
      return issues;
    });
    expect(found).toEqual([]);
  }

  test('internship Guide tab shows the converted internship guide', async ({ page, context }) => {
    await signIn(context, studentToken(student));
    await page.goto('/student/dashboard');
    await page.getByRole('button', { name: 'Guide', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Create your Internship Report' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'INTRODUCTION', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: /PAGE LAYOUT/, level: 2 })).toBeVisible();
    await expect(page.locator('main table').first()).toBeVisible();
    expect(await page.locator('main img[src^="data:image/jpeg"]').count()).toBe(2);
    expect(await page.locator('main a[href^="#_Toc"]').count()).toBeGreaterThan(0);
    await expectInert(page);
  });

  test('project Guide tab shows the converted Project Synopsis Format', async ({ page, context }) => {
    await signIn(context, studentToken(student));
    await page.goto('/student/dashboard');
    // The sidebar has two "Guide" entries: internship first, project second.
    await page.getByRole('button', { name: 'Guide', exact: true }).last().click();
    await expect(page.getByRole('heading', { name: 'Create your Project Submission.' })).toBeVisible();
    await page.getByRole('button', { name: /Project Synopsis Format/ }).click();
    await expect(page.getByRole('heading', { name: 'Project Synopsis Format', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: '1. Title of the Project', level: 2 })).toBeVisible();
    await expect(page.getByRole('heading', { name: '5. Objectives of the Project' })).toBeVisible();
    await expectInert(page);
  });
});

test.describe('both HTML sinks use the helper', () => {
  const SRC = path.join(ROOT, 'src');
  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  test('exactly two dangerouslySetInnerHTML, each fed by state that is only set from sanitizeGuideHtml', () => {
    const files = walk(SRC).filter(f => path.basename(f) !== 'sanitizeGuideHtml.ts'); // the helper only mentions the sink in a comment
    const sinks = files.flatMap(f => (fs.readFileSync(f, 'utf8').match(/dangerouslySetInnerHTML/g) ?? []).map(() => path.relative(ROOT, f).split(path.sep).join('/')));
    expect(sinks).toEqual(['src/pages/StudentDashboard.tsx', 'src/pages/StudentDashboard.tsx']);

    const text = fs.readFileSync(path.join(SRC, 'pages', 'StudentDashboard.tsx'), 'utf8');
    const fed = [...text.matchAll(/dangerouslySetInnerHTML=\{\{\s*__html:\s*(\w+)\s*\}\}/g)].map(m => m[1]);
    expect(fed.sort()).toEqual(['docContent', 'docHtml']);

    for (const [state, setter] of [['docContent', 'setDocContent'], ['docHtml', 'setDocHtml']]) {
      // The only non-empty value ever stored is the helper's result.
      const calls = [...text.matchAll(new RegExp(`${setter}\\(([^)]*)\\)`, 'g'))].map(m => m[1].trim()).filter(a => a !== "''");
      expect(calls, state).toEqual(['result']);
      const producers = [...text.matchAll(/return (sanitizeGuideHtml\([^;]*\));/g)].map(m => m[1]);
      expect(producers).toHaveLength(2);
    }
    expect(text).toContain("import('../utils/sanitizeGuideHtml')");
    expect(text).not.toMatch(/__html:\s*(?:converted|raw)/);
  });

  test('no other HTML sink exists in src/', () => {
    const text = walk(SRC).map(f => fs.readFileSync(f, 'utf8')).join('\n');
    expect(text).not.toMatch(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write\(/);
  });
});
