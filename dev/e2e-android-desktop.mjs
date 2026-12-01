// End-to-end check of the Tabitis for Android build, run in a throwaway
// desktop Firefox (no phone needed): the same Gecko worker, OPFS storage and
// sqlite-wasm database as Firefox for Android.
//
//   node dev\e2e-android-desktop.mjs     (build first: node extension\build.mjs)
//
// Fresh temporary profile via web-ext run; the add-on's database lives inside
// that profile and is deleted with it. Checks that the background opens the
// database worker, pages are captured and searchable, and the search page
// hides the desktop-only parts. Phone-only behaviour (Extensions menu, storage
// eviction, tabs after a restart) still needs a run on the phone.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { writeFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "extension", "dist", "firefox-android");
const FIREFOX = process.env.FIREFOX || "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
const PORT = 9333;
const SITES = ["https://example.com/", "https://en.wikipedia.org/wiki/Tab_(interface)"];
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


const temp = mkdtempSync(join(tmpdir(), "tabitis-e2e-android-"));
const version = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8")).version;
console.log(`Tabitis for Android ${version} e2e (in desktop Firefox: same Gecko worker + OPFS). Temp: ${temp}`);
const fx = spawn(process.execPath, [findWebExt(), "run", "--source-dir", src, "--firefox", FIREFOX, "--no-reload", "--no-input",
  `--arg=--remote-debugging-port=${PORT}`, "--start-url", "about:blank"],
  { env: { ...process.env, LOCALAPPDATA: join(temp), MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; fx.stdout.on("data", (d) => { out += d; }); fx.stderr.on("data", (d) => { out += d; });
let bidi;
try {
  for (let i = 0; i < 120 && !/Installed .* as a temporary add-on/.test(out); i++) await sleep(500);
  check(/Installed .* as a temporary add-on/.test(out), "add-on installs");
  bidi = await Bidi.connect(`ws://127.0.0.1:${PORT}/session`);
  await bidi.send("session.new", { capabilities: {} });
  await bidi.send("session.subscribe", { events: ["log.entryAdded"] });
  const web = (await bidi.send("browsingContext.getTree", {})).contexts[0].context;
  let ctx = null;
  for (let i = 0; i < 40 && !ctx; i++) {
    const t = await bidi.send("browsingContext.getTree", {});
    ctx = t.contexts.find((x) => /^moz-extension:.*\/newtab\.html/.test(x.url))?.context; if (!ctx) await sleep(250);
  }
  check(!!ctx, "install opens the search page");
  if (!ctx) throw new Error("no search page");
  let st;
  for (let i = 0; i < 30; i++) { st = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "ext_status" })`); if (st.connected) break; await sleep(500); }
  check(st.platform === "android" && st.connected, "background opens the database worker", st.connected ? "" : st.error);
  const rp = (type, data) => bidi.eval(ctx, `browser.runtime.sendMessage({ t: "helper", type: "${type}", data: ${JSON.stringify(data)} })`);
  for (const url of SITES) await bidi.send("browsingContext.navigate", { context: web, url, wait: "complete" });
  await sleep(3000);
  await bidi.send("browsingContext.navigate", { context: web, url: "about:blank", wait: "complete" });
  await sleep(1500);
  const urls = ((await rp("recent", { limit: 20 })).data?.results || []).map((r) => r.url);
  for (const u of SITES) check(urls.some((x) => x.startsWith(u.replace(/\/$/, ""))), `captured: ${u}`, urls.join(" "));
  const hit = await rp("search", { q: "Example Domain" });
  check((hit.data?.results || []).some((r) => r.url.startsWith("https://example.com")), "search finds example.com");
  const status = await rp("status", {});
  check(status.ok && status.data.platform === "android" && status.data.pages >= 2, "status from the add-on database", `pages ${status.data?.pages} db ${status.data?.dbBytes}`);
  await bidi.send("browsingContext.reload", { context: ctx, wait: "complete" });
  await sleep(2000);
  const ui = await bidi.eval(ctx, `Promise.resolve({ android: document.body.classList.contains("android"),
    recent: document.getElementById("recent")?.innerText || "",
    visibleDesktop: [...document.querySelectorAll("[data-desktop]")].filter((e) => e.offsetParent !== null).length,
    text: document.body.innerText })`);
  check(ui.android, "search page knows it's Android");
  check(/Example Domain/.test(ui.recent), "Recent lists the captured page");
  check(ui.visibleDesktop === 0, "desktop-only parts hidden", `${ui.visibleDesktop} visible`);
  check(!/helper/i.test(ui.text), "no mention of the helper on the page");
  const st2 = await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "ext_status" })`);
  check(st2.queue.length === 0, "nothing queued", `queue ${st2.queue.length}`);
  // the database survives a reload of the add-on's background (new worker, same OPFS file)
  await bidi.eval(ctx, `browser.runtime.sendMessage({ t: "pause", minutes: 0 })`);
  const errs = bidi.events.filter((e) => e.params?.level === "error" && JSON.stringify(e).includes("moz-extension://"));
  check(errs.length === 0, "no errors from Tabitis pages", errs.map((e) => e.params.text).join(" | "));
  await bidi.eval(ctx, `browser.tabs.update({ active: true })`).catch(() => {});
  const shot = await bidi.send("browsingContext.captureScreenshot", { context: ctx });
  writeFileSync(process.env.SHOT || join(temp, "..", "tabitis-android-desktop.png"), Buffer.from(shot.data, "base64"));
} catch (e) { check(false, "e2e run", e.message); }
finally {
  try { await bidi?.send("browser.close", {}); } catch (_) {}
  fx.kill(); await sleep(2000);
  try { rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (_) {}
}
const failed = results.filter((x) => !x).length;
console.log(failed ? `${failed} check(s) failed.` : "All checks passed.");
process.exit(failed ? 1 : 0);
