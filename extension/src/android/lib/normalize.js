// URL normalisation (docs/03 · URL normalisation), ported from the helper's
// normalize.go and hops.go. The phone keeps its own database (D05), so this
// only has to agree with itself; the helper's test cases still apply.

export class NotWeb extends Error {}

const TRACKING = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "mc_cid", "mc_eid", "_ga", "_gl",
  "igshid", "yclid", "ref_src", "spm", "_hsenc", "_hsmi", "mkt_tok", "oly_enc_id", "oly_anon_id",
  "vero_id", "rb_clickid", "s_cid",
  "xpis", "atlorigin", "additional_analytics", "search_id", "atl_f", "rovojourneyid", // Atlassian link tracking (E05b)
]);
export const isTrackingParam = (k) => { k = k.toLowerCase(); return k.startsWith("utm_") || TRACKING.has(k); };

function parse(raw) {
  let u;
  try { u = new URL(String(raw ?? "").trim()); } catch (_) { throw new NotWeb("not a url"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new NotWeb("not an http(s) url");
  if (!u.hostname) throw new NotWeb("no host");
  return u;
}

function decodeKey(k) { try { return decodeURIComponent(k.replace(/\+/g, " ")); } catch (_) { return k; } }

const CONFLUENCE_PAGE = /^(\/wiki\/spaces\/[^/]+\/pages\/[0-9]+)(\/[^/]*)?$/;

// Returns { norm, clean, domain }; throws NotWeb for anything that isn't http(s).
export function normalizeURL(raw) {
  const u = parse(raw);
  const scheme = u.protocol.slice(0, -1);
  const host = u.hostname.toLowerCase(); // IPv6 keeps its brackets in URL.hostname
  const hostPort = u.port ? `${host}:${u.port}` : host; // URL drops default ports itself
  const domain = host.replace(/^www\./, "");
  const normHostPort = u.port ? `${domain}:${u.port}` : domain;

  const path = u.pathname || "/";
  let normPath = path.length > 1 ? (path.replace(/\/+$/, "") || "/") : path;
  const m = CONFLUENCE_PAGE.exec(normPath); // E05b: the page ID is the identity, not the title
  if (m) normPath = m[1];

  const kept = u.search.slice(1).split("&").filter((part) => {
    if (!part) return false;
    const i = part.indexOf("=");
    return !isTrackingParam(decodeKey(i >= 0 ? part.slice(0, i) : part));
  });
  const cleanQ = kept.join("&");
  const normQ = [...kept].sort().join("&");

  let frag = u.hash.slice(1);
  if (!(frag.startsWith("/") || frag.startsWith("!"))) frag = "";

  const build = (hp, p, q) => `${scheme}://${hp}${p}${q ? "?" + q : ""}${frag ? "#" + frag : ""}`;
  return { norm: build(normHostPort, normPath, normQ), clean: build(hostPort, path, cleanQ), domain };
}

// origin + path, no query or fragment (flagged pages).
export function stripURL(raw) {
  const u = parse(raw);
  const host = u.port ? `${u.hostname.toLowerCase()}:${u.port}` : u.hostname.toLowerCase();
  return { stripped: `${u.protocol}//${host}${u.pathname || "/"}`, domain: u.hostname.toLowerCase().replace(/^www\./, "") };
}

export function domainMatches(domain, key) {
  key = key.toLowerCase().replace(/^www\./, "");
  return domain === key || domain.endsWith("." + key);
}

const SEARCH_HOSTS = ["google.", "bing.com", "duckduckgo.com", "search.brave.com", "ecosia.org", "search.yahoo.com", "startpage.com", "kagi.com"];

export function isSearchPage(raw) {
  let u;
  try { u = new URL(raw); } catch (_) { return false; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!u.searchParams.get("q") && !u.searchParams.get("p")) return false;
  return SEARCH_HOSTS.some((h) => host.startsWith(h) || host === h || host.endsWith("." + h));
}
