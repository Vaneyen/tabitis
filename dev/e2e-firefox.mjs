// End-to-end check of the desktop Firefox build in a throwaway Firefox.
//
//   node dev\e2e-firefox.mjs            (build first: build.ps1)
//
// Starts a separate Firefox (fresh temporary profile, via web-ext run) with
// extension\dist\firefox loaded as a temporary add-on. LOCALAPPDATA points at
// a temp folder for that Firefox only, so the helper it starts uses a
// throwaway database there: the real database is never opened (docs/08 rule 1).
// The real helper and its registry entry are used as installed (read only).
// Drives Firefox over WebDriver BiDi, then closes it and deletes the temp folder.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "extension", "dist", "firefox");
const FIREFOX = process.env.FIREFOX || "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
const PORT = 9333;
const SITES = ["https://example.com/", "https://www.mozilla.org/en-US/", "https://en.wikipedia.org/wiki/Tab_(interface)"];

function findWebExt() {
  const cache = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "npm-cache", "_npx");
  for (const d of existsSync(cache) ? readdirSync(cache) : []) {
    const p = join(cache, d, "node_modules", "web-ext", "bin", "web-ext.js");
    if (existsSync(p)) return p;
  }
  throw new Error("web-ext not found in the npx cache. Run `npx web-ext --version` once.");
}

const results = [];
function check(ok, name, detail = "") {
  results.push(ok);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- minimal WebDriver BiDi client ----------
class Bidi {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); this.events = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.wait.has(msg.id)) { const w = this.wait.get(msg.id); this.wait.delete(msg.id); msg.type === "error" ? w.reject(new Error(`${msg.error}: ${msg.message}`)) : w.resolve(msg.result); }
      else if (msg.type === "event") this.events.push(msg);
    };
  }
  static async connect(url) {
    for (let i = 0; i < 60; i++) {
      try {
        const ws = new WebSocket(url);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
        return new Bidi(ws);
      } catch (_) { await sleep(500); }
    }
    throw new Error("could not connect to Firefox remote protocol");
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.wait.set(id, { resolve, reject }));
  }
  // Runs `expr` (an async expression returning JSON-able data) in a context.
  async eval(context, expr) {
    const r = await this.send("script.evaluate", { expression: `(async () => JSON.stringify(await (${expr})))()`, target: { context }, awaitPromise: true });
    if (r.type === "exception") throw new Error(r.exceptionDetails.text);
    return JSON.parse(r.result.value);
  }
}

// ---------- run ----------
const temp = mkdtempSync(join(tmpdir(), "tabitis-e2e-"));
const lad = join(temp, "localappdata");
mkdirSync(lad);
const version = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8")).version;
console.log(`Tabitis ${version} e2e (desktop Firefox). Temp: ${temp}`);

const fx = spawn(process.execPath, [findWebExt(), "run", "--source-dir", src, "--firefox", FIREFOX, "--no-reload",
  "--no-input",
  `--arg=--remote-debugging-port=${PORT}`, "--start-url", "about:blank"],
  { env: { ...process.env, LOCALAPPDATA: lad, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
fx.stdout.on("data", (d) => { out += d; });
fx.stderr.on("data", (d) => { out += d; });

let bidi;
try {
  for (let i = 0; i < 120 && !/Installed .* as a temporary add-on/.test(out); i++) await sleep(500);
  check(/Installed .* as a temporary add-on/.test(out), "add-on installs in Firefox");
  bidi = await Bidi.connect(`ws://127.0.0.1:${PORT}/session`);
  await bidi.send("session.new", { capabilities: {} });
  await bidi.send("session.subscribe", { events: ["log.entryAdded"] });
  const { contexts } = await bidi.send("browsingContext.getTree", {});
  const web = contexts[0].context; // pages get visited here
  let ext = ""; // moz-extension://<id assigned by this Firefox>
  const findCtx = async (page) => {
    for (let i = 0; i < 40; i++) {
      const t = await bidi.send("browsingContext.getTree", {});
      const c = t.contexts.find((x) => /^moz-extension:\/\/[^/]+\//.test(x.url) && x.url.split("#")[0].endsWith("/" + page));
      if (c) { ext = c.url.slice(0, c.url.indexOf("/", "moz-extension://".length)); return c.context; }
      await sleep(250);
    }
    return null;
  };
  // Automation may not navigate to moz-extension:// pages, and its own tabs
  // start blank. So open a tab the way the New Tab button does (browser UI
  // scope, allowed by MOZ_REMOTE_ALLOW_SYSTEM_ACCESS for this test Firefox only):
  // the new-tab override then loads our page. That is the first check itself.
  const chrome = (await bidi.send("browsingContext.getTree", { "moz:scope": "chrome" })).contexts[0].context;
  const ui = (expr) => bidi.send("script.evaluate", { expression: expr, target: { context: chrome }, awaitPromise: false });
  await ui(`(globalThis.BrowserCommands ? BrowserCommands.openTab() : BrowserOpenTab()), "ok"`);
  const ctx = await findCtx("newtab.html");
  if (!ctx) {
    const tabs = await ui(`JSON.stringify(gBrowser.tabs.map((t) => t.linkedBrowser.currentURI.spec))`);
    console.log("  browser tabs:", tabs.result?.value, " automation sees:", JSON.stringify((await bidi.send("browsingContext.getTree", {})).contexts.map((c) => c.url)));
  }
  check(!!ctx, "New Tab opens the Tabitis search page (new-tab override)");
  if (!ctx) throw new Error("no Tabitis new-tab page");
  const reload = () => bidi.send("browsingContext.reload", { context: ctx, wait: "complete" });

  // 1. the background is alive, helper reachable (test DB)
  let st;
  for (let i = 0; i < 20; i++) { st = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "ext_status" })`); if (st.connected) break; await sleep(500); }
  check(st.extVersion === version, "background answers from the new-tab page", `version ${st.extVersion}`);
  check(st.connected, "helper reachable", st.connected ? `helper ${st.helper.helperVersion}` : st.error);
  check(existsSync(join(lad, "Tabitis")), "helper uses the throwaway data folder, not the real one");
  const manifest = await bidi.eval(ctx, `browser.runtime.getManifest()`);
  check(!manifest.browser_specific_settings?.gecko_android, "no Firefox for Android in the desktop add-on");
  check(manifest.browser_specific_settings?.gecko?.update_url === "https://vaneyen.github.io/tabitis/firefox/updates.json", "Firefox update_url points at the GitHub Pages update manifest");

  // 2. visiting pages: the shared pipeline captures them through the helper
  for (const url of SITES) await bidi.send("browsingContext.navigate", { context: web, url, wait: "complete" });
  await sleep(3000);
  const recent = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "helper", type: "recent", data: { limit: 20 } })`);
  const urls = (recent.data?.results || []).map((r) => r.url);
  for (const u of SITES) check(urls.some((x) => x.startsWith(u.replace(/\/$/, ""))), `captured: ${u}`);
  const hit = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "helper", type: "search", data: { q: "Example Domain" } })`);
  check((hit.data?.results || []).some((r) => r.url.startsWith("https://example.com")), "searchable: \"Example Domain\" finds example.com");
  await reload();
  await sleep(1500);
  const listed = await bidi.eval(ctx, `Promise.resolve(document.getElementById("recent")?.innerText || "")`);
  check(/Example Domain/.test(listed), "search page lists the captured page under Recent");
  const st2 = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "ext_status" })`);
  check(st2.queue.length === 0, "nothing stuck in the offline queue", `queue ${st2.queue.length}`);

  // 3. pause (shared pipeline + desktop badge hook): a paused visit isn't captured
  await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "pause", minutes: 5 })`);
  await bidi.send("browsingContext.navigate", { context: web, url: "https://example.org/", wait: "complete" });
  await sleep(2000);
  const r2 = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "helper", type: "recent", data: { limit: 20 } })`);
  check(!(r2.data?.results || []).some((r) => r.url.startsWith("https://example.org")), "paused: page not captured");
  await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "pause", minutes: 0 })`);
  const st3 = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "ext_status" })`);
  check(!st3.pausedUntil, "resume clears the pause");
  await bidi.send("browsingContext.navigate", { context: web, url: "https://example.org/", wait: "complete" });
  await sleep(2000);
  const r3 = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "helper", type: "recent", data: { limit: 20 } })`);
  check((r3.data?.results || []).some((r) => r.url.startsWith("https://example.org")), "after resume: page captured again");

  // 4. the popup page (desktop) loads and gets its status
  await bidi.eval(ctx, `browser.tabs.create({ url: "${ext}/popup.html" })`);
  const pop = await findCtx("popup.html");
  await sleep(1500);
  check(!!pop && await bidi.eval(pop, `Promise.resolve(document.body.innerText.length > 0)`), "popup page renders");

  // 5. no page errors on our own pages
  const errs = bidi.events.filter((e) => e.params?.level === "error" && JSON.stringify(e).includes("moz-extension://"));
  check(errs.length === 0, "no errors logged by Tabitis pages", errs.map((e) => e.params.text).join(" | "));
} catch (e) {
  check(false, "e2e run", e.message);
} finally {
  try { await bidi?.send("browser.close", {}); } catch (_) {}
  fx.kill();
  await sleep(2000);
  try { rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (_) { console.log(`(could not delete ${temp})`); }
}
const failed = results.filter((x) => !x).length;
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
