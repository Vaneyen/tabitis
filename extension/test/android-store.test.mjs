// The Android store (src/android/lib/store-core.js), run in Node over the same
// SQLite WebAssembly build the phone uses (in-memory database). The cases are
// ported from the helper's Go tests so both platforms behave the same.
// All test content is synthetic (docs/08 rule 2).
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "../vendor/sqlite-wasm/node.mjs";
import { adapt } from "../src/android/lib/sqlite-adapter.js";
import { createStore, computeKeywords, MAX_TEXT_BYTES } from "../src/android/lib/store-core.js";
import { normalizeURL, isSearchPage } from "../src/android/lib/normalize.js";

const sqlite3 = await sqlite3InitModule();
const NOW = new Date(2026, 10, 26, 12, 0, 0).getTime();
const DAY = 86400000;

function env() {
  const db = adapt(new sqlite3.oo1.DB(":memory:", "c"));
  const store = createStore(db, { now: () => NOW });
  const call = (t, d = {}) => store.handle(t, JSON.parse(JSON.stringify(d)));
  const results = async (t, d) => (await call(t, d)).results;
  return { db, store, call, results };
}

test("normalize: helper cases", () => {
  const cases = [
    ["https://WWW.Example.com:443/a/b/?utm_source=x&b=2&a=1#section", "https://example.com/a/b?a=1&b=2", "https://www.example.com/a/b/?b=2&a=1", "example.com"],
    ["http://example.com", "http://example.com/", "http://example.com/", "example.com"],
    ["https://app.test/#/board/7?x=1", "https://app.test/#/board/7?x=1", "https://app.test/#/board/7?x=1", "app.test"],
    ["https://x.test/p?fbclid=abc&gclid=1", "https://x.test/p", "https://x.test/p", "x.test"],
    ["https://x.test:8443/p", "https://x.test:8443/p", "https://x.test:8443/p", "x.test"],
    ["https://wiki.example.test/wiki/spaces/TPD/pages/123/Old+Title", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123/Old+Title", "wiki.example.test"],
    ["https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "wiki.example.test"],
    ["https://wiki.example.test/wiki/spaces/TPD/pages/123/T?xpis=abc&atlOrigin=x&additional_analytics=queryHash---1&search_id=s&atl_f=PAGETREE&rovoJourneyId=r", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123/T", "wiki.example.test"],
    ["https://wiki.example.test/wiki/spaces/TPD/pages/edit-v2/123", "https://wiki.example.test/wiki/spaces/TPD/pages/edit-v2/123", "https://wiki.example.test/wiki/spaces/TPD/pages/edit-v2/123", "wiki.example.test"],
  ];
  for (const [inp, norm, clean, domain] of cases) assert.deepEqual(normalizeURL(inp), { norm, clean, domain }, inp);
  for (const bad of ["chrome://settings", "about:blank", "file:///c:/x", "edge://newtab", "moz-extension://x/y", "data:text/html,hi", ""]) {
    assert.throws(() => normalizeURL(bad), bad);
  }
  assert.ok(isSearchPage("https://www.google.ca/search?q=go+sqlite"));
  assert.ok(!isSearchPage("https://www.google.ca/maps"));
});

test("keywords", () => {
  assert.equal(computeKeywords("Connection pooling", "the pool of connections; pooling pooling database database database the and", 3), "pooling connection database");
});

test("capture: visits and snapshots", async () => {
  const { db, call, results } = env();
  const u = "https://docs.test/guide?utm_campaign=z";
  let r = await call("capture", { url: u, title: "Guide", text: "alpha bravo charlie", trigger: "load", visit: "open", at: NOW, browser: "Firefox-Phone", summary: "A guide" });
  assert.equal(r.visitCounted, true); assert.equal(r.snapshotStored, true);
  r = await call("capture", { url: "https://docs.test/guide", text: "alpha bravo charlie", trigger: "blur", visit: "none", at: NOW + 1000, browser: "Firefox-Phone", dwellMs: 45000 });
  assert.equal(r.snapshotStored, false); assert.equal(r.visitCounted, false);
  await call("capture", { url: u, visit: "restored", at: NOW + 2000, browser: "Firefox-Phone" });
  for (let i = 0; i < 7; i++) {
    await call("capture", { url: u, text: `version ${String.fromCharCode(97 + i)} delta echo`, trigger: "periodic", visit: "none", at: NOW + 3000 + i, browser: "Firefox-Phone" });
  }
  const p = db.get("SELECT open_count, restored_count, dwell_ms FROM pages");
  assert.deepEqual([p.open_count, p.restored_count, p.dwell_ms], [1, 1, 45000]);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM snapshots").n, 5);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM visits").n, 2);
  assert.equal((await results("search", { q: "alpha" })).length, 0, "oldest text gone after the 5-version cap");
  assert.equal((await results("search", { q: "version" })).length, 1);
  await assert.rejects(call("capture", { url: "chrome://history" }), /bad_request/);
});

test("capture: text cap keeps whole characters", async () => {
  const { db, call } = env();
  await call("capture", { url: "https://big.test/", text: "é".repeat(80 * 1024), visit: "open", browser: "b" });
  const r = db.get("SELECT length(CAST(text AS BLOB)) AS n, text FROM snapshots");
  assert.ok(r.n <= MAX_TEXT_BYTES && r.text.endsWith("é"), `${r.n} bytes`);
});

async function seed(call) {
  const pages = [
    ["https://blog.test/pooling", "Connection pooling in Go", "database connection pooling explained with pgx", "Edge-Work", 1, 5],
    ["https://news.test/old", "Old pooling article", "connection pooling for mainframes", "Firefox", 300, 1],
    ["https://wiki.test/otel", "OpenTelemetry collector", "collector pipelines receivers exporters", "Chrome", 2, 2],
    ["https://shop.test/kettle", "Kettle", "stainless kettle 1.7L", "Brave", 10, 1],
  ];
  for (const [url, title, text, browser, ago, opens] of pages) {
    for (let i = 0; i < opens; i++) await call("capture", { url, title, text, visit: "open", at: NOW - ago * DAY + i, browser });
  }
}

test("search: ranking and operators", async () => {
  const { call, results } = env();
  await seed(call);
  let r = await results("search", { q: "pooling" });
  assert.equal(r.length, 2); assert.equal(r[0].url, "https://blog.test/pooling");
  assert.ok(r[0].snippet.includes("\u0002") && r[0].snippet.includes("pgx"), r[0].snippet);
  assert.equal((await results("search", { q: "pool" })).length, 2, "prefix match on the last word");
  r = await results("search", { q: "pooling site:news.test" });
  assert.equal(r.length, 1); assert.equal(r[0].url, "https://news.test/old");
  assert.equal((await results("search", { q: "browser:edge" })).length, 1);
  assert.equal((await results("search", { q: "pooling before:2026-02-15" })).length, 1);
  assert.equal((await results("search", { q: "after:2026-11-20" })).length, 2);
  assert.equal((await results("search", { q: '"connection pooling" mainframes' })).length, 1);
  for (const q of ['"unclosed', "a AND OR NOT", "(*)", "-", "col:val", "NEAR(x y)", "'", '"" ""']) await call("search", { q });
  await call("note", { url: "https://wiki.test/otel", note: "needed for the ADR" });
  assert.equal((await results("search", { q: "adr" })).length, 1);
  assert.equal((await results("search", { q: "has:note" })).length, 1);
  assert.equal((await results("search", { q: "is:bookmarked" })).length, 0);
  assert.equal((await results("search", { q: "" })).length, 4, "empty query lists recent pages");
  r = await results("frequent", {});
  assert.equal(r.length, 1); assert.equal(r[0].url, "https://blog.test/pooling");
  const s = await call("search", { q: "pooling" });
  assert.equal(s.total, 2); assert.equal(s.capped, false); assert.equal(typeof s.tookMs, "number");
});

test("policy, rules and the review queue", async () => {
  const { call } = env();
  const pol = async (url) => (await call("policy", { url })).level;
  assert.equal(await pol("https://anything.test/"), "full");
  assert.equal(await pol("edge://settings"), "reject");
  await call("rule_set", { scope: "site", key: "mail.test", level: "ignore" });
  await call("rule_set", { scope: "site", key: "inbox.mail.test", level: "title" });
  await call("rule_set", { scope: "page", key: "https://inbox.mail.test/ok?utm_source=a", level: "full" });
  assert.equal(await pol("https://www.mail.test/x"), "ignore");
  assert.equal(await pol("https://inbox.mail.test/y"), "title");
  assert.equal(await pol("https://inbox.mail.test/ok"), "full");

  const f = await call("flag", { urlStripped: "https://clinic.test/patient/view?id=1#top", reasons: ["dob", "evil value 123"], browser: "Firefox-Phone" });
  await call("flag", { urlStripped: "https://clinic.test/patient/view", reasons: ["sin"], browser: "Firefox-Phone" });
  let items = (await call("flagged_list")).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].urlStripped, "https://clinic.test/patient/view");
  assert.equal(items[0].seenCount, 2);
  assert.deepEqual(items[0].reasons, ["dob", "sin"]);
  assert.equal((await call("status")).pages, 0, "a flag must not create a page (C03)");
  const res = await call("flag_resolve", { id: f.flagId, action: "allow_page" });
  assert.equal(res.reopenUrl, "https://clinic.test/patient/view");
  assert.equal(await pol("https://clinic.test/patient/view"), "allow_pii");
  assert.equal((await call("flagged_list")).items.length, 0);

  const f2 = await call("flag", { urlStripped: "https://clinic.test/p/_masked_", reasons: ["url_id"] });
  assert.equal((await call("flag_resolve", { id: f2.flagId, action: "allow_site" })).reopenUrl, "https://clinic.test/");
  const f3 = await call("flag", { urlStripped: "https://lab.test/r", reasons: ["dob"] });
  await call("flag_resolve", { id: f3.flagId, action: "dismiss" });
  await call("flag", { urlStripped: "https://lab.test/r", reasons: ["dob"] });
  assert.equal((await call("flagged_list")).items.length, 1, "a dismissed flag re-queues");

  const exp = await call("export_settings");
  const other = env();
  assert.ok((await other.call("import_settings", exp)).imported >= 4);
  await assert.rejects(call("import_settings", { format: "nope" }), /bad_request/);
});

test("forget and status", async () => {
  const { call, results } = env();
  await seed(call);
  await call("forget_page", { url: "https://shop.test/kettle" });
  assert.equal((await results("search", { q: "kettle" })).length, 0);
  await call("forget_site", { domain: "blog.test" });
  assert.equal((await results("search", { q: "pgx" })).length, 0);
  await call("flag", { urlStripped: "https://flagged.test/x", reasons: ["dob"], at: NOW });
  await call("capture", { url: "https://today.test/", title: "T", text: "today text", visit: "open", at: NOW, browser: "Firefox-Phone" });
  const st = await call("status");
  assert.equal(st.platform, "android");
  assert.equal(st.pages, 3);
  assert.equal(st.flaggedPending, 1);
  assert.deepEqual(st.today, [{ browser: "Firefox-Phone", opens: 1, captures: 1 }]);
  assert.ok(st.dbBytes > 0);
  assert.equal((await results("recent", {})).length, 3);
});

test("viewed only moves forward", async () => {
  const { call } = env();
  await call("capture", { url: "https://v.test/", title: "V", text: "v", visit: "open", at: NOW, browser: "b" });
  assert.equal((await call("viewed", { url: "https://v.test/", at: NOW + 5 })).updated, true);
  assert.equal((await call("viewed", { url: "https://v.test/", at: NOW + 1 })).updated, false);
  assert.equal((await call("viewed", { url: "about:blank" })).updated, false);
});

test("Confluence/Jira creator (D53)", async () => {
  const { call, results } = env();
  const u = "https://example-team.atlassian.net/browse/ABC-42";
  const created = 1709634153000;
  await call("capture", { url: u, title: "ABC-42 Fix the widget", text: "steps to reproduce the widget bug", trigger: "load", visit: "open",
    at: NOW, browser: "Firefox", sourceKind: "jira", sourceAuthor: "  Ana   Example ", sourceCreated: created });
  await call("capture", { url: u, text: "steps to reproduce the widget bug, updated", trigger: "periodic", visit: "none", at: NOW + 1000, browser: "Firefox" });
  for (const t of ["recent", "search"]) {
    const r = await results(t, { q: "widget" });
    assert.equal(r.length, 1, t);
    assert.equal(r[0].sourceKind, "jira"); assert.equal(r[0].sourceAuthor, "Ana   Example"); assert.equal(r[0].sourceCreated, created);
  }
  await call("capture", { url: "https://docs.example.test/p", title: "P", text: "plain page text", trigger: "load", visit: "open",
    at: NOW + 2000, browser: "Firefox", sourceKind: "github", sourceAuthor: "Someone", sourceCreated: 5 });
  const plain = (await results("search", { q: "plain" }))[0];
  assert.ok(!("sourceKind" in plain) && !("sourceAuthor" in plain) && !("sourceCreated" in plain));
});

test("schema: a reopened database is not migrated again", () => {
  const raw = new sqlite3.oo1.DB(":memory:", "c");
  createStore(adapt(raw), { now: () => NOW });
  createStore(adapt(raw), { now: () => NOW });
  assert.equal(raw.selectValue("PRAGMA user_version"), 6);
});

test("unknown type is refused", async () => {
  await assert.rejects(env().call("bookmark", {}), /unknown_type/);
});
