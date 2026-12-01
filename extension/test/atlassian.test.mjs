// Confluence/Jira source details (D53). Sites and names are invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const A = require("../src/shared/lib/atlassian.js");

// Just enough of a document for detect(): <meta name=… content=…> lookups.
function fakeDoc(metas = {}) {
  return {
    querySelector(sel) {
      for (const part of sel.split(",")) {
        const m = part.trim().match(/^meta\[name="([^"]+)"\]$/);
        if (m && m[1] in metas) return { getAttribute: () => metas[m[1]] };
      }
      return null;
    },
  };
}
const noMarkers = fakeDoc();
const jiraDC = fakeDoc({ "application-name": "JIRA", "ajs-context-path": "/jira" });
const confDC = fakeDoc({ "ajs-page-id": "2329841", "ajs-context-path": "/confluence" });

test("Jira Cloud ticket", () => {
  const t = A.detect("https://example-team.atlassian.net/browse/ABC-42?focusedCommentId=1", noMarkers);
  assert.deepEqual(t, { kind: "jira", key: "ABC-42", origin: "https://example-team.atlassian.net", base: "", cloud: true });
  assert.equal(A.apiUrl(t), "https://example-team.atlassian.net/rest/api/2/issue/ABC-42?fields=creator,created");
});

test("Jira Data Center ticket under a context path", () => {
  const t = A.detect("https://tracker.example.test/jira/browse/OPS_2-7", jiraDC);
  assert.equal(t.kind, "jira");
  assert.equal(A.apiUrl(t), "https://tracker.example.test/jira/rest/api/2/issue/OPS_2-7?fields=creator,created");
});

test("a /browse/ address on a site that isn't Atlassian is left alone", () => {
  assert.equal(A.detect("https://shop.example.test/browse/ABC-42", noMarkers), null);
});

test("Jira boards and lists are not tickets", () => {
  assert.equal(A.detect("https://example-team.atlassian.net/jira/software/projects/ABC/boards/1?selectedIssue=ABC-1", noMarkers), null);
  assert.equal(A.detect("https://example-team.atlassian.net/browse/ABC", noMarkers), null);
});

test("Confluence Cloud page and blog post", () => {
  const p = A.detect("https://example-team.atlassian.net/wiki/spaces/ENG/pages/123456/Release+Notes", noMarkers);
  assert.deepEqual(p, { kind: "confluence", key: "123456", origin: "https://example-team.atlassian.net", base: "/wiki", cloud: true });
  assert.equal(A.apiUrl(p), "https://example-team.atlassian.net/wiki/rest/api/content/123456?expand=history");
  const b = A.detect("https://example-team.atlassian.net/wiki/spaces/ENG/blog/2025/03/05/777/Hello", noMarkers);
  assert.equal(b.key, "777");
  assert.equal(A.detect("https://example-team.atlassian.net/wiki/spaces/ENG/overview", noMarkers), null);
});

test("Confluence Data Center: new-style, viewpage.action and /display/ addresses", () => {
  const a = A.detect("https://wiki.example.test/confluence/spaces/MAVEN/pages/2329841/Index", confDC);
  assert.equal(A.apiUrl(a), "https://wiki.example.test/confluence/rest/api/content/2329841?expand=history");
  const v = A.detect("https://wiki.example.test/confluence/pages/viewpage.action?pageId=99", confDC);
  assert.equal(v.key, "99");
  assert.equal(v.base, "/confluence");
  const d = A.detect("https://wiki.example.test/confluence/display/MAVEN/Index", confDC);
  assert.equal(d.key, "2329841");
  assert.equal(A.apiUrl(d), "https://wiki.example.test/confluence/rest/api/content/2329841?expand=history");
});

test("dates: Jira's +0000 / -0500 offsets and Confluence's Z", () => {
  assert.equal(A.parseDate("2002-02-08T04:39:00.000+0000"), Date.UTC(2002, 1, 8, 4, 39));
  assert.equal(A.parseDate("2014-05-20T18:13:49.168-0500"), Date.UTC(2014, 4, 20, 23, 13, 49, 168));
  assert.equal(A.parseDate("2009-08-05T19:28:54.000Z"), Date.UTC(2009, 7, 5, 19, 28, 54));
  assert.equal(A.parseDate("not a date"), null);
  assert.equal(A.parseDate(undefined), null);
});

test("parse Jira and Confluence answers", () => {
  assert.deepEqual(A.parse("jira", { fields: { creator: { displayName: " Ana  Example " }, created: "2024-03-05T10:22:33.000+0000" } }),
    { author: "Ana Example", createdAt: Date.UTC(2024, 2, 5, 10, 22, 33) });
  assert.deepEqual(A.parse("confluence", { history: { createdBy: { displayName: "Ben Example" }, createdDate: "2009-08-05T19:28:54.000Z" } }),
    { author: "Ben Example", createdAt: Date.UTC(2009, 7, 5, 19, 28, 54) });
  assert.deepEqual(A.parse("jira", { fields: { created: "2024-03-05T10:22:33.000+0000" } }), { author: "", createdAt: Date.UTC(2024, 2, 5, 10, 22, 33) });
  assert.equal(A.parse("jira", { fields: {} }), null);
  assert.equal(A.parse("confluence", null), null);
  assert.equal(A.parse("jira", { fields: { creator: { displayName: "x".repeat(500) } } }).author.length, 200);
});

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, opts) => { calls.push({ url, opts }); return handler(url); };
  f.calls = calls;
  return f;
}
const okJson = (obj) => ({ ok: true, text: async () => JSON.stringify(obj) });

test("fetchMeta asks the same site once, with the page's login", async () => {
  const f = fakeFetch(() => okJson({ fields: { creator: { displayName: "Ana Example" }, created: "2024-03-05T10:22:33.000+0000" } }));
  const m = await A.fetchMeta("https://example-team.atlassian.net/browse/ABC-42", noMarkers, { fetch: f });
  assert.deepEqual(m, { kind: "jira", author: "Ana Example", createdAt: Date.UTC(2024, 2, 5, 10, 22, 33) });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "https://example-team.atlassian.net/rest/api/2/issue/ABC-42?fields=creator,created");
  assert.equal(f.calls[0].opts.credentials, "same-origin");
});

test("fetchMeta makes no request for ordinary pages", async () => {
  const f = fakeFetch(() => { throw new Error("should not be called"); });
  assert.equal(await A.fetchMeta("https://news.example.test/story/1", noMarkers, { fetch: f }), null);
  assert.equal(f.calls.length, 0);
});

test("fetchMeta gives up quietly: no access, bad JSON, network error, timeout", async () => {
  const url = "https://example-team.atlassian.net/browse/ABC-42";
  assert.equal(await A.fetchMeta(url, noMarkers, { fetch: fakeFetch(() => ({ ok: false, status: 403, text: async () => "" })) }), null);
  assert.equal(await A.fetchMeta(url, noMarkers, { fetch: fakeFetch(() => ({ ok: true, text: async () => "<html>" })) }), null);
  assert.equal(await A.fetchMeta(url, noMarkers, { fetch: fakeFetch(() => { throw new TypeError("Failed to fetch"); }) }), null);
  const t0 = Date.now();
  assert.equal(await A.fetchMeta(url, noMarkers, { fetch: () => new Promise(() => {}), timeoutMs: 50 }), null);
  assert.ok(Date.now() - t0 < 1000);
});
