import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeQueue } from "../src/desktop/lib/crawler.js";

const it = (id) => ({ guideId: 1, itemId: id, url: `https://h${id}.example.test/` });
const ids = (q) => q.map((x) => x.itemId);

test("a whole-guide run appends new items and skips ones already queued or open", () => {
  const r = mergeQueue([it(1), it(2)], [9], [it(2), it(3), it(9)]);
  assert.deepEqual(ids(r.queue), [1, 2, 3]);
  assert.deepEqual(ids(r.add), [3]);
});

test("a Recheck jumps to the front during a long capture (G17)", () => {
  const queue = Array.from({ length: 60 }, (_, i) => it(i + 1));
  const r = mergeQueue(queue, [100, 101, 102], [it(500)], true);
  assert.equal(r.queue[0].itemId, 500);
  assert.equal(r.queue.length, 61);
});

test("a Recheck of a link still waiting moves it up instead of duplicating it", () => {
  const r = mergeQueue([it(1), it(2), it(3), it(4)], [], [it(4), it(3)], true);
  assert.deepEqual(ids(r.queue), [4, 3, 1, 2]);
  assert.deepEqual(r.add, []);
});

test("a Recheck of a link already open is left alone", () => {
  const r = mergeQueue([it(1)], [7], [it(7)], true);
  assert.deepEqual(ids(r.queue), [1]);
});

test("run counts are per link, latest result wins (recheck doesn't double count)", async () => {
  const { recordResult } = await import("../src/desktop/lib/crawler.js");
  const st = { counts: {} };
  recordResult(st, 1, "needs-login");
  recordResult(st, 2, "needs-login");
  recordResult(st, 1, "needs-login"); // rechecked, still needs sign-in
  recordResult(st, 2, "ok"); // rechecked after signing in
  recordResult(st, 3, "dead:not-found");
  assert.deepEqual(st.counts, { "needs-login": 1, ok: 1, "dead:not-found": 1 });
});

test("isLoginUrl spots sign-in pages, not the app they protect", async () => {
  const { isLoginUrl } = await import("../src/desktop/lib/linkcheck.js");
  assert.equal(isLoginUrl("https://login.microsoftonline.com/common/oauth2/authorize?x=1"), true);
  assert.equal(isLoginUrl("https://accounts.google.com/signin"), true);
  assert.equal(isLoginUrl("https://app.powerbi.com/groups/abc/list"), false);
  assert.equal(isLoginUrl("not a url"), false);
});
