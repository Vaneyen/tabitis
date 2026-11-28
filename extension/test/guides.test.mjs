// Guides, dead-link and bookmark tests. All content is synthetic (docs/08 rule 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { classifyLoad, isPrivateHost, isLinkOnlyUrl } from "../src/desktop/lib/linkcheck.js";
import { bookmarksToGuides, prioritise, bookmarksHtml } from "../src/desktop/lib/bookmarks.js";

const require = createRequire(import.meta.url);
const G = require("../src/desktop/lib/guide-parse.js");

// ---------- a tiny fake DOM, just enough for blocksFromDom ----------

function text(s) { return { nodeType: 3, nodeName: "#text", nodeValue: s, get textContent() { return s; } }; }
function h(tag, attrs, ...kids) {
  const el = {
    nodeType: 1, nodeName: tag.toUpperCase(), attrs: attrs || {}, hidden: false,
    childNodes: kids.map((k) => (typeof k === "string" ? text(k) : k)),
    getAttribute(a) { return this.attrs[a] ?? null; },
    get href() { return this.attrs.href; },
    get children() { return this.childNodes.filter((c) => c.nodeType === 1); },
    get textContent() { return this.childNodes.map((c) => c.textContent).join(""); },
    querySelectorAll(sel) {
      const want = sel.split(",").map((x) => x.trim().toUpperCase());
      const out = [];
      const walk = (n) => { for (const c of n.childNodes || []) { if (c.nodeType === 1) { if (want.includes(c.nodeName)) out.push(c); walk(c); } } };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  for (const c of el.childNodes) c.parentNode = el;
  return el;
}
const env = {
  isBold: (el) => !!(el.attrs && /bold/.test(el.attrs.style || "")),
  indentOf: (el) => { const m = /margin-left:\s*(\d+)px/.exec((el.attrs && el.attrs.style) || ""); return m ? Number(m[1]) : 0; },
};

// Structure copied from Vaneyen's real guides; words are invented.
function fixtureDom() {
  return h("div", {},
    h("p", {}, "This is my personal guide to all things Widget Platform related, and where to find them, so I don’t keep getting lost."),
    h("p", {}, "Bolded links are where I spend most of my time."),
    h("h1", {}, "Design"),
    h("ul", {},
      h("li", {}, h("a", { href: "https://wiki.example.test/ui" }, h("strong", {}, "Widget UI Designs")), " - If it isn’t in here, it isn’t in scope."),
      h("li", {}, h("a", { href: "https://wiki.example.test/arch" }, "Widget Architecture"), " – The architect’s notes.",
        h("ul", {}, h("li", {}, h("a", { href: "https://wiki.example.test/arch/ctx" }, "Context diagram"))))),
    h("p", {}, h("strong", {}, "Historical documents"), " (newest first)"),
    h("p", {}, "Project: ", h("a", { href: "https://tracker.example.test/WID-1" }, "Rollout ticket")),
    h("p", { style: "margin-left: 30px;" }, h("a", { href: "https://wiki.example.test/workshop" }, "Workshop summary"), " - Notes from the day"),
    h("p", {}, "(Fixed 30-day cycles for now.)"),
    h("p", {}, h("a", { href: "https://a.example.test/1" }, "First"), " - one ", h("a", { href: "https://a.example.test/2" }, "Second"), " - two"),
    h("table", {}, h("tr", {}, h("td", {}, "PO"), h("td", {}, "Patient Orchestrator, see ", h("a", { href: "https://wiki.example.test/po" }, "PO page")))),
    h("figure", {}, h("img", { src: "/download/attachments/1/context.png?version=2", alt: "" }), h("figcaption", {}, "Widget context diagram")),
    h("p", {}, h("a", { href: "#top" }, "Back to top")),
  );
}

test("blocksToGuide: sections, stars, prefixes, notes, children, tables, embeds", () => {
  const blocks = G.blocksFromDom(fixtureDom(), env);
  const g = G.blocksToGuide(blocks, { title: "My Widget Platform Documentation Guide", url: "https://wiki.example.test/guide" });
  assert.equal(g.topic, "Widget Platform");
  assert.match(g.intro, /^This is my personal guide/);
  assert.match(g.intro, /\nBolded links are where/);
  assert.deepEqual(g.sections.map((s) => s.heading), ["Design", "Historical documents"]);
  const [design, hist] = g.sections;
  assert.deepEqual(design.items[0], { kind: "link", url: "https://wiki.example.test/ui", text: "Widget UI Designs", starred: true, note: "If it isn’t in here, it isn’t in scope." });
  assert.equal(design.items[1].note, "The architect’s notes.");
  assert.equal(design.items[2].text, "Context diagram");
  assert.equal(design.items[2].depth, 1);
  assert.equal(hist.note, "(newest first)");
  assert.deepEqual(hist.items[0], { kind: "link", url: "https://tracker.example.test/WID-1", text: "Rollout ticket", prefix: "Project:" });
  assert.equal(hist.items[1].depth, 1, "indented paragraph is a child");
  assert.equal(hist.items[1].note, "Notes from the day");
  assert.deepEqual(hist.items[2], { kind: "note", text: "(Fixed 30-day cycles for now.)" });
  assert.equal(hist.items[3].note, "one");
  assert.equal(hist.items[4].note, "two");
  assert.equal(hist.items[5].url, "https://wiki.example.test/po");
  assert.equal(hist.items[5].prefix, "PO · Patient Orchestrator, see");
  assert.deepEqual(hist.items[6], { kind: "embed", text: "Widget context diagram" });
  assert.equal(hist.items[7].kind, "note", "same-page anchors are text, not links");
});

test("topic from title, (was X) alias, no-intro guides", () => {
  assert.deepEqual(G.topicFromTitle("The Widget Platform (was Gadgets) Documentation Guide"), { topic: "Widget Platform", aliases: ["Gadgets"] });
  assert.deepEqual(G.topicFromTitle("My Recipes Documentation Guide"), { topic: "Recipes", aliases: [] });
  const g = G.blocksToGuide([{ type: "para", depth: 0, segments: [{ text: "Jira", bold: true }] },
    { type: "para", depth: 0, segments: [{ href: "https://x.example.test/a", text: "A", bold: false }] }],
  { title: "My Widgets Documentation Guide" });
  assert.equal(g.topic, "Widgets");
  assert.equal(g.intro, "");
  assert.equal(g.sections[0].heading, "Jira");
  // Intro topic differs from title topic: title topic becomes an alias.
  const g2 = G.blocksToGuide([{ type: "para", depth: 0, segments: [{ text: "This is my personal guide to all things WP related, and where", bold: false }] }],
    { title: "My Widget Platform Documentation Guide" });
  assert.equal(g2.topic, "WP");
  assert.deepEqual(g2.aliases, ["Widget Platform"]);
  // kind=page: no intro detection, topic is the title.
  const g3 = G.blocksToGuide([], { title: "Team Onboarding Guide", kind: "page" });
  assert.equal(g3.kind, "page");
  assert.equal(g3.topic, "Team Onboarding Guide");
});

test("br splits a paragraph into separate lines", () => {
  const dom = h("div", {}, h("p", {}, "Intro line", h("br", {}), h("a", { href: "https://x.example.test/" }, "Linked")));
  const blocks = G.blocksFromDom(dom, env);
  assert.equal(blocks.length, 2);
});

// ---------- dead links (docs/10 test 7) ----------

test("classifyLoad reasons", () => {
  const u = "https://wiki.example.test/page";
  assert.deepEqual(classifyLoad({ url: u, statusCode: 404 }), { status: "dead", reason: "not-found" });
  assert.deepEqual(classifyLoad({ url: u, statusCode: 410 }), { status: "dead", reason: "not-found" });
  assert.deepEqual(classifyLoad({ url: u, statusCode: 403 }), { status: "dead", reason: "no-access" });
  assert.deepEqual(classifyLoad({ url: u, error: "net::ERR_NAME_NOT_RESOLVED" }), { status: "dead", reason: "host-gone" });
  assert.deepEqual(classifyLoad({ url: "https://argo.private.example.test/x", error: "net::ERR_NAME_NOT_RESOLVED" }), { status: "dead", reason: "network" });
  assert.deepEqual(classifyLoad({ url: "http://intranet/x", error: "NS_ERROR_UNKNOWN_HOST" }), { status: "dead", reason: "network" });
  assert.deepEqual(classifyLoad({ url: u, error: "net::ERR_CONNECTION_TIMED_OUT" }), { status: "dead", reason: "network" });
  assert.deepEqual(classifyLoad({ url: u, statusCode: 200, title: "Page not found - Wiki", captured: true, textLength: 300, text: "x" }), { status: "dead", reason: "not-found" });
  assert.deepEqual(classifyLoad({ url: u, statusCode: 200, title: "Wiki", captured: true, textLength: 200, text: "We can't find that page. It may have been moved." }), { status: "dead", reason: "not-found" });
  assert.deepEqual(classifyLoad({ url: u, statusCode: 200, title: "Wiki", captured: true, textLength: 200, text: "You don't have permission to view this page." }), { status: "dead", reason: "no-access" });
  // a real, long article that mentions "page not found" is fine
  assert.equal(classifyLoad({ url: u, statusCode: 200, title: "Handling errors", captured: true, textLength: 9000, text: "How to show a page not found screen..." }).status, "ok");
  assert.equal(classifyLoad({ url: u, statusCode: 200, title: "Fixing module not found errors", captured: true, textLength: 9000, text: "..." }).status, "ok");
  assert.deepEqual(classifyLoad({ url: u, finalUrl: "https://wiki.example.test/", statusCode: 200, captured: true, textLength: 5000, title: "Home" }),
    { status: "dead", reason: "moved", finalUrl: "https://wiki.example.test/" });
  assert.equal(classifyLoad({ url: u, finalUrl: "https://login.microsoftonline.com/common/oauth2", statusCode: 200 }).status, "needs-login");
  assert.equal(classifyLoad({ url: u, finalUrl: "https://wiki.example.test/login?next=/page", statusCode: 200 }).status, "needs-login");
  assert.equal(classifyLoad({ url: u, statusCode: 200, captured: true, textLength: 5000, category: "login" }).status, "needs-login");
  assert.equal(classifyLoad({ url: "https://miro.com/app/board/x/", statusCode: 200, captured: true, textLength: 5000 }).status, "link-only");
  assert.equal(classifyLoad({ url: u, statusCode: 200, contentType: "application/pdf" }).status, "link-only");
  assert.equal(classifyLoad({ url: u, statusCode: 200, captured: true, textLength: 5000, flagged: true }).status, "flagged");
  assert.equal(classifyLoad({ url: u, statusCode: 200, captured: true, textLength: 5000, title: "Spec" }).status, "ok");
  assert.equal(classifyLoad({ url: u, finalUrl: u + "/", statusCode: 200, captured: true, textLength: 5000 }).status, "ok", "trailing slash is not a move");
});

test("private hosts and link-only urls", () => {
  assert.ok(isPrivateHost("intranet"));
  assert.ok(isPrivateHost("argocd.private.example.test"));
  assert.ok(isPrivateHost("10.1.2.3"));
  assert.ok(!isPrivateHost("wiki.example.test"));
  assert.ok(isLinkOnlyUrl("https://contoso.sharepoint.com/:p:/s/Projects/abc"));
  assert.ok(isLinkOnlyUrl("https://files.example.test/spec.pdf"));
  assert.ok(!isLinkOnlyUrl("https://contoso.sharepoint.com/sites/Team/SitePages/Home.aspx"));
});

// ---------- bookmarks (docs/11) ----------

const tree = [{ id: "0", children: [
  { id: "1", title: "Bookmarks bar", children: [
    { id: "10", title: "Loose", url: "https://loose.example.test/", dateAdded: 5 },
    { id: "11", title: "Recipes", children: [
      { id: "12", title: "Bread", url: "https://food.example.test/bread", dateAdded: 1 },
      { id: "13", title: "Sweet", children: [{ id: "14", title: "Cake <best>", url: "https://food.example.test/cake", dateAdded: 3 },
        { id: "15", title: "Deeper", children: [{ id: "16", title: "Pie", url: "https://food.example.test/pie" }] }] },
      { id: "17", title: "js", url: "javascript:alert(1)" },
    ] },
    { id: "18", title: "Empty", children: [] },
  ] },
  { id: "2", title: "Other bookmarks", children: [{ id: "20", title: "Smart", url: "place:sort=8" }] },
] }];

test("bookmarksToGuides: folders → guides, subfolders → sections", () => {
  const gs = bookmarksToGuides(tree, "Edge-Test");
  assert.deepEqual(gs.map((x) => x.guide.topic), ["Bookmarks bar", "Recipes"]);
  const r = gs[1].guide;
  assert.equal(r.kind, "bookmarks");
  assert.equal(r.sourceUrl, "bookmarks://Edge-Test/Bookmarks bar/Recipes");
  assert.deepEqual(r.sections.map((s) => s.heading), ["", "Sweet", "Sweet › Deeper"]);
  assert.deepEqual(r.sections[0].items[0], { kind: "link", url: "https://food.example.test/bread", text: "Bread", extRef: "12" });
  assert.equal(r.sections[0].items[1].url, "javascript:alert(1)", "kept; the helper marks it skipped (B02)");
  assert.ok(!gs.some((x) => x.guide.topic === "Empty"), "no guide for empty folders (B07)");
  assert.ok(!gs.some((x) => x.guide.topic === "Other bookmarks"), "place: smart folders skipped");
});

test("prioritise: recently visited first, then newest bookmark", () => {
  const items = [{ url: "https://a.example.test/" }, { url: "https://b.example.test/" }, { url: "https://c.example.test/" }];
  const out = prioritise(items, new Set(["https://c.example.test"]), { "https://a.example.test/": 1, "https://b.example.test/": 9 });
  assert.deepEqual(out.map((x) => x.url), ["https://c.example.test/", "https://b.example.test/", "https://a.example.test/"]);
});

test("bookmarksHtml backup is escaped Netscape format", () => {
  const html = bookmarksHtml(tree);
  assert.match(html, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/);
  assert.match(html, /<H3 ADD_DATE="0">Recipes<\/H3>/);
  assert.match(html, /HREF="https:\/\/food.example.test\/cake" ADD_DATE="0">Cake &lt;best&gt;<\/A>/);
});
