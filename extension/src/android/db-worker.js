// The Android add-on's database (docs/12 · Android add-on). Runs as a module
// Worker started by the background script, which is the only owner: the
// opfs-sahpool VFS locks the file to one context.
//
// Messages in:  { id, type, data }
// Messages out: { id, ok: true, data } or { id, ok: false, code, message }
import init from "./sqlite/index.mjs";
import { adapt } from "./lib/sqlite-adapter.js";
import { createStore, ApiError } from "./lib/store-core.js";

const DB_FILE = "/tabitis.db";

const opened = (async () => {
  const sqlite3 = await init({ print: () => {}, printErr: () => {} });
  const pool = await sqlite3.installOpfsSAHPoolVfs({ name: "tabitis" });
  const raw = new pool.OpfsSAHPoolDb(DB_FILE);
  return createStore(adapt(raw));
})();

// One request at a time, in arrival order: handlers are async (hashing) and
// must not interleave inside the store.
let chain = Promise.resolve();

self.onmessage = (ev) => {
  const { id, type, data } = ev.data || {};
  chain = chain.then(async () => {
    let store;
    try { store = await opened; }
    catch (e) { return postMessage({ id, ok: false, code: "store_unavailable", message: String((e && e.message) || e) }); }
    try {
      postMessage({ id, ok: true, data: await store.handle(type, data) });
    } catch (e) {
      postMessage({ id, ok: false, code: e instanceof ApiError ? e.code : "internal", message: String((e && e.message) || e) });
    }
  });
};
