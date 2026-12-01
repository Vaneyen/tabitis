// Tabitis for Android background (Firefox for Android event page). The page
// pipeline is shared (shared/lib/pipeline.js); this file wires it to the
// in-add-on database (db-worker.js) and opens the search page from the
// Extensions menu (docs/12 · Android add-on).
import { LocalStore } from "./lib/local-store.js";
import { createPipeline, isWeb } from "./lib/pipeline.js";

const api = globalThis.browser ?? globalThis.chrome;
const EXT_VERSION = api.runtime.getManifest().version;
const CONTENT_FILES = ["lib/pii.js", "lib/extract.js", "lib/atlassian.js", "content.js"];
const SEARCH_PAGE = api.runtime.getURL("newtab.html");

const store = new LocalStore(api, () => new Worker(api.runtime.getURL("db-worker.js"), { type: "module" }));
store.onQueueChange = (n) => setBadge(n);

const pipeline = createPipeline({ api, store, hooks: { onPauseChange: () => setBadge() } });
const { settings, pause, ensureSessionInit } = pipeline;
pipeline.listen();

async function setBadge(queueLen) {
  if (queueLen === undefined) queueLen = (await store.queueStats()).length;
  const s = await settings();
  const paused = s.pausedUntil && s.pausedUntil > Date.now();
  const text = queueLen > 0 ? "!" : paused ? "II" : "";
  try {
    await api.action.setBadgeText({ text });
    await api.action.setBadgeBackgroundColor({ color: queueLen > 0 ? "#c62828" : "#6d6d6d" });
  } catch (_) {}
}

// Ask the browser not to clear the database when the phone runs low on space.
async function askPersist() {
  try { if (navigator.storage && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (_) {}
}

// ---------- the search page (no new-tab override on Android) ----------

async function openSearchPage() {
  try {
    const tabs = await api.tabs.query({});
    const mine = tabs.find((t) => t.url && t.url.startsWith(SEARCH_PAGE));
    if (mine) { await api.tabs.update(mine.id, { active: true }); return; }
  } catch (_) {}
  await api.tabs.create({ url: SEARCH_PAGE });
}
api.action.onClicked.addListener(() => { openSearchPage(); });

// ---------- install, update, startup ----------

async function injectInto(tab, trigger) {
  await api.scripting.executeScript({ target: { tabId: tab.id }, func: (t) => { window.__tabitisTrigger = t; }, args: [trigger] });
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_FILES });
}

// Tabs that were open before the add-on started have no content script yet.
async function captureOpenTabs(trigger) {
  const s = await settings();
  const tabs = (await api.tabs.query({})).filter((t) => isWeb(t.url) && !t.incognito);
  for (const tab of tabs) {
    try {
      if (tab.discarded || tab.status === "unloaded") throw new Error("not loaded");
      await injectInto(tab, trigger);
    } catch (_) {
      if (trigger === "import") {
        await store.deliver("capture", { url: tab.url, title: tab.title || "", trigger: "import", visit: "open", at: Date.now(), browser: s.label });
      }
    }
  }
  return tabs.length;
}

api.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    await api.storage.local.set({ installedAt: Date.now() });
    await pipeline.startFreshSession();
    await settings();
    await askPersist();
    const n = await captureOpenTabs("import").catch(() => 0);
    await api.storage.local.set({ importState: { phase: "done", tabs: n, at: Date.now() } });
    openSearchPage();
  } else if (details.reason === "update") {
    captureOpenTabs("reinject").catch(() => {}); // E24: old content scripts are orphaned after an update
  }
  setupAlarms();
});

api.runtime.onStartup.addListener(() => {
  ensureSessionInit(); setupAlarms(); askPersist();
  store.flush().catch(() => {});
});

function setupAlarms() {
  api.alarms.create("flush", { periodInMinutes: 1 });
}
api.alarms.onAlarm.addListener((a) => {
  if (a.name === "flush") store.flush().then(() => setBadge()).catch(() => {});
});

// ---------- messages ----------

async function extStatus() {
  const s = await settings();
  let db = null, error = "";
  try { db = await store.request("ping", {}); } catch (e) { error = e.message || String(e); }
  let hostAccess = true;
  try { hostAccess = await api.permissions.contains({ origins: ["http://*/*", "https://*/*"] }); } catch (_) {}
  let persisted = null;
  try { persisted = navigator.storage ? await navigator.storage.persisted() : null; } catch (_) {}
  return {
    platform: "android", connected: !!db, helper: null, error: error || store.lastError, queue: await store.queueStats(),
    label: s.label, browser: s.browser, pausedUntil: s.pausedUntil || 0, importState: s.importState || null,
    extVersion: EXT_VERSION, hostAccess, persisted,
  };
}

// Store calls the add-on's own pages may make (the search page).
const PAGE_CALLS = new Set(["search", "recent", "frequent", "status", "flagged_list", "flag_resolve", "rules_list",
  "rule_set", "rule_delete", "forget_page", "forget_site", "note", "export_settings", "import_settings"]);

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromExtPage = sender.url && sender.url.startsWith(api.runtime.getURL(""));
  const fromContent = !!sender.tab && !fromExtPage && sender.frameId === 0;
  const reply = (p) => { p.then(sendResponse, (e) => sendResponse({ ok: false, error: e.code || String(e.message || e) })); return true; };

  if (fromContent) {
    const step = pipeline.handleContentMessage(msg, sender.tab);
    return step ? reply(step) : undefined;
  }
  if (!fromExtPage) return;
  switch (msg.t) {
    // "helper" is the search page's name for a store call (shared with desktop).
    case "helper":
      if (!PAGE_CALLS.has(msg.type)) return reply(Promise.reject(new Error("not allowed")));
      return reply(store.request(msg.type, msg.data || {}).then((data) => ({ ok: true, data })));
    case "ext_status": return reply(extStatus());
    case "set_label": return reply(api.storage.local.set({ label: String(msg.label || "").slice(0, 40) || "Browser" }).then(() => ({ ok: true })));
    case "pause": return reply(pause(msg.minutes).then(() => ({ ok: true })));
    case "stop_tab": return reply(api.tabs.sendMessage(msg.tabId, { t: "stop" }).catch(() => ({ ok: false })));
  }
});

setupAlarms();
setBadge();
store.start(); // open the database now so the first page load doesn't wait for it
