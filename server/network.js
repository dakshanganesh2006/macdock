'use strict';

const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

function normalizeIp(ip) {
  if (!ip) return '';
  let value = String(ip);
  if (value.startsWith('::ffff:')) value = value.slice(7);
  if (value === '::1') return '::1';
  return value;
}

function isLoopback(ip) {
  const n = normalizeIp(ip);
  return n === '::1' || n === '127.0.0.1' || n.startsWith('127.');
}

/**
 * True for loopback, RFC1918, link-local and IPv6 ULA/link-local addresses.
 * The server is intentionally unreachable from public addresses.
 */
function isPrivateIp(ip) {
  const n = normalizeIp(ip);
  if (!n) return false;
  if (isLoopback(n)) return true;

  if (n.includes(':')) {
    const lower = n.toLowerCase();
    if (lower === '::1') return true;
    if (/^fe[89ab][0-9a-f]?:/.test(lower)) return true; // fe80::/10
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // fc00::/7
    return false;
  }

  const parts = n.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function lanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      addresses.push({ name, address: entry.address });
    }
  }
  // Prefer the usual Wi-Fi/Ethernet interfaces, but keep everything.
  addresses.sort((a, b) => {
    const score = (item) => (/^(en|eth)/.test(item.name) ? 0 : 1);
    return score(a) - score(b) || a.name.localeCompare(b.name);
  });
  return addresses;
}

async function mdnHostname() {
  try {
    const { stdout } = await execFileAsync('/usr/sbin/scutil', ['--get', 'LocalHostName'], {
      timeout: 4000,
    });
    const name = stdout.trim();
    if (name) return `${name.replace(/\.local$/i, '')}.local`;
  } catch {
    // Fall through to os.hostname().
  }
  const fallback = os.hostname().trim();
  if (!fallback) return 'localhost';
  return /\.local$/i.test(fallback) ? fallback : `${fallback.replace(/\.$/, '')}.local`;
}

function bareHost(hostHeader) {
  let host = String(hostHeader || '').trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end > 0) host = host.slice(1, end);
  } else {
    const firstColon = host.indexOf(':');
    if (firstColon !== -1 && firstColon === host.lastIndexOf(':')) {
      host = host.slice(0, firstColon);
    }
  }
  return host.replace(/\.$/, '');
}

/**
 * Host-header allowlist. This blunts DNS-rebinding attacks: a hostile hostname
 * that resolves to the Mac's LAN IP is rejected because its name is unknown.
 */
function buildAllowedHosts({ mdns, hostname, addresses }) {
  const allowed = new Set([
    'localhost',
    '127.0.0.1',
    '::1',
    mdns.toLowerCase(),
    String(hostname || '').toLowerCase(),
  ]);
  allowed.delete('');
  for (const item of addresses) allowed.add(item.address);
  return allowed;
}

function isAllowedHost(hostHeader, allowed) {
  const host = bareHost(hostHeader);
  if (!host) return false;
  if (allowed.has(host)) return true;
  // DHCP leases can change while the server is running, so accept any private
  // IP literal; hostile public hostnames and unknown .local names stay rejected.
  return isPrivateIp(host);
}

async function getNetworkInfo() {
  const addresses = lanAddresses();
  const mdns = await mdnHostname();
  const hostname = os.hostname();
  return {
    mdns,
    hostname,
    addresses,
    allowedHosts: buildAllowedHosts({ mdns, hostname, addresses }),
  };
}

module.exports = {
  normalizeIp,
  isLoopback,
  isPrivateIp,
  lanAddresses,
  mdnHostname,
  getNetworkInfo,
  isAllowedHost,
  bareHost,
};
