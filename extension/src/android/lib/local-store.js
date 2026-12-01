// The store the shared pipeline talks to on Android (docs/12 · The store
// seam): the same request/deliver interface as the desktop helper client
// (desktop/lib/native.js), answered by the database worker inside the add-on.
//
// deliver() never loses a record: if the database can't be opened (rare:
// storage evicted or locked), records wait in storage.local and are retried.

export const QUEUE_MAX_BYTES = 5 * 1024 * 1024;
export const QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CALL_TIMEOUT_MS = 30000;

export class StoreError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}
const TRANSIENT = new Set(["store_unavailable", "internal", "timeout"]);

export class LocalStore {
  // makeWorker: () => Worker-like ({ postMessage, onmessage, onerror, terminate })
  constructor(api, makeWorker) {
    this.api = api;
    this.makeWorker = makeWorker;
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
    this.queueLock = Promise.resolve();
    this.lastError = "";
    this.onQueueChange = null;
  }

  start() {
    if (this.worker) return this.worker;
    const w = this.makeWorker();
    w.onmessage = (ev) => {
      const m = ev.data || {};
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) { this.lastError = ""; p.resolve(m.data); }
      else {
        if (TRANSIENT.has(m.code)) this.lastError = m.message || m.code;
        p.reject(new StoreError(m.code, m.message));
      }
    };
    w.onerror = (ev) => {
      // The worker failed to load: fail everything waiting and start again next call.
      const msg = String((ev && ev.message) || "database worker failed");
      this.lastError = msg;
      try { ev && ev.preventDefault && ev.preventDefault(); } catch (_) {}
      this.reset(new StoreError("store_unavailable", msg));
    };
    this.worker = w;
    return w;
  }

  reset(err) {
    try { this.worker && this.worker.terminate(); } catch (_) {}
    this.worker = null;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  request(type, data) {
    const w = this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.lastError = "the database did not answer";
        reject(new StoreError("timeout", this.lastError));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      w.postMessage({ id, type, data: data || {} });
    });
  }

  async deliver(type, data) {
    try {
      const r = await this.request(type, data);
      this.flush().catch(() => {}); // opportunistic
      return { ok: true, data: r };
    } catch (e) {
      if (e instanceof StoreError && !TRANSIENT.has(e.code)) return { ok: false, error: e.code };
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
      const q = await this.loadQueue();
      if (!q.length) return 0;
      let sent = 0;
      while (q.length) {
        try { await this.request(q[0].type, q[0].data); }
        catch (e) { if (!(e instanceof StoreError) || TRANSIENT.has(e.code)) break; } // rejected for good: drop it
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
