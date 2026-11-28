// Native-messaging client with an offline queue (docs/09, edge case H01).

export const HOST = "tabitis.helper";
const IDLE_MS = 60 * 1000;
const TIMEOUT_MS = 15 * 1000;
const QUEUE_MAX_BYTES = 50 * 1024 * 1024;
const QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export class HelperError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export class TransportError extends Error {}

// The oldest helper this extension works with (docs/06 D50). Helper and
// extension version independently; raise this only when the extension starts
// relying on something a newer helper adds.
export const MIN_HELPER_VERSION = "0.2.0";

// The helper is too old for this extension. A TransportError, so captures
// queue (nothing lost for 7 days) until the helper is updated.
export class HelperOutdated extends TransportError {}

// "1.10.0" >= "1.9.2"; a non-numeric version (a dev build) counts as new enough.
export function versionAtLeast(have, need) {
  if (!/^\d+(\.\d+)*$/.test(String(have || ""))) return true;
  const a = String(have).split(".").map(Number), b = String(need).split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

export function outdatedMessage(have, need) {
  return `This version of Tabitis needs helper ${need} or newer (this machine has ${have}). Run Install.cmd from the latest release zip, then restart the browser.`;
}

export class Native {
  constructor(api, helloData) {
    this.api = api;
    this.helloData = helloData; // async () => ({browser, label, extVersion})
    this.port = null;
    this.pending = new Map();
    this.seq = 0;
    this.idle = null;
    this.helloPromise = null;
    this.info = null;
    this.lastError = "";
    this.queueLock = Promise.resolve();
  }

  get connected() { return !!this.port && !!this.info; }

  connect() {
    if (this.port) return;
    const port = this.api.runtime.connectNative(HOST);
    this.port = port;
    port.onMessage.addListener((msg) => {
      const p = this.pending.get(String(msg && msg.id));
      if (!p) return;
      this.pending.delete(String(msg.id));
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.data || {});
      else p.reject(new HelperError(msg.error?.code || "error", msg.error?.message || "helper error"));
    });
    port.onDisconnect.addListener(() => {
      const err = (this.api.runtime.lastError && this.api.runtime.lastError.message) || (port.error && port.error.message) || "helper disconnected";
      if (this.port === port) { this.port = null; this.helloPromise = null; this.info = null; }
      if (this.pending.size) this.lastError = err;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new TransportError(err)); }
      this.pending.clear();
    });
  }

  touchIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.disconnect(), IDLE_MS);
  }

  disconnect() {
    clearTimeout(this.idle);
    if (this.port) { try { this.port.disconnect(); } catch (_) {} }
    this.port = null; this.helloPromise = null; this.info = null;
  }

  raw(type, data) {
    try { this.connect(); } catch (e) { return Promise.reject(new TransportError(String(e.message || e))); }
    const id = String(++this.seq);
    const port = this.port;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TransportError("helper timed out"));
      }, TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try { port.postMessage({ v: 1, id, type, data: data || {} }); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(new TransportError(String(e.message || e))); }
      this.touchIdle();
    });
  }

  async ensureHello() {
    if (!this.helloPromise) {
      this.helloPromise = (async () => {
        const info = await this.raw("hello", await this.helloData());
        if (!versionAtLeast(info.helperVersion, MIN_HELPER_VERSION)) {
          throw new HelperOutdated(outdatedMessage(info.helperVersion || "unknown", MIN_HELPER_VERSION));
        }
        this.info = info;
        this.lastError = "";
        return info;
      })().catch((e) => { this.helloPromise = null; if (e instanceof HelperOutdated) this.lastError = e.message; throw e; });
    }
    return this.helloPromise;
  }

  // request: throws HelperError (helper said no) or TransportError (unreachable).
  async request(type, data) {
    await this.ensureHello();
    try {
      return await this.raw(type, data);
    } catch (e) {
      if (e instanceof TransportError) this.lastError = e.message;
      throw e;
    }
  }

  // deliver: like request, but transport failures go to the offline queue.
  async deliver(type, data) {
    try {
      const r = await this.request(type, data);
      this.flush(); // opportunistic
      return { ok: true, data: r };
    } catch (e) {
      if (e instanceof HelperError && e.code !== "store_unavailable" && e.code !== "internal") {
        return { ok: false, error: e.code };
      }
      await this.enqueue(type, data);
      return { ok: true, queued: true };
    }
  }

  withQueue(fn) {
    const next = this.queueLock.then(fn, fn);
    this.queueLock = next.catch(() => {});
    return next;
  }

  async loadQueue() {
    const { queue = [] } = await this.api.storage.local.get("queue");
    return queue;
  }

  async saveQueue(q) {
    await this.api.storage.local.set({ queue: q });
    this.onQueueChange && this.onQueueChange(q.length);
  }

  enqueue(type, data) {
    return this.withQueue(async () => {
      let q = await this.loadQueue();
      const now = Date.now();
      const size = JSON.stringify(data).length;
      q.push({ type, data, at: now, size });
      q = q.filter((x) => now - x.at < QUEUE_MAX_AGE_MS);
      let total = q.reduce((s, x) => s + x.size, 0);
      while (total > QUEUE_MAX_BYTES && q.length > 1) total -= q.shift().size; // oldest dropped first
      await this.saveQueue(q);
    });
  }

  flush() {
    return this.withQueue(async () => {
      let q = await this.loadQueue();
      if (!q.length) return 0;
      let sent = 0;
      while (q.length) {
        try {
          await this.request(q[0].type, q[0].data);
        } catch (e) {
          if (e instanceof TransportError) break;
          // helper rejected this item for good: drop it
        }
        q.shift();
        sent++;
      }
      await this.saveQueue(q);
      return sent;
    });
  }

  async queueStats() {
    const q = await this.loadQueue();
    return { length: q.length, bytes: q.reduce((s, x) => s + x.size, 0) };
  }
}
