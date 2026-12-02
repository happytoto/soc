import { createHash } from 'node:crypto';

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const address = value.trim().toLowerCase();
  return address.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : '';
}

function proof(owner, email) {
  return createHash('sha256').update('rocket-intake-owner-v1\0' + owner + '\0' + email).digest('hex');
}

// Called only after the Google ID token, nonce and email_verified have been validated.
export function issueIntakeGrant(owner, verifiedEmail) {
  const configured = normalizeEmail(process.env.ROCKET_INTAKE_OWNER_EMAIL);
  if (!configured || normalizeEmail(verifiedEmail) !== configured) return {};
  return { intakeGrant: proof(owner, configured) };
}

export function isIntakeOwner(session) {
  const configured = normalizeEmail(process.env.ROCKET_INTAKE_OWNER_EMAIL);
  return Boolean(configured && typeof session.intakeGrant === 'string' &&
    session.intakeGrant === proof(session.owner, configured));
}
