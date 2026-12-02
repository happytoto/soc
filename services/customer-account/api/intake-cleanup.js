import { createHash, timingSafeEqual } from 'node:crypto';
import { del, list } from '@vercel/blob';
import { cleanIntake } from '../lib/intake-retention.js';

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function createCleanupHandler(run = () => cleanIntake({ list, del }), secret = () => process.env.CRON_SECRET) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'method_not_allowed' });
    }
    const configured = secret();
    const authorization = req.headers.authorization;
    if (!configured || typeof authorization !== 'string' ||
        !timingSafeEqual(digest(authorization), digest('Bearer ' + configured))) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    try {
      return res.status(200).json(await run());
    } catch {
      return res.status(503).json({ error: 'cleanup_unavailable' });
    }
  };
}

export default createCleanupHandler();
