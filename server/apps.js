'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const { MacDockError } = require('./errors');

const execFileAsync = promisify(execFile);

const PLUTIL = '/usr/bin/plutil';
const SIPS = '/usr/bin/sips';
const PS = '/bin/ps';
const OPEN = '/usr/bin/open';
const OSASCRIPT = '/usr/bin/osascript';
const PMSET = '/usr/bin/pmset';
const SHORTCUTS = '/usr/bin/shortcuts';
const PYTHON = '/usr/bin/python3';
const IOREG = '/usr/sbin/ioreg';

// Ask every regular (Dock-visible) app to quit through AppKit instead of Apple
// Events, so this does not trigger a separate Automation prompt per app. Finder
// is excluded because macOS immediately relaunches it. Apps with unsaved work
// can still refuse or show a save dialog; MacDock never force-quits them.
const CLOSE_ALL_SCRIPT = `
ObjC.import('AppKit');
const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
const requested = [];
const refused = [];
for (let i = 0; i < apps.count; i++) {
  const app = apps.objectAtIndex(i);
  if (Number(app.activationPolicy) !== 0) continue;
  const bundleId = ObjC.unwrap(app.bundleIdentifier) || '';
  if (bundleId === 'com.apple.finder') continue;
  if (app.terminated) continue;
  const name = ObjC.unwrap(app.localizedName) || bundleId || 'App';
  let ok = false;
  try {
    // Zero-argument AppKit methods are properties in JXA: accessing
    // app.terminate invokes -[NSRunningApplication terminate].
    ok = Boolean(app.terminate);
  } catch (error) {
    ok = false;
  }
  requested.push({ name, bundleId });
  if (!ok) refused.push({ name, bundleId });
}
JSON.stringify({ requested, refused });
`;

// macOS 26 removed CGSession. The login framework still exposes the lock
// request used by the system UI; calling it avoids Accessibility permission.
const LOCK_PYTHON = `
import ctypes, sys
try:
    lib = ctypes.CDLL('/System/Library/PrivateFrameworks/login.framework/login')
    fn = lib.SACLockScreenImmediate
    fn.restype = ctypes.c_int
    fn.argtypes = []
    sys.exit(0 if fn() == 0 else 3)
except Exception:
    sys.exit(2)
`;

// A detached copy of the lock request, used when quitting apps may also end
// the process that started MacDock (for example the Terminal window running
// `npm start`). The orphaned child still locks the screen.
const LOCK_AFTER_DELAY_PYTHON = `
import ctypes, sys, time
try:
    delay = float(sys.argv[1])
except Exception:
    delay = 0.8
time.sleep(delay)
try:
    lib = ctypes.CDLL('/System/Library/PrivateFrameworks/login.framework/login')
    fn = lib.SACLockScreenImmediate
    fn.restype = ctypes.c_int
    fn.argtypes = []
    sys.exit(0 if fn() == 0 else 3)
except Exception:
    sys.exit(2)
`;

const LOCK_HINT =
  'macOS did not confirm the screen lock. Open Shortcuts and add a shortcut named “Lock Screen”, or allow Accessibility for node in System Settings → Privacy & Security → Accessibility, then try again.';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ICON_SIZE = 256;
const ICON_CONCURRENCY = 6;
const DISCOVERY_DEPTH = 3;
const MAX_APPS = 600;
const APP_ID_RE = /^[a-f0-9]{16}$/;
const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const AUTOMATION_HINT =
  'Open System Settings → Privacy & Security → Automation and allow MacDock (or the app that started it, such as Terminal) to control the app. Then try again.';

function isAutomationError(err) {
  const text = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`;
  return /(-1743|errAEEventNotPermitted|not authori[sz]ed|not allowed|assistive access|-25211)/i.test(text);
}

function cleanName(value, fallback) {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return text.slice(0, 80) || fallback;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function exists(file) {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

/**
 * Discovers and controls Mac applications. All launcher input from the phone
 * is an opaque 16-hex ID that must exist in the in-memory scan catalogue; raw
 * paths and names are never accepted from the network.
 */
class AppCatalog {
  constructor({ iconDir, logger = console }) {
    this.iconDir = iconDir;
    this.logger = logger;
    this.roots = [
      '/Applications',
      '/System/Applications',
      path.join(os.homedir(), 'Applications'),
    ];
    this.apps = [];
    this.byId = new Map();
    this.scannedAt = null;
    this.scanErrors = [];
    this._scanPromise = null;
    this._iconPromises = new Map();
  }

  publicApps() {
    return this.apps.map((app) => ({
      id: app.id,
      name: app.name,
      bundleId: app.bundleId,
      hasIcon: Boolean(app.iconSource),
    }));
  }

  get(id) {
    return APP_ID_RE.test(String(id || '')) ? this.byId.get(id) || null : null;
  }

  async scan() {
    if (this._scanPromise) return this._scanPromise;
    this._scanPromise = this.#scan().finally(() => {
      this._scanPromise = null;
    });
    return this._scanPromise;
  }

  async #scan() {
    const startedAt = Date.now();
    await fs.mkdir(this.iconDir, { recursive: true, mode: 0o700 });
    const { bundles, errors } = await this.#discover();

    const records = await mapLimit(bundles, ICON_CONCURRENCY, async (bundle) => {
      try {
        return await this.#describe(bundle);
      } catch (err) {
        errors.push(`${bundle.displayPath}: ${err.message}`);
        return null;
      }
    });

    const apps = records.filter(Boolean).sort((a, b) => {
      const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
      return byName || a.id.localeCompare(b.id);
    });

    this.apps = apps;
    this.byId = new Map(apps.map((app) => [app.id, app]));
    this.scanErrors = errors;
    this.scannedAt = new Date().toISOString();
    this.logger.log(
      `[scan] found ${apps.length} app${apps.length === 1 ? '' : 's'} in ${Date.now() - startedAt} ms` +
        (errors.length ? ` (${errors.length} unreadable locations)` : ''),
    );
    return { apps: this.publicApps(), scannedAt: this.scannedAt, errors: errors.length };
  }

  async #discover() {
    const bundles = [];
    const errors = [];
    const seen = new Set();
    let total = 0;

    const walk = async (dir, depth) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err.code !== 'ENOENT') {
          errors.push(`${dir}: ${err.code || err.message}`);
        }
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (total >= MAX_APPS) return;
        if (entry.name.startsWith('.')) continue;
        const displayPath = path.join(dir, entry.name);
        let isDirectory = entry.isDirectory();
        if (entry.isSymbolicLink()) {
          try {
            const stat = await fs.stat(displayPath);
            isDirectory = stat.isDirectory();
          } catch {
            continue;
          }
        }
        if (!isDirectory) continue;

        if (entry.name.toLowerCase().endsWith('.app')) {
          let realPath;
          try {
            realPath = await fs.realpath(displayPath);
          } catch {
            continue;
          }
          if (seen.has(realPath)) continue;
          seen.add(realPath);
          bundles.push({ displayPath, realPath });
          total += 1;
          continue; // never descend inside an app bundle
        }

        if (depth < DISCOVERY_DEPTH) {
          await walk(displayPath, depth + 1);
        }
      }
    };

    for (const root of this.roots) {
      await walk(root, 0);
    }
    return { bundles, errors };
  }

  async #describe(bundle) {
    const infoPath = path.join(bundle.realPath, 'Contents', 'Info.plist');
    let info = null;
    try {
      const { stdout } = await execFileAsync(
        PLUTIL,
        ['-convert', 'json', '-o', '-', infoPath],
        { timeout: 6000, maxBuffer: 8 * 1024 * 1024 },
      );
      info = JSON.parse(stdout);
    } catch {
      info = null;
    }

    const baseName = path.basename(bundle.realPath).replace(/\.app$/i, '');
    const name = cleanName(info?.CFBundleDisplayName || info?.CFBundleName, baseName);
    const rawBundleId = typeof info?.CFBundleIdentifier === 'string' ? info.CFBundleIdentifier.trim() : '';
    const bundleId = BUNDLE_ID_RE.test(rawBundleId) && rawBundleId.length <= 200 ? rawBundleId : null;
    const id = crypto.createHash('sha256').update(bundle.realPath).digest('hex').slice(0, 16);
    const iconSource = await this.#findIcon(bundle.realPath, info);
    const prefixes = new Set([
      `${bundle.realPath}${path.sep}Contents${path.sep}MacOS${path.sep}`,
      `${bundle.displayPath}${path.sep}Contents${path.sep}MacOS${path.sep}`,
    ]);

    return {
      id,
      name,
      bundleId,
      realPath: bundle.realPath,
      displayPath: bundle.displayPath,
      runPrefixes: [...prefixes],
      iconSource,
    };
  }

  async #findIcon(bundlePath, info) {
    const resources = path.join(bundlePath, 'Contents', 'Resources');
    const candidates = [];
    const push = (value) => {
      if (typeof value !== 'string') return;
      const base = path.basename(value.trim());
      if (!base || base === '.' || base === '..') return;
      if (!candidates.includes(base)) candidates.push(base);
    };

    push(info?.CFBundleIconFile);
    push(info?.CFBundleIconName);
    const primary = info?.CFBundleIcons?.CFBundlePrimaryIcon?.CFBundleIconFiles;
    if (Array.isArray(primary)) primary.forEach(push);
    if (Array.isArray(info?.CFBundleIconFiles)) info.CFBundleIconFiles.forEach(push);

    for (const name of candidates) {
      const attempts = [name];
      if (!/\.(icns|png)$/i.test(name)) attempts.push(`${name}.icns`);
      else if (/\.png$/i.test(name)) attempts.push(name.replace(/\.png$/i, '.icns'));
      for (const attempt of attempts) {
        const file = path.join(resources, attempt);
        if (await exists(file)) return file;
      }
    }

    // Some apps do not list their icon in Info.plist. Fall back to the first
    // .icns in Resources; if there is none, the phone shows a letter tile.
    try {
      const entries = await fs.readdir(resources);
      const icns = entries
        .filter((entry) => entry.toLowerCase().endsWith('.icns') && !entry.startsWith('.'))
        .sort((a, b) => a.localeCompare(b));
      for (const entry of icns) {
        const file = path.join(resources, entry);
        if (await exists(file)) return file;
      }
    } catch {
      // No Resources directory.
    }
    return null;
  }

  /**
   * Return the path of a cached 256px PNG for the app, extracting it with sips
   * on first use. Returns null when the app has no usable .icns file.
   */
  async getIcon(appId) {
    const app = this.get(appId);
    if (!app || !app.iconSource) return null;

    let sourceStat;
    try {
      sourceStat = await fs.stat(app.iconSource);
    } catch {
      return null;
    }

    const cacheFile = path.join(this.iconDir, `${app.id}.png`);
    try {
      const cached = await fs.stat(cacheFile);
      if (cached.size > 0 && cached.mtimeMs >= sourceStat.mtimeMs) return cacheFile;
    } catch {
      // Not cached yet.
    }

    if (this._iconPromises.has(app.id)) return this._iconPromises.get(app.id);
    const job = this.#extractIcon(app, cacheFile).finally(() => {
      this._iconPromises.delete(app.id);
    });
    this._iconPromises.set(app.id, job);
    return job;
  }

  async #extractIcon(app, cacheFile) {
    await fs.mkdir(this.iconDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.iconDir, `.${app.id}.${process.pid}.${Date.now()}.png`);
    try {
      await execFileAsync(
        SIPS,
        ['-s', 'format', 'png', '-Z', String(ICON_SIZE), app.iconSource, '--out', tmp],
        { timeout: 12000, maxBuffer: 1024 * 1024 },
      );
      const stat = await fs.stat(tmp);
      if (!stat.size) throw new Error('sips produced an empty file');
      await fs.rename(tmp, cacheFile);
      await fs.chmod(cacheFile, 0o600).catch(() => {});
      return cacheFile;
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      this.logger.warn(`[icon] could not extract icon for ${app.name}: ${err.message.split('\n')[0]}`);
      return null;
    }
  }

  async #processComms() {
    try {
      const { stdout } = await execFileAsync(PS, ['-Axww', '-o', 'pid=,comm='], {
        timeout: 6000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const comms = [];
      for (const line of stdout.split('\n')) {
        const match = /^\s*\d+\s+(.+)$/.exec(line);
        if (match) comms.push(match[1].trim());
      }
      return comms;
    } catch (err) {
      throw new MacDockError(
        'PROCESS_LIST_FAILED',
        'Could not read the list of running apps.',
        500,
        err.message,
      );
    }
  }

  async runningIds() {
    const comms = await this.#processComms();
    const running = [];
    for (const app of this.apps) {
      const isRunning = comms.some((comm) => app.runPrefixes.some((prefix) => comm.startsWith(prefix)));
      if (isRunning) running.push(app.id);
    }
    return running;
  }

  async isRunning(app) {
    const running = await this.runningIds();
    return running.includes(app.id);
  }

  /** Launch (or focus) an app from the scan catalogue. */
  async launch(appId) {
    const app = this.get(appId);
    if (!app) {
      throw new MacDockError('APP_NOT_FOUND', 'That app is not in the scanned list. Rescan apps and try again.', 404);
    }
    try {
      // execFile + argument array: the path never passes through a shell.
      await execFileAsync(OPEN, ['-a', app.realPath], { timeout: 12000, maxBuffer: 1024 * 1024 });
    } catch (err) {
      throw new MacDockError(
        'LAUNCH_FAILED',
        `macOS could not open ${app.name}.`,
        500,
        String(err.stderr || err.message || '').trim().slice(0, 300),
      );
    }
    return { app: { id: app.id, name: app.name }, action: 'launch' };
  }

  /** Ask a running app to quit via Apple Events. */
  async quit(appId) {
    const app = this.get(appId);
    if (!app) {
      throw new MacDockError('APP_NOT_FOUND', 'That app is not in the scanned list.', 404);
    }
    if (!app.bundleId) {
      throw new MacDockError(
        'QUIT_UNSUPPORTED',
        `${app.name} has no usable bundle identifier, so MacDock cannot quit it.`,
        422,
      );
    }
    if (!(await this.isRunning(app))) {
      return { app: { id: app.id, name: app.name }, alreadyStopped: true };
    }

    // bundleId has passed BUNDLE_ID_RE, so embedding it in the AppleScript
    // string cannot break out of the quotes.
    const script = `tell application id "${app.bundleId}" to quit`;
    try {
      await execFileAsync(OSASCRIPT, ['-e', script], { timeout: 10000, maxBuffer: 1024 * 1024 });
    } catch (err) {
      const text = String(err.stderr || err.message || '');
      if (isAutomationError(err)) {
        throw new MacDockError(
          'AUTOMATION_DENIED',
          `macOS did not allow MacDock to quit ${app.name}.`,
          403,
          AUTOMATION_HINT,
        );
      }
      if (/-600|isn.t running/i.test(text)) {
        return { app: { id: app.id, name: app.name }, alreadyStopped: true };
      }
      throw new MacDockError(
        'QUIT_FAILED',
        `macOS could not quit ${app.name}.`,
        500,
        text.trim().slice(0, 300),
      );
    }
    return { app: { id: app.id, name: app.name }, action: 'quit' };
  }

  async #osascript(lines, { timeout = 12000 } = {}) {
    const args = [];
    for (const line of lines) args.push('-e', line);
    try {
      const { stdout } = await execFileAsync(OSASCRIPT, args, { timeout, maxBuffer: 1024 * 1024 });
      return stdout.trim();
    } catch (err) {
      if (isAutomationError(err)) {
        throw new MacDockError(
          'AUTOMATION_DENIED',
          'macOS did not allow MacDock to control Music or Spotify.',
          403,
          AUTOMATION_HINT,
        );
      }
      throw new MacDockError(
        'AUTOMATION_FAILED',
        'The media command failed.',
        500,
        String(err.stderr || err.message || '').trim().slice(0, 300),
      );
    }
  }

  /**
   * Send a play/pause/next/previous command to Spotify if it is running, else
   * to Music (launching Music if neither is open).
   */
  async media(action) {
    const commands = {
      playpause: 'playpause',
      next: 'next track',
      previous: 'previous track',
    };
    const command = commands[action];
    if (!command) throw new MacDockError('BAD_MEDIA_ACTION', 'Unknown media action.', 400);

    const lines = [
      'if application id "com.spotify.client" is running then',
      `  tell application id "com.spotify.client" to ${command}`,
      '  return "Spotify"',
      'end if',
      'if application id "com.apple.Music" is running then',
      `  tell application id "com.apple.Music" to ${command}`,
      '  return "Music"',
      'end if',
      'tell application id "com.apple.Music" to activate',
      'delay 0.8',
      `tell application id "com.apple.Music" to ${command}`,
      'return "Music"',
    ];
    const player = await this.#osascript(lines, { timeout: 15000 });
    return { app: player || 'Music', action };
  }

  async volumeStatus() {
    const output = await this.#osascript([
      'set s to get volume settings',
      'return (output volume of s as text) & "," & (output muted of s as text)',
    ]);
    return parseVolume(output);
  }

  async setVolume(level) {
    const value = Math.max(0, Math.min(100, Math.round(Number(level))));
    if (!Number.isFinite(value)) throw new MacDockError('BAD_VOLUME', 'Volume must be a number from 0 to 100.', 400);
    const output = await this.#osascript([
      `set volume output volume ${value}`,
      'set s to get volume settings',
      'return (output volume of s as text) & "," & (output muted of s as text)',
    ]);
    return parseVolume(output);
  }

  async toggleMute() {
    const output = await this.#osascript([
      'set s to get volume settings',
      'set volume output muted (not (output muted of s))',
      'set s to get volume settings',
      'return (output volume of s as text) & "," & (output muted of s as text)',
    ]);
    return parseVolume(output);
  }

  async sleepDisplay() {
    try {
      await execFileAsync(PMSET, ['displaysleepnow'], { timeout: 5000 });
    } catch (err) {
      throw new MacDockError(
        'SLEEP_FAILED',
        'macOS did not put the display to sleep.',
        500,
        String(err.stderr || err.message || '').trim().slice(0, 300),
      );
    }
    return { sleeping: true };
  }

  /**
   * True when the current GUI session is locked. JXA cannot read the
   * CoreGraphics session dictionary on macOS 26, so read the console session
   * from the IORegistry instead.
   */
  async #screenIsLocked() {
    try {
      const { stdout } = await execFileAsync(IOREG, ['-n', 'Root', '-d1'], {
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return /CGSSessionScreenIsLocked"?\s*=\s*(?:Yes|true|1)/.test(stdout);
    } catch {
      return false;
    }
  }

  /**
   * Request the lock from a detached process, so it still happens when the
   * quit request ends the process that started MacDock (for example Terminal
   * running `npm start`).
   */
  #spawnDetachedLock(delayMs) {
    try {
      const child = spawn(PYTHON, ['-c', LOCK_AFTER_DELAY_PYTHON, String(delayMs)], {
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', () => {});
      child.unref();
    } catch {
      // lockScreen() below still makes the same request in this process.
    }
  }

  /**
   * Lock the screen. Uses the login framework first (works without extra
   * permissions), then an existing "Lock Screen" Shortcut, then the
   * Control-Command-Q keyboard shortcut as a last resort.
   */
  async lockScreen() {
    const waitForLock = async (timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await this.#screenIsLocked()) return true;
        await delay(150);
      }
      return this.#screenIsLocked();
    };

    try {
      await execFileAsync(PYTHON, ['-c', LOCK_PYTHON], { timeout: 5000, maxBuffer: 1024 * 1024 });
      if (await waitForLock(1200)) return { locked: true, method: 'login-framework' };
    } catch {
      // Fall through to the alternatives below.
    }

    try {
      const { stdout } = await execFileAsync(SHORTCUTS, ['list'], { timeout: 4000, maxBuffer: 1024 * 1024 });
      const names = stdout.split(/\r?\n/).map((line) => line.trim());
      if (names.includes('Lock Screen')) {
        await execFileAsync(SHORTCUTS, ['run', 'Lock Screen'], { timeout: 15000, maxBuffer: 1024 * 1024 });
        if (await waitForLock(2000)) return { locked: true, method: 'shortcuts' };
      }
    } catch {
      // Fall through to the keyboard shortcut.
    }

    try {
      await execFileAsync(
        OSASCRIPT,
        ['-e', 'tell application "System Events" to keystroke "q" using {control down, command down}'],
        { timeout: 5000, maxBuffer: 1024 * 1024 },
      );
      if (await waitForLock(1500)) return { locked: true, method: 'keyboard' };
    } catch {
      // Report the failure below.
    }

    return { locked: false, hint: LOCK_HINT };
  }

  /**
   * Ask every regular app to quit, then lock the Mac. Quit requests are
   * graceful and best-effort: an app with unsaved work may keep its save
   * dialog open. The lock still happens, and failure to lock is reported
   * instead of pretending it succeeded.
   */
  async closeAllAndLock() {
    let requested = [];
    let refused = [];
    try {
      const { stdout } = await execFileAsync(
        OSASCRIPT,
        ['-l', 'JavaScript', '-e', CLOSE_ALL_SCRIPT],
        { timeout: 15000, maxBuffer: 1024 * 1024 },
      );
      const result = JSON.parse(stdout || '{}');
      requested = Array.isArray(result.requested) ? result.requested : [];
      refused = Array.isArray(result.refused) ? result.refused : [];
    } catch (err) {
      throw new MacDockError(
        'CLOSE_ALL_FAILED',
        'macOS could not ask your apps to quit.',
        500,
        String(err.stderr || err.message || '').trim().slice(0, 300),
      );
    }

    // Request the lock from a detached process as well: if an app being quit
    // also hosts this server (Terminal running `npm start`), the server can
    // disappear before it reaches lockScreen().
    this.#spawnDetachedLock(800);

    let locked = false;
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      if (await this.#screenIsLocked()) {
        locked = true;
        break;
      }
      await delay(200);
    }
    if (locked) return { requested, refused, locked: true, method: 'login-framework' };

    // The detached request did not take; try the fallbacks in this process.
    const lock = await this.lockScreen();
    return { requested, refused, ...lock };
  }
}

function parseVolume(output) {
  const match = /(-?\d+)\s*,\s*(true|false)/i.exec(String(output || ''));
  if (!match) {
    throw new MacDockError('VOLUME_PARSE_FAILED', 'Could not read the Mac volume.', 500);
  }
  return {
    level: Math.max(0, Math.min(100, Number(match[1]))),
    muted: match[2].toLowerCase() === 'true',
  };
}

module.exports = {
  AppCatalog,
  APP_ID_RE,
  BUNDLE_ID_RE,
  ICON_SIZE,
  AUTOMATION_HINT,
  parseVolume,
};
