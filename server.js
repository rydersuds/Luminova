'use strict';
// Massage Fenix booking server: serves the site, the booking API and the admin dashboard.
// No dependencies; needs Node 22.13+ (built-in node:sqlite, no flag).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { sendMail } = require('./mailer');

// Private settings (like ADMIN_PASSWORD) as NAME=value lines, never in GitHub. In order, the
// first one to set a value wins:
//   1. the host's environment variables (e.g. cPanel's Setup Node.js App);
//   2. settings.env in the data folder (massagefenix-data in the home folder, or DATA_DIR),
//      which updates to the site can't touch, so it's the place to keep the password;
//   3. a .env file next to this one (listed in .gitignore).
const PASSWORD_FROM_HOST = process.env.ADMIN_PASSWORD !== undefined;
let passwordFile = '';
function loadEnvFile(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (process.env[m[1]] === undefined) {
        process.env[m[1]] = value;
        if (m[1] === 'ADMIN_PASSWORD') passwordFile = file;
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Could not read ${file}:`, err.message);
  }
}
loadEnvFile(path.join(process.env.DATA_DIR || path.join(os.homedir(), 'massagefenix-data'), 'settings.env'));
loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
// Where appointments, email settings, hours and time off are kept. Unless DATA_DIR says
// otherwise, that's a "massagefenix-data" folder in the hosting account's home folder: outside
// the site's own folder, so replacing the site's files on an update (GitHub, re-uploading)
// can never delete it. Older versions kept it in the site's "data" folder; it's copied over
// automatically the first time (see moveOldDatabase).
const OLD_DATA_DIR = path.join(__dirname, 'data');
// True if `p` is the site folder or inside it (where an update could replace it).
const insideSite = (p) => { const rel = path.relative(__dirname, path.resolve(p)); return !rel.startsWith('..') && !path.isAbsolute(rel); };
// A folder we can really write to: create it and write a small file, not just check permissions.
function writableDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, `.write-test-${process.pid}`);
  fs.writeFileSync(probe, 'ok');
  fs.rmSync(probe, { force: true });
}
function chooseDataDir() {
  if (process.env.DATA_DIR) return { dir: path.resolve(process.env.DATA_DIR), where: 'set by DATA_DIR', safe: !insideSite(process.env.DATA_DIR) };
  // The home folder first; if the host doesn't allow that, the folder that holds the site.
  const tried = [];
  for (const base of [os.homedir(), path.dirname(__dirname)]) {
    const dir = path.join(base, 'massagefenix-data');
    if (tried.some((t) => t.dir === dir)) continue;
    try {
      if (insideSite(dir)) throw new Error('it is inside the site folder');
      writableDir(dir);
      return { dir, where: 'outside the site folder, safe from updates', safe: true };
    } catch (err) {
      tried.push({ dir, why: err.message });
    }
  }
  const why = tried.map((t) => `${t.dir}: ${t.why}`).join('; ');
  return { dir: OLD_DATA_DIR, where: `INSIDE the site folder (${why}): an update that replaces the folder would delete it. Set DATA_DIR to a folder outside it`, safe: false };
}
const DATA_PLACE = chooseDataDir();
const DATA_DIR = DATA_PLACE.dir;
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const NOTIFY_WEBHOOK_URL = process.env.NOTIFY_WEBHOOK_URL || '';
// Email for new bookings: an SMTP account to send from, and who to tell. Set in the admin's
// Emails tab (saved in the database), or with SMTP_* and NOTIFY_EMAIL environment variables.
// With BREVO_API_KEY (and BREVO_SENDER) set on the host, emails go through Brevo. Settings on the
// host (cPanel's Setup Node.js App) live outside the site's files, so nothing can wipe them.
const BREVO_KEY = (process.env.BREVO_API_KEY || '').trim();
const ENV_EMAIL = {
  ...(BREVO_KEY ? { service: 'brevo' } : {}),
  host: BREVO_KEY ? 'api.brevo.com' : (process.env.SMTP_HOST || '').trim(),
  port: BREVO_KEY ? 443 : Number(process.env.SMTP_PORT) || 465,
  user: (process.env.BREVO_SENDER || process.env.SMTP_USER || '').trim(),
  pass: BREVO_KEY || (process.env.SMTP_PASS || '').replace(/\s+/g, ''), // app passwords are often copied with spaces
  from: (process.env.SMTP_FROM || '').trim(),
  to: (process.env.NOTIFY_EMAIL || config.bookingEmailsTo || '').split(',').map((s) => s.trim()).filter(Boolean),
  // The site's public address, for the admin link in emails. Set, never taken from a booking request.
  siteUrl: (process.env.SITE_URL || '').trim().replace(/\/+$/, ''),
  // Clients get a confirmation email too, unless CLIENT_EMAILS=0.
  confirmClients: process.env.CLIENT_EMAILS !== '0',
};
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- Database ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'bookings.db');
// A complete, consistent copy of a database (including anything still in its -wal file).
function copyDatabase(from, to) {
  const tmp = to + '.partial';
  fs.rmSync(tmp, { force: true });
  from.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  fs.renameSync(tmp, to);
}
// First start after the move: bring the bookings over from the site's old "data" folder.
// The old copy is left where it is, untouched.
let movedFrom = '';
function moveOldDatabase() {
  const oldFile = path.join(OLD_DATA_DIR, 'bookings.db');
  if (path.resolve(DATA_DIR) === path.resolve(OLD_DATA_DIR) || fs.existsSync(DB_FILE) || !fs.existsSync(oldFile)) return;
  const old = new DatabaseSync(oldFile);
  try { copyDatabase(old, DB_FILE); movedFrom = oldFile; } finally { old.close(); }
}
moveOldDatabase();
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    service_id TEXT NOT NULL,
    service_name TEXT NOT NULL,
    duration INTEGER NOT NULL,
    date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'confirmed',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS bookings_date ON bookings (date, status);
  CREATE TABLE IF NOT EXISTS blocks (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS blocks_date ON blocks (date);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);
// Columns added after the first release; add them to existing databases.
const bookingCols = db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name);
if (!bookingCols.includes('price')) db.exec('ALTER TABLE bookings ADD COLUMN price REAL');
if (!bookingCols.includes('total')) db.exec('ALTER TABLE bookings ADD COLUMN total REAL');
if (!bookingCols.includes('first_visit')) db.exec('ALTER TABLE bookings ADD COLUMN first_visit INTEGER NOT NULL DEFAULT 0');

const q = {
  getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
  setSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  deleteSetting: db.prepare('DELETE FROM settings WHERE key = ?'),
  bookingsOn: db.prepare(`SELECT start_min, end_min FROM bookings WHERE date = ? AND status = 'confirmed'`),
  blocksOn: db.prepare(`SELECT start_min, end_min FROM blocks WHERE date = ?`),
  insertBooking: db.prepare(`INSERT INTO bookings (ref, service_id, service_name, duration, date, start_min, end_min, name, phone, email, notes, price, total, first_visit)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  listBookings: db.prepare(`SELECT * FROM bookings WHERE date BETWEEN ? AND ? ORDER BY date, start_min`),
  cancelBooking: db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'confirmed'`),
  listBlocks: db.prepare(`SELECT * FROM blocks WHERE date >= ? ORDER BY date, start_min`),
  insertBlock: db.prepare(`INSERT INTO blocks (date, start_min, end_min, reason) VALUES (?, ?, ?, ?)`),
  deleteBlock: db.prepare(`DELETE FROM blocks WHERE id = ?`),
};

// ---------- Time helpers (all in studio local time) ----------
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const fmtMin = (min) => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T12:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayOfWeek = (dateStr) => new Date(dateStr + 'T12:00:00Z').getUTCDay();

function nowLocal() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, min: Number(parts.hour) * 60 + Number(parts.minute) };
}

// ---------- Availability ----------
function findService(id) { return config.services.find((s) => s.id === id); }

// ---------- Availability settings ----------
// Weekly hours and booking rules. config.js holds the defaults; the admin page can save
// overrides to the database, which take effect immediately without a restart.
const AVAILABILITY_KEYS = ['hours', 'slotStepMinutes', 'bufferMinutes', 'minNoticeMinutes', 'maxDaysAhead'];
const SLOT_STEPS = [15, 20, 30, 60];
function defaultAvailability() {
  return Object.fromEntries(AVAILABILITY_KEYS.map((k) => [k, structuredClone(config[k])]));
}
function getAvailability() {
  const row = q.getSetting.get('availability');
  if (!row) return defaultAvailability();
  try { return { ...defaultAvailability(), ...JSON.parse(row.value) }; } catch { return defaultAvailability(); }
}
function validateAvailability(b) {
  const errors = [];
  const out = {};
  if (!b || typeof b !== 'object' || !b.hours || typeof b.hours !== 'object') return { errors: ['Weekly hours are missing.'] };
  out.hours = {};
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (let d = 0; d < 7; d++) {
    const h = b.hours[d] ?? b.hours[String(d)];
    if (h === null || h === undefined || h === false) { out.hours[d] = null; continue; }
    if (!Array.isArray(h) || h.length !== 2 || !TIME_RE.test(h[0]) || !TIME_RE.test(h[1])) { errors.push(`${DAYS[d]}: enter an opening and closing time.`); continue; }
    if (toMin(h[1]) - toMin(h[0]) < 30) { errors.push(`${DAYS[d]}: closing must be at least 30 minutes after opening.`); continue; }
    out.hours[d] = [h[0], h[1]];
  }
  if (Object.values(out.hours).every((h) => h === null) && !errors.length) errors.push('Open at least one day a week.');
  const int = (key, min, max, label) => {
    const v = Number(b[key]);
    if (!Number.isInteger(v) || v < min || v > max) errors.push(`${label} must be between ${min} and ${max}.`);
    else out[key] = v;
  };
  if (!SLOT_STEPS.includes(Number(b.slotStepMinutes))) errors.push('Start times must be every 15, 20, 30 or 60 minutes.');
  else out.slotStepMinutes = Number(b.slotStepMinutes);
  int('bufferMinutes', 0, 120, 'Break between appointments (minutes)');
  int('minNoticeMinutes', 0, 7 * 24 * 60, 'Minimum notice (minutes)');
  int('maxDaysAhead', 1, 365, 'Booking window (days)');
  return { errors, value: out };
}

function availableSlots(date, duration) {
  if (!isValidDate(date)) return [];
  const a = getAvailability();
  const now = nowLocal();
  if (date < now.date || date > addDays(now.date, a.maxDaysAhead)) return [];
  const hours = a.hours[dayOfWeek(date)];
  if (!hours) return [];
  const open = toMin(hours[0]);
  const close = toMin(hours[1]);
  const buf = a.bufferMinutes;
  const busy = [
    ...q.bookingsOn.all(date).map((b) => [b.start_min - buf, b.end_min + buf]),
    ...q.blocksOn.all(date).map((b) => [b.start_min, b.end_min]),
  ];
  const earliest = date === now.date ? now.min + a.minNoticeMinutes : -1;
  const slots = [];
  for (let t = open; t + duration <= close; t += a.slotStepMinutes) {
    if (t < earliest) continue;
    if (busy.some(([s, e]) => t < e && t + duration > s)) continue;
    slots.push(fmtMin(t));
  }
  return slots;
}

// ---------- HTTP helpers ----------
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readJson(req, limit = 10 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (TRUST_PROXY && fwd.length) return fwd[0];
  // Behind a hosting service's proxy every request comes from the proxy, so without this all
  // visitors would share one address (one person's wrong passwords would lock everyone out).
  // The last X-Forwarded-For entry is the one the proxy itself added, so a visitor can't fake it.
  if (fwd.length) return fwd[fwd.length - 1];
  return req.socket.remoteAddress || '';
}

// Simple in-memory rate limit for booking submissions.
const hits = new Map();
function rateLimited(ip, max = 8, windowMs = 60 * 60 * 1000) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) if (list.every((t) => now - t > 60 * 60 * 1000)) hits.delete(ip);
}, 10 * 60 * 1000).unref();

// ---------- Admin sign-in ----------
// Staff sign in on /admin/login and get a signed session cookie. Scripts can still send the
// password with HTTP Basic auth. Sessions are signed with a key derived from ADMIN_PASSWORD,
// so changing the password signs everyone out.
const SESSION_COOKIE = 'fenix_admin';
const SESSION_HOURS = 12;
// "Keep me signed in on this computer": a year (browsers cap cookies at about 400 days).
const REMEMBER_HOURS = 365 * 24;
const sessionKey = () => crypto.createHash('sha256').update('fenix-session:' + ADMIN_PASSWORD).digest();
const sign = (data) => crypto.createHmac('sha256', sessionKey()).update(data).digest('base64url');
// The same keys on a Russian (ЙЦУКЕН) keyboard: typing "hello" with the keyboard set to
// Russian gives "руддщ". Such a password is converted back to the Latin keys and also tried.
const RU_KEYS = 'йцукенгшщзхъфывапролджэячсмитьбю.ЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ,ёЁ"№;:?';
const EN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,./QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>?`~@#$^&";
function fromRussianLayout(s) {
  return [...s].map((c) => { const i = RU_KEYS.indexOf(c); return i === -1 ? c : EN_KEYS[i]; }).join('');
}
function passwordMatches(pass) {
  if (/[\u0400-\u04FF]/.test(pass) && !/[\u0400-\u04FF]/.test(ADMIN_PASSWORD) && exactPasswordMatches(fromRussianLayout(pass))) return true;
  return exactPasswordMatches(pass);
}
function exactPasswordMatches(pass) {
  const a = crypto.createHash('sha256').update(String(pass).trim()).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function newSession(hours = SESSION_HOURS) {
  const exp = String(Date.now() + hours * 3600 * 1000);
  return `${exp}.${sign(exp)}`;
}
function validSession(token) {
  const [exp, sig] = String(token || '').split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const want = Buffer.from(sign(exp));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((kv) => kv[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}
// Mark the cookie Secure only when the visit really is over HTTPS: browsers drop a Secure
// cookie sent over plain http (Safari even on localhost), which would make login silently fail.
function isHttps(req) {
  if (req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto) return proto === 'https' && (TRUST_PROXY || process.env.COOKIE_SECURE === '1');
  return process.env.COOKIE_SECURE === '1' && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '');
}
function sessionCookie(req, value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
}
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  if (validSession(cookies(req)[SESSION_COOKIE])) return true;
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const [, pass = ''] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(/:(.*)/s);
  return passwordMatches(pass);
}
function requireAdmin(req, res, { page = false } = {}) {
  if (!ADMIN_PASSWORD) { send(res, 503, 'Admin is disabled. Set the ADMIN_PASSWORD environment variable.'); return false; }
  if (isAdmin(req)) return true;
  if (page) send(res, 303, '', { Location: '/admin/login' });
  else send(res, 401, { error: 'Please sign in again.' });
  return false;
}
let lastTestEmail = 0;
const NO_COOKIE_MESSAGE = 'Your password was right, but this browser didn&rsquo;t keep the login cookie. Please allow cookies for this site (or turn off private browsing or strict tracking protection) and try again.';
function redirect(res, location, headers = {}) { send(res, 303, '', { Location: location, ...headers }); }

function readForm(req, limit = 4 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); } });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))));
    req.on('error', reject);
  });
}

function serveLogin(res, message) {
  fs.readFile(path.join(__dirname, 'admin', 'login.html'), 'utf8', (err, html) => {
    if (err) return send(res, 500, 'Login page missing');
    const note = message ? `<p class="login-msg" role="alert">${message}</p>` : '';
    send(res, 200, html.replace('<!--MESSAGE-->', note), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
// Pages, styles and scripts are checked with the server on every visit ("no-cache"), so an update
// shows up straight away instead of a browser mixing an old stylesheet with a new page. The ETag
// means an unchanged file is answered with a tiny 304. Images and fonts can be kept for a day.
// ---------- Google Tag Manager / Google Analytics (public site only) ----------
// Both can be on at once: GTM-… loads the Tag Manager container, G-… loads Google Analytics directly.
const GTM_RE = /^GTM-[A-Z0-9]{4,12}$/;
const GA_RE = /^G-[A-Z0-9]{4,20}$/;
const tagWarned = new Set();
function googleTags() {
  const tags = { gtm: '', ga: '' };
  const values = [
    process.env.GOOGLE_TAG_ID ?? config.googleTagId,
    process.env.GA_MEASUREMENT_ID ?? config.googleAnalyticsId,
  ];
  for (const v of values) {
    const id = String(v || '').trim().toUpperCase();
    if (!id) continue;
    if (GTM_RE.test(id)) tags.gtm = tags.gtm || id;
    else if (GA_RE.test(id)) tags.ga = tags.ga || id;
    else if (!tagWarned.has(id)) {
      tagWarned.add(id);
      console.warn(`Ignoring Google tag "${id}": it doesn't look like a Tag Manager ID (GTM-XXXXXXX) or Measurement ID (G-XXXXXXXXXX).`);
    }
  }
  return tags;
}
// Returns [snippet for <head>, snippet for just after <body>], or null when tracking is off.
function analyticsSnippet({ gtm, ga }) {
  if (!gtm && !ga) return null;
  let head = '', body = '';
  if (ga) head += `  <!-- Google Analytics -->
  <script async src="https://www.googletagmanager.com/gtag/js?id=${ga}"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', '${ga}');
  </script>
`;
  if (gtm) {
    head += `  <!-- Google Tag Manager -->
  <script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
  new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
  j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
  'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
  })(window,document,'script','dataLayer','${gtm}');</script>
  <!-- End Google Tag Manager -->
`;
    body = `
  <!-- Google Tag Manager (noscript) -->
  <noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${gtm}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
  }
  return [head, body];
}
const PUBLIC_INDEX = path.join(PUBLIC_DIR, 'index.html');

function serveFile(res, file, req) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    const ext = path.extname(file).toLowerCase();
    const tags = file === PUBLIC_INDEX && analyticsSnippet(googleTags());
    if (tags) {
      const [head, body] = tags;
      data = Buffer.from(data.toString('utf8').replace('</head>', () => head + '</head>').replace(/<body[^>]*>/, (m) => m + body));
    }
    const etag = '"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20) + '"';
    const cache = ['.html', '.css', '.js', '.json', '.txt'].includes(ext) ? 'no-cache' : 'public, max-age=86400';
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache, ETag: etag };
    if (req && req.headers['if-none-match'] === etag) return send(res, 304, '', headers);
    send(res, 200, data, headers);
  });
}

// ---------- Booking validation ----------
function validateBooking(b) {
  const errors = {};
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const service = findService(str(b.service));
  const duration = Number(b.duration);
  const date = str(b.date);
  const time = str(b.time);
  const name = str(b.name);
  const phone = str(b.phone);
  const email = str(b.email);
  const notes = str(b.notes);

  if (!service) errors.service = 'Choose a service.';
  else if (!service.durations.includes(duration)) errors.duration = 'Choose a session length.';
  if (!isValidDate(date)) errors.date = 'Choose a date.';
  if (!TIME_RE.test(time)) errors.time = 'Choose a time.';
  if (!name || name.length > 100) errors.name = 'Enter your name.';
  if (phone.replace(/\D/g, '').length < 7 || phone.length > 30) errors.phone = 'Enter a valid phone number.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) errors.email = 'Enter a valid email address.';
  if (notes.length > 1000) errors.notes = 'Notes must be under 1000 characters.';

  const firstVisit = b.firstVisit === true;
  return { errors, value: { service, duration, date, time, name, phone, email, notes, firstVisit } };
}

// Price for a service and length. A new client's first visit gets the first-visit price when
// the booking qualifies (right length, not an excluded massage, and cheaper than the regular price).
function firstVisitApplies(service, duration) {
  const o = config.firstVisitOffer;
  return Boolean(o && duration === o.duration && !o.excludes.includes(service.id) && service.prices[duration] > o.price);
}
function quote(service, duration, firstVisit) {
  const price = service.prices[duration];
  const offer = Boolean(firstVisit && firstVisitApplies(service, duration));
  return { price, total: offer ? config.firstVisitOffer.price : price, firstVisitOffer: offer };
}

function newRef() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let ref = '';
  for (const byte of crypto.randomBytes(6)) ref += alphabet[byte % alphabet.length];
  return ref;
}

function fmtDateLong(date) {
  return new Date(date + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
function fmtTime12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const SMTP_PORTS = [465, 587, 25, 2525];
// Spare copies of the saved email settings, outside the database, so that if the database is ever
// lost or replaced the settings come back by themselves on the next start (see restoreEmailSettings).
// They hold the same things as the database (including the email password / API key), readable by
// the hosting account only.
// EMAIL_COPY_DIRS (comma-separated folders) replaces the extra places; the tests use it.
const EMAIL_COPY_DIRS = process.env.EMAIL_COPY_DIRS !== undefined
  ? process.env.EMAIL_COPY_DIRS.split(',').map((s) => s.trim()).filter(Boolean)
  : [os.homedir(), path.dirname(__dirname)];
const EMAIL_COPIES = [...new Set([
  path.join(DATA_DIR, 'email-settings.json'),
  ...EMAIL_COPY_DIRS.map((d) => path.join(d, '.massagefenix-email.json')),
])].filter((f) => !insideSite(f) || f.startsWith(DATA_DIR + path.sep));
const validSavedEmail = (v) => Boolean(v && typeof v === 'object' && v.host && v.pass && Array.isArray(v.to) && v.to.length);
function writeEmailCopies(value) {
  const wrote = [];
  for (const file of EMAIL_COPIES) {
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
      wrote.push(file);
    } catch { /* that place isn't writable: the others still have it */ }
  }
  return wrote;
}
function readEmailCopies() {
  const found = [];
  for (const file of EMAIL_COPIES) {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (validSavedEmail(v)) found.push({ file, value: v });
    } catch { /* missing or unreadable */ }
  }
  return found.sort((a, b) => String(b.value.savedAt || '').localeCompare(String(a.value.savedAt || '')));
}
function saveEmailSettings(value) {
  const v = { ...value, savedAt: new Date().toISOString() };
  q.setSetting.run('email', JSON.stringify(v));
  writeEmailCopies(v);
}
let emailRestoredFrom = '';
// On start: if the database has no email settings but a spare copy does, put them back.
// If the database has them, refresh the spare copies (so existing setups get copies too).
function restoreEmailSettings() {
  const row = q.getSetting.get('email');
  let saved = null;
  if (row) { try { saved = JSON.parse(row.value); } catch { saved = null; } }
  if (validSavedEmail(saved)) { writeEmailCopies(saved); return; }
  const [best] = readEmailCopies();
  if (!best) return;
  q.setSetting.run('email', JSON.stringify(best.value));
  emailRestoredFrom = best.file;
  writeEmailCopies(best.value);
  console.warn(`Booking email settings were missing from the database; restored them from ${best.file}`);
}
// The email settings in use: the admin's saved ones if any, otherwise the environment's.
function emailSettings() {
  const row = q.getSetting.get('email');
  let saved = null;
  if (row) { try { saved = JSON.parse(row.value); } catch { saved = null; } }
  const e = saved ? { ...saved, source: 'admin' } : { ...ENV_EMAIL, source: ENV_EMAIL.host ? 'env' : 'none' };
  e.from = e.from || (EMAIL_RE.test(e.user || '') ? `Massage Fenix website <${e.user}>` : (e.to && e.to[0]) || '');
  e.on = Boolean(e.host && e.from && e.to && e.to.length);
  return e;
}
function validateEmailSettings(b, current) {
  const errors = [];
  const to = String(b.to || '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  if (!to.length) errors.push('Enter the email address that should get booking emails.');
  else if (to.length > 5) errors.push('Use at most 5 addresses.');
  else if (!to.every((x) => EMAIL_RE.test(x))) errors.push('One of the “send to” addresses doesn’t look right.');
  if (b.service === 'brevo') {
    // Brevo sends over HTTPS with an API key, so it works even where hosting blocks email ports.
    const user = String(b.user || '').trim();
    if (!EMAIL_RE.test(user)) errors.push('Enter the sender email you verified in Brevo.');
    let key = String(b.pass || '').trim();
    if (!key && current && current.source === 'admin' && current.service === 'brevo') key = current.pass;
    if (!key) errors.push('Paste your Brevo API key.');
    else if (/^xsmtpsib-/.test(key)) errors.push('That’s Brevo’s SMTP key. Create an API key instead (it starts with xkeysib-).');
    else if (!/^[\w-]{20,200}$/.test(key)) errors.push('That doesn’t look like a Brevo API key (it starts with xkeysib-).');
    return { errors, value: { service: 'brevo', host: 'api.brevo.com', port: 443, user, pass: key, to, confirmClients: b.confirmClients !== false } };
  }
  const host = String(b.host || '').trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host) || host.length > 253) errors.push('Enter the mail server (for example smtp.gmail.com).');
  const port = Number(b.port);
  if (!SMTP_PORTS.includes(port)) errors.push('The port should be 465 or 587.');
  const user = String(b.user || '').trim();
  if (!user || user.length > 254 || /[\r\n]/.test(user)) errors.push('Enter the email account that sends the emails.');
  let pass = String(b.pass || '').replace(/\s+/g, '');
  // A blank password keeps the saved one, as long as it's the same account.
  if (!pass && current && current.source === 'admin' && current.user === user && current.host === host) pass = current.pass;
  if (!pass) errors.push('Enter the password (for Gmail, an app password).');
  if (pass.length > 200) errors.push('That password is too long.');
  return { errors, value: { host, port, user, pass, to, confirmClients: b.confirmClients !== false } };
}
const publicEmailSettings = (e) => ({
  on: e.on, source: e.source, service: e.service || 'smtp', to: e.to || [], host: e.host || '', port: e.port || 465, user: e.user || '', hasPassword: Boolean(e.pass),
  confirmClients: e.confirmClients !== false,
  savedAt: e.savedAt || null,
  restoredFrom: emailRestoredFrom ? path.basename(emailRestoredFrom) : '',
  defaultTo: config.bookingEmailsTo || '',
  storage: { dir: DATA_DIR, safe: DATA_PLACE.safe, copies: readEmailCopies().length },
});
// Settings saved before client confirmations existed have no choice stored: they're on.
const confirmsClients = (e) => e.on && e.confirmClients !== false;

// Brevo's transactional email API (https://developers.brevo.com/reference/sendtransacemail).
const BREVO_URL = process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email';
async function sendBrevo(e, { subject, text, replyTo, to, senderName }) {
  const addr = (s) => { const m = String(s).match(/^\s*(.*?)\s*<([^<>]+)>\s*$/); return m ? { name: m[1] || undefined, email: m[2] } : { email: String(s).trim() }; };
  let res;
  try {
    res = await fetch(BREVO_URL, {
      method: 'POST',
      headers: { 'api-key': e.pass, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: senderName || 'Massage Fenix website', email: e.user },
        to: (to || e.to).map((email) => ({ email })),
        ...(replyTo ? { replyTo: addr(replyTo) } : {}),
        subject,
        textContent: text,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw Object.assign(new Error(`Couldn’t reach Brevo: ${err.message}`), { brevo: 'network' });
  }
  if (res.ok) return;
  const body = await res.json().catch(() => ({}));
  throw Object.assign(new Error(`Brevo said: ${body.message || res.statusText} (${res.status})`), { brevo: res.status, brevoCode: body.code || '' });
}

// Send with the saved settings. If the mail server can't even be reached on its port (hosts
// often block one of the two), try the other standard port and remember the one that works.
async function sendEmail(e, message) {
  if (e.service === 'brevo') return sendBrevo(e, message);
  try {
    return await sendMail({ ...e, ...message, timeoutMs: 12000 });
  } catch (err) {
    const other = { 465: 587, 587: 465 }[e.port];
    if (err.stage !== 'connect' || !other) throw err;
    try {
      await sendMail({ ...e, ...message, port: other, timeoutMs: 12000 });
    } catch (err2) {
      if (err2.stage === 'connect') { err2.triedPorts = [e.port, other]; throw err2; }
      throw err2;
    }
    if (e.source === 'admin') {
      const { source, on, from, savedAt, ...saved } = e;
      saveEmailSettings({ ...saved, port: other });
    }
  }
}
// Turn mail errors into something the studio can act on.
function explainEmailError(err, e) {
  const msg = String(err && err.message || err) + (err && err.errors ? ` ${[...new Set(err.errors.map((x) => x.code || x.message))].join(', ')}` : '');
  if (err && err.brevo) {
    if (err.brevo === 'network') return `${msg}. Please try again in a minute.`;
    if (/unrecogni[sz]ed IP/i.test(msg)) return `Brevo blocked the website because it doesn’t recognise its IP address. In Brevo, open your name (top right) → Security → Authorised IPs and turn off “blocking of unknown IP addresses”, then save here again. (${msg})`;
    if (err.brevo === 401) return `Brevo didn’t accept the API key. In Brevo, go to your name (top right) → SMTP & API → API Keys, create a new key, and paste it here. (${msg})`;
    if (/sender/i.test(msg)) return `Brevo won’t send from ${e.user} yet. In Brevo, go to your name (top right) → Senders, Domains & Dedicated IPs → Senders, add ${e.user} and click the link in the email Brevo sends you. (${msg})`;
    if (/not.*activ|suspend|permission_denied/i.test(msg)) return `Brevo hasn’t activated sending for this account yet. Check your email from Brevo, or contact Brevo support to activate it. (${msg})`;
    return msg;
  }
  const gmail = /gmail\.com$/.test(e.host);
  const microsoft = /(outlook|office365|hotmail|live)\.com$/.test(e.host);
  if (err && err.stage === 'connect') {
    if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return `The mail server “${e.host}” wasn’t found. Check the server name.`;
    if (/CERT|certificate|altname|self.signed/i.test(msg)) return `The mail server’s security certificate doesn’t match “${e.host}”. Use the exact server name your email provider gives you.`;
    const ports = err.triedPorts ? `ports ${err.triedPorts.join(' and ')}` : `port ${e.port}`;
    return `Couldn’t connect to ${e.host} (tried ${ports}). Your website’s hosting is probably blocking outgoing email: some plans do, for example Render’s free plan and Railway’s free and trial plans. A paid plan or a different host fixes it. (${msg})`;
  }
  if (/^Logging in/.test(msg)) {
    if (microsoft) {
      return `Microsoft didn’t accept the login. Microsoft is switching off password sign-in for sending from websites, so even the right password can be refused. Easiest fix: send from a free Gmail account instead (choose Gmail in the Emails tab); booking emails can still go to your Microsoft address. (${msg})`;
    }
    return gmail
      ? `Gmail didn’t accept the login. Check the Gmail address, and use a 16-letter app password, not the normal password (it needs 2-Step Verification turned on). (${msg})`
      : `The mail server didn’t accept the login. Check the email address and password. (${msg})`;
  }
  if (/^Sender address/.test(msg)) return `The mail server won’t send from that address. Use the same address you log in with. (${msg})`;
  return msg;
}

function bookingEmail(b, siteUrl) {
  const day = fmtDateLong(b.date);
  const price = b.firstVisitOffer ? `$${b.total} (first-visit price, regular $${b.price})` : b.firstVisit ? `$${b.total} (first visit)` : `$${b.total}`;
  return {
    subject: `New booking: ${b.service}, ${day.replace(/, \d{4}$/, '')} at ${fmtTime12(b.time)} (${b.name})`,
    text: [
      'You have a new booking from the website.', '',
      `Client:    ${b.name}`,
      `Phone:     ${b.phone}`,
      `Email:     ${b.email}`, '',
      `Massage:   ${b.service}, ${b.duration} min`,
      `When:      ${day} at ${fmtTime12(b.time)}`,
      `Price:     ${price}`,
      `Notes:     ${b.notes || '(none)'}`,
      `Booking #: ${b.ref}`, '',
      'Reply to this email to write to the client.',
      siteUrl ? `See all bookings: ${siteUrl}/admin` : 'See all bookings: Staff login, at the bottom of your website.',
    ].join('\n'),
  };
}
// The confirmation the client gets. Replies go to the studio.
function clientEmail(b) {
  const day = fmtDateLong(b.date);
  const st = config.studio;
  const price = b.firstVisitOffer ? `$${b.total} (first-visit price)` : `$${b.total}`;
  return {
    subject: `Your ${st.name} appointment is booked: ${day.replace(/, \d{4}$/, '')} at ${fmtTime12(b.time)}`,
    text: [
      `Hi ${b.name.split(/\s+/)[0]},`, '',
      `Thank you for booking with ${st.name}. Your appointment is confirmed:`, '',
      `Massage:   ${b.service}, ${b.duration} min`,
      `When:      ${day} at ${fmtTime12(b.time)}`,
      `Where:     ${st.address}`,
      `Price:     ${price}, paid at the studio`,
      `Booking #: ${b.ref}`, '',
      `Need to change or cancel? Call or text ${st.phone}, or reply to this email.`, '',
      'See you soon,',
      st.name,
    ].join('\n'),
  };
}
// How the last email to the studio went, so the admin can warn if booking emails stop arriving
// (a revoked Brevo key, a changed email password) instead of failing silently.
function recordSend(error) {
  q.setSetting.run('emailStatus', JSON.stringify(error ? { ok: false, at: new Date().toISOString(), error } : { ok: true, at: new Date().toISOString() }));
}
function lastSend() {
  const row = q.getSetting.get('emailStatus');
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
async function emailNotify(booking) {
  const e = emailSettings();
  if (!e.on) return;
  try {
    await sendEmail(e, { replyTo: `${booking.name} <${booking.email}>`, ...bookingEmail(booking, e.siteUrl) });
    recordSend(null);
  } catch (err) {
    const why = explainEmailError(err, e);
    console.error('Booking email failed:', why);
    recordSend(why);
  }
  if (!confirmsClients(e) || !EMAIL_RE.test(booking.email || '')) return;
  const fromAddr = (String(e.from).match(/<([^<>]+)>/) || [])[1] || e.from;
  try {
    await sendEmail(e, {
      to: [booking.email], from: `${config.studio.name} <${fromAddr}>`, senderName: config.studio.name,
      replyTo: e.to[0], ...clientEmail(booking),
    });
  } catch (err) {
    console.error('Client confirmation email failed:', explainEmailError(err, e));
  }
}

async function notify(booking) {
  emailNotify(booking);
  if (!NOTIFY_WEBHOOK_URL) return;
  const when = `${booking.date} at ${booking.time}`;
  try {
    await fetch(NOTIFY_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `New booking ${booking.ref}: ${booking.service} (${booking.duration} min, $${booking.total}${booking.firstVisit ? ', first visit' : ''}) on ${when} for ${booking.name}, ${booking.phone}, ${booking.email}`,
        booking,
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.error('Notification webhook failed:', err.message);
  }
}

// ---------- Routes ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  // Public API
  if (p === '/api/config' && req.method === 'GET') {
    return send(res, 200, {
      timezone: config.timezone,
      hours: getAvailability().hours,
      maxDaysAhead: getAvailability().maxDaysAhead,
      today: nowLocal().date,
      currency: config.currency,
      firstVisitOffer: config.firstVisitOffer,
      services: config.services,
    });
  }

  if (p === '/api/availability' && req.method === 'GET') {
    const service = findService(url.searchParams.get('service') || '');
    const duration = Number(url.searchParams.get('duration'));
    const date = url.searchParams.get('date') || '';
    if (!service || !service.durations.includes(duration) || !isValidDate(date)) {
      return send(res, 400, { error: 'Invalid service, duration or date.' });
    }
    return send(res, 200, { date, slots: availableSlots(date, duration) }, { 'Cache-Control': 'no-store' });
  }

  if (p === '/api/bookings' && req.method === 'POST') {
    if (rateLimited(clientIp(req))) return send(res, 429, { error: 'Too many booking attempts. Please call us instead.' });
    const body = await readJson(req);
    if (body.website) return send(res, 201, { ref: newRef() }); // honeypot: pretend success for bots
    const { errors, value: v } = validateBooking(body);
    if (Object.keys(errors).length) return send(res, 400, { error: 'Please check the highlighted fields.', fields: errors });

    const start = toMin(v.time);
    const ref = newRef();
    const q$ = quote(v.service, v.duration, v.firstVisit);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!availableSlots(v.date, v.duration).includes(v.time)) {
        db.exec('ROLLBACK');
        return send(res, 409, { error: 'Sorry, that time was just taken. Please pick another.' });
      }
      q.insertBooking.run(ref, v.service.id, v.service.name, v.duration, v.date, start, start + v.duration,
        v.name, v.phone, v.email, v.notes, q$.price, q$.total, v.firstVisit ? 1 : 0);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    const booking = {
      ref, service: v.service.name, duration: v.duration, date: v.date, time: v.time,
      name: v.name, phone: v.phone, email: v.email, notes: v.notes,
      price: q$.price, total: q$.total, firstVisit: v.firstVisit, firstVisitOffer: q$.firstVisitOffer,
    };
    notify(booking);
    return send(res, 201, { ...booking, confirmationEmail: confirmsClients(emailSettings()) });
  }

  // Admin
  if (p === '/admin/login' && req.method === 'GET') {
    if (!ADMIN_PASSWORD) return send(res, 503, 'Admin is disabled. Set the ADMIN_PASSWORD environment variable.');
    if (isAdmin(req)) return redirect(res, '/admin');
    const m = url.searchParams;
    return serveLogin(res, m.has('error') ? 'That password didn&rsquo;t match. Please try again.'
      : m.has('nocookie') ? NO_COOKIE_MESSAGE
      : m.has('out') ? 'You&rsquo;re signed out.' : '');
  }

  if (p === '/admin/login' && req.method === 'POST') {
    // The login page posts with fetch and asks for JSON so it can show what went wrong;
    // without JavaScript it's a plain form post and we redirect.
    const wantsJson = /application\/json/.test(req.headers.accept || '');
    if (!ADMIN_PASSWORD) return wantsJson ? send(res, 503, { error: 'The staff login is turned off: ADMIN_PASSWORD isn’t set on the server.' }) : send(res, 503, 'Admin is disabled.');
    // No lockout: a wrong password just says so, and the right one always works.
    const form = await readForm(req);
    if (!passwordMatches(form.password || '')) {
      return wantsJson ? send(res, 401, { error: 'That password didn’t match. Please try again.' }) : redirect(res, '/admin/login?error=1');
    }
    const hours = form.remember ? REMEMBER_HOURS : SESSION_HOURS;
    const cookie = { 'Set-Cookie': sessionCookie(req, newSession(hours), hours * 3600), 'Cache-Control': 'no-store' };
    return wantsJson ? send(res, 200, { ok: true }, cookie) : redirect(res, '/admin?signedin=1', cookie);
  }

  // Lets the login page check that the browser kept the login cookie.
  if (p === '/api/admin/session' && req.method === 'GET') {
    return send(res, 200, { signedIn: isAdmin(req) }, { 'Cache-Control': 'no-store' });
  }

  if (p === '/admin/logout' && req.method === 'POST') {
    return redirect(res, '/admin/login?out=1', { 'Set-Cookie': sessionCookie(req, '', 0) });
  }

  if (p === '/admin' || p === '/admin/') {
    // Just signed in but the cookie didn't come back: say so instead of showing a blank login.
    if (ADMIN_PASSWORD && !isAdmin(req) && url.searchParams.has('signedin')) return redirect(res, '/admin/login?nocookie=1');
    if (!requireAdmin(req, res, { page: true })) return;
    return serveFile(res, path.join(__dirname, 'admin', 'index.html'), req);
  }

  if (p.startsWith('/api/admin/')) {
    if (!requireAdmin(req, res)) return;

    if (p === '/api/admin/email' && req.method === 'GET') {
      return send(res, 200, { ...publicEmailSettings(emailSettings()), lastSend: lastSend() }, { 'Cache-Control': 'no-store' });
    }
    if (p === '/api/admin/email' && req.method === 'PUT') {
      const { errors, value } = validateEmailSettings(await readJson(req), emailSettings());
      if (errors.length) return send(res, 400, { error: errors.join(' '), errors });
      // The admin is signed in, so the address they're using is the site's own address.
      value.siteUrl = ENV_EMAIL.siteUrl || `${isHttps(req) ? 'https' : 'http'}://${String(req.headers.host || '').replace(/[^\w.:-]/g, '')}`;
      saveEmailSettings(value);
      return send(res, 200, publicEmailSettings(emailSettings()));
    }
    // Booking emails can be changed (Save new settings) but never turned off from the admin.
    if (p === '/api/admin/email' && req.method === 'DELETE') {
      return send(res, 405, { error: 'Booking emails can’t be turned off. To send them somewhere else, change the settings and click Save.' });
    }
    if (p === '/api/admin/email/test' && req.method === 'POST') {
      const e = emailSettings();
      if (!e.on) return send(res, 400, { error: 'Booking emails aren’t set up yet. Fill in the Emails tab and click Save.' });
      if (Date.now() - lastTestEmail < 5000) return send(res, 429, { error: 'Please wait a few seconds before sending another test.' });
      lastTestEmail = Date.now();
      try {
        await sendEmail(e, { subject: 'Test: booking emails are working', text: 'This is a test from your Massage Fenix website.\n\nNew bookings will be emailed to this address.' });
        recordSend(null);
        return send(res, 200, { ok: true, to: e.to, port: emailSettings().port });
      } catch (err) {
        console.error('Test email failed:', err.message);
        recordSend(explainEmailError(err, e));
        // 422, not 5xx: some hosts replace 5xx responses with their own page, hiding the reason.
        return send(res, 422, { error: explainEmailError(err, e) });
      }
    }
    let m;

    if (p === '/api/admin/bookings' && req.method === 'GET') {
      const from = url.searchParams.get('from') || nowLocal().date;
      const to = url.searchParams.get('to') || addDays(from, 30);
      if (!isValidDate(from) || !isValidDate(to)) return send(res, 400, { error: 'Invalid date range.' });
      const rows = q.listBookings.all(from, to).map((r) => ({ ...r, time: fmtMin(r.start_min), end: fmtMin(r.end_min) }));
      return send(res, 200, { from, to, bookings: rows }, { 'Cache-Control': 'no-store' });
    }

    if ((m = p.match(/^\/api\/admin\/bookings\/(\d+)\/cancel$/)) && req.method === 'POST') {
      const r = q.cancelBooking.run(Number(m[1]));
      return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Booking not found or already cancelled.' });
    }

    if (p === '/api/admin/availability' && req.method === 'GET') {
      const saved = !!q.getSetting.get('availability');
      return send(res, 200, { ...getAvailability(), saved, defaults: defaultAvailability(), slotSteps: SLOT_STEPS }, { 'Cache-Control': 'no-store' });
    }

    if (p === '/api/admin/availability' && req.method === 'PUT') {
      const { errors, value } = validateAvailability(await readJson(req));
      if (errors.length) return send(res, 400, { error: errors.join(' '), errors });
      q.setSetting.run('availability', JSON.stringify(value));
      return send(res, 200, { ...value, saved: true });
    }

    if (p === '/api/admin/availability' && req.method === 'DELETE') {
      q.deleteSetting.run('availability');
      return send(res, 200, { ...defaultAvailability(), saved: false });
    }

    if (p === '/api/admin/blocks' && req.method === 'GET') {
      const rows = q.listBlocks.all(nowLocal().date).map((r) => ({ ...r, start: fmtMin(r.start_min), end: fmtMin(r.end_min) }));
      return send(res, 200, { blocks: rows }, { 'Cache-Control': 'no-store' });
    }

    if (p === '/api/admin/blocks' && req.method === 'POST') {
      const b = await readJson(req);
      const allDay = b.allDay === true;
      if (!isValidDate(b.date)) return send(res, 400, { error: 'Choose a date.' });
      if (!allDay && (!TIME_RE.test(b.start || '') || !TIME_RE.test(b.end || '') || toMin(b.end) <= toMin(b.start))) {
        return send(res, 400, { error: 'Choose a start time before the end time.' });
      }
      const start = allDay ? 0 : toMin(b.start);
      const end = allDay ? 24 * 60 : toMin(b.end);
      const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) : '';
      const r = q.insertBlock.run(b.date, start, end, reason);
      return send(res, 201, { id: Number(r.lastInsertRowid) });
    }

    if ((m = p.match(/^\/api\/admin\/blocks\/(\d+)$/)) && req.method === 'DELETE') {
      const r = q.deleteBlock.run(Number(m[1]));
      return r.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Block not found.' });
    }

    return send(res, 404, { error: 'Not found' });
  }

  if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

  // Static site
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found');
  return serveFile(res, file, req);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (err.status) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: 'Something went wrong. Please call us to book.' });
  });
});

// Daily backups in DATA_DIR/backups, in case anything ever goes wrong: every day's copy is kept
// for 90 days, and the copy from the 1st of each month is kept forever.
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
function backupDatabase() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const file = path.join(BACKUP_DIR, `bookings-${new Date().toISOString().slice(0, 10)}.db`);
    if (!fs.existsSync(file)) copyDatabase(db, file);
    const all = fs.readdirSync(BACKUP_DIR).filter((f) => /^bookings-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    for (const f of all) {
      const day = f.slice(9, 19); // bookings-YYYY-MM-DD.db
      if (day < cutoff && !day.endsWith('-01')) fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
    }
  } catch (err) {
    console.error('Backup failed:', err.message);
  }
}

// Runs however the site is started (npm start, or a host's own Node runner).
restoreEmailSettings();
backupDatabase();
// Logged at load, not only from `npm start`: hosts like cPanel load this file their own way.
console.log(`Bookings and settings are stored in ${DATA_DIR} (${DATA_PLACE.where})`);
if (!DATA_PLACE.safe) console.error('WARNING: the data folder is inside the site folder. Set DATA_DIR to a folder outside it so updates can’t delete bookings or settings.');
setInterval(backupDatabase, 6 * 3600 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Massage Fenix running on http://localhost:${PORT}`);
    if (movedFrom) console.log(`Copied the existing bookings and settings over from ${movedFrom} (the old copy is left in place)`);
    // Where the staff password comes from (never the password itself): the host's settings win over .env.
    console.log(!ADMIN_PASSWORD ? 'Staff login is off: ADMIN_PASSWORD is not set'
      : PASSWORD_FROM_HOST ? "Staff password comes from the host's ADMIN_PASSWORD setting (settings files are ignored for it)"
      : `Staff password comes from ${passwordFile}`);
    const e = emailSettings();
    console.log(e.on ? `Booking emails go to ${e.to.join(', ')}` : 'Booking emails are off (set them up in the admin’s Emails tab)');
    if (!ADMIN_PASSWORD) console.log('Admin dashboard disabled: set ADMIN_PASSWORD to enable /admin');
  });
}

module.exports = { server, availableSlots };
