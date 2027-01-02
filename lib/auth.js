'use strict';

const crypto = require('node:crypto');

// Curated calm avatar palette (no neon / purple clichés).
const AVATAR_COLORS = [
  '#2b7bb9',
  '#2f8f7b',
  '#c96f32',
  '#3b6f9c',
  '#b54f5d',
  '#4e8a4a',
  '#9c6f2f',
  '#287c8c',
];

function pickAvatarColor(seed) {
  const hash = crypto.createHash('sha256').update(String(seed).toLowerCase()).digest();
  return AVATAR_COLORS[hash[0] % AVATAR_COLORS.length];
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

function hashPasswordAsync(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derived) => {
        if (err) return reject(err);
        resolve(
          `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`
        );
      }
    );
  });
}

function parseScryptHash(storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.startsWith('scrypt$')) {
    return null;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 6) return null;
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (
    !Number.isFinite(N) ||
    !Number.isFinite(r) ||
    !Number.isFinite(p) ||
    N < 1024 ||
    salt.length < 8 ||
    expected.length === 0
  ) {
    return null;
  }
  return { N, r, p, salt, expected };
}

function verifyPassword(password, storedHash) {
  const parsed = parseScryptHash(storedHash);
  if (!parsed) return false;
  try {
    const actual = crypto.scryptSync(password, parsed.salt, parsed.expected.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
    });
    return actual.length === parsed.expected.length && crypto.timingSafeEqual(actual, parsed.expected);
  } catch {
    return false;
  }
}

// Precomputed dummy hash so non-existent usernames take the same scrypt work as real ones.
const DUMMY_HASH = hashPassword('wolke-abri-timing-guard');

function verifyPasswordAsync(password, storedHash) {
  const parsed = parseScryptHash(storedHash || DUMMY_HASH);
  if (!parsed) return Promise.resolve(false);
  const hasRealHash = Boolean(storedHash);
  return new Promise((resolve) => {
    crypto.scrypt(
      password,
      parsed.salt,
      parsed.expected.length,
      { N: parsed.N, r: parsed.r, p: parsed.p },
      (err, actual) => {
        if (err || !hasRealHash) return resolve(false);
        resolve(
          actual.length === parsed.expected.length &&
            crypto.timingSafeEqual(actual, parsed.expected)
        );
      }
    );
  });
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function parseDeviceLabel(userAgent) {
  const ua = String(userAgent || '');
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';
  else if (/curl/i.test(ua)) browser = 'cURL';

  let os = '';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} · ${os}` : browser;
}

function buildCookieHeader(name, value, { maxAgeSeconds, secure }) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function validateUsername(raw) {
  const username = String(raw || '').trim();
  if (username.length < 3 || username.length > 24) {
    return { ok: false, error: 'Username must be between 3 and 24 characters.' };
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(username)) {
    return {
      ok: false,
      error: 'Username can only contain letters, numbers, underscores, dots, and hyphens.',
    };
  }
  return { ok: true, value: username };
}

function validatePassword(raw) {
  const password = String(raw || '');
  if (password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }
  if (password.length > 128) {
    return { ok: false, error: 'Password must be at most 128 characters.' };
  }
  return { ok: true, value: password };
}

module.exports = {
  pickAvatarColor,
  hashPassword,
  hashPasswordAsync,
  verifyPassword,
  verifyPasswordAsync,
  generateSessionToken,
  hashSessionToken,
  parseCookies,
  parseDeviceLabel,
  buildCookieHeader,
  validateUsername,
  validatePassword,
};
