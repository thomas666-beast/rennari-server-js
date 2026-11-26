import { createHash, timingSafeEqual } from 'node:crypto';

const TOKEN_RE = /^[A-Za-z0-9._~-]{32,256}$/;

export function validTokenFormat(token) {
  return typeof token === 'string' && token !== 'CHANGE_ME' && TOKEN_RE.test(token);
}

const digest = (s) => createHash('sha256').update(s).digest();

// Hashing first gives equal-length buffers, which timingSafeEqual requires.
export function tokensMatch(given, expected) {
  if (!validTokenFormat(given) || !validTokenFormat(expected)) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

export function parseBearer(header) {
  if (typeof header !== 'string') return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  return m ? m[1] : undefined;
}
