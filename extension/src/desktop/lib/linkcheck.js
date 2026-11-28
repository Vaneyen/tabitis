// Classifies one capture-run load into a guide item status (docs/10 · Dead links, D43).
// Pure function: the background gathers the signals, this decides.

const DNS_RE = /NAME_NOT_RESOLVED|NAME_RESOLUTION|UNKNOWN_HOST|DNS/i;
const NET_RE = /TIMED_OUT|TIMEOUT|CONNECTION_(REFUSED|RESET|CLOSED|FAILED|TIMED_OUT)|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|NETWORK|PROXY|CERT|SSL|NS_ERROR_NET|NS_ERROR_CONNECTION|NS_ERROR_PROXY|TUNNEL/i;
const TITLE_NOT_FOUND = /^(404\b|page not found|not found\b)|\b(404 not found|page not found|page (has been|was) (deleted|removed))\b/i;
const TEXT_NOT_FOUND = /\b(page not found|404 not found|error 404|(can['’]t|cannot|couldn['’]t|could not) find (that|this|the) page|page (has been|was) (deleted|removed)|(this|that|the) page (doesn['’]t|does not|no longer) exist|page you (requested|are looking for|were looking for))\b/i;
const NO_ACCESS_RE = /\b(you (don['’]t|do not) have (permission|access)|access denied|request access|not authori[sz]ed|you need permission|permission required|restricted (page|content))\b/i;
const LOGIN_RE = /(^|[./-])(login|signin|sign-in|sso|oauth2?|saml|adfs|auth|authorize|okta)([./?#-]|$)/i;
const LOGIN_HOSTS = /^(login\.microsoftonline\.com|login\.live\.com|accounts\.google\.com|id\.atlassian\.com|.*\.okta\.com|.*auth0\.com)$/i;
const BINARY_RE = /\.(pdf|pptx?|docx?|xlsx?|zip|7z|rar|msi|exe|dmg|mp4|mov|mp3)(\?|#|$)/i;
const CANVAS_RE = [
  /(^|\.)miro\.com$/i, /(^|\.)lucid\.app$/i, /(^|\.)lucidchart\.com$/i, /(^|\.)figma\.com$/i,
];
const OFFICE_VIEWER = /\.sharepoint\.com$/i;
const PRIVATE_SUFFIX = /\.(local|lan|internal|intranet|corp|home|private|localdomain)$/i;

export function isPrivateHost(host) {
  host = String(host || "").toLowerCase();
  if (!host) return false;
  if (!host.includes(".")) return true;               // single-label intranet name
  if (PRIVATE_SUFFIX.test(host) || /(^|\.)private\./.test(host) || /(^|\.)(intranet|internal|corp)\./.test(host)) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const a = +m[1], b = +m[2];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return false;
}

function parse(u) { try { return new URL(u); } catch (_) { return null; } }

function sameish(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return a === b;
  const norm = (u) => `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  return norm(x) === norm(y);
}

function looksLikeLanding(u) {
  const p = parse(u);
  if (!p) return false;
  const path = p.pathname.replace(/\/+$/, "").toLowerCase();
  return path === "" || /^\/(home|index(\.html?)?|default\.aspx|search|wiki|wiki\/home|dashboard)$/.test(path) ||
    p.searchParams.has("q") || p.searchParams.has("query") || p.searchParams.has("search");
}

// True when the address is a known sign-in page (used to wait for single
// sign-on to redirect back before judging the link).
export function isLoginUrl(u) {
  const p = parse(u);
  return !!p && (LOGIN_HOSTS.test(p.hostname) || LOGIN_RE.test(p.hostname + p.pathname));
}

export function isLinkOnlyUrl(url) {
  const p = parse(url);
  if (!p) return false;
  if (BINARY_RE.test(p.pathname)) return true;
  if (CANVAS_RE.some((re) => re.test(p.hostname))) return true;
  if (OFFICE_VIEWER.test(p.hostname) && /^\/:[a-z]:\//i.test(p.pathname)) return true; // Office web viewer links
  if (/(^|\.)docs\.google\.com$/i.test(p.hostname) && /^\/(presentation|spreadsheets|drawings)\//.test(p.pathname)) return true;
  if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com)$/i.test(p.hostname)) return true; // video: v2 (D11)
  return false;
}

// signals: {url, finalUrl, statusCode, error, title, text, captured, textLength, category, flagged, contentType}
export function classifyLoad(sig) {
  const url = sig.url || "";
  const final = sig.finalUrl || url;
  const host = (parse(url) || {}).hostname || "";
  const finalHost = (parse(final) || {}).hostname || "";

  if (sig.flagged) return { status: "flagged" };

  if (sig.error && !/ABORTED|BLOCKED_BY_CLIENT|NS_BINDING_ABORTED/i.test(sig.error)) {
    if (DNS_RE.test(sig.error)) return { status: "dead", reason: isPrivateHost(host) ? "network" : "host-gone" };
    if (NET_RE.test(sig.error)) return { status: "dead", reason: "network" };
    return { status: "dead", reason: "network" };
  }
  if (sig.error && /ABORTED|NS_BINDING_ABORTED/i.test(sig.error) && !sig.statusCode) {
    return { status: "link-only" }; // usually a file download
  }

  const code = sig.statusCode || 0;
  if (code === 404 || code === 410) return { status: "dead", reason: "not-found" };
  if (code === 401 || code === 403) return { status: "dead", reason: "no-access" };
  if (code >= 500) return { status: "dead", reason: "network" };

  const pf = parse(final);
  if (sig.category === "login" || LOGIN_HOSTS.test(finalHost) ||
      (!sameish(url, final) && pf && LOGIN_RE.test(pf.hostname + pf.pathname))) {
    return { status: "needs-login", finalUrl: final };
  }

  const title = String(sig.title || "");
  const sample = String(sig.text || "").slice(0, 1500);
  const shortPage = (sig.textLength ?? sample.length) < 1500;
  if (TITLE_NOT_FOUND.test(title) || (shortPage && TEXT_NOT_FOUND.test(sample))) return { status: "dead", reason: "not-found" };
  if (NO_ACCESS_RE.test(title) || (shortPage && NO_ACCESS_RE.test(sample))) return { status: "dead", reason: "no-access" };

  if (!sameish(url, final) && looksLikeLanding(final) && !looksLikeLanding(url)) {
    return { status: "dead", reason: "moved", finalUrl: final };
  }

  if (isLinkOnlyUrl(final) || (sig.contentType && !/html|xml|text\/plain/i.test(sig.contentType))) return { status: "link-only" };
  if (!sig.captured || (sig.textLength || 0) < 40) return { status: "link-only" };
  return { status: "ok" };
}
