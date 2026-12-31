const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-test-'));
process.env.DATA_DIR = dataDir;
process.env.EMAIL_COPY_DIRS = '';
process.env.ADMIN_PASSWORD = 'secret';
process.env.BREVO_API_KEY = ''; // never send real email from tests, whatever .env says
process.env.NOTIFY_WEBHOOK_URL = '';
const { server } = require('../server');

let base;
const auth = { Authorization: 'Basic ' + Buffer.from('admin:secret').toString('base64') };

before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const get = (p, headers) => fetch(base + p, { headers });
const post = (p, body, headers = {}) => fetch(base + p, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

// A Wednesday a few days out (open 09:00–20:00).
function nextWeekday(dow) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const date = nextWeekday(3);
const slots = async (duration = 60) => (await (await get(`/api/availability?service=therapeutic&duration=${duration}&date=${date}`)).json()).slots;
const client = { name: 'Test Client', phone: '403 555 0100', email: 'test@example.com' };

test('config lists services and hours', async () => {
  const res = await get('/api/config');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.services.length >= 10);
  assert.match(body.today, /^\d{4}-\d{2}-\d{2}$/);
});

test('availability covers opening hours', async () => {
  const s = await slots();
  assert.equal(s[0], '09:00');
  assert.equal(s.at(-1), '19:00');
});

test('availability rejects unknown service or bad duration', async () => {
  assert.equal((await get(`/api/availability?service=nope&duration=60&date=${date}`)).status, 400);
  assert.equal((await get(`/api/availability?service=therapeutic&duration=50&date=${date}`)).status, 400);
});

test('booking a slot removes it and its buffer; double-booking is refused', async () => {
  const res = await post('/api/bookings', { service: 'therapeutic', duration: 60, date, time: '10:00', ...client });
  assert.equal(res.status, 201);
  const b = await res.json();
  assert.match(b.ref, /^[A-Z2-9]{6}$/);

  const s = await slots();
  assert.ok(!s.includes('10:00'));
  assert.ok(!s.includes('09:00'), '09:00–10:00 has no 15 min buffer before 10:00');
  assert.ok(!s.includes('11:00'), '11:00 starts within the buffer after 11:00');
  assert.ok(s.includes('11:30'));

  const again = await post('/api/bookings', { service: 'deep-tissue', duration: 90, date, time: '10:00', ...client });
  assert.equal(again.status, 409);
});

test('bookings are priced from the price list, with the first-visit price', async () => {
  let res = await post('/api/bookings', { service: 'deep-tissue', duration: 45, date, time: '13:00', ...client });
  let b = await res.json();
  assert.equal(res.status, 201);
  assert.equal(b.price, 80);
  assert.equal(b.total, 80);

  // First visit, 60 minutes: $80. First visit at 90 minutes: regular price. (A day of their own.)
  const otherVisitor = { 'X-Forwarded-For': '198.51.100.20' }; // keeps these out of this visitor's booking limit
  const day2 = (() => { const x = new Date(date + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + 14); return x.toISOString().slice(0, 10); })();
  res = await post('/api/bookings', { service: 'relaxation', duration: 60, date: day2, time: '10:00', firstVisit: true, ...client }, otherVisitor);
  b = await res.json();
  assert.equal(res.status, 201);
  assert.deepEqual([b.price, b.total, b.firstVisitOffer], [120, 80, true]);
  res = await post('/api/bookings', { service: 'cupping', duration: 90, date: day2, time: '12:00', firstVisit: true, ...client }, otherVisitor);
  b = await res.json();
  assert.deepEqual([b.price, b.total, b.firstVisitOffer], [180, 180, false]);
  // Not a first visit: regular price.
  res = await post('/api/bookings', { service: 'sport', duration: 60, date: day2, time: '15:00', ...client }, otherVisitor);
  b = await res.json();
  assert.deepEqual([b.price, b.total, b.firstVisitOffer], [120, 120, false]);

  // Hot & cold stone is excluded from the first-visit price.
  res = await post('/api/bookings', { service: 'stone', duration: 90, date, time: '15:00', firstVisit: true, ...client });
  b = await res.json();
  assert.equal(res.status, 201);
  assert.equal(b.price, 200);
  assert.equal(b.total, 200);
  assert.equal(b.firstVisitOffer, false);

  // Hot & cold stone has no 30 min option.
  res = await post('/api/bookings', { service: 'stone', duration: 30, date, time: '17:30', ...client });
  assert.equal(res.status, 400);

  // Tidy up so later tests see an open afternoon.
  const { bookings } = await (await get(`/api/admin/bookings?from=${date}&to=${date}`, auth)).json();
  for (const x of bookings.filter((x) => ['13:00', '15:00'].includes(x.time))) {
    assert.ok(x.price && x.total);
    await post(`/api/admin/bookings/${x.id}/cancel`, {}, auth);
  }
});

test('invalid details are rejected with field errors', async () => {
  const res = await post('/api/bookings', { service: 'therapeutic', duration: 60, date, time: '14:00', name: '', phone: '1', email: 'nope' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.fields.name && body.fields.phone && body.fields.email);
});

test('past dates and closed times offer nothing', async () => {
  const past = await (await get('/api/availability?service=therapeutic&duration=60&date=2020-01-01')).json();
  assert.deepEqual(past.slots, []);
  const res = await post('/api/bookings', { service: 'therapeutic', duration: 60, date, time: '19:30', ...client });
  assert.equal(res.status, 409, 'a 60 min session at 19:30 runs past closing');
});

test('admin endpoints require the password', async () => {
  assert.equal((await get('/api/admin/bookings')).status, 401);
  const page = await fetch(base + '/admin', { redirect: 'manual' });
  assert.equal(page.status, 303, 'signed-out visitors are sent to the login page');
  assert.equal(page.headers.get('location'), '/admin/login');
  const wrong = { Authorization: 'Basic ' + Buffer.from('admin:nope').toString('base64') };
  assert.equal((await get('/api/admin/bookings', wrong)).status, 401);
  assert.equal((await get('/admin', auth)).status, 200);
});

test('staff can log in with the form, use the admin, and log out', async () => {
  const form = (password) => fetch(base + '/admin/login', {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password }),
  });
  const loginPage = await get('/admin/login');
  assert.equal(loginPage.status, 200);
  assert.match(await loginPage.text(), /Staff login/);

  const bad = await form('nope');
  assert.equal(bad.headers.get('location'), '/admin/login?error=1');
  assert.equal(bad.headers.get('set-cookie'), null);
  assert.match(await (await get('/admin/login?error=1')).text(), /didn&rsquo;t match/);

  const ok = await form('secret');
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/admin?signedin=1');
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /fenix_admin=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/, 'not Secure over plain http, or browsers would drop it');
  const session = { Cookie: cookie.split(';')[0] };
  assert.equal((await get('/admin', session)).status, 200);
  assert.equal((await get('/admin?signedin=1', session)).status, 200);
  assert.equal((await get('/api/admin/bookings', session)).status, 200);
  assert.deepEqual(await (await get('/api/admin/session', session)).json(), { signedIn: true });
  assert.deepEqual(await (await get('/api/admin/session')).json(), { signedIn: false });

  // Signed in but the browser dropped the cookie: explain instead of showing a blank login.
  const lost = await fetch(base + '/admin?signedin=1', { redirect: 'manual' });
  assert.equal(lost.headers.get('location'), '/admin/login?nocookie=1');
  assert.match(await (await get('/admin/login?nocookie=1')).text(), /didn&rsquo;t keep the login cookie/);

  // The login page signs in with fetch and gets JSON back, so it can show any problem.
  const json = (password) => fetch(base + '/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ password }),
  });
  const jsonBad = await json('nope');
  assert.equal(jsonBad.status, 401);
  assert.match((await jsonBad.json()).error, /didn’t match/);
  const jsonOk = await json('  secret ');
  assert.equal(jsonOk.status, 200, 'stray spaces around the password are ignored');
  assert.match(jsonOk.headers.get('set-cookie'), /^fenix_admin=/);

  // A tampered session is rejected.
  const forged = { Cookie: session.Cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) };
  assert.equal((await get('/api/admin/bookings', forged)).status, 401);

  // Typed with the keyboard set to Russian, the right password ("secret" → "ыускуе") still works;
  // a wrong one typed that way doesn't.
  assert.equal((await form('ыускуе')).headers.get('location'), '/admin?signedin=1');
  assert.equal((await form('ыускуу')).headers.get('location'), '/admin/login?error=1');
  assert.equal((await form('SECRET')).headers.get('location'), '/admin/login?error=1', 'still case-sensitive');

  // There is no lockout: after any number of wrong passwords, the right one still works.
  for (let i = 0; i < 25; i++) assert.equal((await form('nope')).headers.get('location'), '/admin/login?error=1');
  assert.equal((await form('secret')).headers.get('location'), '/admin?signedin=1');

  const out = await fetch(base + '/admin/logout', { method: 'POST', redirect: 'manual', headers: session });
  assert.equal(out.headers.get('location'), '/admin/login?out=1');
  assert.match(out.headers.get('set-cookie'), /fenix_admin=; .*Max-Age=0/);
  const again = await form('secret');
  assert.equal(again.headers.get('location'), '/admin?signedin=1', 'can sign back in after signing out');
  assert.equal((await get('/admin', { Cookie: again.headers.get('set-cookie').split(';')[0] })).status, 200);
});

test('"Keep me signed in on this computer" lasts a year; without it, 12 hours', async () => {
  const login = (fields) => fetch(base + '/admin/login', {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'secret', ...fields }),
  });
  const maxAge = (res) => Number(/Max-Age=(\d+)/.exec(res.headers.get('set-cookie'))[1]);
  const plain = await login({});
  assert.equal(maxAge(plain), 12 * 3600);
  const kept = await login({ remember: '1' });
  assert.equal(maxAge(kept), 365 * 24 * 3600);
  const session = { Cookie: kept.headers.get('set-cookie').split(';')[0] };
  assert.equal((await get('/admin', session)).status, 200);
  // The cookie's own expiry matches: still valid well past 12 hours.
  const exp = Number(session.Cookie.split('=')[1].split('.')[0]);
  assert.ok(exp - Date.now() > 300 * 24 * 3600 * 1000);
  // Logging out on that computer ends it.
  const out = await fetch(base + '/admin/logout', { method: 'POST', redirect: 'manual', headers: session });
  assert.match(out.headers.get('set-cookie'), /fenix_admin=; .*Max-Age=0/);
});

test('admin can cancel a booking, freeing the slot', async () => {
  const { bookings } = await (await get(`/api/admin/bookings?from=${date}&to=${date}`, auth)).json();
  const b = bookings.find((x) => x.time === '10:00' && x.status === 'confirmed');
  assert.ok(b);
  assert.equal((await post(`/api/admin/bookings/${b.id}/cancel`, {}, auth)).status, 200);
  assert.ok((await slots()).includes('10:00'));
});

test('admin blocks remove availability and can be deleted', async () => {
  const res = await post('/api/admin/blocks', { date, start: '15:00', end: '17:00', reason: 'Break' }, auth);
  assert.equal(res.status, 201);
  const { id } = await res.json();
  let s = await slots();
  assert.ok(!s.includes('15:00') && !s.includes('16:00') && !s.includes('14:30'));
  assert.ok(s.includes('14:00'));
  await fetch(`${base}/api/admin/blocks/${id}`, { method: 'DELETE', headers: auth });
  s = await slots();
  assert.ok(s.includes('15:00'));
});

test('a vacation blocks every day in a date range, and can be removed', async () => {
  const plus = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const daySlots = async (d) => (await (await get(`/api/availability?service=therapeutic&duration=60&date=${d}`)).json()).slots;
  const first = plus(date, 1), last = plus(date, 9); // 9 days: the day after `date` through 9 days later
  const days = Array.from({ length: 9 }, (_, i) => plus(first, i));
  const openBefore = [];
  for (const d of days) if ((await daySlots(d)).length) openBefore.push(d);
  assert.ok(openBefore.length >= 5, 'most of those days are normally open');
  // A booking inside the vacation is kept, and staff are told about it.
  const inside = openBefore.at(-1);
  const r0 = await post('/api/bookings', { service: 'therapeutic', duration: 60, date: inside, time: (await daySlots(inside))[0], name: 'Kept Client', phone: '403 555 0101', email: 'kept@example.com' });
  assert.equal(r0.status, 201, await r0.clone().text());
  const res = await post('/api/admin/blocks', { date: first, endDate: last, reason: 'Vacation' }, auth);
  assert.equal(res.status, 201);
  const made = await res.json();
  assert.equal(made.bookingsInside, 1);
  for (const d of days) assert.deepEqual(await daySlots(d), [], `${d} is blocked`);
  assert.ok((await slots()).length > 0, 'the day before is still open');
  const listed = (await (await get('/api/admin/blocks', auth)).json()).blocks.find((x) => x.id === made.id);
  assert.deepEqual([listed.date, listed.endDate, listed.start_min, listed.end_min, listed.reason], [first, last, 0, 1440, 'Vacation']);
  const { bookings } = await (await get(`/api/admin/bookings?from=${inside}&to=${inside}`, auth)).json();
  assert.ok(bookings.some((x) => x.name === 'Kept Client' && x.status === 'confirmed'), 'the booking inside is not cancelled');
  // Bad ranges are refused.
  assert.equal((await post('/api/admin/blocks', { date: last, endDate: first }, auth)).status, 400);
  assert.equal((await post('/api/admin/blocks', { date: first, endDate: plus(first, 400) }, auth)).status, 400);
  assert.equal((await post('/api/admin/blocks', { date: first, endDate: 'soon' }, auth)).status, 400);
  // Removing it opens the days again.
  assert.equal((await fetch(`${base}/api/admin/blocks/${made.id}`, { method: 'DELETE', headers: auth })).status, 200);
  assert.ok((await daySlots(openBefore[0])).length > 0, 'days open again');
});

test('static files are served and traversal is blocked', async () => {
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/booking.js')).status, 200);
  assert.equal((await get('/..%2fserver.js')).status, 404);
  assert.equal((await get('/%2e%2e/config.js')).status, 404);
});

test('admin can change weekly hours and booking rules without a restart', async () => {
  const put = (body, headers = auth) => fetch(base + '/api/admin/availability', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const current = await (await get('/api/admin/availability', auth)).json();
  assert.equal(current.saved, false);
  assert.equal(current.slotStepMinutes, 30);
  assert.equal((await put(current, {})).status, 401, 'needs the admin password');

  // Wednesdays 12:00–16:00, hourly starts, no break.
  const hours = { ...current.hours, 3: ['12:00', '16:00'] };
  let res = await put({ ...current, hours, slotStepMinutes: 60, bufferMinutes: 0 });
  assert.equal(res.status, 200);
  assert.deepEqual(await slots(), ['12:00', '13:00', '14:00', '15:00']);
  assert.deepEqual((await (await get('/api/config')).json()).hours[3], ['12:00', '16:00']);

  // Close Wednesdays entirely.
  res = await put({ ...current, hours: { ...current.hours, 3: null } });
  assert.equal(res.status, 200);
  assert.deepEqual(await slots(), []);

  // Bad input is rejected and leaves the saved settings alone.
  res = await put({ ...current, hours: { ...current.hours, 3: ['16:00', '12:00'] } });
  assert.equal(res.status, 400);
  res = await put({ ...current, slotStepMinutes: 7 });
  assert.equal(res.status, 400);
  assert.deepEqual(await slots(), []);

  // Reset to the defaults in config.js.
  res = await fetch(base + '/api/admin/availability', { method: 'DELETE', headers: auth });
  assert.equal(res.status, 200);
  assert.equal((await slots())[0], '09:00');
});
