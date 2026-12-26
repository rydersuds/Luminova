const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../config');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-ga-test-'));
let server, base;
const clearEnv = () => { delete process.env.GOOGLE_TAG_ID; delete process.env.GA_MEASUREMENT_ID; };

before(async () => {
  Object.assign(process.env, { DATA_DIR: dataDir, ADMIN_PASSWORD: 'secret', NOTIFY_WEBHOOK_URL: '' });
  clearEnv();
  ({ server } = require('../server'));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); clearEnv(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const page = (p) => fetch(base + p).then((r) => r.text());

test('the Tag Manager container from config.js is on the public site only', async () => {
  clearEnv();
  const id = config.googleTagId;
  assert.match(id, /^GTM-/);
  for (const p of ['/', '/index.html']) {
    const html = await page(p);
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.includes(`'dataLayer','${id}'`), 'GTM script in <head>');
    assert.ok(head.includes("'gtm.start'"));
    const afterBody = html.slice(html.search(/<body[^>]*>/));
    assert.match(afterBody, new RegExp(`^<body[^>]*>\\s*<!-- Google Tag Manager \\(noscript\\) -->\\s*<noscript><iframe src="https://www\\.googletagmanager\\.com/ns\\.html\\?id=${id}"`));
  }
  assert.doesNotMatch(await page('/admin/login'), /googletagmanager/);
  assert.doesNotMatch(await page('/booking.js'), /googletagmanager/);
});

test('a GA4 Measurement ID set on the host overrides config.js', async () => {
  process.env.GOOGLE_TAG_ID = 'G-TEST12345';
  const html = await page('/');
  assert.match(html, /googletagmanager\.com\/gtag\/js\?id=G-TEST12345/);
  assert.match(html, /gtag\('config', 'G-TEST12345'\)/);
  assert.doesNotMatch(html, /GTM-/);
  clearEnv();
});

test('a malformed ID is ignored instead of breaking the page', async () => {
  process.env.GOOGLE_TAG_ID = "G-1'); alert(1); //";
  assert.doesNotMatch(await page('/'), /googletagmanager|alert\(1\)/);
  clearEnv();
});
