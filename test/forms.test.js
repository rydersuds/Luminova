// Client forms (requisition forms and other paperwork) in the admin.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-forms-test-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = 'secret';
process.env.SMTP_HOST = '';
process.env.NOTIFY_WEBHOOK_URL = '';
const { server } = require('../server');

let base;
const auth = { Authorization: 'Basic ' + Buffer.from('admin:secret').toString('base64') };
before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(100, 1)]);
const upload = (body, info, headers = auth) => fetch(base + '/api/admin/forms', {
  method: 'POST', body,
  headers: { 'Content-Type': 'application/octet-stream', 'X-Form-Info': encodeURIComponent(JSON.stringify(info)), ...headers },
});
const list = async (qs = '') => (await (await fetch(base + '/api/admin/forms' + qs, { headers: auth })).json()).forms;

test('only signed-in staff can see or add client forms', async () => {
  assert.equal((await fetch(base + '/api/admin/forms')).status, 401);
  assert.equal((await upload(PDF, { client: 'X', fileName: 'x.pdf' }, {})).status, 401);
  assert.equal((await fetch(base + '/api/admin/forms/1/file')).status, 401);
  assert.equal((await fetch(base + '/api/admin/forms/1/remove', { method: 'POST' })).status, 401);
  assert.equal((await fetch(base + '/api/admin/clients')).status, 401);
  // Nothing about forms is reachable from the public website folder.
  assert.equal((await fetch(base + '/client-forms/')).status, 404);
});

test('staff can upload a PDF and a photo, and open them again', async () => {
  const res = await upload(PDF, { client: '  Maria   Lopez ', formDate: '2026-11-20', note: 'Dr. Chen requisition, 10 sessions', fileName: 'Requisition – Maria.pdf' });
  assert.equal(res.status, 201);
  const f = await res.json();
  assert.equal(f.client, 'Maria Lopez');
  assert.equal(f.formDate, '2026-11-20');
  assert.equal(f.type, 'application/pdf');
  assert.equal(f.size, PDF.length);
  assert.equal(f.removed, null);

  const file = await fetch(`${base}/api/admin/forms/${f.id}/file`, { headers: auth });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.match(file.headers.get('content-disposition'), /^inline; filename="Requisition _ Maria\.pdf"; filename\*=UTF-8''Requisition%20%E2%80%93%20Maria\.pdf$/);
  assert.equal(file.headers.get('cache-control'), 'private, no-store');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(PDF), 'the same file comes back');
  const dl = await fetch(`${base}/api/admin/forms/${f.id}/file?download=1`, { headers: auth });
  assert.match(dl.headers.get('content-disposition'), /^attachment;/);

  const photo = await (await upload(JPG, { client: 'Maria Lopez', fileName: 'IMG_2041.JPG' })).json();
  assert.equal(photo.type, 'image/jpeg');
  // iPhone photos are kept, and offered as a download (most browsers can't show them).
  const heic = await (await upload(HEIC, { client: 'Ben Ortiz', fileName: 'IMG_2042.HEIC' })).json();
  assert.equal(heic.type, 'image/heic');
  assert.match((await fetch(`${base}/api/admin/forms/${heic.id}/file`, { headers: auth })).headers.get('content-disposition'), /^attachment;/);

  // Stored in the data folder (outside the website), under a random name.
  const stored = fs.readdirSync(path.join(dataDir, 'client-forms'));
  assert.equal(stored.length, 3);
  assert.ok(stored.every((n) => /^\d{4}-\d{2}-\d{2}-[0-9a-f]{18}\.(pdf|jpg|heic)$/.test(n)), stored.join(', '));

  // Newest first; the client name is suggested when uploading.
  assert.deepEqual((await list()).map((x) => x.fileName), ['IMG_2042.HEIC', 'IMG_2041.JPG', 'Requisition – Maria.pdf']);
  const { names } = await (await fetch(base + '/api/admin/clients', { headers: auth })).json();
  assert.ok(names.includes('Maria Lopez') && names.includes('Ben Ortiz'));
});

test('only PDFs and photos are accepted, up to 20 MB, with a client name', async () => {
  const notes = await upload(Buffer.from('<html><script>alert(1)</script></html>'), { client: 'Maria Lopez', fileName: 'form.pdf' });
  assert.equal(notes.status, 415, 'judged by the contents, not the file name');
  assert.match((await notes.json()).error, /isn’t a PDF or a photo/);
  const noName = await upload(PDF, { client: '   ', fileName: 'a.pdf' });
  assert.equal(noName.status, 400);
  assert.match((await noName.json()).error, /client’s name/);
  const asJson = await fetch(base + '/api/admin/forms', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(asJson.status, 415);
  const big = await upload(Buffer.concat([PDF, Buffer.alloc(20 * 1024 * 1024)]), { client: 'Maria Lopez', fileName: 'scan.pdf' });
  assert.equal(big.status, 413);
  assert.match((await big.json()).error, /over 20 MB/);
  assert.equal(fs.readdirSync(path.join(dataDir, 'client-forms')).length, 3, 'nothing extra was stored');
});

test('search finds forms by client, note or file name', async () => {
  assert.equal((await list('?q=maria')).length, 2);
  assert.equal((await list('?q=chen')).length, 1);
  assert.equal((await list('?q=IMG_2042')).length, 1);
  assert.equal((await list('?q=nobody')).length, 0);
  assert.equal((await list('?q=%25')).length, 0, '% is searched for literally');
});

test('removing a form hides it but never deletes it, and it can be restored', async () => {
  const [newest] = await list('?q=ben');
  const r = await fetch(`${base}/api/admin/forms/${newest.id}/remove`, { method: 'POST', headers: auth });
  assert.equal(r.status, 200);
  assert.ok((await r.json()).removed);
  assert.equal((await list('?q=ben')).length, 0);
  assert.deepEqual((await list('?removed=1')).map((x) => x.client), ['Ben Ortiz']);
  // The file is still there and can still be opened.
  assert.equal(fs.readdirSync(path.join(dataDir, 'client-forms')).length, 3);
  assert.equal((await fetch(`${base}/api/admin/forms/${newest.id}/file`, { headers: auth })).status, 200);

  assert.equal((await fetch(`${base}/api/admin/forms/${newest.id}/restore`, { method: 'POST', headers: auth })).status, 200);
  assert.equal((await list('?q=ben')).length, 1);
  assert.equal((await list('?removed=1')).length, 0);
  assert.equal((await fetch(`${base}/api/admin/forms/9999/file`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${base}/api/admin/forms/9999/remove`, { method: 'POST', headers: auth })).status, 404);
});
