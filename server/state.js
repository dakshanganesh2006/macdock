'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_PAGES = 10;
const MAX_PAGE_SIZE = 20;

/**
 * Serialises writes so two quick layout changes can never interleave on disk.
 */
class AtomicJsonFile {
  constructor(file) {
    this.file = file;
    this.queue = Promise.resolve();
  }

  async read(fallback) {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      if (err.code === 'ENOENT' || err instanceof SyntaxError) return fallback;
      throw err;
    }
  }

  write(value) {
    const run = async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(tmp, this.file);
      await fs.chmod(this.file, 0o600).catch(() => {});
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
}

function isAppId(value) {
  return typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
}

/**
 * Normalise pages coming from disk or the network. Empty pages are dropped,
 * duplicate app IDs are removed and overflow is truncated rather than allowing
 * a malformed file or request to wedge the UI.
 */
function normalisePages(input) {
  const pages = [];
  const seen = new Set();
  if (!Array.isArray(input)) return pages;

  for (const page of input.slice(0, MAX_PAGES)) {
    if (!Array.isArray(page)) continue;
    const clean = [];
    for (const id of page) {
      if (!isAppId(id) || seen.has(id)) continue;
      seen.add(id);
      clean.push(id);
      if (clean.length >= MAX_PAGE_SIZE) break;
    }
    if (clean.length) pages.push(clean);
  }
  return pages;
}

class LayoutStore {
  constructor(dataDir) {
    this.file = new AtomicJsonFile(path.join(dataDir, 'layout.json'));
    this.pages = [];
    this.updatedAt = null;
    this.missing = false;
  }

  async load() {
    const data = await this.file.read(null);
    if (!data || typeof data !== 'object' || !Array.isArray(data.pages)) {
      this.pages = [];
      this.updatedAt = null;
      this.missing = true;
      return this.snapshot();
    }
    this.pages = normalisePages(data.pages);
    this.updatedAt = typeof data.updatedAt === 'string' ? data.updatedAt : null;
    this.missing = false;
    return this.snapshot();
  }

  snapshot() {
    return {
      version: 1,
      pages: this.pages.map((page) => page.slice()),
      updatedAt: this.updatedAt,
    };
  }

  async setPages(input) {
    this.pages = normalisePages(input);
    this.updatedAt = new Date().toISOString();
    await this.file.write(this.snapshot());
    return this.snapshot();
  }
}

module.exports = {
  AtomicJsonFile,
  LayoutStore,
  normalisePages,
  isAppId,
  MAX_PAGES,
  MAX_PAGE_SIZE,
};
