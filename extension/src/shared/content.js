// Tabitis content script (docs/03 · Pipeline). Classic script; depends on
// lib/pii.js, lib/extract.js and lib/atlassian.js loaded before it.
(function () {
  "use strict";
  if (window.__tabitisLoaded) return;
  window.__tabitisLoaded = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const PERIODIC_FIRST_MS = 30 * 1000;
  const PERIODIC_EVERY_MS = 5 * 60 * 1000;

  let policy = null;          // {level, category, visit}
  let currentUrl = location.href;
  let lastHash = "";
  let visibleSince = document.visibilityState === "visible" ? Date.now() : null;
  let dwellAcc = 0;
  let firstTimer = null, everyTimer = null;
  let stopped = false;
  // Confluence/Jira creator + created date (D53): asked once per page, sent once.
  let source = null, sourceSent = false, sourcePromise = null;
  const SOURCE_WAIT_MS = 2000;

  function stop() {
    stopped = true;
    clearTimers();
  }

  // Sends to background; a dead extension context (update/reload, E24) stops this script.
  async function send(msg) {
    if (stopped) return null;
    try {
      if (!api.runtime || !api.runtime.id) { stop(); return null; }
      return await api.runtime.sendMessage(msg);
    } catch (e) {
      if (/context invalidated|Extension context|receiving end/i.test(String(e && e.message))) stop();
      return null;
    }
  }

  function takeDwell() {
    const now = Date.now();
    if (visibleSince != null) {
      dwellAcc += now - visibleSince;
      visibleSince = document.visibilityState === "visible" ? now : null;
    }
    const d = dwellAcc;
    dwellAcc = 0;
    return d;
  }

  function clearTimers() {
    clearTimeout(firstTimer);
    clearInterval(everyTimer);
    firstTimer = everyTimer = null;
  }

  function schedulePeriodic() {
    clearTimers();
    if (document.visibilityState !== "visible") return;
    firstTimer = setTimeout(() => {
      captureNow("periodic");
      everyTimer = setInterval(() => captureNow("periodic"), PERIODIC_EVERY_MS);
    }, PERIODIC_FIRST_MS);
  }

  const capturing = () => policy && ["full", "allow_pii", "title"].includes(policy.level);

  // Extra capture fields while the source details haven't been delivered yet.
  function sourceFields() {
    if (!source || sourceSent) return null;
    return { sourceKind: source.kind, sourceAuthor: source.author || "", sourceCreated: source.createdAt || 0 };
  }
  async function sendWithSource(msg) {
    const extra = sourceFields();
    const r = await send(extra ? { ...msg, ...extra } : msg);
    if (extra && r) sourceSent = true;
    return r;
  }

  // Returns the background's answer, so Close & keep can wait for it.
  async function captureNow(trigger) {
    if (stopped || !capturing()) return { ok: true, skipped: true, level: policy && policy.level };
    const dwellMs = trigger === "load" || trigger === "import" ? 0 : takeDwell();
    const base = { t: "capture", url: currentUrl, title: document.title, trigger, dwellMs };

    if (policy.level === "title") return send(base);

    const ex = TabitisExtract.extract(document);
    if (ex.hasPassword) return send({ ...base, category: "login" });

    if (policy.level !== "allow_pii") {
      const pii = TabitisPII.detect(document.title + "\n" + ex.text, currentUrl);
      if (pii.flagged) {
        lastHash = "";
        // Only the stripped address and category names leave the page (D30).
        return send({ t: "flag", urlStripped: TabitisPII.stripUrl(currentUrl), reasons: pii.reasons, trigger });
      }
    }

    // A load waits briefly for the source details so they arrive with it.
    if (sourcePromise && !source && (trigger === "load" || trigger === "import")) {
      await Promise.race([sourcePromise, new Promise((r) => setTimeout(r, SOURCE_WAIT_MS))]);
    }

    const h = TabitisExtract.hash(ex.text);
    const isVisitTrigger = trigger === "load" || trigger === "import" || trigger === "manual";
    if (h === lastHash && !isVisitTrigger) {
      return dwellMs > 0 || sourceFields() ? sendWithSource(base) : { ok: true, unchanged: true };
    }
    lastHash = h;
    return sendWithSource({ ...base, text: ex.text, summary: ex.summary, category: policy.category });
  }

  async function start(navType, trigger) {
    if (stopped) return;
    currentUrl = location.href;
    lastHash = "";
    source = null; sourceSent = false; sourcePromise = null;
    policy = await send({ t: "page_loaded", url: currentUrl, navType });
    if (!policy) return;
    // Only for pages whose text is kept; never for title-only pages.
    if (policy.level === "full" || policy.level === "allow_pii") {
      const forUrl = currentUrl;
      sourcePromise = TabitisAtlassian.fetchMeta(location, document)
        .then((m) => { if (m && forUrl === currentUrl) source = m; })
        .catch(() => {});
    }
    await captureNow(trigger || "load");
    schedulePeriodic();
  }

  function navType() {
    if (window.__tabitisTrigger === "import") return "import";
    if (window.__tabitisTrigger === "reinject") return "reinject";
    const nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
    return nav ? nav.type : "navigate";
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      clearTimers();
      captureNow("blur");
    } else {
      visibleSince = Date.now();
      schedulePeriodic();
    }
  });
  window.addEventListener("pagehide", () => { captureNow("close"); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) start("back_forward"); }); // bfcache (E02)

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || stopped) return;
    if (msg.t === "capture_now") {
      captureNow("manual").then((r) => sendResponse(r || { ok: false }));
      return true;
    }
    if (msg.t === "spa_nav" && msg.url !== currentUrl) { // E05
      captureNow("blur").then(() => setTimeout(() => start("spa"), 750));
      return;
    }
    if (msg.t === "stop") { stop(); sendResponse({ ok: true }); }
  });

  function init() {
    const t = navType();
    start(t, t === "import" ? "import" : "load");
  }
  if (document.prerendering) document.addEventListener("prerenderingchange", init, { once: true }); // E11
  else init();
})();
