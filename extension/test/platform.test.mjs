// Shared/platform split (docs/12, D51).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { mergeManifest, layerFiles } from "../build.mjs";
import { createPipeline } from "../src/shared/lib/pipeline.js";

const here = dirname(fileURLToPath(import.meta.url));
const shared = join(here, "..", "src", "shared");

// ---------- build ----------

test("platform manifest adds permissions and sets the version", () => {
  const m = mergeManifest({ name: "T", permissions: ["tabs", "storage"] }, { version: "1.0", permissions: ["nativeMessaging", "tabs"] });
  assert.equal(m.version, "1.0");
  assert.deepEqual(m.permissions, ["tabs", "storage", "nativeMessaging"]);
});

test("version must come from the platform manifest only", () => {
  assert.throws(() => mergeManifest({ name: "T" }, {}), /must set version/);
  assert.throws(() => mergeManifest({ version: "1" }, { version: "1" }), /must not set version/);
});

test("a file in both shared and platform stops the build", () => {
  const d = mkdtempSync(join(tmpdir(), "tabitis-layer-"));
  try {
    for (const p of ["s/lib", "p/lib"]) mkdirSync(join(d, p), { recursive: true });
    writeFileSync(join(d, "s/lib/a.js"), ""); writeFileSync(join(d, "p/lib/b.js"), "");
    assert.deepEqual(layerFiles(join(d, "s"), join(d, "p")), ["lib/a.js", "lib/b.js"]);
    writeFileSync(join(d, "p/lib/a.js"), "");
    assert.throws(() => layerFiles(join(d, "s"), join(d, "p")), /lib\/a\.js exists in both/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("shared manifest asks for nothing desktop-only", () => {
  const base = JSON.parse(readFileSync(join(shared, "manifest.base.json"), "utf8"));
  for (const p of ["nativeMessaging", "bookmarks", "history", "webRequest"]) assert.ok(!base.permissions.includes(p), p);
  for (const k of ["version", "action", "chrome_url_overrides", "commands", "background"]) assert.ok(!(k in base), k);
});

// Shared code must run where these APIs don't exist (Firefox for Android).
// A use is allowed only behind a guard on the same line: `if (api.windows)`.
test("shared code uses no desktop-only API unguarded", () => {
  const banned = /\b(?:api|browser|chrome)\.(windows|bookmarks|history|commands|webRequest|sessions|sidebarAction|menus|contextMenus|omnibox|action|browserAction)\b|connectNative|sendNativeMessage/g;
  const walk = (d) => readdirSync(d).flatMap((n) => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]);
  const bad = [];
  for (const f of walk(shared).filter((f) => f.endsWith(".js"))) {
    readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
      for (const m of line.matchAll(banned)) {
        const guard = m[1] && new RegExp(`if \\((?:api|browser|chrome)\\.${m[1]}\\)`).test(line);
        if (!guard) bad.push(`${f.slice(shared.length + 1)}:${i + 1}: ${m[0]}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});

// ---------- shared pipeline ----------

function fakeApi(local = {}) {
  const store = { ...local };
  return {
    runtime: {},
    storage: { local: {
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in store).map((k) => [k, store[k]])),
      set: async (o) => { Object.assign(store, o); },
    } },
    tabs: { query: async () => [] },
    _local: store,
  };
}
function fakeStore(policy = { level: "full", urlNorm: "n" }) {
  const calls = [];
  return {
    calls,
    request: async (type, data) => { calls.push(["request", type, data]); if (policy instanceof Error) throw policy; return policy; },
    deliver: async (type, data) => { calls.push(["deliver", type, data]); return { ok: true }; },
  };
}
const tab = { id: 7, incognito: false };

test("page load asks the store for policy, then a capture is a visit", async () => {
  const api = fakeApi({ browser: "Firefox", label: "Laptop" });
  const store = fakeStore();
  const p = createPipeline({ api, store });
  const pol = await p.onPageLoaded({ url: "https://a.example/", navType: "navigate" }, tab);
  assert.equal(pol.visit, "open");
  await p.onCapture({ url: "https://a.example/", title: "A", text: "hello", trigger: "load" }, tab);
  const [kind, type, data] = store.calls.at(-1);
  assert.equal(kind, "deliver"); assert.equal(type, "capture");
  assert.equal(data.visit, "open"); assert.equal(data.browser, "Laptop"); assert.equal(data.tabKey, "7");
});

test("store unreachable: page is still captured in full (offline policy)", async () => {
  const p = createPipeline({ api: fakeApi({ browser: "Firefox", label: "L" }), store: fakeStore(new Error("down")) });
  const pol = await p.onPageLoaded({ url: "https://a.example/", navType: "navigate" }, tab);
  assert.equal(pol.level, "full"); assert.equal(pol.offline, true);
});

test("paused and private tabs record nothing", async () => {
  const api = fakeApi({ browser: "Firefox", label: "L" });
  const store = fakeStore();
  const p = createPipeline({ api, store });
  assert.equal((await p.onCapture({ url: "https://a/", trigger: "load" }, { id: 1, incognito: true })).skipped, true);
  await p.pause(60);
  assert.equal((await p.onPageLoaded({ url: "https://a/" }, tab)).level, "skip");
  assert.equal((await p.onCapture({ url: "https://a/", trigger: "load" }, tab)).skipped, true);
  assert.equal(store.calls.length, 0);
});

test("a flag carries no visit and calls the platform hook", async () => {
  const api = fakeApi({ browser: "Firefox", label: "L" });
  const store = fakeStore();
  const flagged = [];
  const p = createPipeline({ api, store, hooks: { onFlagged: (id) => flagged.push(id) } });
  await p.onPageLoaded({ url: "https://a.example/?ssn=x", navType: "navigate" }, tab);
  await p.onFlag({ urlStripped: "https://a.example/", reasons: ["id"] }, tab);
  assert.deepEqual(flagged, [7]);
  const [, type, data] = store.calls.at(-1);
  assert.equal(type, "flag"); assert.equal(data.urlStripped, "https://a.example/");
  // the pending visit was dropped (C03): a later capture of that load isn't a visit
  await p.onCapture({ url: "https://a.example/?ssn=x", trigger: "load" }, tab);
  assert.equal(store.calls.at(-1)[2].visit, "none");
});

test("tabs the add-on opened itself are never visits", async () => {
  const p = createPipeline({ api: fakeApi({ browser: "Firefox", label: "L" }), store: fakeStore(), hooks: { isQuietTab: (id) => id === 7 } });
  assert.equal((await p.onPageLoaded({ url: "https://a.example/", navType: "navigate" }, tab)).visit, "guide-import");
});

test("pause notifies the platform", async () => {
  let n = 0;
  const api = fakeApi({ browser: "Firefox", label: "L" });
  const p = createPipeline({ api, store: fakeStore(), hooks: { onPauseChange: () => n++ } });
  await p.pause(10); await p.pause(0);
  assert.equal(n, 2);
  assert.equal(api._local.pausedUntil, 0);
});

test("unknown content messages are not pipeline steps", () => {
  const p = createPipeline({ api: fakeApi(), store: fakeStore() });
  assert.equal(p.handleContentMessage({ t: "nope" }, tab), undefined);
});
