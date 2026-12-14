#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const {
  loadOrCreateToken,
  tokensMatch,
  parseCookies,
  tokenFromRequest,
  setAuthCookies,
  clearAuthCookies,
} = require('./auth');
const { getNetworkInfo, isAllowedHost, isPrivateIp, normalizeIp } = require('./network');
const { AppCatalog, APP_ID_RE } = require('./apps');
const { LayoutStore, isAppId, MAX_PAGES, MAX_PAGE_SIZE } = require('./state');
const { DeviceStore } = require('./devices');
const { createTemplates, appCsp, loginCsp } = require('./pages');
const { MacDockError } = require('./errors');
const pkg = require('../package.json');

const projectRoot = path.resolve(__dirname, '..');
const publicDir = path.join(projectRoot, 'public');
const assetsDir = path.join(publicDir, 'assets');

// Optional local overrides (see .env.example). The file is ignored by git.
try {
  process.loadEnvFile(path.join(projectRoot, '.env'));
} catch {
  // No .env file, or a Node version without process.loadEnvFile.
}

const PAIR_MAX_FAILURES = 8;
const PAIR_WINDOW_MS = 10 * 60 * 1000;

const log = (...args) => console.log('[macdock]', ...args);
const warn = (...args) => console.warn('[macdock]', ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function argValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  return process.argv[index + 1] || null;
}

function nonce() {
  return crypto.randomBytes(18).toString('base64url');
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function parsePort(raw) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) return null;
  return value;
}

function sendJsonError(res, status, code, message, hint = '') {
  res.status(status).json({ error: { code, message, hint } });
}

async function main() {
  const scanOnly = process.argv.includes('--scan-only');
  const noQr = process.argv.includes('--no-qr') || process.env.MACDOCK_NO_QR === '1';
  const dataDir = process.env.MACDOCK_DATA_DIR
    ? path.resolve(process.env.MACDOCK_DATA_DIR)
    : path.join(projectRoot, 'data');
  const port = parsePort(argValue('--port') || process.env.MACDOCK_PORT || process.env.PORT || 47823);
  if (!port) {
    console.error('MacDock: port must be an integer between 1 and 65535.');
    process.exit(1);
  }

  const iconDir = path.join(dataDir, 'icons');
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  await fs.chmod(dataDir, 0o700).catch(() => {});
  await fs.mkdir(iconDir, { recursive: true, mode: 0o700 });

  const catalog = new AppCatalog({ iconDir, logger: console });
  const templates = createTemplates(publicDir);
  const network = await getNetworkInfo();
  const version = pkg.version;

  log(`scanning /Applications, /System/Applications and ~/Applications…`);
  try {
    await catalog.scan();
  } catch (err) {
    warn('initial app scan failed:', err.message);
  }

  if (scanOnly) {
    for (const app of catalog.apps) {
      console.log(`${app.id}  ${app.name}${app.bundleId ? `  (${app.bundleId})` : ''}  ${app.realPath}`);
    }
    console.log(`\n${catalog.apps.length} apps, ${catalog.apps.filter((app) => app.iconSource).length} with .icns icons.`);
    return;
  }

  const token = await loadOrCreateToken(path.join(dataDir, 'token'));
  const layout = new LayoutStore(dataDir);
  await layout.load();
  const devices = new DeviceStore(dataDir);
  await devices.load();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });

  let lastRunningKey = '';
  let runningCache = [];
  let scanning = false;

  const rate = new Map();
  const pairFailures = {
    limited(ip) {
      const record = rate.get(ip);
      if (!record) return false;
      if (record.resetAt <= Date.now()) {
        rate.delete(ip);
        return false;
      }
      return record.count >= PAIR_MAX_FAILURES;
    },
    fail(ip) {
      const now = Date.now();
      const record = rate.get(ip);
      if (!record || record.resetAt <= now) {
        rate.set(ip, { count: 1, resetAt: now + PAIR_WINDOW_MS });
      } else {
        record.count += 1;
      }
    },
    clear(ip) {
      rate.delete(ip);
    },
  };

  let closeAllInFlight = false;

  function broadcast(payload) {
    const text = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        try {
          client.send(text);
        } catch {
          // A closing socket is harmless; the poll loop will catch up.
        }
      }
    }
  }

  async function broadcastRunning(force = false) {
    try {
      const ids = await catalog.runningIds();
      const key = ids.slice().sort().join(',');
      runningCache = ids;
      if (force || key !== lastRunningKey) {
        lastRunningKey = key;
        broadcast({ type: 'running', running: ids });
      }
      return ids;
    } catch (err) {
      warn('could not poll running apps:', err.message);
      return runningCache;
    }
  }

  function scheduleRunningRefresh() {
    for (const delay of [500, 1800, 4000]) {
      const timer = setTimeout(() => broadcastRunning(true), delay);
      timer.unref?.();
    }
  }

  async function collectStatus() {
    const running = await catalog.runningIds();
    let volume = null;
    let volumeError = null;
    try {
      volume = await catalog.volumeStatus();
    } catch (err) {
      volumeError = err.code || 'VOLUME_UNAVAILABLE';
    }
    return { running, volume, volumeError };
  }

  // --- Security headers and local-network gate ---------------------------
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });

  app.use((req, res, next) => {
    const remote = normalizeIp(req.socket.remoteAddress || '');
    req.remoteIp = remote;
    if (!isPrivateIp(remote)) {
      res
        .status(403)
        .type('text/plain')
        .send('MacDock only accepts connections from the local network.');
      return;
    }
    if (!isAllowedHost(req.headers.host, network.allowedHosts)) {
      res.status(403).type('text/plain').send('MacDock rejected an unexpected Host header.');
      return;
    }
    next();
  });

  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  function sendPage(res, html, csp, status = 200) {
    res.status(status);
    res.type('html');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.send(html);
  }

  function renderLogin(res, status = 200, error = '') {
    const n = nonce();
    sendPage(res, templates.renderLogin({ nonce: n, error }), loginCsp(n), status);
  }

  async function pairRequest(req, res, providedToken, label) {
    if (pairFailures.limited(req.remoteIp)) {
      renderLogin(res, 429, 'Too many pairing attempts. Wait a few minutes and try again.');
      return;
    }
    if (!tokensMatch(providedToken || '', token)) {
      pairFailures.fail(req.remoteIp);
      await sleep(250);
      renderLogin(res, 401, 'That token is not correct. Check the MacDock terminal and try again.');
      return;
    }
    pairFailures.clear(req.remoteIp);
    const deviceId = await devices.create(label);
    setAuthCookies(res, token, deviceId);
    log(`paired a new device (${deviceId.slice(0, 8)}…)`);
    res.redirect(303, `/d/${deviceId}`);
  }

  // --- Pairing and app shell --------------------------------------------
  app.get('/', asyncHandler(async (req, res) => {
    if (!tokensMatch(tokenFromRequest(req), token)) {
      if (req.headers.cookie) clearAuthCookies(res);
      renderLogin(res, 200);
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    if (devices.has(cookies.macdock_device)) {
      res.redirect(302, `/d/${cookies.macdock_device}`);
      return;
    }

    // A browser with a valid token but no device link gets one, so the URL it
    // saves to the iPhone home screen contains a durable pairing credential.
    const deviceId = await devices.create('Browser');
    setAuthCookies(res, token, deviceId);
    res.redirect(303, `/d/${deviceId}`);
  }));

  app.get('/pair', asyncHandler(async (req, res) => {
    const provided = typeof req.query.t === 'string'
      ? req.query.t
      : typeof req.query.token === 'string'
        ? req.query.token
        : '';
    if (!provided) {
      renderLogin(res, 200);
      return;
    }
    await pairRequest(req, res, provided, 'QR pairing');
  }));

  app.post('/pair', asyncHandler(async (req, res) => {
    const provided = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!provided) {
      renderLogin(res, 400, 'Enter the token shown in the MacDock terminal.');
      return;
    }
    await pairRequest(req, res, provided, 'Manual pairing');
  }));

  app.get('/d/:deviceId', asyncHandler(async (req, res) => {
    const deviceId = req.params.deviceId;
    if (!devices.has(deviceId)) {
      res.redirect(302, '/');
      return;
    }
    setAuthCookies(res, token, deviceId);
    const base = `/d/${deviceId}`;
    const n = nonce();
    const boot = {
      token,
      deviceId,
      base,
      version,
      server: {
        name: network.mdns,
        hostname: network.hostname,
        addresses: network.addresses,
        port,
      },
      limits: { pageSize: MAX_PAGE_SIZE, maxPages: MAX_PAGES },
    };
    const html = templates.renderApp({ nonce: n, boot, base });
    sendPage(res, html, appCsp(n));
  }));

  const staticAssets = express.static(assetsDir, {
    index: false,
    fallthrough: false,
    etag: true,
    maxAge: 0,
    setHeaders(res) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  });

  app.use('/d/:deviceId/assets', (req, res, next) => {
    if (!devices.has(req.params.deviceId)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    staticAssets(req, res, next);
  });

  async function sendIcon(res, appId) {
    if (!APP_ID_RE.test(String(appId || ''))) {
      res.status(404).end();
      return;
    }
    const file = await catalog.getIcon(appId);
    if (!file) {
      res.status(404).type('text/plain').send('No icon');
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(file);
  }

  app.get('/d/:deviceId/icon/:appId', asyncHandler(async (req, res) => {
    if (!devices.has(req.params.deviceId)) {
      res.status(404).end();
      return;
    }
    await sendIcon(res, req.params.appId);
  }));

  // --- API authentication ------------------------------------------------
  app.use('/api', (req, res, next) => {
    if (!tokensMatch(tokenFromRequest(req), token)) {
      sendJsonError(
        res,
        401,
        'UNAUTHORIZED',
        'Pairing token required.',
        'Scan the QR code in the MacDock terminal or enter the token manually.',
      );
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/bootstrap', asyncHandler(async (_req, res) => {
    const status = await collectStatus();
    res.json({
      apps: catalog.publicApps(),
      pages: layout.pages,
      running: status.running,
      volume: status.volume,
      volumeError: status.volumeError,
      scannedAt: catalog.scannedAt,
      scanErrorCount: catalog.scanErrors.length,
      server: {
        name: network.mdns,
        hostname: network.hostname,
        addresses: network.addresses,
        port,
      },
      limits: { pageSize: MAX_PAGE_SIZE, maxPages: MAX_PAGES },
      version,
    });
  }));

  app.get('/api/status', asyncHandler(async (_req, res) => {
    const status = await collectStatus();
    res.json(status);
  }));

  app.post('/api/rescan', asyncHandler(async (_req, res) => {
    if (scanning) {
      sendJsonError(res, 429, 'SCAN_IN_PROGRESS', 'An app scan is already running.');
      return;
    }
    scanning = true;
    try {
      const result = await catalog.scan();
      scheduleRunningRefresh();
      res.json({
        apps: result.apps,
        scannedAt: result.scannedAt,
        scanErrorCount: result.errors,
      });
    } finally {
      scanning = false;
    }
  }));

  app.put('/api/layout', asyncHandler(async (req, res) => {
    const pages = req.body?.pages;
    if (!Array.isArray(pages)) {
      sendJsonError(res, 400, 'BAD_LAYOUT', 'Layout must contain a pages array.');
      return;
    }
    if (pages.length > MAX_PAGES) {
      sendJsonError(res, 400, 'TOO_MANY_PAGES', `A dock can have at most ${MAX_PAGES} pages.`);
      return;
    }

    const seen = new Set();
    const clean = [];
    for (const page of pages) {
      if (!Array.isArray(page)) {
        sendJsonError(res, 400, 'BAD_LAYOUT', 'Each dock page must be an array of app IDs.');
        return;
      }
      if (page.length > MAX_PAGE_SIZE) {
        sendJsonError(res, 400, 'PAGE_FULL', `A dock page can hold at most ${MAX_PAGE_SIZE} apps.`);
        return;
      }
      const cleanPage = [];
      for (const id of page) {
        if (!isAppId(id) || !catalog.get(id)) {
          sendJsonError(res, 400, 'UNKNOWN_APP', 'The layout contains an app that is not in the scanned list. Rescan apps.');
          return;
        }
        if (seen.has(id)) {
          sendJsonError(res, 400, 'DUPLICATE_APP', 'An app appears more than once in the layout.');
          return;
        }
        seen.add(id);
        cleanPage.push(id);
      }
      if (cleanPage.length) clean.push(cleanPage);
    }

    const saved = await layout.setPages(clean);
    res.json({ pages: saved.pages, updatedAt: saved.updatedAt });
  }));

  app.post('/api/apps/:id/launch', asyncHandler(async (req, res) => {
    const result = await catalog.launch(req.params.id);
    log(`launch: ${result.app.name}`);
    scheduleRunningRefresh();
    res.json(result);
  }));

  app.post('/api/apps/:id/quit', asyncHandler(async (req, res) => {
    const result = await catalog.quit(req.params.id);
    log(`quit: ${result.app.name}${result.alreadyStopped ? ' (already stopped)' : ''}`);
    scheduleRunningRefresh();
    res.json(result);
  }));

  app.post('/api/controls', asyncHandler(async (req, res) => {
    const action = req.body?.action;
    switch (action) {
      case 'volume': {
        const value = req.body?.value;
        if (!Number.isInteger(value) || value < 0 || value > 100) {
          sendJsonError(res, 400, 'BAD_VOLUME', 'Volume must be a whole number from 0 to 100.');
          return;
        }
        const volume = await catalog.setVolume(value);
        res.json({ volume });
        return;
      }
      case 'mute': {
        const volume = await catalog.toggleMute();
        res.json({ volume });
        return;
      }
      case 'playpause':
      case 'next':
      case 'previous': {
        const result = await catalog.media(action);
        res.json(result);
        return;
      }
      case 'sleep': {
        const result = await catalog.sleepDisplay();
        res.json(result);
        return;
      }
      case 'closealllock': {
        if (closeAllInFlight) {
          sendJsonError(res, 409, 'BUSY', 'MacDock is already closing apps and locking.');
          return;
        }
        closeAllInFlight = true;
        try {
          const result = await catalog.closeAllAndLock();
          log(
            `close all + lock: ${result.requested.length} app(s), locked=${result.locked}` +
              (result.method ? ` via ${result.method}` : ''),
          );
          scheduleRunningRefresh();
          res.json(result);
        } finally {
          closeAllInFlight = false;
        }
        return;
      }
      default:
        sendJsonError(res, 400, 'BAD_ACTION', 'Unknown control action.');
    }
  }));

  app.get('/api/icons/:id', asyncHandler(async (req, res) => {
    await sendIcon(res, req.params.id);
  }));

  app.get('/api/health', asyncHandler(async (_req, res) => {
    res.json({
      ok: true,
      version,
      scannedAt: catalog.scannedAt,
      apps: catalog.apps.length,
      uptimeSeconds: Math.round(process.uptime()),
    });
  }));

  app.use('/api', (req, res) => {
    sendJsonError(res, 404, 'NOT_FOUND', 'That API endpoint does not exist.');
  });

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // Express 4 forwards JSON parse errors and sendFile errors here.
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      if (req.path.startsWith('/api/')) {
        sendJsonError(res, 400, 'BAD_JSON', 'The request body is not valid JSON.');
      } else {
        res.status(400).type('text/plain').send('Bad request');
      }
      return;
    }
    if (err instanceof MacDockError) {
      if (req.path.startsWith('/api/')) {
        sendJsonError(res, err.status || 500, err.code, err.message, err.hint);
      } else {
        res.status(err.status || 500).type('text/plain').send(err.message);
      }
      return;
    }
    if (err?.status && err.status < 500) {
      res.status(err.status).type('text/plain').send(err.message || 'Not found');
      return;
    }
    warn('unhandled error:', err?.stack || err);
    if (req.path.startsWith('/api/')) {
      sendJsonError(res, 500, 'INTERNAL', 'Something went wrong on the Mac.');
    } else {
      res.status(500).type('text/plain').send('Something went wrong on the Mac.');
    }
  });

  // --- WebSocket ---------------------------------------------------------
  function rejectUpgrade(socket, status, text) {
    const body = `${text}\n`;
    socket.end(
      `HTTP/1.1 ${status} ${text}\r\n` +
        'Connection: close\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        '\r\n' +
        body,
    );
  }

  server.on('upgrade', (req, socket, head) => {
    const remote = normalizeIp(req.socket.remoteAddress || '');
    if (!isPrivateIp(remote) || !isAllowedHost(req.headers.host, network.allowedHosts)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host}`);
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    const cookieToken = parseCookies(req.headers.cookie).macdock_token || '';
    const wsToken = url.searchParams.get('token') || cookieToken;
    if (!tokensMatch(wsToken, token)) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('error', () => {});
    ws.on('message', (data) => {
      ws.isAlive = true;
      if (data.length > 32 * 1024) return;
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (message?.type === 'ping') {
        try {
          ws.send(JSON.stringify({ type: 'pong', t: Date.now(), echo: message.t ?? null }));
        } catch {
          // Ignore a socket that closed mid-write.
        }
      }
    });

    try {
      ws.send(JSON.stringify({ type: 'hello', version, server: { name: network.mdns, port } }));
      const ids = runningCache.length ? runningCache : await catalog.runningIds();
      runningCache = ids;
      ws.send(JSON.stringify({ type: 'running', running: ids }));
    } catch {
      // The phone may have navigated away already.
    }
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 15000);
  heartbeat.unref?.();

  const runningPoll = setInterval(() => {
    if (wss.clients.size > 0) broadcastRunning(false).catch(() => {});
  }, 4000);
  runningPoll.unref?.();

  // --- Start listening ---------------------------------------------------
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    // Omit the host so Node listens on IPv6 and IPv4 where available. The
    // request guard still rejects every non-private source address.
    server.listen(port);
  }).catch((err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `\nMacDock could not start: port ${port} is already in use.\n` +
          `Stop the other MacDock/server, or run: npm start -- --port ${port + 1}\n`,
      );
    } else {
      console.error('\nMacDock could not start:', err.message, '\n');
    }
    process.exit(1);
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  const mdnsAddress = `http://${network.mdns}:${port}`;
  const ipAddresses = network.addresses.map((entry) => `http://${entry.address}:${port}`);
  const pairUrl = `${mdnsAddress}/pair?t=${encodeURIComponent(token)}`;

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────┐');
  console.log('  │  MacDock is running                                      │');
  console.log('  └──────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  Mac address:  ${mdnsAddress}`);
  if (ipAddresses.length) {
    console.log(`  IP fallback:  ${ipAddresses.join('\n                ')}`);
  } else {
    console.log('  IP fallback:  no Wi-Fi/Ethernet address detected — connect this Mac to Wi-Fi.');
  }
  console.log(`  Token:        ${token}`);
  console.log(`  Data folder:  ${dataDir}`);
  console.log('');
  console.log('  Pair your phone');
  console.log('  1. Put the phone on the same Wi-Fi network as this Mac.');
  console.log('  2. Open the Camera app and scan this QR code:');
  console.log('');
  if (noQr) {
    console.log(`     ${pairUrl}`);
  } else {
    try {
      const qr = await QRCode.toString(pairUrl, {
        type: 'terminal',
        small: true,
        errorCorrectionLevel: 'M',
      });
      process.stdout.write(qr);
    } catch (err) {
      warn('could not render QR code:', err.message);
      console.log(`     ${pairUrl}`);
    }
  }
  console.log('');
  console.log('  If the camera/QR code is inconvenient, open one of the addresses');
  console.log('  above on the phone and type the token shown here.');
  console.log('');
  console.log('  Keep this terminal private: the QR code contains the pairing token.');
  console.log('  If macOS asks about incoming connections or Automation, see README.md.');
  console.log('');

  const startupTimer = setTimeout(() => {
    broadcastRunning(false).catch(() => {});
  }, 1500);
  startupTimer.unref?.();

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`received ${signal}, shutting down…`);
    clearInterval(heartbeat);
    clearInterval(runningPoll);
    for (const ws of wss.clients) {
      try {
        ws.close(1001, 'MacDock shutting down');
      } catch {
        // Ignore.
      }
    }
    wss.close();
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    const force = setTimeout(() => process.exit(0), 2000);
    force.unref?.();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => warn('unhandled rejection:', err?.stack || err));
  process.on('uncaughtException', (err) => warn('uncaught exception:', err?.stack || err));
}

main().catch((err) => {
  console.error('\nMacDock failed to start:', err?.stack || err, '\n');
  process.exit(1);
});
