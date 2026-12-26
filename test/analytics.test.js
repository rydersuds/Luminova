const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-ga-test-'));
let server, base;

before(async () => {
  Object.assign(process.env, { DATA_DIR: dataDir, ADMIN_PASSWORD: 'secret', NOTIFY_WEBHOOK_URL: '' });
  delete process.env.GA_MEASUREMENT_ID;
  ({ server } = require('../server'));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); delete process.env.GA_MEASUREMENT_ID; fs.rmSync(dataDir, { recursive: true, force: true }); });

const page = (p) => fetch(base + p).then((r) => r.text());

test('no analytics when no Measurement ID is set', async () => {
  assert.doesNotMatch(await page('/'), /googletagmanager/);
});

test('analytics tag is added to the public site only', async () => {
  process.env.GA_MEASUREMENT_ID = 'G-TEST12345';
  for (const p of ['/', '/index.html']) {
    const html = await page(p);
    assert.match(html, /googletagmanager\.com\/gtag\/js\?id=G-TEST12345/);
    assert.match(html, /gtag\('config', 'G-TEST12345'\)/);
    assert.ok(html.indexOf('googletagmanager') < html.indexOf('</head>'));
  }
  assert.doesNotMatch(await page('/admin/login'), /googletagmanager/);
  assert.doesNotMatch(await page('/booking.js'), /googletagmanager/);
});

test('a malformed ID is ignored instead of breaking the page', async () => {
  process.env.GA_MEASUREMENT_ID = "G-1'); alert(1); //";
  assert.doesNotMatch(await page('/'), /googletagmanager|alert\(1\)/);
});
