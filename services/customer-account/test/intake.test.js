import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createIntakeHandler } from '../api/intake.js';
import { problem } from '../lib/platform.js';

const origin = 'https://rocket.example';
const time = Date.parse('2026-12-02T08:00:00Z');
const day = 86400000;
process.env.ROCKET_ORIGIN = origin;
process.env.BLOB_READ_WRITE_TOKEN = 'fixture-only-not-a-secret';
process.env.VERCEL = '1';

function form() {
  return { service: 'pentest', organization: '예시 고객', email: 'Tester@example.com', website: '',
    notes: '일정 협의', policyAccepted: true, trap: '', idempotencyKey: '20261202:' + randomUUID() };
}

function setup() {
  const rows = new Map();
  let now = time;
  let session = null;
  const db = {
    async getJSON(path) { return rows.get(path)?.value ?? null; },
    async putJSON(path, value) {
      if (rows.has(path)) throw problem(409, 'record_exists');
      rows.set(path, { value, uploadedAt: new Date(now) });
    },
    async listJSON(prefix) {
      return { items: [...rows].filter(([path]) => path.startsWith(prefix))
        .map(([pathname, row]) => ({ pathname, uploadedAt: row.uploadedAt })), hasMore: false };
    },
    async getSession() { return session; }
  };
  const handle = createIntakeHandler(db, () => now);
  async function send({ method = 'POST', body, query = {}, headers = {} }) {
    const req = { method, body, query, headers: { 'content-type': 'application/json', origin,
      'x-vercel-forwarded-for': '203.0.113.28', ...headers } };
    const res = { headers: {}, setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
    await handle(req, res);
    return res;
  }
  return { db, rows, send, login: user => { session = user; }, advance: ms => { now += ms; } };
}

test('issues one opaque receipt after an immutable write even for simultaneous retries', async () => {
  const { rows, send } = setup();
  const body = form();
  const [a, b] = await Promise.all([send({ body }), send({ body })]);
  assert.deepEqual([a.code, b.code].sort(), [200, 201]);
  assert.deepEqual(a.body, b.body);
  assert.deepEqual(Object.keys(a.body).sort(), ['receipt', 'receivedAt']);
  assert.match(a.body.receipt, /^RS-\d{8}-[A-F0-9]{16}$/);
  assert.equal(a.headers['Cache-Control'], 'private, no-store');
  assert.equal([...rows.keys()].filter(p => p.startsWith('intake/records/')).length, 1);
  assert.equal([...rows.keys()].filter(p => p.startsWith('intake/limits/')).length, 1);
  assert.equal(JSON.stringify([...rows]).includes('203.0.113.28'), false);
  assert.equal(JSON.stringify([...rows]).includes(body.idempotencyKey), false);
  assert.equal((await send({ body: { ...body, notes: '변경된 내용' } })).code, 409);
});

test('validates the contract and requires same-origin JSON before using private storage', async () => {
  const { rows, send } = setup();
  const base = form();
  for (const change of [{ idempotencyKey: '20261131:' + randomUUID() }, { idempotencyKey: '20260101:' + randomUUID() },
    { organization: ' ' }, { service: 'unknown' }, { policyAccepted: false }, { trap: 'bot' }, { password: 'sample' },
    { email: 'a@b..example' }, { email: 'a@' }, { website: 'a\rb' }, { notes: 'a'.repeat(1501) }]) {
    assert.equal((await send({ body: { ...base, ...change } })).code, 400);
  }
  assert.equal((await send({ headers: { origin: 'https://elsewhere.example' }, body: base })).code, 403);
  assert.equal((await send({ headers: { 'content-type': 'text/plain' }, body: base })).code, 415);
  assert.equal((await send({ body: '{"' })).code, 400);
  assert.equal((await send({ body: { ...base, notes: 'a'.repeat(18000) } })).code, 413);
  assert.equal(rows.size, 0);
});

test('handles a failed store without success, keeps the rate slot reusable, and commits on retry', async () => {
  const { db, rows, send } = setup();
  const put = db.putJSON;
  db.putJSON = async (path, value) => {
    if (path.startsWith('intake/records/')) throw new Error('private failure');
    await put(path, value);
  };
  const body = { ...form(), service: 'staffing' };
  const first = await send({ body });
  assert.deepEqual([first.code, first.body], [503, { error: 'service_unavailable' }]);
  assert.equal(rows.size, 1);
  db.putJSON = put;
  assert.equal((await send({ body })).code, 201);
  assert.equal(rows.size, 2);
});

test('bounds distinct submissions per edge IP and window, including concurrent writers', async () => {
  const { send, advance } = setup();
  const forms = Array.from({ length: 5 }, form);
  const responses = await Promise.all(forms.map((body, i) => send({ body, headers: { 'x-forwarded-for': '192.0.2.' + i } })));
  assert.deepEqual(responses.map(res => res.code).sort(), [201, 201, 201, 201, 429]);
  const rejected = responses.findIndex(res => res.code === 429);
  assert.equal(responses[rejected].headers['Retry-After'], '600');
  const success = responses.findIndex(res => res.code === 201);
  assert.equal((await send({ body: forms[success] })).code, 200);
  advance(600000);
  assert.equal((await send({ body: forms[rejected] })).code, 201);
});

test('inbox requires a verified owner, reads only retained well-formed paths, and omits internal values', async () => {
  const { db, rows, send, login, advance } = setup();
  const get = action => send({ method: 'GET', query: { action } });
  assert.equal((await get('list')).code, 401);
  login({ isIntakeOwner: false });
  assert.equal((await get('status')).body.isOwner, false);
  assert.equal((await get('list')).code, 403);
  login({ isIntakeOwner: true });
  const body = form();
  const saved = await send({ body });
  assert.equal(saved.code, 201);
  assert.equal((await get('status')).body.isOwner, true);
  const page = await get('list');
  assert.equal(page.body.items.length, 1);
  assert.equal(page.body.items[0].email, body.email);
  assert.deepEqual(Object.keys(page.body.items[0]).sort(), ['email','notes','organization','receipt','receivedAt','service','website']);
  assert.equal((await send({ method: 'GET', query: { action: 'list', cursor: ['invalid'] } })).code, 400);
  advance(30 * day);
  rows.set('intake/records/invalid', { value: {email:'secret'}, uploadedAt: new Date(time + 30 * day) });
  const getValue = db.getJSON;
  db.getJSON = async () => { throw new Error('must not open expired or malformed entries'); };
  assert.deepEqual((await get('list')).body.items, []);
  db.getJSON = getValue;
  assert.equal((await send({ body })).code, 410);
});
