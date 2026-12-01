// The Android add-on's store: the helper's message handlers (helper/
// handlers.go, search.go, fts.go, keywords.go) ported to JavaScript, over
// SQLite running in the browser (docs/12 · Android add-on). It answers the
// docs/09 message types the shared pipeline and the search page use.
//
// `db` is a small adapter (sqlite-adapter.js):
//   exec(sql)            run statements, no result
//   all(sql, args)       rows as objects
//   get(sql, args)       first row or undefined
//   run(sql, args)       { changes, lastId }
//   tx(fn)               fn() inside BEGIN IMMEDIATE ... COMMIT (fn is synchronous)
//   bytes()              database size
import { SCHEMA_VERSION, MIGRATIONS } from "./schema.js";
import { normalizeURL, stripURL, domainMatches, isSearchPage, NotWeb } from "./normalize.js";

export const STORE_VERSION = "0.1.0"; // reported as the store's version in Status
export const MAX_TEXT_BYTES = 100 * 1024;
export const MAX_FTS_BODY_BYTES = 200 * 1024;
export const MAX_SNAPSHOTS = 5;
export const MAX_CANDIDATES = 300;
const MIN_SIGNED_IN_TEXT = 200;
const MAX_DWELL_PER_MSG = 24 * 60 * 60 * 1000;

export class ApiError extends Error {
  constructor(code, message) { super(`${code}: ${message}`); this.code = code; }
}
const badReq = (m) => new ApiError("bad_request", m);

// ---------- text helpers ----------

const enc = new TextEncoder();
const dec = new TextDecoder();
export const utf8Len = (s) => enc.encode(s).length;

export function truncateUTF8(s, n) {
  const b = enc.encode(s);
  if (b.length <= n) return s;
  while (n > 0 && (b[n] & 0xc0) === 0x80) n--;
  return dec.decode(b.subarray(0, n));
}

export async function hashText(t) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(t)));
  return [...d.subarray(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const STOPWORDS = new Set(`a about above after again against all also am an and any are aren't as at be
because been before being below between both but by can can't cannot could couldn't did didn't do does doesn't
doing don't down during each few for from further get got had hadn't has hasn't have haven't having he her here
hers herself him himself his how however i if in into is isn't it it's its itself just let me more most much
must my myself new no nor not now of off on once one only or other our ours ourselves out over own per same
she should shouldn't since so some such than that that's the their theirs them themselves then there these they
this those through to too under until up upon us use used using very via was wasn't way we were weren't what
when where which while who whom why will with within without won't would wouldn't yes yet you your yours
yourself yourselves http https www com html click here more read sign log menu home skip content main page
privacy cookies cookie terms policy rights reserved copyright search share print email`.split(/\s+/));

const tokenize = (s) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
function isKeyword(t) {
  if ([...t].length < 3 || utf8Len(t) > 40 || STOPWORDS.has(t)) return false;
  return /\p{L}/u.test(t); // all digits isn't a keyword
}

// Top n terms, title terms weighted x3.
export function computeKeywords(title, text, n) {
  const counts = new Map();
  const add = (s, w) => { for (let t of tokenize(s)) { t = t.replace(/^'+|'+$/g, ""); if (isKeyword(t)) counts.set(t, (counts.get(t) || 0) + w); } };
  add(text, 1);
  add(title, 3);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, n).map((x) => x[0]).join(" ");
}

// ---------- search query (D27) ----------

function splitQuery(q) {
  const out = [];
  let b = "", inQ = false;
  for (const r of q) {
    if (r === '"') {
      if (inQ) { out.push(`"${b}"`); b = ""; }
      else if (b) { out.push(b); b = ""; }
      inQ = !inQ;
    } else if (/\s/u.test(r) && !inQ) {
      if (b) { out.push(b); b = ""; }
    } else b += r;
  }
  if (b) out.push(inQ ? `"${b}"` : b);
  return out;
}

function parseDate(s, endOfDay) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
  return d.getTime() + (endOfDay ? 24 * 60 * 60 * 1000 : 0);
}

const ACTIVITY = "COALESCE(p.last_viewed, p.last_opened, p.created_at)";
const BOOKMARKED = "p.bookmarked_at IS NOT NULL AND (p.bookmark_removed_at IS NULL OR p.bookmark_removed_at < p.bookmarked_at)";

export function parseQuery(q) {
  const pq = { terms: [], where: [], args: [] };
  const toks = splitQuery(q);
  toks.forEach((t, i) => {
    const lower = t.toLowerCase();
    const phrase = t.startsWith('"');
    if (!phrase) {
      const c = lower.indexOf(":");
      const k = c >= 0 ? lower.slice(0, c) : "", v = c >= 0 ? lower.slice(c + 1) : "";
      if (c >= 0 && v) {
        if (k === "site") { const d = v.replace(/^www\./, ""); pq.where.push("(p.domain = ? OR p.domain LIKE ?)"); pq.args.push(d, "%." + d); return; }
        if (k === "browser") { pq.where.push("p.last_browser LIKE ?"); pq.args.push(`%${v}%`); return; }
        if (k === "before") { const ms = parseDate(v, false); if (ms !== null) { pq.where.push(`${ACTIVITY} < ?`); pq.args.push(ms); return; } }
        if (k === "after") { const ms = parseDate(v, true); if (ms !== null) { pq.where.push(`${ACTIVITY} >= ?`); pq.args.push(ms); return; } }
        if (k === "guide") {
          pq.where.push(`EXISTS(SELECT 1 FROM guide_items gi JOIN guides g ON g.id=gi.guide_id
            WHERE gi.page_id=p.id AND gi.status<>'removed' AND (g.topic LIKE ? OR g.aliases LIKE ?))`);
          pq.args.push(`%${v}%`, `%${v}%`); return;
        }
        if (k === "is" && v === "starred") { pq.where.push("EXISTS(SELECT 1 FROM guide_items gi WHERE gi.page_id=p.id AND gi.starred=1 AND gi.status<>'removed')"); return; }
        if (k === "is" && v === "bookmarked") { pq.where.push(BOOKMARKED); return; }
        if (k === "has" && v === "note") { pq.where.push("p.note <> ''"); return; }
      }
    }
    if (!/[\p{L}\p{N}]/u.test(t)) return;
    if (phrase) {
      const inner = t.replace(/^"+|"+$/g, "");
      pq.terms.push(`"${inner.replace(/"/g, '""')}"`);
    } else {
      let term = `"${t.replace(/"/g, '""')}"`;
      if (i === toks.length - 1) term += "*"; // prefix match while typing (S01)
      pq.terms.push(term);
    }
  });
  pq.hasText = pq.terms.length > 0;
  return pq;
}

// ---------- results ----------

const PAGE_COLS = `p.id,p.url,p.title,p.domain,p.summary,p.keywords,p.category,p.first_opened,p.last_opened,p.last_viewed,
p.open_count,p.restored_count,p.dwell_ms,p.last_browser,
CASE WHEN ${BOOKMARKED} THEN p.bookmarked_at END AS bookmarked,
p.note,p.imported,p.source_kind,p.source_author,p.source_created,
EXISTS(SELECT 1 FROM guide_items gi WHERE gi.page_id=p.id AND gi.status<>'removed') AS in_guide,
EXISTS(SELECT 1 FROM guide_items gi WHERE gi.page_id=p.id AND gi.starred=1 AND gi.status<>'removed') AS starred`;

function toResult(row) {
  const r = {
    id: row.id, url: row.url, title: row.title, domain: row.domain, summary: row.summary, keywords: row.keywords,
    snippet: row.snip || "", category: row.category, firstOpened: row.first_opened ?? null, lastOpened: row.last_opened ?? null,
    lastViewed: row.last_viewed ?? null, openCount: row.open_count, restoredCount: row.restored_count, dwellMs: row.dwell_ms,
    lastBrowser: row.last_browser, bookmarkedAt: row.bookmarked ?? null, note: row.note, imported: row.imported === 1,
  };
  if (row.source_kind) r.sourceKind = row.source_kind;
  if (row.source_author) r.sourceAuthor = row.source_author;
  if (row.source_created != null) r.sourceCreated = row.source_created;
  return r;
}

function boost(r, row, now) {
  const last = Math.max(r.lastViewed || 0, r.lastOpened || 0);
  const rec = last > 0 ? Math.exp(-Math.max((now - last) / 86400000, 0) / 30) : 0;
  let b = 1 + 0.5 * rec + 0.15 * Math.log1p(r.openCount) + 0.1 * Math.log1p(r.dwellMs / 60000);
  if (row.in_guide) b += 0.15;
  if (row.starred) b += 0.3;
  return b;
}

// ---------- the store ----------

const ALLOWED_REASONS = new Set(["sin", "bc_phn", "on_hcn", "ab_phn", "labelled_id", "dob", "clinical", "url_param", "url_id"]);
const LEVELS = new Set(["full", "title", "ignore", "allow_pii"]);
const MASK_TOKEN = "_masked_";

function mergeReasons(existing, add) {
  const set = new Set();
  for (const r of String(existing || "").split(",")) if (ALLOWED_REASONS.has(r)) set.add(r);
  for (const r of add || []) if (ALLOWED_REASONS.has(r)) set.add(r);
  return [...set].sort().join(",");
}

function norm(url, errMsg) {
  try { return normalizeURL(url); } catch (e) { if (e instanceof NotWeb) throw badReq(errMsg); throw e; }
}

const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const int = (v) => (Number.isFinite(+v) ? Math.trunc(+v) : 0);

export function createStore(db, { now = () => Date.now() } = {}) {
  // ---------- schema ----------

  function migrate() {
    const v = db.get("PRAGMA user_version").user_version;
    if (v > SCHEMA_VERSION) throw new Error(`database schema ${v} is newer than this add-on (${SCHEMA_VERSION}); update Tabitis`);
    for (let next = v + 1; next <= SCHEMA_VERSION; next++) {
      db.tx(() => { db.exec(MIGRATIONS[next]); db.exec(`PRAGMA user_version = ${next}`); });
    }
    if (!getMeta("installed_at")) setMeta("installed_at", String(now()));
  }
  const getMeta = (k) => (db.get("SELECT value FROM meta WHERE key=?", [k]) || {}).value || "";
  const setMeta = (k, v) => db.run("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  // ---------- pages ----------

  function upsertPage(n, title, at) {
    const row = db.get("SELECT id FROM pages WHERE url_norm=?", [n.norm]);
    if (row) return { id: row.id, created: false };
    const cat = isSearchPage(n.clean) ? "search" : "page";
    const { lastId } = db.run("INSERT INTO pages(url_norm,url,domain,title,category,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
      [n.norm, n.clean, n.domain, title, cat, at, at]);
    return { id: lastId, created: true };
  }

  function refreshFTS(id) {
    const p = db.get("SELECT title,url,note,keywords FROM pages WHERE id=?", [id]);
    if (!p) return;
    let body = "", bodyBytes = 0;
    for (const { text } of db.all("SELECT text FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC", [id])) {
      let t = text;
      if (bodyBytes + utf8Len(t) > MAX_FTS_BODY_BYTES) t = truncateUTF8(t, MAX_FTS_BODY_BYTES - bodyBytes);
      body += t + "\n";
      bodyBytes += utf8Len(t) + 1;
      if (bodyBytes >= MAX_FTS_BODY_BYTES) break;
    }
    db.run("DELETE FROM page_fts WHERE rowid=?", [id]);
    db.run("INSERT INTO page_fts(rowid,title,url,note,keywords,body,guides) VALUES(?,?,?,?,?,?,?)", [id, p.title, p.url, p.note, p.keywords, body, ""]);
  }

  // ---------- handlers ----------

  function levelFor(n) {
    const page = db.get("SELECT level FROM rules WHERE scope='page' AND key=?", [n.norm]);
    if (page) return page.level;
    let best = "full", bestLen = -1;
    for (const { key, level } of db.all("SELECT key, level FROM rules WHERE scope='site'")) {
      if (domainMatches(n.domain, key) && key.length > bestLen) { best = level; bestLen = key.length; }
    }
    return best;
  }

  function policy(d) {
    let n;
    try { n = normalizeURL(d.url); } catch (_) { return { level: "reject" }; }
    return { level: levelFor(n), urlNorm: n.norm, category: isSearchPage(n.clean) ? "search" : "page" };
  }

  async function capture(d) {
    const n = norm(d.url, "url must be http(s)");
    const at = int(d.at) || now();
    const trigger = str(d.trigger) || "load";
    let dwell = int(d.dwellMs);
    if (dwell < 0 || dwell > MAX_DWELL_PER_MSG) dwell = 0;
    const text = truncateUTF8(str(d.text).trim(), MAX_TEXT_BYTES);
    const title = truncateUTF8(str(d.title).trim(), 1000);
    const summary = truncateUTF8(str(d.summary).trim(), 1000);
    const visit = str(d.visit), category = str(d.category), browser = str(d.browser);
    const hash = text ? await hashText(text) : "";
    let pageId = 0, stored = false, counted = false;
    db.tx(() => {
      const { id, created } = upsertPage(n, title, at);
      pageId = id;
      const set = ["url=?", "last_browser=?", "updated_at=?", "last_activity=MAX(COALESCE(last_activity,0),?)"];
      const args = [n.clean, browser, at, at];
      if (title) { set.push("title=?"); args.push(title); }
      if (summary) { set.push("summary=?"); args.push(summary); }
      if (category === "login" || category === "search") { set.push("category=?"); args.push(category); }
      if (dwell > 0) { set.push("dwell_ms=dwell_ms+?"); args.push(dwell); }
      if (d.sourceKind === "confluence" || d.sourceKind === "jira") {
        set.push("source_kind=?"); args.push(d.sourceKind);
        const a = truncateUTF8(str(d.sourceAuthor).trim(), 200);
        if (a) { set.push("source_author=?"); args.push(a); }
        if (int(d.sourceCreated) > 0) { set.push("source_created=?"); args.push(int(d.sourceCreated)); }
      }
      if (visit === "open") {
        set.push("open_count=open_count+1", "last_opened=?", "first_opened=COALESCE(first_opened,?)", "last_viewed=MAX(COALESCE(last_viewed,0),?)", "imported=0");
        args.push(at, at, at);
        counted = true;
      } else if (visit === "restored") {
        set.push("restored_count=restored_count+1", "first_opened=COALESCE(first_opened,?)", "imported=0");
        args.push(at);
      }
      db.run(`UPDATE pages SET ${set.join(",")} WHERE id=?`, [...args, id]);
      if (visit === "open" || visit === "restored" || visit === "guide-import") {
        db.run("INSERT INTO visits(page_id,at,browser,kind,tab_key) VALUES(?,?,?,?,?)", [id, at, browser, visit, str(d.tabKey)]);
      }
      if (text) {
        const last = db.get("SELECT text_hash FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC LIMIT 1", [id]);
        if (!last || last.text_hash !== hash) {
          db.run("INSERT INTO snapshots(page_id,captured_at,trigger,browser,text_hash,text) VALUES(?,?,?,?,?,?)", [id, at, trigger, browser, hash, text]);
          db.run(`DELETE FROM snapshots WHERE page_id=? AND id NOT IN
            (SELECT id FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC LIMIT ?)`, [id, id, MAX_SNAPSHOTS]);
          const t = title || db.get("SELECT title FROM pages WHERE id=?", [id]).title;
          db.run("UPDATE pages SET keywords=?, imported=0 WHERE id=?", [computeKeywords(t, text, 8), id]);
          stored = true;
        }
      }
      if (visit !== "guide-import" && category !== "login" && utf8Len(text) >= MIN_SIGNED_IN_TEXT) {
        db.run("UPDATE pages SET seen_real_at=MAX(COALESCE(seen_real_at,0),?) WHERE id=?", [at, id]);
      }
      if (stored || created || title) refreshFTS(id);
    });
    return { pageId, snapshotStored: stored, visitCounted: counted };
  }

  function flag(d) {
    let s;
    try { s = stripURL(d.urlStripped); } catch (_) { throw badReq("url must be http(s)"); } // defensive: re-strip
    const at = int(d.at) || now();
    const browser = str(d.browser);
    let id;
    db.tx(() => {
      const row = db.get("SELECT id, reasons, status FROM flagged WHERE url_stripped=?", [s.stripped]);
      if (!row) {
        id = db.run("INSERT INTO flagged(url_stripped,domain,reasons,first_seen,last_seen,browser) VALUES(?,?,?,?,?,?)",
          [s.stripped, s.domain, mergeReasons("", d.reasons), at, at, browser]).lastId;
        return;
      }
      id = row.id;
      const status = row.status === "dismissed" ? "pending" : row.status;
      db.run("UPDATE flagged SET reasons=?, last_seen=MAX(last_seen,?), seen_count=seen_count+1, browser=?, status=? WHERE id=?",
        [mergeReasons(row.reasons, d.reasons), at, browser, status, id]);
    });
    return { flagId: id };
  }

  function flaggedList() {
    const items = db.all(`SELECT id,url_stripped,domain,reasons,first_seen,last_seen,seen_count,browser FROM flagged
      WHERE status='pending' ORDER BY last_seen DESC LIMIT 200`).map((r) => ({
      id: r.id, urlStripped: r.url_stripped, domain: r.domain, reasons: r.reasons.split(","),
      firstSeen: r.first_seen, lastSeen: r.last_seen, seenCount: r.seen_count, browser: r.browser,
    }));
    return { items };
  }

  const setRule = (scope, key, level, at) => db.run(`INSERT INTO rules(scope,key,level,created_at) VALUES(?,?,?,?)
    ON CONFLICT(scope,key) DO UPDATE SET level=excluded.level`, [scope, key, level, at]);

  function flagResolve(d) {
    const row = db.get("SELECT url_stripped, domain FROM flagged WHERE id=?", [int(d.id)]);
    if (!row) throw new ApiError("not_found", "no such flagged page");
    const u = row.url_stripped, at = now();
    let reopen = u;
    if (u.includes(MASK_TOKEN)) {
      const i = u.indexOf("/", "https://".length);
      if (i >= 0) reopen = u.slice(0, i + 1);
    }
    db.tx(() => {
      let status;
      switch (d.action) {
        case "allow_page": setRule("page", normalizeURL(u).norm, "allow_pii", at); status = "allowed_page"; break;
        case "allow_site": setRule("site", row.domain, "allow_pii", at); status = "allowed_site"; break;
        case "ignore_site": setRule("site", row.domain, "ignore", at); status = "ignored_site"; break;
        case "dismiss": status = "dismissed"; break;
        default: throw badReq("unknown action");
      }
      db.run("UPDATE flagged SET status=? WHERE id=?", [status, int(d.id)]);
    });
    return d.action === "allow_page" || d.action === "allow_site" ? { reopenUrl: reopen } : {};
  }

  function ruleKey(scope, key) {
    key = str(key).trim();
    if (scope === "page") return norm(key, "page rule needs an http(s) url").norm;
    if (key.includes("://")) return norm(key, "bad site").domain;
    key = key.toLowerCase().replace(/^www\./, "");
    if (!key || /[/ ]/.test(key)) throw badReq("bad site");
    return key;
  }

  const rulesList = () => ({ rules: db.all("SELECT id,scope,key,level FROM rules ORDER BY scope,key") });

  function ruleSet(d) {
    if (d.scope !== "site" && d.scope !== "page") throw badReq("scope must be site or page");
    if (!LEVELS.has(d.level)) throw badReq("bad level");
    const key = ruleKey(d.scope, d.key);
    setRule(d.scope, key, d.level, now());
    return { id: db.get("SELECT id FROM rules WHERE scope=? AND key=?", [d.scope, key]).id };
  }

  function ruleDelete(d) { db.run("DELETE FROM rules WHERE id=?", [int(d.id)]); return {}; }

  const exportSettings = () => ({ format: "tabitis-settings", version: 1, rules: rulesList().rules.map(({ id, ...r }) => r) });

  function importSettings(d) {
    if (d.format !== "tabitis-settings") throw badReq("not a tabitis settings file");
    let n = 0;
    const at = now();
    db.tx(() => {
      for (const r of Array.isArray(d.rules) ? d.rules : []) {
        if (!r || !LEVELS.has(r.level) || (r.scope !== "site" && r.scope !== "page")) continue;
        let key;
        try { key = ruleKey(r.scope, r.key); } catch (_) { continue; }
        setRule(r.scope, key, r.level, at);
        n++;
      }
    });
    return { imported: n };
  }

  function viewed(d) {
    let n;
    try { n = normalizeURL(d.url); } catch (_) { return { updated: false }; }
    const at = int(d.at) || now();
    const { changes } = db.run(`UPDATE pages SET last_viewed=?, last_activity=MAX(COALESCE(last_activity,0),?), last_browser=?
      WHERE url_norm=? AND COALESCE(last_viewed,0) < ?`, [at, at, str(d.browser), n.norm, at]);
    return { updated: changes > 0 };
  }

  function note(d) {
    const n = norm(d.url, "url must be http(s)");
    const at = now();
    let id;
    db.tx(() => {
      id = upsertPage(n, "", at).id;
      db.run("UPDATE pages SET note=?, updated_at=? WHERE id=?", [truncateUTF8(str(d.note).trim(), 2000), at, id]);
      refreshFTS(id);
    });
    return { pageId: id };
  }

  function deletePages(where, args) {
    let n = 0;
    db.tx(() => {
      db.run(`DELETE FROM page_fts WHERE rowid IN (SELECT id FROM pages WHERE ${where})`, args);
      // No foreign-key cascade is relied on: delete children explicitly.
      db.run(`DELETE FROM snapshots WHERE page_id IN (SELECT id FROM pages WHERE ${where})`, args);
      db.run(`DELETE FROM visits WHERE page_id IN (SELECT id FROM pages WHERE ${where})`, args);
      n = db.run(`DELETE FROM pages WHERE ${where}`, args).changes;
    });
    return n;
  }

  const forgetPage = (d) => ({ deleted: deletePages("url_norm=?", [norm(d.url, "url must be http(s)").norm]) });
  function forgetSite(d) {
    const dom = ruleKey("site", d.domain);
    return { deleted: deletePages("domain=? OR domain LIKE ?", [dom, "%." + dom]) };
  }

  function search(d) {
    const start = Date.now();
    let limit = int(d.limit), offset = Math.max(int(d.offset), 0);
    if (limit <= 0 || limit > 50) limit = 50;
    const pq = parseQuery(str(d.q));
    const where = pq.where.length ? " AND " + pq.where.join(" AND ") : "";
    let results;
    if (pq.hasText) {
      const t = now();
      const rank = "bm25(page_fts, 5.0, 2.0, 4.0, 3.0, 1.0, 4.0)";
      const rows = db.all(`SELECT ${PAGE_COLS}, ${rank} AS rank, snippet(page_fts, 4, char(2), char(3), '…', 14) AS snip
        FROM page_fts JOIN pages p ON p.id = page_fts.rowid
        WHERE page_fts MATCH ?${where} ORDER BY ${rank} LIMIT ?`, [pq.terms.join(" "), ...pq.args, MAX_CANDIDATES]);
      results = rows.map((row) => { const r = toResult(row); return { r, score: -row.rank * boost(r, row, t) }; })
        .sort((a, b) => b.score - a.score).map((x) => x.r); // Array sort is stable
    } else {
      results = db.all(`SELECT ${PAGE_COLS} FROM pages p WHERE 1=1${where} ORDER BY ${ACTIVITY} DESC LIMIT ?`, [...pq.args, MAX_CANDIDATES]).map(toResult);
    }
    const total = results.length;
    return { results: results.slice(offset, offset + limit), total, capped: total >= MAX_CANDIDATES, tookMs: Date.now() - start };
  }

  function listPages(where, order, limit, args = []) {
    limit = int(limit);
    if (limit <= 0 || limit > 50) limit = 20;
    return db.all(`SELECT ${PAGE_COLS} FROM pages p WHERE ${where} ORDER BY ${order} LIMIT ?`, [...args, limit]).map(toResult);
  }

  const recent = (d) => ({ results: listPages("p.imported = 0 AND (p.last_viewed IS NOT NULL OR p.last_opened IS NOT NULL)",
    "MAX(COALESCE(p.last_viewed,0), COALESCE(p.last_opened,0)) DESC", d.limit) });

  const frequent = (d) => ({ results: listPages(`p.open_count >= ? AND p.category = 'page' AND p.imported = 0 AND NOT (${BOOKMARKED})`,
    "p.open_count DESC, p.last_opened DESC", d.limit, [int(d.minOpens) > 0 ? int(d.minOpens) : 3]) });

  function status() {
    const c = (q, a) => db.get(q, a).n;
    const sod = new Date(now()); sod.setHours(0, 0, 0, 0);
    const today = new Map();
    const tally = (q, field) => {
      for (const r of db.all(q, [sod.getTime()])) {
        if (!today.has(r.browser)) today.set(r.browser, { browser: r.browser, opens: 0, captures: 0 });
        today.get(r.browser)[field] = r.n;
      }
    };
    tally("SELECT browser, COUNT(*) AS n FROM visits WHERE at>=? AND kind='open' GROUP BY browser", "opens");
    tally("SELECT browser, COUNT(*) AS n FROM snapshots WHERE captured_at>=? GROUP BY browser", "captures");
    return {
      platform: "android", storeVersion: STORE_VERSION, schema: SCHEMA_VERSION, dbBytes: db.bytes(),
      pages: c("SELECT COUNT(*) AS n FROM pages"), snapshots: c("SELECT COUNT(*) AS n FROM snapshots"),
      flaggedPending: c("SELECT COUNT(*) AS n FROM flagged WHERE status='pending'"),
      today: [...today.values()].sort((a, b) => (a.browser < b.browser ? -1 : 1)),
      installs: [], reconcile: [], lastBackupAt: 0, lastIntegrity: "", restoredFromBackupAt: 0,
      installedAt: +getMeta("installed_at") || 0,
    };
  }

  const handlers = {
    ping: () => ({ pong: true }), policy, capture, flag, viewed, search, recent, frequent, status,
    flagged_list: flaggedList, flag_resolve: flagResolve, rules_list: rulesList, rule_set: ruleSet, rule_delete: ruleDelete,
    forget_page: forgetPage, forget_site: forgetSite, note, export_settings: exportSettings, import_settings: importSettings,
  };

  migrate();

  return {
    types: Object.keys(handlers),
    // Returns the answer's data, or throws ApiError / Error.
    async handle(type, data) {
      const fn = handlers[type];
      if (!fn) throw new ApiError("unknown_type", type);
      return fn(data && typeof data === "object" ? data : {});
    },
  };
}
