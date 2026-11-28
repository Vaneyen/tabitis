import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLoad, SPA_SETTLE_MS, RELOAD_WINDOW_MS } from "../src/shared/lib/visits.js";

const base = { url: "https://wiki.example/pages/1/New-Slug", norm: "wiki.example/pages/1/new-slug", now: 100000 };

test("first load in a tab is an open; restored wins", () => {
  assert.equal(classifyLoad({ ...base, navType: "navigate" }), "open");
  assert.equal(classifyLoad({ ...base, navType: "navigate", restored: true }), "restored");
});

test("Confluence slug rewrite right after a restored load is not an open (E05a)", () => {
  const last = { url: "https://wiki.example/pages/1/Old-Slug", norm: "wiki.example/pages/1/old-slug", at: base.now - 1900 };
  assert.equal(classifyLoad({ ...base, navType: "spa", last }), "none");
});

test("SPA nav to the same page (query churn) is never an extra open", () => {
  const last = { url: base.url + "?focusedCommentId=9", norm: base.norm, at: base.now - 10 * 60 * 1000 };
  assert.equal(classifyLoad({ ...base, navType: "spa", last }), "none");
});

test("SPA nav to a different page after it settles is an open", () => {
  const last = { url: "https://jira.example/browse/A-1", norm: "jira.example/browse/a-1", at: base.now - SPA_SETTLE_MS - 1 };
  assert.equal(classifyLoad({ ...base, navType: "spa", last }), "open");
});

test("reload uses normalised identity and the 30-minute window", () => {
  const last = { url: base.url + "#x", norm: base.norm, at: base.now - 1000 };
  assert.equal(classifyLoad({ ...base, navType: "reload", last }), "none");
  assert.equal(classifyLoad({ ...base, navType: "reload", last: { ...last, at: base.now - RELOAD_WINDOW_MS - 1 } }), "open");
});

test("helper offline (no norm) falls back to the raw URL", () => {
  const last = { url: base.url, norm: "", at: base.now - 60 * 1000 };
  assert.equal(classifyLoad({ ...base, norm: undefined, navType: "reload", last }), "none");
  assert.equal(classifyLoad({ ...base, navType: "reinject", last }), "none");
});
