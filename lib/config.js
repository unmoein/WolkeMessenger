'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Minimal .env loader so the app stays zero-dependency.
 * Existing process.env values always take precedence.
 */
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

const ROOT_DIR = path.resolve(__dirname, '..');
loadDotEnv(path.join(ROOT_DIR, '.env'));

const DATA_DIR = path.resolve(ROOT_DIR, process.env.DATA_DIR || './data');

const config = {
  rootDir: ROOT_DIR,
  publicDir: path.join(ROOT_DIR, 'public'),
  dataDir: DATA_DIR,
  dbPath: path.join(DATA_DIR, 'messenger.db'),
  port: Number.parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || '0.0.0.0',
  adminUsername: (process.env.ADMIN_USERNAME || 'owner').trim(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  channelName: (process.env.CHANNEL_NAME || 'wolke(Abri) Channel').trim(),
  channelDescription: (
    process.env.CHANNEL_DESCRIPTION || 'Announcements and updates from the owner.'
  ).trim(),
  sessionDays: Math.max(1, Number.parseInt(process.env.SESSION_DAYS || '30', 10)),
  trustProxy: String(process.env.TRUST_PROXY || 'false').toLowerCase() === 'true',
  isProduction: process.env.NODE_ENV === 'production',
  cookieName: 'wolke_abri_session',
  maxMessageLength: 4000,
};

module.exports = config;
