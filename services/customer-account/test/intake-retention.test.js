import test from 'node:test';
import assert from 'node:assert/strict';
import { createCleanupHandler } from '../api/intake-cleanup.js';
import { cleanIntake } from '../lib/intake-retention.js';

const DAY = 86_400_000;
const now = Date.parse('2026-12-02T03:00:00Z');
const sha = 'a'.repeat(64);
const folder = (prefix, day) => prefix + (prefix === 'intake/records/' ? 99999999 - Number(day) : day) + '/';

function fakeStorage(folders, rows, pageSize = 2) {
  const deleted = [];
  const listed = [];
  return {
    deleted, listed,
    async list({ prefix, mode, cursor, limit }) {
      listed.push(prefix);
      const folded = mode === 'folded';
      const values = folded ? folders[prefix] || [] : (rows[prefix] || []).filter(row => !deleted.includes(row.pathname));
      const offset = Number(cursor || 0);
      const end = offset + Math.min(pageSize, limit);
      return { [folded ? 'folders' : 'blobs']: values.slice(offset, end), hasMore: end < values.length,
        cursor: end < values.length ? String(end) : undefined };
    },
    async del(paths) { deleted.push(...paths); }
  };
}

test('metadata expiry uses the exact upload instant, validates namespaces and never reads bodies', async () => {
  const r = folder('intake/records/', '20261103');
  const future = folder('intake/records/', '20261202');
  const l = folder('intake/limits/', '20261130');
  const leaf = sha + '.json';
  const limitLeaf = '2999999_' + sha + '_3.json';
  const row = (pathname, age) => ({ pathname, uploadedAt: new Date(now - age) });
  const storage = fakeStorage({
    'intake/records/': [future, 'users/', r, 'intake/records/79739768/'],
    'intake/limits/': [l]
  }, {
    [r]: [
      row(r + leaf, 30 * DAY), row(r + 'b'.repeat(64) + '.json', 30 * DAY - 1),
      row('users/' + leaf, 35 * DAY), row(r + 'nested/' + leaf, 35 * DAY),
      row(r + 'receipt.json', 35 * DAY), { pathname: r + 'c'.repeat(64) + '.json', uploadedAt: new Date(NaN) }
    ],
    [l]: [row(l + limitLeaf, 2 * DAY), row(l + '2999999_' + sha + '_4.json', 9 * DAY),
      row(l + '2999999_' + sha + '_1.json', 2 * DAY - 1)]
  });
  assert.deepEqual(await cleanIntake(storage, now), { records: { deleted: 1, truncated: false }, limits: { deleted: 1, truncated: false } });
  assert.deepEqual(storage.deleted.sort(), [r + leaf, l + limitLeaf].sort());
  assert.ok(!storage.listed.includes(future));
  assert.ok(!storage.listed.includes('users/'));
  assert.ok(!storage.listed.includes('intake/records/79739768/'));
});

test('bounded runs restart enumeration and eventually empty a partition even when deletion shifts every page', async () => {
  const prefix = folder('intake/records/', '20261001');
  const rows = Array.from({ length: 40 }, (_, i) => ({
    pathname: prefix + i.toString(16).padStart(64, '0') + '.json', uploadedAt: new Date(now - 40 * DAY)
  }));
  const storage = fakeStorage({ 'intake/records/': [prefix] }, { [prefix]: rows });
  const one = await cleanIntake(storage, now);
  assert.deepEqual(one.records, { deleted: 16, truncated: true });
  await cleanIntake(storage, now);
  const three = await cleanIntake(storage, now);
  assert.deepEqual(three.records, { deleted: 8, truncated: false });
  assert.equal(new Set(storage.deleted).size, 40);
  assert.equal((await cleanIntake(storage, now)).records.deleted, 0);
});

test('only the exact server bearer on GET can run cleanup and errors disclose no details', async () => {
  let calls = 0;
  const secret = 'test-cron-secret';
  const handler = createCleanupHandler(async () => { calls++; return { deleted: 0 }; }, () => secret);
  const response = () => ({
    headers: {}, setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }
  });
  const req = (method, authorization) => ({ method, headers: { authorization } });
  for (const authorization of [undefined, ['Bearer ' + secret], secret, 'Bearer wrong', 'bearer ' + secret, 'Bearer ' + secret + ' ']) {
    assert.equal((await handler(req('GET', authorization), response())).code, 401);
  }
  assert.equal((await handler(req('POST', 'Bearer ' + secret), response())).code, 405);
  const missing = createCleanupHandler(async () => { calls++; }, () => '');
  assert.equal((await missing(req('GET', 'Bearer '), response())).code, 401);
  assert.equal(calls, 0);
  const ok = await handler(req('GET', 'Bearer ' + secret), response());
  assert.equal(ok.code, 200);
  assert.equal(ok.headers['Cache-Control'], 'private, no-store');
  assert.equal(calls, 1);
  const fail = createCleanupHandler(async () => { throw new Error('private pathname'); }, () => secret);
  const unavailable = await fail(req('GET', 'Bearer ' + secret), response());
  assert.equal(unavailable.code, 503);
  assert.deepEqual(unavailable.body, { error: 'cleanup_unavailable' });
});
