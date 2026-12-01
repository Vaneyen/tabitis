// Who created a Confluence page or Jira ticket, and when (docs/03 · Source
// details, D53). Classic script, like extract.js.
//
// The content script asks the same Atlassian site the tab is on, read only,
// with the user's own login: no token, nothing sent anywhere else, and the
// helper stays offline. Only pages that are clearly Confluence or Jira are
// asked about (an Atlassian Cloud host, or Atlassian's own page markers).
(function (root) {
  "use strict";

  const TIMEOUT_MS = 5000;
  const MAX_NAME = 200;

  function metaContent(doc, name) {
    const el = doc && doc.querySelector(`meta[name="${name}"]`);
    return el ? String(el.getAttribute("content") || "").trim() : null;
  }

  function isCloudHost(host) {
    return /\.atlassian\.net$/i.test(host) || /\.jira\.com$/i.test(host);
  }

  // Data Center pages carry Atlassian's "ajs-" meta tags; Jira also names itself.
  function hasAtlassianMarkers(doc) {
    if (!doc) return false;
    if (doc.querySelector('meta[name="ajs-page-id"], meta[name="ajs-context-path"], meta[name="ajs-base-url"]')) return true;
    const app = (metaContent(doc, "application-name") || "").toLowerCase();
    return app === "jira" || app === "confluence";
  }

  function trimSlash(s) { return String(s || "").replace(/\/+$/, ""); }

  // -> {kind: "confluence"|"jira", key, origin, base, cloud} or null.
  function detect(loc, doc) {
    let u;
    try { u = new URL(String(loc && loc.href || loc)); } catch (_) { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const cloud = isCloudHost(u.hostname);
    if (!cloud && !hasAtlassianMarkers(doc)) return null;
    const path = u.pathname;
    let m;

    // Jira: /browse/KEY-123 (Cloud and Data Center; base = any context path).
    if ((m = path.match(/^(.*?)\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?$/))) {
      return { kind: "jira", key: m[2], origin: u.origin, base: trimSlash(m[1]), cloud };
    }
    // Confluence: /spaces/KEY/pages/123/... and blog posts, under /wiki on Cloud
    // or the context path on Data Center.
    if ((m = path.match(/^(.*?)\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/)) ||
        (m = path.match(/^(.*?)\/spaces\/[^/]+\/blog\/(?:\d{4}\/\d{2}\/\d{2}\/)?(\d+)(?:\/|$)/))) {
      return { kind: "confluence", key: m[2], origin: u.origin, base: trimSlash(m[1]), cloud };
    }
    if ((m = path.match(/^(.*?)\/pages\/viewpage\.action$/)) && /^\d+$/.test(u.searchParams.get("pageId") || "")) {
      return { kind: "confluence", key: u.searchParams.get("pageId"), origin: u.origin, base: trimSlash(m[1]), cloud };
    }
    // Data Center pretty URLs (/display/SPACE/Title) only say which page in the meta tags.
    const pid = metaContent(doc, "ajs-page-id");
    if (pid && /^\d+$/.test(pid) && /\/display\//.test(path)) {
      return { kind: "confluence", key: pid, origin: u.origin, base: trimSlash(metaContent(doc, "ajs-context-path") || ""), cloud };
    }
    return null;
  }

  function apiUrl(t) {
    if (t.kind === "jira") return `${t.origin}${t.base}/rest/api/2/issue/${encodeURIComponent(t.key)}?fields=creator,created`;
    return `${t.origin}${t.base}/rest/api/content/${encodeURIComponent(t.key)}?expand=history`;
  }

  // Jira writes "+0000"; not every engine parses an offset without the colon.
  function parseDate(s) {
    if (typeof s !== "string" || !s) return null;
    const ms = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return Number.isFinite(ms) ? ms : null;
  }

  function cleanName(s) {
    if (typeof s !== "string") return "";
    s = s.replace(/\s+/g, " ").trim();
    return s.length > MAX_NAME ? s.slice(0, MAX_NAME) : s;
  }

  // -> {author, createdAt} (either may be empty/null), or null if nothing useful.
  function parse(kind, j) {
    if (!j || typeof j !== "object") return null;
    let author = "", createdAt = null;
    if (kind === "jira") {
      const f = j.fields || {};
      author = cleanName(f.creator && (f.creator.displayName || f.creator.name));
      createdAt = parseDate(f.created);
    } else {
      const h = j.history || {};
      const by = h.createdBy || {};
      author = cleanName(by.displayName || by.publicName || by.username);
      createdAt = parseDate(h.createdDate);
    }
    return author || createdAt ? { author, createdAt } : null;
  }

  // Firefox content scripts: content.fetch runs as the page (same origin, the
  // page's cookies). Chrome content scripts already fetch as the page.
  function pageFetch() {
    try { if (typeof content !== "undefined" && content && typeof content.fetch === "function") return content.fetch.bind(content); } catch (_) {}
    return root.fetch.bind(root);
  }

  async function getJson(url, fetchFn, timeoutMs) {
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), timeoutMs); });
    try {
      const res = await Promise.race([fetchFn(url, { credentials: "same-origin", headers: { Accept: "application/json" } }), timeout]);
      if (!res || !res.ok) return null;
      // Parse here, not with res.json(): page objects reach Firefox content
      // scripts through Xray wrappers (docs/05 E30).
      return JSON.parse(await Promise.race([res.text(), timeout]));
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // -> {kind, author, createdAt} or null. Never throws.
  async function fetchMeta(loc, doc, opts = {}) {
    const t = detect(loc, doc);
    if (!t) return null;
    const fetchFn = opts.fetch || pageFetch();
    const timeoutMs = opts.timeoutMs || TIMEOUT_MS;
    const got = parse(t.kind, await getJson(apiUrl(t), fetchFn, timeoutMs));
    return got ? { kind: t.kind, author: got.author, createdAt: got.createdAt } : null;
  }

  const api = { detect, apiUrl, parse, parseDate, fetchMeta, TIMEOUT_MS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TabitisAtlassian = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
