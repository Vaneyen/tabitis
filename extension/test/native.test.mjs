import { test } from "node:test";
import assert from "node:assert/strict";
import { Native, versionAtLeast, MIN_HELPER_VERSION, HelperOutdated } from "../src/desktop/lib/native.js";

test("versionAtLeast compares numerically, dev builds count as new enough", () => {
  assert.equal(versionAtLeast("0.2.0", "0.2.0"), true);
  assert.equal(versionAtLeast("0.2.2", "0.2.0"), true);
  assert.equal(versionAtLeast("0.10.0", "0.9.5"), true);
  assert.equal(versionAtLeast("0.2", "0.2.0"), true);
  assert.equal(versionAtLeast("0.1.9", "0.2.0"), false);
  assert.equal(versionAtLeast("0.2.0", "0.3.0"), false);
  assert.equal(versionAtLeast("dev", "9.9.9"), true);
});

// Fake browser: a native port whose hello reports helperVersion, plus storage.
function fakeApi(helperVersion) {
  const store = {};
  const sent = [];
  return {
    sent, store,
    runtime: {
      lastError: null,
      connectNative() {
        const listeners = [];
        return {
          onMessage: { addListener: (f) => listeners.push(f) },
          onDisconnect: { addListener() {} },
          postMessage(m) {
            sent.push(m.type);
            const data = m.type === "hello" ? { helperVersion, protocol: 1, schema: 5 } : { stored: true };
            setTimeout(() => listeners.forEach((f) => f({ id: m.id, ok: true, data })), 0);
          },
          disconnect() {},
        };
      },
    },
    storage: { local: {
      get: async (k) => ({ [k]: store[k] }),
      set: async (o) => Object.assign(store, o),
    } },
  };
}

test("a new-enough helper is used normally", async () => {
  const api = fakeApi(MIN_HELPER_VERSION);
  const n = new Native(api, async () => ({}));
  const r = await n.deliver("capture", { url: "https://a.example.test/" });
  assert.equal(r.ok, true);
  assert.equal(r.queued, undefined);
  assert.deepEqual(api.sent, ["hello", "capture"]);
  n.disconnect();
});

test("an outdated helper: captures queue and lastError says which helper to install (D50)", async () => {
  const api = fakeApi("0.0.1");
  const n = new Native(api, async () => ({}));
  await assert.rejects(n.ensureHello(), HelperOutdated);
  const r = await n.deliver("capture", { url: "https://a.example.test/" });
  assert.equal(r.queued, true);
  assert.equal((await n.queueStats()).length, 1);
  assert.ok(!api.sent.includes("capture"), "nothing is sent to an outdated helper");
  assert.ok(n.lastError.includes(`needs helper ${MIN_HELPER_VERSION} or newer (this machine has 0.0.1)`), n.lastError);
  assert.match(n.lastError, /Install\.cmd/);
  assert.equal(await n.flush(), 0, "flush keeps the queue while the helper is outdated");
  assert.equal((await n.queueStats()).length, 1);
  n.disconnect();
});
