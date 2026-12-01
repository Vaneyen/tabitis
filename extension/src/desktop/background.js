// Tabitis desktop background (service worker on Chromium, event page on Firefox).
// The page pipeline is shared (shared/lib/pipeline.js); this file wires it to
// the helper and adds the desktop-only features (docs/12).
import { Native, HelperError } from "./lib/native.js";
import { Crawler } from "./lib/crawler.js";
import { bookmarksToGuides, prioritise, bookmarksHtml } from "./lib/bookmarks.js";
import { createPipeline, isWeb } from "./lib/pipeline.js";

const api = globalThis.browser ?? globalThis.chrome;
const EXT_VERSION = api.runtime.getManifest().version;
const CONTENT_FILES = ["lib/pii.js", "lib/extract.js", "lib/atlassian.js", "content.js"];

const native = new Native(api, async () => {
  const s = await settings();
  return { browser: s.browser, label: s.label, extVersion: EXT_VERSION };
});
native.onQueueChange = (n) => setBadge(n);
const crawler = new Crawler(api, native);
const crawlerReady = crawler.restore();
const quietTabs = new Set(); // tabs Tabitis opened itself (re-import), never counted as visits

const pipeline = createPipeline({
  api,
  store: native,
  hooks: {
    ready: crawlerReady,
    isQuietTab: (tabId) => crawler.isCrawlTab(tabId) || quietTabs.has(tabId),
    onCaptured: (tabId, info) => crawler.onCaptured(tabId, info),
    onFlagged: (tabId) => crawler.onFlagged(tabId),
    onPauseChange: () => setBadge(),
  },
});
const { settings, pause, ensureSessionInit, markViewed } = pipeline;
pipeline.listen();

async function setBadge(queueLen) {
  if (queueLen === undefined) queueLen = (await native.queueStats()).length;
  const s = await settings();
  const paused = s.pausedUntil && s.pausedUntil > Date.now();
  const text = queueLen > 0 ? "!" : paused ? "II" : "";
  try {
    await api.action.setBadgeText({ text });
    await api.action.setBadgeBackgroundColor({ color: queueLen > 0 ? "#c62828" : "#6d6d6d" });
  } catch (_) {}
}

// Window focus counts as viewing its active tab (desktop: Android has no windows API).
api.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === api.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await api.tabs.query({ active: true, windowId });
    markViewed(tab);
  } catch (_) {}
});

// ---------- bookmarks (B01-B05) ----------

let bookmarkImporting = false;
if (api.bookmarks.onImportBegan) api.bookmarks.onImportBegan.addListener(() => { bookmarkImporting = true; });
if (api.bookmarks.onImportEnded) api.bookmarks.onImportEnded.addListener(() => { bookmarkImporting = false; });

async function folderTitle(parentId) {
  try { const [p] = await api.bookmarks.get(parentId); return p ? p.title : ""; } catch (_) { return ""; }
}

api.bookmarks.onCreated.addListener(async (_id, node) => {
  if (!isWeb(node.url)) return;
  native.deliver("bookmark", { url: node.url, title: node.title, event: "added", folder: await folderTitle(node.parentId),
    at: node.dateAdded || Date.now(), source: bookmarkImporting ? "import" : "event" });
});
api.bookmarks.onRemoved.addListener((_id, info) => {
  const walk = (n) => {
    if (!n) return;
    if (isWeb(n.url)) native.deliver("bookmark", { url: n.url, title: n.title, event: "removed", at: Date.now(), source: "event" });
    (n.children || []).forEach(walk);
  };
  walk(info.node);
});
api.bookmarks.onMoved.addListener(async (id, info) => {
  try {
    const [n] = await api.bookmarks.get(id);
    if (n && isWeb(n.url)) native.deliver("bookmark", { url: n.url, title: n.title, event: "moved", folder: await folderTitle(info.parentId), at: Date.now(), source: "event" });
  } catch (_) {}
});

// ---------- install: import bookmarks, history, open tabs (R01) ----------

async function setImport(state) {
  await api.storage.local.set({ importState: { ...state, at: Date.now() } });
}

async function injectInto(tab, trigger) {
  await api.scripting.executeScript({ target: { tabId: tab.id }, func: (t) => { window.__tabitisTrigger = t; }, args: [trigger] });
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_FILES });
}

async function captureOpenTabs(trigger) {
  const s = await settings();
  const tabs = (await api.tabs.query({})).filter((t) => isWeb(t.url) && !t.incognito);
  let done = 0;
  for (const tab of tabs) {
    try {
      if (tab.discarded || tab.status === "unloaded") throw new Error("discarded");
      await injectInto(tab, trigger);
    } catch (_) {
      // Discarded/unscriptable tab: keep URL + title (R01).
      if (trigger === "import") {
        await native.deliver("capture", { url: tab.url, title: tab.title || "", trigger: "import", visit: "open", at: Date.now(), browser: s.label });
      }
    }
    done++;
    if (trigger === "import" && done % 10 === 0) await setImport({ phase: "tabs", done, total: tabs.length });
  }
  return tabs.length;
}

async function importEverything() {
  try {
    await setImport({ phase: "bookmarks", done: 0 });
    const items = [];
    const walk = (n, folder) => {
      if (isWeb(n.url)) items.push({ url: n.url, title: n.title, folder, at: n.dateAdded });
      (n.children || []).forEach((c) => walk(c, n.title || folder));
    };
    (await api.bookmarks.getTree()).forEach((n) => walk(n, ""));
    let i = 0;
    for (const b of items) {
      await native.deliver("bookmark", { url: b.url, title: b.title, event: "added", folder: b.folder, at: b.at || Date.now(), source: "import" });
      if (++i % 50 === 0) await setImport({ phase: "bookmarks", done: i, total: items.length });
    }

    await setImport({ phase: "history", done: 0 });
    const hist = (await api.history.search({ text: "", startTime: 0, maxResults: 1000000 })).filter((h) => isWeb(h.url));
    for (let j = 0; j < hist.length; j += 500) {
      const batch = hist.slice(j, j + 500).map((h) => ({ url: h.url, title: h.title || "", lastVisit: Math.round(h.lastVisitTime || 0), visitCount: h.visitCount || 0 }));
      await native.deliver("import_history", { items: batch });
      await setImport({ phase: "history", done: Math.min(j + 500, hist.length), total: hist.length });
    }

    const n = await captureOpenTabs("import");
    await setImport({ phase: "done", bookmarks: items.length, history: hist.length, tabs: n });
  } catch (e) {
    await setImport({ phase: "error", error: String(e && e.message || e) });
  }
}

api.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    await api.storage.local.set({ installedAt: Date.now() });
    await pipeline.startFreshSession();
    await settings();
    importEverything();
  } else if (details.reason === "update") {
    captureOpenTabs("reinject"); // E24: old content scripts are orphaned after an update
  }
  setupAlarms();
});

api.runtime.onStartup.addListener(async () => {
  ensureSessionInit(); setupAlarms(); native.flush().catch(() => {});
  await crawlerReady;
  await crawler.requeueActive(); // the capture window didn't survive the restart (G06)
  crawler.pump();
});

// ---------- alarms: queue flush, daily reconcile (R03) ----------

function setupAlarms() {
  api.alarms.create("flush", { periodInMinutes: 1 });
  api.alarms.create("reconcile", { periodInMinutes: 60 });
  api.alarms.create("crawl", { periodInMinutes: 1 });
}

function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function reconcile(force) {
  const { lastReconcileDay, installedAt, pauseLog = [] } = await api.storage.local.get(["lastReconcileDay", "installedAt", "pauseLog"]);
  const today = localDay();
  if (!force && lastReconcileDay === today) return null;
  if ((await native.queueStats()).length > 0) return null; // wait until the queue drains
  const end = Date.now() - 10 * 60 * 1000; // give in-flight captures time to land
  const start = Math.max(end - 24 * 60 * 60 * 1000, installedAt || 0);
  if (start >= end) return null;
  const hist = await api.history.search({ text: "", startTime: start, endTime: end, maxResults: 100000 });
  const inPause = (t) => pauseLog.some(([a, b]) => t >= a && t <= (b || Date.now()));
  const items = hist.filter((h) => isWeb(h.url) && !inPause(h.lastVisitTime)).map((h) => ({ url: h.url, lastVisit: Math.round(h.lastVisitTime) }));
  const s = await settings();
  const r = await native.request("reconcile", { browser: s.label, day: today, items });
  await api.storage.local.set({ lastReconcileDay: today });
  return r;
}

api.alarms.onAlarm.addListener((a) => {
  if (a.name === "flush") native.flush().then(() => setBadge()).catch(() => {});
  if (a.name === "reconcile") reconcile(false).catch(() => {});
  if (a.name === "crawl") crawlerReady.then(() => crawler.pump()).catch(() => {});
});

// ---------- popup actions ----------

async function captureTabForKeep(tab) {
  if (!isWeb(tab.url) || tab.incognito) return { kept: false, reason: "not-web" };
  const s = await settings();
  const shallow = () => native.deliver("capture", { url: tab.url, title: tab.title || "", trigger: "manual", visit: "none", at: Date.now(), browser: s.label })
    .then((r) => ({ kept: r.ok, shallow: true }));
  if (tab.discarded || tab.status === "unloaded") return shallow();
  let r;
  try { r = await api.tabs.sendMessage(tab.id, { t: "capture_now" }); }
  catch (_) {
    try { await injectInto(tab, "reinject"); await new Promise((res) => setTimeout(res, 800)); r = await api.tabs.sendMessage(tab.id, { t: "capture_now" }); }
    catch (_) { return shallow(); }
  }
  if (!r) return shallow();
  if (r.skipped && (r.level === "ignore" || r.level === "reject")) return { kept: false, reason: "ignored-site", close: true };
  if (r.skipped) return shallow();
  return { kept: r.ok !== false, queued: !!r.queued };
}

async function closeAndKeep(scope, note) {
  const [active] = await api.tabs.query({ active: true, currentWindow: true });
  if (!active) return { closed: 0, failed: 0 };
  const tabs = scope === "window" ? await api.tabs.query({ windowId: active.windowId }) : [active];
  const toClose = [];
  let failed = 0, kept = 0, skipped = 0;
  for (const tab of tabs) {
    if (!isWeb(tab.url)) { if (scope === "window") toClose.push(tab.id); continue; }
    const r = await captureTabForKeep(tab);
    if (r.kept) {
      kept++;
      toClose.push(tab.id);
      if (scope === "tab" && note) await native.deliver("note", { url: tab.url, note });
    } else if (r.close) { skipped++; toClose.push(tab.id); }
    else failed++;
  }
  if (toClose.length) await api.tabs.remove(toClose);
  return { kept, skipped, failed, closed: toClose.length };
}

async function extStatus() {
  const s = await settings();
  let helper = null, error = "";
  try { helper = await native.ensureHello(); } catch (e) { error = e.message || String(e); }
  let hostAccess = true;
  try { hostAccess = await api.permissions.contains({ origins: ["http://*/*", "https://*/*"] }); } catch (_) {}
  return {
    connected: !!helper, helper, error: error || native.lastError, queue: await native.queueStats(),
    label: s.label, browser: s.browser, pausedUntil: s.pausedUntil || 0, importState: s.importState || null,
    extVersion: EXT_VERSION, hostAccess,
  };
}

// Helper calls the extension's own pages may make (newtab, popup).
const PAGE_CALLS = new Set(["search", "recent", "frequent", "status", "flagged_list", "flag_resolve", "rules_list",
  "rule_set", "rule_delete", "forget_page", "forget_site", "note", "export_settings", "import_settings",
  "guide_create", "guide_list", "guide_get", "guide_save", "guide_add_item", "guide_diff", "guide_merge", "guide_history",
  "guide_restore", "guide_export", "guide_delete", "guide_find", "guide_cleanup", "guide_item_url"]);

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromExtPage = sender.url && sender.url.startsWith(api.runtime.getURL(""));
  const fromContent = !!sender.tab && !fromExtPage && sender.frameId === 0;
  const reply = (p) => { p.then(sendResponse, (e) => sendResponse({ ok: false, error: e instanceof HelperError ? e.code : String(e.message || e) })); return true; };

  if (fromContent) {
    const step = pipeline.handleContentMessage(msg, sender.tab);
    return step ? reply(step) : undefined;
  }
  if (!fromExtPage) return;
  switch (msg.t) {
    case "helper":
      if (!PAGE_CALLS.has(msg.type)) return reply(Promise.reject(new Error("not allowed")));
      return reply(native.request(msg.type, msg.data || {}).then((data) => ({ ok: true, data })));
    case "ext_status": return reply(extStatus());
    case "set_label": return reply(api.storage.local.set({ label: String(msg.label || "").slice(0, 40) || "Browser" }).then(() => { native.disconnect(); return { ok: true }; }));
    case "close_keep": return reply(closeAndKeep(msg.scope, msg.note));
    case "pause": return reply(pause(msg.minutes).then(() => ({ ok: true })));
    case "reconcile_now": return reply(reconcile(true));
    case "stop_tab": return reply(api.tabs.sendMessage(msg.tabId, { t: "stop" }).catch(() => ({ ok: false })));
    case "reimport": return reply(importEverything().then(() => ({ ok: true })));
    case "import_page": return reply(importPage(msg.tabId, msg.kind === "page" ? "page" : "guide"));
    case "open_and_parse": return reply(openAndParse(msg.url, msg.kind || "guide"));
    case "crawl_start": return reply(crawlStart(msg));
    case "crawl_pause": return reply(crawler.pause().then(() => crawler.status()));
    case "crawl_resume": return reply(crawler.resume().then(() => crawler.status()));
    case "crawl_cancel": return reply(crawler.cancel());
    case "crawl_status": return reply(crawler.status());
    case "bookmarks_import": bookmarksImport(); return reply(Promise.resolve({ ok: true }));
    case "bookmarks_import_status": return reply(api.storage.local.get("bmImport").then((r) => r.bmImport || null));
    case "bookmarks_backup": return reply(bookmarksBackup());
    case "bookmark_remove": return reply(bookmarkRemove(msg.items || []));
    case "bookmark_update": return reply(bookmarkUpdate(msg));
  }
});

// ---------- guides: capture run, page import, bookmarks (docs/10, docs/11) ----------

api.tabs.onUpdated.addListener((tabId, info) => { if (info.status === "complete") crawler.onComplete(tabId); });
api.windows.onRemoved.addListener((windowId) => crawler.onWindowRemoved(windowId));
if (api.webRequest) {
  const filter = { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] };
  try { api.webRequest.onCompleted.addListener((d) => crawler.onResponse(d), filter, ["responseHeaders"]); }
  catch (_) { api.webRequest.onCompleted.addListener((d) => crawler.onResponse(d), filter); }
  api.webRequest.onErrorOccurred.addListener((d) => crawler.onError(d), filter);
}

async function crawlStart(msg) {
  const s = await settings();
  const r = await native.request("guide_pending", { ids: msg.guideIds || [], itemIds: msg.itemIds || [], refresh: !!msg.refresh, recheckDead: !!msg.recheckDead });
  // A Recheck of chosen links (not a whole guide) goes to the front (G17).
  const front = !!(msg.itemIds && msg.itemIds.length && !(msg.guideIds && msg.guideIds.length));
  const q = await crawler.start(r.items, { label: s.label, front });
  return { ...q, front, freshMarked: r.freshMarked };
}

const PARSE_FILES = ["lib/pii.js", "lib/extract.js", "lib/guide-parse.js"];
async function parseTab(tabId, kind) {
  await api.scripting.executeScript({ target: { tabId }, files: PARSE_FILES });
  const [r] = await api.scripting.executeScript({
    target: { tabId },
    func: (k) => {
      const ex = TabitisExtract.extract(document);
      if (TabitisPII.detect(document.title + "\n" + ex.text, location.href).flagged) return { flagged: true }; // G05
      return { guide: TabitisGuide.parse(document, { url: location.href, kind: k }) };
    },
    args: [kind],
  });
  return (r && r.result) || {};
}

async function importPage(tabId, kind) {
  const tab = await api.tabs.get(tabId);
  if (!tab || tab.incognito) return { ok: false, error: "private" }; // G10
  if (!isWeb(tab.url)) return { ok: false, error: "not-web" };
  let r;
  try { r = await parseTab(tabId, kind); } catch (e) { return { ok: false, error: "unreadable" }; }
  if (r.flagged) return { ok: false, error: "flagged" };
  if (!r.guide) return { ok: false, error: "unreadable" };
  await api.storage.local.set({ pendingImport: { guide: r.guide, at: Date.now() } });
  await api.tabs.create({ url: api.runtime.getURL("guides.html#preview") });
  return { ok: true, links: r.guide.sections.reduce((n, s) => n + s.items.filter((i) => i.kind === "link").length, 0) };
}

// Re-import: open the source quietly, let it settle, parse, close.
async function openAndParse(url, kind) {
  if (!isWeb(url)) return { ok: false, error: "not-web" };
  let w;
  try { w = await api.windows.create({ url, state: "minimized", focused: false }); }
  catch (_) { w = await api.windows.create({ url }); }
  const tabId = w.tabs[0].id;
  quietTabs.add(tabId);
  try {
    await new Promise((resolve) => {
      const done = () => { api.tabs.onUpdated.removeListener(l); clearTimeout(t); setTimeout(resolve, 5000); };
      const l = (id, info) => { if (id === tabId && info.status === "complete") done(); };
      const t = setTimeout(done, 30000);
      api.tabs.onUpdated.addListener(l);
    });
    const r = await parseTab(tabId, kind);
    if (r.flagged) return { ok: false, error: "flagged" };
    return r.guide ? { ok: true, guide: r.guide } : { ok: false, error: "unreadable" };
  } catch (_) {
    return { ok: false, error: "unreadable" };
  } finally {
    quietTabs.delete(tabId);
    try { await api.windows.remove(w.id); } catch (_) {}
  }
}

async function setBm(state) { await api.storage.local.set({ bmImport: { ...state, at: Date.now() } }); }

async function bookmarksImport() {
  try {
    const s = await settings();
    const tree = await api.bookmarks.getTree();
    const gs = bookmarksToGuides(tree, s.label);
    const ids = [];
    const dates = {};
    let i = 0;
    for (const { guide, dates: d } of gs) {
      await setBm({ phase: "folders", done: i++, total: gs.length });
      Object.assign(dates, d);
      const f = await native.request("guide_find", { sourceUrl: guide.sourceUrl });
      if (!f.guideId) {
        const r = await native.request("guide_create", { guide });
        ids.push(r.guideId);
      } else {
        const diff = await native.request("guide_diff", { id: f.guideId, parsed: guide });
        const take = [...diff.added.map((x) => "add:" + x.key), ...diff.removed.map((x) => "mark:" + x.key)]; // docs/11 · Re-running
        if (take.length) await native.request("guide_merge", { id: f.guideId, revision: diff.revision, parsed: guide, take });
        ids.push(f.guideId);
      }
    }
    await setBm({ phase: "queueing", done: gs.length, total: gs.length });
    const recent = new Set((await api.history.search({ text: "", startTime: Date.now() - 90 * 24 * 60 * 60 * 1000, maxResults: 100000 })).map((h) => h.url));
    const pend = ids.length ? await native.request("guide_pending", { ids }) : { items: [], freshMarked: 0 };
    const q = await crawler.start(prioritise(pend.items, recent, dates), { label: s.label });
    await setBm({ phase: "done", folders: gs.length, queued: q.queued, freshMarked: pend.freshMarked });
  } catch (e) {
    await setBm({ phase: "error", error: String((e && e.message) || e) });
  }
}

async function bookmarksBackup() {
  const s = await settings();
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { html: bookmarksHtml(await api.bookmarks.getTree()), filename: `bookmarks-backup-${s.label.replace(/[^\w-]+/g, "_")}-${day}.html` };
}

async function bookmarkRemove(items) {
  let removed = 0, gone = 0;
  for (const it of items) {
    try { await api.bookmarks.remove(String(it.extRef)); removed++; } catch (_) { gone++; } // B05
    try { await native.request("guide_item_status", { itemId: it.itemId, status: "keep", clearExtRef: true }); } catch (_) {}
  }
  return { removed, alreadyGone: gone };
}

async function bookmarkUpdate(msg) {
  try { await api.bookmarks.update(String(msg.extRef), { url: msg.url }); }
  catch (_) { return { ok: false, error: "already-gone" }; }
  await native.request("guide_item_url", { itemId: msg.itemId, url: msg.url });
  await crawlStart({ itemIds: [msg.itemId] });
  return { ok: true };
}

api.commands && api.commands.onCommand.addListener((cmd) => {
  if (cmd === "close-and-keep") closeAndKeep("tab", "");
});

setupAlarms();
setBadge();
