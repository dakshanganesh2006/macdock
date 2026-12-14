'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { AtomicJsonFile } = require('./state');

const MAX_DEVICES = 100;
const DEVICE_RE = /^[a-f0-9]{32}$/;

/**
 * A paired phone gets a long random device key. That key is embedded in the
 * /d/<key> URL, so Add to Home Screen keeps working even when iOS does not
 * share Safari's cookies or localStorage with the standalone web app.
 */
class DeviceStore {
  constructor(dataDir) {
    this.file = new AtomicJsonFile(path.join(dataDir, 'devices.json'));
    this.devices = new Map();
  }

  async load() {
    const data = await this.file.read(null);
    const list = Array.isArray(data?.devices) ? data.devices : [];
    for (const device of list) {
      if (!device || !DEVICE_RE.test(device.id || '')) continue;
      this.devices.set(device.id, {
        id: device.id,
        createdAt: typeof device.createdAt === 'string' ? device.createdAt : new Date().toISOString(),
        label: typeof device.label === 'string' ? device.label.slice(0, 60) : 'Phone',
      });
    }
    return this.devices.size;
  }

  async create(label = 'Phone') {
    const id = crypto.randomBytes(16).toString('hex');
    this.devices.set(id, {
      id,
      createdAt: new Date().toISOString(),
      label: String(label || 'Phone').slice(0, 60),
    });
    await this.#persist();
    return id;
  }

  has(id) {
    return DEVICE_RE.test(String(id || '')) && this.devices.has(id);
  }

  async #persist() {
    let list = [...this.devices.values()];
    if (list.length > MAX_DEVICES) {
      list = list
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .slice(list.length - MAX_DEVICES);
      this.devices = new Map(list.map((device) => [device.id, device]));
    }
    await this.file.write({ version: 1, devices: list });
  }
}

module.exports = { DeviceStore, DEVICE_RE, MAX_DEVICES };
