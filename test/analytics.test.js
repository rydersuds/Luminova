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
  Object.assign(process.env, { DATA_DIR: dataDir, EMAIL_COPY_DIRS: '', BREVO_API_KEY: '', ADMIN_PASSWORD: 'secret', NOTIFY_WEBHOOK_URL: '' });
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

test('the Analytics Measurement ID from config.js loads gtag directly', async () => {
  clearEnv();
  const html = await page('/');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.equal(config.googleAnalyticsId, 'G-JFY02K6WZ1');
  assert.ok(head.includes('googletagmanager.com/gtag/js?id=G-JFY02K6WZ1'));
  assert.ok(head.includes("gtag('config', 'G-JFY02K6WZ1')"));
  assert.equal(html.split('gtag/js?id=').length - 1, 1, 'Analytics loaded once');
  assert.ok(head.includes(`'dataLayer','${config.googleTagId}'`), 'Tag Manager still loads');
});

test('host settings override config.js, and empty settings turn tracking off', async () => {
  process.env.GA_MEASUREMENT_ID = 'G-TEST12345';
  let html = await page('/');
  assert.match(html, /gtag\/js\?id=G-TEST12345/);
  assert.doesNotMatch(html, /G-JFY02K6WZ1/);
  process.env.GOOGLE_TAG_ID = '';
  process.env.GA_MEASUREMENT_ID = '';
  html = await page('/');
  assert.doesNotMatch(html, /googletagmanager/);
  clearEnv();
});

test('a malformed ID is ignored instead of breaking the page', async () => {
  process.env.GOOGLE_TAG_ID = '';
  process.env.GA_MEASUREMENT_ID = "G-1'); alert(1); //";
  assert.doesNotMatch(await page('/'), /googletagmanager|alert\(1\)/);
  clearEnv();
});
