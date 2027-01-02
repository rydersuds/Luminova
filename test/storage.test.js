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
  for (const f of ['server.js', 'config.js', 'package.json', 'public', 'admin']) {
    fs.cpSync(path.join(repo, f), path.join(site, f), { recursive: true });
  }
}

let port = 3600 + Math.floor(Math.random() * 300);
async function run(env, fn) {
  port += 1;
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: site,
    env: { PATH: process.env.PATH, HOME: home, PORT: String(port), ADMIN_PASSWORD: 'secret', BREVO_API_KEY: '', NOTIFY_WEBHOOK_URL: '', ...env },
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
const hasKey = async (base) => (await (await fetch(`${base}/api/admin/email`, { headers: auth })).json()).hasPassword;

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
    assert.deepEqual(await emailTo(base), ['FelixEtin@gmail.com']);
    assert.equal(await hasKey(base), true);
    assert.match(log(), /outside the site folder, safe from updates/);
    assert.match(log(), /Copied the existing bookings/);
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
    assert.deepEqual(await emailTo(base), ['FelixEtin@gmail.com']);
    assert.equal(await hasKey(base), true);
    assert.doesNotMatch(log(), /Copied the existing bookings/);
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

test('booking email settings come back by themselves even if the whole data folder is lost', async () => {
  copySite();
  const safe = path.join(home, 'massagefenix-data');
  fs.rmSync(safe, { recursive: true, force: true });
  fs.rmSync(path.join(home, '.massagefenix-email.json'), { force: true });
  const key = 'xkeysib-' + 'b'.repeat(40);
  await run({}, async (base) => {
    const saved = await fetch(base + '/api/admin/email', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify({ pass: key }),
    });
    const e = await saved.json();
    assert.ok(saved.ok, JSON.stringify(e));
    assert.ok(e.savedAt, 'the save time is shown');
    assert.equal(e.storage.copies, 2, 'a spare copy in the data folder and one in the home folder');
    assert.equal(e.storage.safe, true);
  });
  const spare = path.join(home, '.massagefenix-email.json');
  assert.equal(JSON.parse(fs.readFileSync(spare, 'utf8')).pass, key);
  assert.equal(fs.statSync(spare).mode & 0o077, 0, 'only the hosting account can read the spare copy');

  // Something deletes the data folder (database, backups, everything) and the site restarts.
  fs.rmSync(safe, { recursive: true, force: true });
  await run({}, async (base, log) => {
    const e = await (await fetch(`${base}/api/admin/email`, { headers: auth })).json();
    assert.equal(e.on, true);
    assert.deepEqual(e.to, ['FelixEtin@gmail.com']);
    assert.equal(e.sender, 'appointments@massagecalgary.ca');
    assert.equal(e.hasPassword, true, 'the API key came back too');
    assert.equal(e.restoredFrom, '.massagefenix-email.json');
    assert.equal(e.source, 'admin');
    assert.match(log(), /restored it from .*\.massagefenix-email\.json/);
  });
  // ...and the database has them again, so the next start is normal.
  await run({}, async (base, log) => {
    const e = await (await fetch(`${base}/api/admin/email`, { headers: auth })).json();
    assert.equal(e.on, true);
    assert.equal(e.restoredFrom, '');
    assert.doesNotMatch(log(), /restored it/);
  });
});

test('if the home folder can’t be used, data goes next to the site folder, never inside it', async () => {
  copySite();
  const blocked = path.join(tmp, 'blocked-home');
  fs.mkdirSync(blocked, { recursive: true });
  fs.writeFileSync(path.join(blocked, 'massagefenix-data'), 'not a folder'); // so it can't be created there
  await run({ HOME: blocked }, async (base, log) => {
    const e = await (await fetch(`${base}/api/admin/email`, { headers: auth })).json();
    assert.equal(e.storage.dir, path.join(home, 'massagefenix-data'));
    assert.equal(e.storage.safe, true);
    assert.match(log(), /outside the site folder, safe from updates/);
  });
});

test('booking emails can be set up in the host’s settings, where no update can reach them', async () => {
  copySite();
  fs.rmSync(path.join(home, 'massagefenix-data'), { recursive: true, force: true });
  fs.rmSync(path.join(home, '.massagefenix-email.json'), { force: true });
  // Pasted with stray quotes and spaces, or as a whole NAME=value line: still works.
  await run({ BREVO_API_KEY: ' "BREVO_API_KEY=xkeysib-' + 'c'.repeat(40) + '" ' }, async (base) => {
    const e = await (await fetch(`${base}/api/admin/email`, { headers: auth })).json();
    assert.equal(e.on, true);
    assert.equal(e.source, 'env');
    assert.equal(e.service, 'brevo');
    assert.deepEqual([e.to, e.sender], [['FelixEtin@gmail.com'], 'appointments@massagecalgary.ca']);
  });
});
