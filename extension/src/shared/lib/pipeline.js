// The page pipeline every Tabitis add-on shares (docs/12): settings, pause,
// per-session visit tracking, and turning content-script messages into
// capture / flag / viewed records.
//
// Where records go is the platform's business. `store` is any object with
//   request(type, data) -> Promise<data>        throws if it can't answer
//   deliver(type, data) -> Promise<{ok,...}>    never loses a record (queues)
// speaking the message types of docs/09. On desktop that's the helper
// (desktop/lib/native.js).
//
// `hooks` lets the platform add behaviour without the pipeline knowing it:
//   isQuietTab(tabId)        a tab the add-on opened itself (never a visit)
//   onCaptured(tabId, info)  after a capture was handed to the store
//   onFlagged(tabId)         after a flag was handed to the store
//   onPauseChange()          after pause/resume
import { classifyLoad } from "./visits.js";

export const VIEWED_THROTTLE_MS = 60 * 1000;
export const isWeb = (u) => typeof u === "string" && /^https?:\/\//i.test(u);

export function createPipeline({ api, store, hooks = {} }) {
  const ready = hooks.ready || Promise.resolve();

  // ---------- settings ----------

  async function detectBrowser() {
    try { if (api.runtime.getBrowserInfo) return "Firefox"; } catch (_) {}
    try { if (navigator.brave && (await navigator.brave.isBrave())) return "Brave"; } catch (_) {}
    const brands = (navigator.userAgentData && navigator.userAgentData.brands || []).map((b) => b.brand);
    if (brands.some((b) => /Edge/i.test(b)) || /Edg\//.test(navigator.userAgent)) return "Edge";
    if (brands.some((b) => /Opera/i.test(b))) return "Opera";
    return "Chrome";
  }

  async function settings() {
    const s = await api.storage.local.get(["browser", "label", "pausedUntil", "pauseLog", "installedAt", "importState"]);
    if (!s.browser) {
      s.browser = await detectBrowser();
      s.label = s.label || s.browser;
      await api.storage.local.set({ browser: s.browser, label: s.label });
    }
    return s;
  }

  async function isPaused() {
    const { pausedUntil } = await api.storage.local.get("pausedUntil");
    return !!pausedUntil && pausedUntil > Date.now();
  }

  async function pause(minutes) {
    const s = await settings();
    const log = (s.pauseLog || []).filter(([a]) => Date.now() - a < 8 * 24 * 60 * 60 * 1000);
    if (minutes > 0) {
      const until = Date.now() + minutes * 60 * 1000;
      log.push([Date.now(), until]);
      await api.storage.local.set({ pausedUntil: until, pauseLog: log });
    } else {
      if (log.length && (!log[log.length - 1][1] || log[log.length - 1][1] > Date.now())) log[log.length - 1][1] = Date.now();
      await api.storage.local.set({ pausedUntil: 0, pauseLog: log });
    }
    hooks.onPauseChange && hooks.onPauseChange();
  }

  // ---------- per-browser-session state (survives service-worker restarts) ----------

  const sessionArea = api.storage.session || null;
  const memSession = {};
  async function sget(k, dflt) {
    if (!sessionArea) return memSession[k] ?? dflt;
    const r = await sessionArea.get(k);
    return r[k] ?? dflt;
  }
  async function sset(obj) {
    if (!sessionArea) return Object.assign(memSession, obj);
    return sessionArea.set(obj);
  }

  // First event of a browser session: every tab that already exists is a
  // restored tab (E03/E04). storage.session is cleared when the browser exits.
  let sessionInitPromise = null;
  function ensureSessionInit() {
    if (!sessionInitPromise) {
      sessionInitPromise = (async () => {
        if (await sget("sessionInit", false)) return;
        const tabs = await api.tabs.query({});
        const { installedAt } = await api.storage.local.get("installedAt");
        const justInstalled = installedAt && Date.now() - installedAt < 60 * 1000;
        await sset({
          sessionInit: true,
          restored: justInstalled ? [] : tabs.filter((t) => isWeb(t.url) || isWeb(t.pendingUrl)).map((t) => t.id),
          lastOpen: {},
          pending: {},
        });
      })();
    }
    return sessionInitPromise;
  }

  // Fresh install: no tab counts as restored.
  function startFreshSession() {
    return sset({ sessionInit: true, restored: [], lastOpen: {}, pending: {} });
  }

  // Serialise read-modify-write of session state.
  let stateLock = Promise.resolve();
  function withState(fn) {
    const run = async () => {
      await ensureSessionInit();
      const st = { restored: await sget("restored", []), lastOpen: await sget("lastOpen", {}), pending: await sget("pending", {}) };
      const out = await fn(st);
      await sset(st);
      return out;
    };
    const next = stateLock.then(run, run);
    stateLock = next.catch(() => {});
    return next;
  }

  // ---------- page pipeline ----------

  async function onPageLoaded(msg, tab) {
    if (!tab || tab.incognito) return { level: "skip" };
    if (await isPaused()) return { level: "skip" };
    let pol;
    try { pol = await store.request("policy", { url: msg.url }); }
    catch (e) { pol = { level: "full", category: "page", offline: true }; }
    if (pol.level === "ignore" || pol.level === "reject") return pol;

    await ready;
    const ours = !!(hooks.isQuietTab && hooks.isQuietTab(tab.id));
    const kind = await withState((st) => {
      const now = Date.now();
      if (ours) { st.pending[tab.id] = { url: msg.url, kind: "guide-import" }; return "guide-import"; }
      const ri = st.restored.indexOf(tab.id);
      if (ri >= 0) st.restored.splice(ri, 1);
      const k = classifyLoad({ navType: msg.navType, url: msg.url, norm: pol.urlNorm, now, last: st.lastOpen[tab.id], restored: ri >= 0 });
      if (k !== "none") st.lastOpen[tab.id] = { url: msg.url, norm: pol.urlNorm || "", at: now };
      st.pending[tab.id] = { url: msg.url, kind: k };
      return k;
    });
    return { ...pol, visit: kind };
  }

  async function onCapture(msg, tab) {
    if (!tab || tab.incognito || (await isPaused())) return { ok: true, skipped: true };
    let visit = "none";
    if (msg.trigger === "load" || msg.trigger === "import") {
      visit = await withState((st) => {
        const p = st.pending[tab.id];
        delete st.pending[tab.id];
        return p && p.url === msg.url ? p.kind : "none";
      });
    }
    const s = await settings();
    const data = {
      url: msg.url, title: msg.title || "", text: msg.text || "", summary: msg.summary || "",
      trigger: msg.trigger, visit, at: Date.now(), browser: s.label, tabKey: String(tab.id),
      dwellMs: msg.dwellMs || 0, category: msg.category || "",
    };
    // Confluence/Jira creator + created date (D53). Older helpers ignore these.
    if (msg.sourceKind === "confluence" || msg.sourceKind === "jira") {
      data.sourceKind = msg.sourceKind;
      data.sourceAuthor = typeof msg.sourceAuthor === "string" ? msg.sourceAuthor.slice(0, 200) : "";
      data.sourceCreated = Number.isFinite(msg.sourceCreated) && msg.sourceCreated > 0 ? Math.floor(msg.sourceCreated) : 0;
    }
    const r = await store.deliver("capture", data);
    hooks.onCaptured && hooks.onCaptured(tab.id, { textLength: (msg.text || "").length, category: msg.category || "" });
    return r;
  }

  async function onFlag(msg, tab) {
    if (!tab || tab.incognito || (await isPaused())) return { ok: true, skipped: true };
    await withState((st) => { delete st.pending[tab.id]; }); // C03: no visit row for flagged pages
    hooks.onFlagged && hooks.onFlagged(tab.id);
    const s = await settings();
    return store.deliver("flag", { urlStripped: msg.urlStripped, reasons: msg.reasons || [], at: Date.now(), browser: s.label });
  }

  // Content-script message -> pipeline step, or undefined if it isn't one.
  function handleContentMessage(msg, tab) {
    if (msg.t === "page_loaded") return onPageLoaded(msg, tab);
    if (msg.t === "capture") return onCapture(msg, tab);
    if (msg.t === "flag") return onFlag(msg, tab);
    return undefined;
  }

  // ---------- last viewed ----------

  const lastViewedSent = new Map();
  async function markViewed(tab) {
    if (!tab || tab.incognito || !isWeb(tab.url) || (await isPaused())) return;
    const now = Date.now();
    if (now - (lastViewedSent.get(tab.url) || 0) < VIEWED_THROTTLE_MS) return;
    lastViewedSent.set(tab.url, now);
    const s = await settings();
    store.request("viewed", { url: tab.url, at: now, browser: s.label }).catch(() => {});
  }

  // Listeners every platform has: tab activation, tab close, SPA navigation (E05).
  function listen() {
    api.tabs.onActivated.addListener(async ({ tabId }) => {
      try { markViewed(await api.tabs.get(tabId)); } catch (_) {}
    });
    api.tabs.onRemoved.addListener((tabId) => {
      withState((st) => { delete st.pending[tabId]; delete st.lastOpen[tabId]; const i = st.restored.indexOf(tabId); if (i >= 0) st.restored.splice(i, 1); });
    });
    const onSpaNav = (details) => {
      if (details.frameId !== 0 || !isWeb(details.url)) return;
      api.tabs.sendMessage(details.tabId, { t: "spa_nav", url: details.url }).catch(() => {});
    };
    api.webNavigation.onHistoryStateUpdated.addListener(onSpaNav);
    api.webNavigation.onReferenceFragmentUpdated.addListener((d) => {
      try { const h = new URL(d.url).hash; if (h.startsWith("#/") || h.startsWith("#!")) onSpaNav(d); } catch (_) {}
    });
  }

  return {
    settings, isPaused, pause, ensureSessionInit, startFreshSession,
    onPageLoaded, onCapture, onFlag, handleContentMessage, markViewed, listen,
  };
}
