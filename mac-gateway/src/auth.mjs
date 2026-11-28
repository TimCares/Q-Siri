import { createHash, timingSafeEqual } from 'node:crypto';

/** Compare Authorization: Bearer values without leaking the expected token through timing or length. */
export function bearerOk(header, expectedToken) {
  if (typeof header !== 'string' || typeof expectedToken !== 'string' || expectedToken.length === 0) return false;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return false;
  const provided = createHash('sha256').update(match[1]).digest();
  const expected = createHash('sha256').update(expectedToken).digest();
  return timingSafeEqual(provided, expected);
}
