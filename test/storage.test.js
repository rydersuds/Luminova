// Bookings and settings must survive updates that replace the site's folder.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const repo = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-storage-'));
const home = path.join(tmp, 'home'); // the hosting account's home folder
const site = path.join(home, 'site'); // the website folder that updates replace
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function copySite() {
  fs.rmSync(site, { recursive: true, force: true });
  fs.mkdirSync(site, { recursive: true });
  for (const f of ['server.js', 'config.js', 'mailer.js', 'package.json', 'public', 'admin']) {
    fs.cpSync(path.join(repo, f), path.join(site, f), { recursive: true });
  }
}

let port = 3600 + Math.floor(Math.random() * 300);
async function run(env, fn) {
  port += 1;
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: site,
    env: { PATH: process.env.PATH, HOME: home, PORT: String(port), ADMIN_PASSWORD: 'secret', SMTP_HOST: '', NOTIFY_WEBHOOK_URL: '', ...env },
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !/running on/.test(log); i++) await new Promise((r) => setTimeout(r, 50));
  try { return await fn(base, () => log); } finally { proc.kill(); await new Promise((r) => proc.on('exit', r)); }
}
const auth = { Authorization: 'Basic ' + Buffer.from('admin:secret').toString('base64') };

function nextWeekday(dow) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const date = nextWeekday(4);
const refs = async (base) => (await (await fetch(`${base}/api/admin/bookings?from=${date}&to=${date}`, { headers: auth })).json()).bookings.map((b) => b.ref);
const emailTo = async (base) => (await (await fetch(`${base}/api/admin/email`, { headers: auth })).json()).to;

test('bookings and email settings survive an update that replaces the site folder', async () => {
  copySite();
  // An older install: everything in the site's own "data" folder.
  const ref = await run({ DATA_DIR: path.join(site, 'data') }, async (base) => {
    const res = await fetch(base + '/api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'therapeutic', duration: 60, date, time: '11:00', name: 'Kept Client', phone: '403 555 0199', email: 'kept@example.com' }),
    });
    assert.equal(res.status, 201);
    const saved = await fetch(base + '/api/admin/email', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify({ to: 'info@example.com', service: 'brevo', user: 'info@example.com', pass: 'xkeysib-' + 'a'.repeat(40) }),
    });
    assert.ok(saved.ok, await saved.text());
    return (await res.json()).ref;
  });

  // The update arrives (no DATA_DIR): the bookings move outside the site folder by themselves.
  await run({}, async (base, log) => {
    assert.deepEqual(await refs(base), [ref]);
    assert.deepEqual(await emailTo(base), ['info@example.com']);
    assert.match(log(), /outside the site folder, safe from updates/);
    assert.match(log(), /Copied the existing bookings/);
    // A client form uploaded after the move.
    const up = await fetch(base + '/api/admin/forms', { method: 'POST', body: Buffer.from('%PDF-1.4 requisition'),
      headers: { ...auth, 'Content-Type': 'application/octet-stream', 'X-Form-Info': encodeURIComponent(JSON.stringify({ client: 'Kept Client', fileName: 'req.pdf' })) } });
    assert.equal(up.status, 201);
  });
  const safe = path.join(home, 'massagefenix-data');
  assert.ok(fs.existsSync(path.join(safe, 'bookings.db')));
  assert.ok(fs.existsSync(path.join(site, 'data', 'bookings.db')), 'the old copy is left in place');
  assert.equal(fs.readdirSync(path.join(safe, 'backups')).filter((f) => /^bookings-.*\.db$/.test(f)).length, 1, 'a daily backup is made');

  // Old backups: daily ones go after 90 days, the 1st of each month is kept forever.
  const backups = path.join(safe, 'backups');
  const recent = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  for (const day of ['2020-01-15', '2020-02-01', recent]) fs.writeFileSync(path.join(backups, `bookings-${day}.db`), '');

  // A later update wipes and re-uploads the whole site folder: nothing is lost.
  copySite();
  assert.ok(!fs.existsSync(path.join(site, 'data')));
  await run({}, async (base, log) => {
    assert.deepEqual(await refs(base), [ref]);
    assert.deepEqual(await emailTo(base), ['info@example.com']);
    assert.doesNotMatch(log(), /Copied the existing bookings/);
    const { forms } = await (await fetch(base + '/api/admin/forms', { headers: auth })).json();
    assert.deepEqual(forms.map((f) => f.fileName), ['req.pdf'], 'client forms survive the update too');
    const file = await fetch(`${base}/api/admin/forms/${forms[0].id}/file`, { headers: auth });
    assert.equal(await file.text(), '%PDF-1.4 requisition');
  });
  const left = fs.readdirSync(backups);
  assert.ok(!left.includes('bookings-2020-01-15.db'), 'an old daily backup is trimmed');
  assert.ok(left.includes('bookings-2020-02-01.db'), 'monthly backups are kept forever');
  assert.ok(left.includes(`bookings-${recent}.db`), 'recent daily backups are kept');
});

test('the staff password can be kept in settings.env in the data folder, safe from updates', async () => {
  copySite();
  const safe = path.join(home, 'massagefenix-data');
  fs.mkdirSync(safe, { recursive: true });
  // As typed in a web file editor: a byte-order mark and Windows line endings are fine.
  fs.writeFileSync(path.join(safe, 'settings.env'), '﻿# Staff password\r\nADMIN_PASSWORD=From-File-42\r\n');
  const login = (base, password) => fetch(base + '/admin/login', {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password }),
  });
  await run({ ADMIN_PASSWORD: undefined }, async (base, log) => {
    assert.equal((await login(base, 'From-File-42')).headers.get('location'), '/admin?signedin=1');
    assert.equal((await login(base, 'secret')).headers.get('location'), '/admin/login?error=1');
    assert.match(log(), /Staff password comes from .*massagefenix-data.*settings\.env/);
  });
  // It wins over an old .env left in the site folder; the host's own setting wins over both.
  fs.writeFileSync(path.join(site, '.env'), 'ADMIN_PASSWORD=old-one\n');
  await run({ ADMIN_PASSWORD: undefined }, async (base) => {
    assert.equal((await login(base, 'From-File-42')).headers.get('location'), '/admin?signedin=1');
    assert.equal((await login(base, 'old-one')).headers.get('location'), '/admin/login?error=1');
  });
  await run({ ADMIN_PASSWORD: 'host-setting' }, async (base) => {
    assert.equal((await login(base, 'host-setting')).headers.get('location'), '/admin?signedin=1');
    assert.equal((await login(base, 'From-File-42')).headers.get('location'), '/admin/login?error=1');
  });
  fs.rmSync(path.join(safe, 'settings.env'));
});
