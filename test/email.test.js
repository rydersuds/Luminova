// Booking emails are built in: always to config.bookingEmail.to, from config.bookingEmail.sender,
// through Brevo. Only the Brevo API key is set (in the admin, or BREVO_API_KEY on the host).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const config = require('../config');

const TO = config.bookingEmail.to;
const SENDER = config.bookingEmail.sender;
const GOOD = 'xkeysib-good-0123456789abcdef';

// A fake Brevo API: records requests; the API key picks the reply.
const calls = [];
const brevo = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const key = req.headers['api-key'];
    calls.push({ key, body: JSON.parse(body) });
    const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (key === GOOD) return reply(201, { messageId: '<1@brevo>' });
    if (key === 'xkeysib-ip-0123456789abcdefgh') return reply(401, { code: 'unauthorized', message: 'We have detected you are using an unrecognised IP address 1.2.3.4' });
    if (key === 'xkeysib-sender-0123456789abcd') return reply(400, { code: 'invalid_parameter', message: 'Sending has been rejected because the sender you used is not valid. Validate your sender or authenticate your domain' });
    return reply(401, { code: 'unauthorized', message: 'Key not found' });
  });
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-email-test-'));
let server, base;
const auth = { Authorization: 'Basic ' + Buffer.from('admin:secret').toString('base64') };

before(async () => {
  await new Promise((r) => brevo.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    BREVO_API_URL: `http://127.0.0.1:${brevo.address().port}/v3/smtp/email`,
    DATA_DIR: dataDir, EMAIL_COPY_DIRS: '', ADMIN_PASSWORD: 'secret', NOTIFY_WEBHOOK_URL: '',
    SITE_URL: 'https://massagecalgary.ca/',
  });
  delete process.env.BREVO_API_KEY;
  ({ server } = require('../server'));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); brevo.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const status = async () => (await fetch(base + '/api/admin/email', { headers: auth })).json();
const put = (body) => fetch(base + '/api/admin/email', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const waitForCalls = async (n) => { for (let i = 0; i < 100 && calls.length < n; i++) await new Promise((r) => setTimeout(r, 20)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function nextWeekday(dow) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
async function book(extra = {}) {
  const date = nextWeekday(3);
  const { slots } = await (await fetch(`${base}/api/availability?service=therapeutic&duration=60&date=${date}`)).json();
  const res = await fetch(base + '/api/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'therapeutic', duration: 60, date, time: slots.at(-1), name: 'Zoë Client', phone: '403 555 0199', email: 'zoe@example.com', notes: 'Left shoulder', firstVisit: true, ...extra }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

test('the address and sender are built in; only the API key is missing at first', async () => {
  assert.equal(TO, 'FelixEtin@gmail.com');
  assert.equal(SENDER, 'appointments@massagecalgary.ca');
  assert.equal((await fetch(base + '/api/admin/email')).status, 401);
  const s = await status();
  assert.deepEqual([s.on, s.source, s.to, s.sender, s.hasPassword], [false, 'none', [TO], SENDER, false]);
  const b = await book();
  assert.equal(b.confirmationEmail, false);
  await sleep(100);
  assert.equal(calls.length, 0, 'nothing is sent without a key');
  assert.equal((await fetch(base + '/api/admin/email/test', { method: 'POST', headers: auth })).status, 400);
});

test('staff paste the Brevo API key once', async () => {
  assert.equal((await fetch(base + '/api/admin/email', { method: 'PUT', body: '{}' })).status, 401);
  for (const [pass, why] of [['', /Paste your Brevo API key/], ['xsmtpsib-' + 'a'.repeat(30), /SMTP key/], ['short', /doesn’t look like a Brevo API key/]]) {
    const r = await put({ pass });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, why);
  }
  const r = await put({ pass: ` ${GOOD} `, to: 'someone-else@example.com', user: 'other@example.com' });
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.deepEqual([s.on, s.source, s.to, s.sender, s.hasPassword], [true, 'admin', [TO], SENDER, true], 'addresses can’t be changed from outside');
  assert.ok(Date.now() - Date.parse(s.savedAt) < 60000);
  assert.deepEqual(s.storage, { dir: dataDir, safe: true, copies: 1 });
  assert.ok(!JSON.stringify(await status()).includes(GOOD), 'the key is never sent back');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'email-settings.json'), 'utf8')).pass, GOOD, 'a spare copy is kept');
  // Leaving the key blank keeps the saved one.
  assert.equal((await put({ pass: '', confirmClients: true })).status, 200);
  assert.equal((await status()).hasPassword, true);
});

test('a new booking emails Felix and the client, through Brevo', async () => {
  const before = calls.length;
  const b = await book();
  assert.equal(b.confirmationEmail, true);
  await waitForCalls(before + 2);
  const [studio, client] = calls.slice(before).map((c) => c.body);
  assert.equal(calls[before].key, GOOD);
  assert.deepEqual(studio.sender, { name: 'Massage Fenix website', email: SENDER });
  assert.deepEqual(studio.to, [{ email: TO }]);
  assert.deepEqual(studio.replyTo, { name: 'Zoë Client', email: 'zoe@example.com' }, 'replying writes to the client');
  assert.match(studio.subject, /^New booking: Therapeutic massage, \w+day, \w+ \d+ at \d+:\d\d [ap]m \(Zoë Client\)$/);
  for (const bit of ['Zoë Client', '403 555 0199', 'zoe@example.com', 'Therapeutic massage, 60 min', '$80 (first-visit price, regular $120)', 'Left shoulder', b.ref, 'https://massagecalgary.ca/admin']) {
    assert.ok(studio.textContent.includes(bit), `email mentions ${bit}`);
  }
  assert.deepEqual(client.sender, { name: 'Massage Fenix', email: SENDER });
  assert.deepEqual(client.to, [{ email: 'zoe@example.com' }]);
  assert.deepEqual(client.replyTo, { email: TO }, 'the client’s replies go to Felix');
  assert.match(client.subject, /^Your Massage Fenix appointment is booked: \w+day, \w+ \d+ at \d+:\d\d [ap]m$/);
  for (const bit of ['Hi Zoë,', '70 Elgin Meadows Way SE, Calgary, AB', '$80 (first-visit price), paid at the studio', b.ref, '403-714-9481']) {
    assert.ok(client.textContent.includes(bit), `confirmation mentions ${bit}`);
  }
  for (const bit of ['403 555 0199', 'Left shoulder', '/admin']) assert.ok(!client.textContent.includes(bit), `confirmation leaves out ${bit}`);
  assert.equal((await status()).lastSend.ok, true);
});

test('client confirmations can be switched off; Felix still gets every booking', async () => {
  assert.equal((await put({ pass: '', confirmClients: false })).status, 200);
  const before = calls.length;
  const b = await book();
  assert.equal(b.confirmationEmail, false);
  await waitForCalls(before + 1);
  await sleep(100);
  assert.equal(calls.length, before + 1);
  assert.deepEqual(calls[before].body.to, [{ email: TO }]);
  assert.equal((await put({ pass: '', confirmClients: true })).status, 200);
});

test('booking emails can’t be turned off', async () => {
  const r = await fetch(base + '/api/admin/email', { method: 'DELETE', headers: auth });
  assert.equal(r.status, 405);
  assert.equal((await status()).on, true);
});

test('staff can send a test email (rate limited)', async () => {
  const before = calls.length;
  const r = await fetch(base + '/api/admin/email/test', { method: 'POST', headers: auth });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).to, [TO]);
  assert.equal(calls[before].body.subject, 'Test: booking emails are working');
  assert.equal((await fetch(base + '/api/admin/email/test', { method: 'POST', headers: auth })).status, 429);
});

test('Brevo problems are explained, shown as a warning, and clear once fixed', async () => {
  await sleep(5100); // past the test-email rate limit
  assert.equal((await put({ pass: 'xkeysib-ip-0123456789abcdefgh' })).status, 200);
  const r = await fetch(base + '/api/admin/email/test', { method: 'POST', headers: auth });
  assert.equal(r.status, 422, 'not 5xx, which some hosts hide');
  assert.match((await r.json()).error, /Authorised IPs/);

  assert.equal((await put({ pass: 'xkeysib-sender-0123456789abcd' })).status, 200);
  const before = calls.length;
  await book();
  await waitForCalls(before + 1);
  await sleep(100);
  const warn = (await status()).lastSend;
  assert.equal(warn.ok, false);
  assert.match(warn.error, new RegExp(`won’t send from ${SENDER.replace('.', '\\.')}`));

  assert.equal((await put({ pass: 'xkeysib-wrong-0123456789abcdef' })).status, 200);
  await sleep(5100);
  const bad = await fetch(base + '/api/admin/email/test', { method: 'POST', headers: auth });
  assert.match((await bad.json()).error, /didn’t accept the API key/);

  assert.equal((await put({ pass: GOOD })).status, 200);
  await sleep(5100);
  assert.equal((await fetch(base + '/api/admin/email/test', { method: 'POST', headers: auth })).status, 200);
  assert.equal((await status()).lastSend.ok, true, 'the warning clears');
});

test('older saved settings (other addresses, an email password) are ignored', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dataDir, 'bookings.db'));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'email'").run(JSON.stringify({ host: 'smtp.gmail.com', port: 465, user: 'old@gmail.com', pass: 'abcdefghijklmnop', to: ['old@example.com'] }));
  db.close();
  const s = await status();
  assert.deepEqual([s.on, s.to, s.sender], [false, [TO], SENDER], 'an old Gmail password isn’t a Brevo key');
  assert.equal((await put({ pass: GOOD })).status, 200);
  assert.deepEqual([(await status()).on, (await status()).to], [true, [TO]]);
});
