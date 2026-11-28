const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const msg = (t, cls) => { $("msg").textContent = t; $("msg").className = `msg ${cls || ""}`; };
const send = (m) => api.runtime.sendMessage(m);
const helper = async (type, data) => {
  const r = await send({ t: "helper", type, data });
  if (!r || !r.ok) throw new Error((r && r.error) || "helper unavailable");
  return r.data;
};

let tab;

async function init() {
  [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const web = tab && /^https?:/i.test(tab.url || "");
  $("page").textContent = web ? tab.title || tab.url : "This page isn't a website, so there's nothing to keep.";
  for (const id of ["keep-tab", "forget", "never", "add-guide", "import-guide", "import-page"]) $(id).disabled = !web;
  const st = await send({ t: "ext_status" });
  const paused = st.pausedUntil > Date.now();
  $("pause").textContent = paused ? "Resume recording" : "Pause 1 hour";
  $("line").textContent = st.connected
    ? `${paused ? "Paused" : "Recording"} · ${st.label}${st.queue.length ? ` · ${st.queue.length} queued` : ""}`
    : `Helper not reachable${st.queue.length ? ` · ${st.queue.length} queued safely` : ""}`;
  $("line").className = `line ${st.connected ? "" : "bad-text"}`;
  $("pause").onclick = async () => { await send({ t: "pause", minutes: paused ? 0 : 60 }); $("open-guides").onclick = () => { api.tabs.create({ url: api.runtime.getURL("guides.html") }); window.close(); };
$("add-guide").onclick = () => {
  const q = new URLSearchParams({ url: tab.url, title: tab.title || "" });
  api.tabs.create({ url: api.runtime.getURL(`guides.html#add?${q}`) });
  window.close();
};
const IMPORT_ERR = {
  flagged: "This page looks like it holds personal or health information, so Tabitis won't read it.",
  private: "Tabitis doesn't work in private windows.",
  "not-web": "This isn't a web page.",
  unreadable: "Couldn't read this page. Try reloading it first.",
};
async function importAs(kind) {
  msg("Reading the page…");
  const r = await send({ t: "import_page", tabId: tab.id, kind });
  if (!r || !r.ok) { msg(IMPORT_ERR[r && r.error] || "Couldn't import this page.", "bad-text"); return; }
  window.close();
}
$("import-guide").onclick = () => importAs("guide");
$("import-page").onclick = () => importAs("page");

init(); };
}

$("keep-tab").onclick = async () => {
  msg("Saving…");
  const r = await send({ t: "close_keep", scope: "tab", note: $("note").value.trim() });
  if (r.failed) msg("Couldn't save this tab, so it was left open.", "bad-text");
  else window.close();
};
$("keep-window").onclick = async () => {
  msg("Saving every tab in this window…");
  const r = await send({ t: "close_keep", scope: "window" });
  if (r.failed) msg(`Kept and closed ${r.kept}. ${r.failed} couldn't be saved and were left open.`, "bad-text");
  else window.close();
};
$("forget").onclick = async () => {
  try {
    await helper("forget_page", { url: tab.url });
    await send({ t: "stop_tab", tabId: tab.id }); // don't re-capture it from this tab
    msg("Forgotten. Tabitis won't capture it again from this tab.", "good-text");
  } catch (e) { msg(e.message, "bad-text"); }
};
$("never").onclick = async () => {
  const host = new URL(tab.url).hostname.replace(/^www\./, "");
  if (!confirm(`Never record ${host} (and its subdomains)?`)) return;
  try {
    await helper("rule_set", { scope: "site", key: host, level: "ignore" });
    await send({ t: "stop_tab", tabId: tab.id });
    if (confirm(`Also delete everything already stored from ${host}?`)) {
      const r = await helper("forget_site", { domain: host });
      msg(`${host} won't be recorded. Deleted ${r.deleted} pages.`, "good-text");
    } else msg(`${host} won't be recorded from now on.`, "good-text");
  } catch (e) { msg(e.message, "bad-text"); }
};

$("open-guides").onclick = () => { api.tabs.create({ url: api.runtime.getURL("guides.html") }); window.close(); };
$("add-guide").onclick = () => {
  const q = new URLSearchParams({ url: tab.url, title: tab.title || "" });
  api.tabs.create({ url: api.runtime.getURL(`guides.html#add?${q}`) });
  window.close();
};
const IMPORT_ERR = {
  flagged: "This page looks like it holds personal or health information, so Tabitis won't read it.",
  private: "Tabitis doesn't work in private windows.",
  "not-web": "This isn't a web page.",
  unreadable: "Couldn't read this page. Try reloading it first.",
};
async function importAs(kind) {
  msg("Reading the page…");
  const r = await send({ t: "import_page", tabId: tab.id, kind });
  if (!r || !r.ok) { msg(IMPORT_ERR[r && r.error] || "Couldn't import this page.", "bad-text"); return; }
  window.close();
}
$("import-guide").onclick = () => importAs("guide");
$("import-page").onclick = () => importAs("page");

init();
