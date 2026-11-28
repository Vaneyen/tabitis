// Guide / bookmark capture run (docs/10 · Opening and capturing, docs/11).
// Opens links in one minimised background window, 3 at a time and at most one
// per host, waits for the page to settle, captures it as a `guide-import`
// visit, classifies dead links (lib/linkcheck.js), closes the tab.
// State lives in storage.local so a service-worker restart or a browser
// restart carries on where it stopped (G06).
import { classifyLoad, isLoginUrl } from "./linkcheck.js";

const CONCURRENCY = 3;
const SETTLE_MS = 5000;
const TIMEOUT_MS = 30000;
// A sign-in page that the browser can get past on its own (Microsoft or Google
// single sign-on with an existing session) redirects back within a few seconds.
// Wait this long, from the tab opening, before calling a link "needs sign-in".
const LOGIN_GRACE_MS = 20000;
const STUCK_MS = TIMEOUT_MS + LOGIN_GRACE_MS + 15000;
const ASK_OVER = 100; // G13: a single guide import over this asks first (the UI does the asking)

// Adds items to a capture queue. New items go to the back, or with front=true
// to the front, where items already waiting are moved up too. Items already
// open in a tab are left alone. Returns the new queue and the newly added items.
export function mergeQueue(queue, activeIds, items, front = false) {
  const active = new Set(activeIds);
  const waiting = new Set(queue.map((q) => q.itemId));
  const add = items.filter((i) => !active.has(i.itemId) && !waiting.has(i.itemId));
  if (!front) return { queue: [...queue, ...add], add };
  const picked = items.filter((i) => !active.has(i.itemId));
  const ids = new Set(picked.map((i) => i.itemId));
  return { queue: [...picked, ...queue.filter((q) => !ids.has(q.itemId))], add };
}

// The run's counts are of links, by each link's latest result: a link that
// needed sign-in and was then rechecked counts once, not twice.
export function recordResult(st, itemId, key) {
  st.results = st.results || {};
  st.results[itemId] = key;
  st.counts = {};
  for (const k of Object.values(st.results)) st.counts[k] = (st.counts[k] || 0) + 1;
}

export class Crawler {
  constructor(api, native) {
    this.api = api;
    this.native = native;
    this.tabs = new Map(); // tabId → record (in memory; rebuilt from storage on restart)
    this.lock = Promise.resolve();
    this.timers = new Map();
  }

  // ---------- persisted state ----------

  async state() {
    const { crawl } = await this.api.storage.local.get("crawl");
    return crawl || { status: "idle", queue: [], active: {}, done: 0, total: 0, counts: {}, windowId: null, label: "" };
  }
  async save(st) { await this.api.storage.local.set({ crawl: st }); }
  withLock(fn) {
    const next = this.lock.then(fn, fn);
    this.lock = next.catch(() => {});
    return next;
  }

  isCrawlTab(tabId) { return this.tabs.has(tabId); }

  // After a browser restart the capture window is gone: put in-flight items back.
  async requeueActive() {
    return this.withLock(async () => {
      const st = await this.state();
      const back = Object.values(st.active || {}).map((r) => ({ guideId: r.guideId, itemId: r.itemId, url: r.url }));
      st.queue.unshift(...back);
      st.active = {};
      st.windowId = null;
      this.tabs.clear();
      await this.save(st);
      return back.length;
    });
  }

  async restore() {
    const st = await this.state();
    for (const [id, rec] of Object.entries(st.active || {})) this.tabs.set(Number(id), { ...rec });
  }

  // ---------- control ----------

  // front: a hand-picked Recheck jumps the queue of a running capture, so its
  // answer comes back within the next few links (G17).
  async start(items, { label = "", front = false } = {}) {
    return this.withLock(async () => {
      const st = await this.state();
      const { queue, add } = mergeQueue(st.queue, Object.values(st.active).map((a) => a.itemId), items, front);
      st.queue = queue;
      st.total = (st.status === "idle" ? 0 : st.total) + add.length;
      if (st.status === "idle") { st.done = 0; st.counts = {}; st.results = {}; }
      st.status = st.queue.length || Object.keys(st.active).length ? "running" : "idle";
      st.label = label || st.label;
      await this.save(st);
      return { queued: add.length, total: st.total };
    }).then((r) => { this.pump(); return r; });
  }

  async pause() { return this.setStatus("paused"); }
  async resume() { const r = await this.setStatus("running"); this.pump(); return r; }
  async cancel() {
    return this.withLock(async () => {
      const st = await this.state();
      for (const id of Object.keys(st.active)) { try { await this.api.tabs.remove(Number(id)); } catch (_) {} }
      this.tabs.clear();
      await this.closeWindow(st);
      const left = st.queue.length;
      Object.assign(st, { status: "idle", queue: [], active: {}, windowId: null });
      await this.save(st);
      return { cancelled: left };
    });
  }
  async setStatus(status) {
    return this.withLock(async () => {
      const st = await this.state();
      if (st.status === "idle") return st;
      st.status = status;
      await this.save(st);
      return st;
    });
  }
  async status() {
    const st = await this.state();
    // The Guides page asks every 2 s. A timer lost when the service worker
    // slept would leave the run hanging, so use the poll to unstick it.
    if (st.status === "running" && Date.now() - (this.lastHeal || 0) > 10000) { this.lastHeal = Date.now(); this.pump(); }
    return { status: st.status, done: st.done, total: st.total, queued: st.queue.length, active: Object.keys(st.active).length, counts: st.counts };
  }

  // ---------- window ----------

  async ensureWindow(st) {
    if (st.windowId != null) {
      try { await this.api.windows.get(st.windowId); return st.windowId; } catch (_) { st.windowId = null; }
    }
    let w;
    try { w = await this.api.windows.create({ url: "about:blank", state: "minimized", focused: false }); }
    catch (_) { w = await this.api.windows.create({ url: "about:blank" }); }
    st.windowId = w.id;
    return w.id;
  }
  async closeWindow(st) {
    if (st.windowId != null) { try { await this.api.windows.remove(st.windowId); } catch (_) {} }
    st.windowId = null;
  }
  async onWindowRemoved(windowId) {
    const st = await this.state();
    if (st.windowId !== windowId) return;
    await this.withLock(async () => {
      const s = await this.state();
      // The user closed the capture window: pause, and put in-flight items back.
      for (const rec of Object.values(s.active)) s.queue.unshift({ guideId: rec.guideId, itemId: rec.itemId, url: rec.url });
      s.active = {};
      this.tabs.clear();
      s.windowId = null;
      if (s.status === "running") s.status = "paused";
      await this.save(s);
    });
  }

  // ---------- pump ----------

  pump() {
    return this.withLock(async () => {
      const st = await this.state();
      const now = Date.now();
      // Stuck tabs (service worker slept through the timer): finish them now.
      for (const [id, rec] of Object.entries(st.active)) {
        if (now - rec.startedAt > STUCK_MS) {
          const mem = this.tabs.get(Number(id));
          if (!mem) this.tabs.set(Number(id), { ...rec }); // lost from memory: finish() would skip it forever
          else if (mem.finishing && now - (mem.finishingAt || 0) > 30000) mem.finishing = false; // an earlier finish died
          this.scheduleFinish(Number(id), 0, "stuck");
        }
      }
      if (st.status !== "running") return;
      if (!st.queue.length && !Object.keys(st.active).length) {
        st.status = "idle";
        await this.closeWindow(st);
        await this.save(st);
        return;
      }
      const busyHosts = new Set(Object.values(st.active).map((a) => hostOf(a.url)));
      while (Object.keys(st.active).length < CONCURRENCY && st.queue.length) {
        const i = st.queue.findIndex((q) => !busyHosts.has(hostOf(q.url)));
        if (i < 0) break;
        const item = st.queue.splice(i, 1)[0];
        let tab;
        try {
          const windowId = await this.ensureWindow(st);
          tab = await this.api.tabs.create({ windowId, url: item.url, active: false });
        } catch (e) {
          await this.report(item, { status: "dead", reason: "network" }, st);
          continue;
        }
        const rec = { ...item, tabId: tab.id, startedAt: Date.now(), statusCode: 0, error: "", contentType: "", loadedAt: 0, captured: false, textLength: 0, category: "", flagged: false };
        st.active[tab.id] = rec;
        this.tabs.set(tab.id, rec);
        busyHosts.add(hostOf(item.url));
        this.scheduleFinish(tab.id, TIMEOUT_MS, "timeout");
      }
      await this.save(st);
    });
  }

  scheduleFinish(tabId, ms, why) {
    clearTimeout(this.timers.get(tabId));
    this.timers.set(tabId, setTimeout(() => this.finish(tabId, why), ms));
  }

  // ---------- signals from listeners ----------

  async note(tabId, patch) {
    const rec = this.tabs.get(tabId);
    if (!rec) return;
    Object.assign(rec, patch);
    await this.withLock(async () => {
      const st = await this.state();
      if (st.active[tabId]) { Object.assign(st.active[tabId], patch); await this.save(st); }
    });
  }
  onResponse(details) { // webRequest.onCompleted / onHeadersReceived, main frame
    if (!this.tabs.has(details.tabId)) return;
    const ct = (details.responseHeaders || []).find((h) => /^content-type$/i.test(h.name));
    this.note(details.tabId, { statusCode: details.statusCode || 0, ...(ct ? { contentType: ct.value || "" } : {}) });
  }
  onError(details) { // webRequest.onErrorOccurred, main frame
    if (!this.tabs.has(details.tabId)) return;
    this.note(details.tabId, { error: details.error || "error" });
    this.scheduleFinish(details.tabId, 1500, "error");
  }
  onComplete(tabId) { // tabs.onUpdated status=complete
    const rec = this.tabs.get(tabId);
    if (!rec || rec.finishing) return;
    // Every completed load restarts the settle wait, so a redirect chain
    // (app → sign-in → back to the app) is judged where it ends.
    // Past the sign-in grace, stop re-arming: a sign-in page that keeps
    // reloading must not hold the run until the stuck check.
    if (rec.loadedAt && Date.now() - rec.startedAt > LOGIN_GRACE_MS) return;
    if (!rec.loadedAt) this.note(tabId, { loadedAt: Date.now() });
    this.scheduleFinish(tabId, SETTLE_MS, "settled");
  }
  onCaptured(tabId, info) { // from background.onCapture
    if (!this.tabs.has(tabId)) return;
    this.note(tabId, { captured: true, textLength: Math.max(info.textLength || 0, this.tabs.get(tabId).textLength || 0), category: info.category || "" });
  }
  onFlagged(tabId) { if (this.tabs.has(tabId)) this.note(tabId, { flagged: true }); }

  // ---------- finish one tab ----------

  async finish(tabId, why) {
    clearTimeout(this.timers.get(tabId));
    this.timers.delete(tabId);
    const rec = this.tabs.get(tabId);
    if (!rec || rec.finishing) return;
    rec.finishing = true;
    rec.finishingAt = Date.now();
    let tab = null;
    try { tab = await this.api.tabs.get(tabId); } catch (_) {}
    // Still on a sign-in page: give single sign-on time to bounce back.
    if (tab && why !== "stuck" && isLoginUrl(tab.url || tab.pendingUrl || "") && Date.now() - rec.startedAt < LOGIN_GRACE_MS) {
      rec.finishing = false;
      this.scheduleFinish(tabId, 3000, why);
      return;
    }
    let sample = "";
    if (tab && !rec.error && !rec.flagged) {
      // Second, settled capture: SPAs (Confluence, Jira) render after load.
      try { await this.api.tabs.sendMessage(tabId, { t: "capture_now" }); } catch (_) {}
      try {
        const [r] = await this.api.scripting.executeScript({ target: { tabId }, func: () => (document.body ? document.body.innerText.slice(0, 3000) : "") });
        sample = (r && r.result) || "";
      } catch (_) {}
    }
    const signals = {
      url: rec.url, finalUrl: (tab && (tab.url || tab.pendingUrl)) || rec.url, statusCode: rec.statusCode,
      error: rec.error || (why === "timeout" && !rec.loadedAt ? "TIMED_OUT" : ""),
      title: (tab && tab.title) || "", text: sample, captured: rec.captured, textLength: Math.max(rec.textLength, sample.length),
      category: rec.category, flagged: rec.flagged, contentType: rec.contentType,
    };
    if (/^(chrome-error|about:neterror|edge-error)/i.test(signals.finalUrl)) { signals.finalUrl = rec.url; signals.error = signals.error || "NETWORK"; }
    const result = classifyLoad(signals);
    try { await this.api.tabs.remove(tabId); } catch (_) {}
    this.tabs.delete(tabId);
    await this.withLock(async () => {
      const st = await this.state();
      delete st.active[tabId];
      await this.report(rec, result, st);
      await this.save(st);
    });
    this.pump();
  }

  async report(item, result, st) {
    st.done++;
    let status = result.status;
    try {
      // The helper may overrule "needs sign-in" when you've seen the page yourself (G21).
      const r = await this.native.request("guide_item_status", { itemId: item.itemId, status: result.status, reason: result.reason || "", finalUrl: result.finalUrl || "" });
      if (r && r.status) status = r.status;
    } catch (_) { /* helper away: the item stays pending and is picked up next run */ }
    recordResult(st, item.itemId, status === "dead" ? `dead:${result.reason}` : status);
  }
}

export function hostOf(u) { try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ""; } }
export { ASK_OVER };
