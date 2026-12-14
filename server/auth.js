'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const TOKEN_BYTES = 32;

/**
 * Load the master token, creating it on first run. The token is never logged
 * except in the deliberate pairing block printed to the terminal.
 */
async function loadOrCreateToken(file) {
  try {
    const existing = (await fs.readFile(file, 'utf8')).trim();
    if (existing.length >= 32) {
      await fs.chmod(file, 0o600).catch(() => {});
      return existing;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${token}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
  await fs.chmod(file, 0o600).catch(() => {});
  return token;
}

/** Constant-time comparison that does not reveal the token length. */
function tokensMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(header) {
  const out = Object.create(null);
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let value = part.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function tokenFromRequest(req) {
  const header = req.headers['x-macdock-token'];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.macdock_token) return cookies.macdock_token;
  if (typeof req.query?.t === 'string') return req.query.t;
  if (typeof req.query?.token === 'string') return req.query.token;
  return '';
}

function setAuthCookies(res, token, deviceId) {
  const maxAge = 60 * 60 * 24 * 365;
  const cookies = [
    `macdock_token=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`,
    `macdock_device=${encodeURIComponent(deviceId)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`,
  ];
  res.append('Set-Cookie', cookies);
}

function clearAuthCookies(res) {
  res.append('Set-Cookie', 'macdock_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  res.append('Set-Cookie', 'macdock_device=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
}

module.exports = {
  loadOrCreateToken,
  tokensMatch,
  parseCookies,
  tokenFromRequest,
  setAuthCookies,
  clearAuthCookies,
};
