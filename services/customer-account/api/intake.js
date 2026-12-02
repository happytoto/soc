import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { digest, fail, getJSON, getSession, json, listJSON, problem, putJSON, readBody, requirePost } from '../lib/platform.js';

const DAY = 86400000;
const WINDOW = 600000;
const retention = 30 * DAY;
const recordPrefix = 'intake/records/';
const recordPath = /^intake\/records\/\d{8}\/[a-f0-9]{64}\.json$/;
const keyFormat = /^(\d{4})(\d{2})(\d{2}):[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fieldNames = ['service', 'organization', 'email', 'website', 'notes'];
const inputNames = new Set([...fieldNames, 'idempotencyKey', 'policyAccepted', 'trap']);
const dayString = time => new Date(time).toISOString().slice(0, 10).replaceAll('-', '');

function fields(data) {
  if (Object.keys(data).some(key => !inputNames.has(key)) || data.policyAccepted !== true ||
      data.trap !== '' || !['pentest', 'staffing'].includes(data.service)) throw problem(400, 'invalid_application');

  function field(name, max, multiline = false) {
    const value = data[name];
    const controls = multiline ? /[\x00-\x08\x0b-\x1f\x7f]/ : /[\x00-\x1f\x7f]/;
    if (typeof value !== 'string' || value.length > max) throw problem(400, 'invalid_application');
    const normalized = value.replace(/\r\n?/g, '\n').trim();
    if (controls.test(normalized)) throw problem(400, 'invalid_application');
    return normalized;
  }
  const organization = field('organization', 80);
  const email = field('email', 254);
  if (!organization || !/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(email)) {
    throw problem(400, 'invalid_application');
  }
  return { service: data.service, organization, email, website: field('website', 240), notes: field('notes', 1500, true) };
}

function requestKey(value, now) {
  const match = typeof value === 'string' && keyFormat.exec(value);
  if (!match) throw problem(400, 'invalid_request_key');
  const date = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const day = match.slice(1, 4).join('');
  if (dayString(date) !== day) throw problem(400, 'invalid_request_key');
  const ageDays = Math.floor(now / DAY) - Math.floor(date / DAY);
  if (ageDays < -1 || ageDays > 31) throw problem(400, 'invalid_request_key');
  return { ageDays, path: recordPrefix + String(99999999 - Number(day)).padStart(8, '0') + '/' + digest(value) + '.json' };
}

function address(req) {
  // Vercel controls this header. Do not accept the ordinary client-supplied X-Forwarded-For.
  const header = process.env.VERCEL ? req.headers['x-vercel-forwarded-for'] : req.socket?.remoteAddress;
  const ip = typeof header === 'string' ? header.split(',')[0].trim() : '';
  if (!isIP(ip)) throw problem(503, 'intake_unavailable');
  return ip;
}

async function claimSlot(db, req, key, now, secret) {
  const bucket = Math.floor(now / WINDOW);
  const pseudonym = createHmac('sha256', secret).update('rocket-intake-limit:v1\0' + bucket + '\0' + address(req)).digest('hex');
  const prefix = 'intake/limits/' + dayString(now) + '/' + bucket + '_' + pseudonym + '_';
  const attempt = digest(key);
  for (let slot = 0; slot < 4; slot += 1) {
    const path = prefix + slot + '.json';
    try { await db.putJSON(path, { attempt }); return; }
    catch (error) {
      if (error?.code !== 'record_exists') throw error;
      if ((await db.getJSON(path))?.attempt === attempt) return;
    }
  }
  throw problem(429, 'too_many_requests');
}

function retained(time, now) {
  const created = new Date(time).getTime();
  return Number.isFinite(created) && created <= now + WINDOW && created > now - retention;
}

function replay(record, input, now) {
  if (!record || !retained(record.receivedAt, now)) throw problem(410, 'application_expired');
  if (!fieldNames.every(key => input[key] === record[key])) throw problem(409, 'application_changed');
  if (typeof record.receipt !== 'string') throw problem(503, 'storage_unavailable');
  return { receipt: record.receipt, receivedAt: record.receivedAt };
}

async function submit(req, res, db, now) {
  requirePost(req);
  const data = readBody(req);
  const input = fields(data);
  const key = requestKey(data.idempotencyKey, now);
  const secret = process.env.BLOB_READ_WRITE_TOKEN;
  if (!secret) throw problem(503, 'intake_unavailable');
  const prior = await db.getJSON(key.path);
  if (prior) return json(res, 200, replay(prior, input, now));
  if (key.ageDays > 1) throw problem(410, 'application_expired');
  await claimSlot(db, req, data.idempotencyKey, now, secret);
  const receivedAt = new Date(now).toISOString();
  const receipt = 'RS-' + dayString(now) + '-' + randomBytes(8).toString('hex').toUpperCase();
  try { await db.putJSON(key.path, { ...input, policyVersion: '2026-12-02', receivedAt, receipt }); }
  catch (error) {
    if (error?.code !== 'record_exists') throw error;
    return json(res, 200, replay(await db.getJSON(key.path), input, now));
  }
  return json(res, 201, { receipt, receivedAt });
}

async function inbox(req, res, db, now) {
  const session = await db.getSession(req);
  if (!session) throw problem(401, 'sign_in_required');
  if (session.isIntakeOwner !== true) throw problem(403, 'owner_required');
  const cursor = req.query.cursor;
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor.length || cursor.length > 4096 || /[\x00-\x20\x7f]/.test(cursor))) {
    throw problem(400, 'invalid_cursor');
  }
  const page = await db.listJSON(recordPrefix, 20, cursor);
  const results = await Promise.all(page.items.filter(item => recordPath.test(item.pathname) && retained(item.uploadedAt, now))
    .map(async item => {
      const record = await db.getJSON(item.pathname);
      if (!record || !retained(record.receivedAt, now)) return null;
      const { service, organization, email, website, notes, receivedAt, receipt } = record;
      return { service, organization, email, website, notes, receivedAt, receipt };
    }));
  const items = results.filter(Boolean).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  return json(res, 200, { items, cursor: page.hasMore ? page.cursor : null, hasMore: page.hasMore });
}

export function createIntakeHandler(db = { getJSON, putJSON, listJSON, getSession }, clock = Date.now) {
  return async (req, res) => {
    try {
      const action = req.query?.action;
      if (req.method === 'POST' && !action) return await submit(req, res, db, clock());
      if (req.method !== 'GET') { res.setHeader('Allow', 'GET, POST'); throw problem(405, 'method_not_allowed'); }
      if (action === 'status') {
        const session = await db.getSession(req);
        const googleReady = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.ROCKET_INTAKE_OWNER_EMAIL);
        return json(res, 200, { isOwner: session?.isIntakeOwner === true, googleReady });
      }
      if (action === 'list') return await inbox(req, res, db, clock());
      throw problem(404, 'not_found');
    } catch (error) {
      if (error?.status === 429) res.setHeader('Retry-After', String(WINDOW / 1000));
      return fail(res, error);
    }
  };
}

export default createIntakeHandler();
