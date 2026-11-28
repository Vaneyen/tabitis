// Tabitis Guides page: guide list, editor, import preview, re-import diff,
// Dead links, history, add-to-guide and Bookmark cleanup (docs/10, docs/11).
// Page and guide text is always set with textContent, never innerHTML.
import { isLinkOnlyUrl } from "./lib/linkcheck.js";

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const view = $("view");
const send = (m) => api.runtime.sendMessage(m);
async function helper(type, data) {
  const r = await send({ t: "helper", type, data });
  if (!r || !r.ok) { const e = new Error((r && r.error) || "helper unavailable"); e.code = r && r.error; throw e; }
  return r.data;
}

// ---------- small helpers ----------

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v; else if (k === "checked") e.checked = !!v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}
function toast(text, bad) {
  const t = $("toast");
  t.textContent = text;
  t.className = `toast ${bad ? "bad" : ""}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 5000);
}
function download(filename, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime || "text/plain" }));
  const a = el("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function ago(ms) {
  if (!ms) return "";
  const d = Math.round((Date.now() - ms) / 86400000);
  if (d < 1) return "today";
  if (d < 14) return `${d} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
const archived = (url) => `https://web.archive.org/web/*/${url}`; // D46: only opened when clicked
const introFor = (topic) => `This is my personal guide to all things ${topic} related, and where to find them, so I don't keep getting lost.\nBolded links are where I spend most of my time.`;
const linkCount = (g) => g.sections.reduce((n, s) => n + s.items.filter((i) => i.kind === "link").length, 0);
function archivedLink(url) {
  return el("a", { href: archived(url), target: "_blank", rel: "noreferrer noopener", class: "subtle-link",
    title: "Opens the Wayback Machine. This sends the address to web.archive.org." }, "Archived copy?");
}

const REASON = {
  "not-found": ["Not found", "dead for everyone"],
  "host-gone": ["Site gone", "dead for everyone"],
  moved: ["Moved", "went somewhere else"],
  "no-access": ["No access", "maybe just you"],
  network: ["Unreachable", "maybe just you: try on VPN or the office network"],
  "needs-login": ["Needs sign-in", "sign in, then Recheck"],
};
function statusBadge(it) {
  if (it.kind !== "link") return null;
  const s = it.status;
  if (s === "dead") {
    const [name, who] = REASON[it.deadReason] || ["Dead", ""];
    return el("span", { class: `badge ${["no-access", "network"].includes(it.deadReason) ? "warn" : "bad"}`, title: who }, name + (it.deadConfirmed ? " ✓" : ""));
  }
  const map = { ok: ["captured", "good"], pending: ["pending", ""], "needs-login": ["needs sign-in", "warn"], "link-only": ["title only", ""],
    flagged: ["needs review", "warn"], skipped: ["not a web page", ""], removed: ["removed upstream", ""] };
  const [t, c] = map[s] || [s || "", ""];
  return t ? el("span", { class: `badge ${c}` }, t) : null;
}

// ---------- capture-run bar ----------

async function refreshCrawl() {
  let st;
  try { st = await send({ t: "crawl_status" }); } catch (_) { return; }
  const bar = $("crawl");
  if (!st || st.status === "idle") { bar.hidden = true; return; }
  bar.hidden = false;
  const dead = Object.entries(st.counts || {}).filter(([k]) => k.startsWith("dead:")).reduce((n, [, v]) => n + v, 0);
  $("crawl-text").textContent = `${st.status === "paused" ? "Paused" : "Capturing"} ${st.done} of ${st.total}` +
    (dead ? ` · ${dead} dead` : "") + (st.counts["needs-login"] ? ` · ${st.counts["needs-login"]} need sign-in` : "");
  $("crawl-bar").max = Math.max(1, st.total);
  $("crawl-bar").value = st.done;
  $("crawl-pause").textContent = st.status === "paused" ? "Resume" : "Pause";
}
$("crawl-pause").onclick = async () => {
  const st = await send({ t: "crawl_status" });
  await send({ t: st.status === "paused" ? "crawl_resume" : "crawl_pause" });
  refreshCrawl();
};
$("crawl-cancel").onclick = async () => {
  if (!confirm("Stop capturing? Links not opened yet stay pending, and you can capture them later.")) return;
  await send({ t: "crawl_cancel" });
  refreshCrawl();
};
setInterval(refreshCrawl, 2000);

// ---------- routing ----------

async function route() {
  const h = location.hash.slice(1);
  view.replaceChildren(el("p", { class: "muted" }, "Loading…"));
  try {
    if (!h) await listView();
    else if (h === "new") await newView();
    else if (h === "preview") await previewView();
    else if (h === "cleanup") await cleanupView();
    else if (h.startsWith("g=")) await editorView(Number(h.slice(2)));
    else if (h.startsWith("diff=")) await diffView(Number(h.slice(5)));
    else if (h.startsWith("add")) await addView(new URLSearchParams(h.split("?")[1] || ""));
    else await listView();
  } catch (e) {
    view.replaceChildren(el("div", { class: "panel" }, el("p", { class: "bad-text" }, `Couldn't load this: ${e.message}`),
      el("p", { class: "muted" }, "Is the Tabitis helper installed? The new-tab page's Status panel shows whether it's connected.")));
  }
  refreshCrawl();
}
addEventListener("hashchange", route);

// ---------- list ----------

async function listView() {
  const { guides } = await helper("guide_list", {});
  const mine = guides.filter((g) => g.kind !== "bookmarks");
  const bms = guides.filter((g) => g.kind === "bookmarks");
  const card = (g) => el("li", { class: "gcard" },
    el("a", { href: `#g=${g.id}`, class: "gtitle" }, g.topic),
    g.kind === "page" ? el("span", { class: "badge" }, "page") : null,
    g.aliases.length ? el("span", { class: "muted" }, ` (${g.aliases.join(", ")})`) : null,
    el("div", { class: "muted small" }, `${g.links} links · ★ ${g.starred}` + (g.pending ? ` · ${g.pending} pending` : "") + (g.dead ? ` · ${g.dead} dead` : "")));
  const bmState = await send({ t: "bookmarks_import_status" });
  view.replaceChildren(
    el("div", { class: "row-btns" },
      el("button", { class: "primary", onclick: () => { location.hash = "new"; } }, "New guide"),
      el("button", { onclick: startBookmarkImport }, bms.length ? "Re-import bookmarks" : "Import bookmarks"),
      bms.length ? el("button", { onclick: () => { location.hash = "cleanup"; } }, "Bookmark cleanup") : null),
    el("p", { class: "hint" }, "To import one of your Documentation Guides, open it in this browser and choose ",
      el("b", {}, "Import as guide"), " from the Tabitis toolbar button. ", el("b", {}, "Import links from page"), " works on any page full of links."),
    bmState ? el("p", { class: "muted small" }, bmLine(bmState)) : null,
    el("h2", {}, "Guides"),
    mine.length ? el("ul", { class: "glist" }, mine.map(card)) : el("p", { class: "muted" }, "No guides yet."),
    bms.length ? el("details", { class: "panel" }, el("summary", {}, `Bookmark folders (${bms.length})`), el("ul", { class: "glist compact" }, bms.map(card))) : null);
}
function bmLine(s) {
  if (s.phase === "error") return `Bookmark import failed: ${s.error}`;
  if (s.phase === "done") return `Bookmarks imported ${ago(s.at)}: ${s.folders} folders, ${s.queued} links queued to check` + (s.freshMarked ? `, ${s.freshMarked} already captured recently.` : ".");
  return `Importing bookmarks: ${s.phase} ${s.done ?? ""}/${s.total ?? ""}`;
}
async function startBookmarkImport() {
  if (!confirm("Import this browser's bookmarks?\n\nEach folder becomes a guide, and every bookmark is opened in a minimised window to check it and capture it, a few at a time. Recently visited ones go first. Nothing is removed from your browser.")) return;
  await send({ t: "bookmarks_import" });
  toast("Importing bookmarks. You can keep browsing while the links are checked.");
  setTimeout(route, 1500);
}

// ---------- new guide ----------

async function newView() {
  const topic = el("input", { placeholder: "Topic, e.g. Widget Platform", maxlength: 200 });
  const aliases = el("input", { placeholder: "Other names, comma separated (optional)" });
  const title = el("input", { placeholder: "Title (optional; defaults to My <topic> Documentation Guide)" });
  view.replaceChildren(el("div", { class: "panel form" }, el("h2", {}, "New guide"), topic, aliases, title,
    el("div", { class: "row-btns" }, el("button", { class: "primary", onclick: async () => {
      const t = topic.value.trim();
      if (!t) { topic.focus(); return; }
      const r = await helper("guide_create", { guide: { kind: "guide", topic: t, title: title.value.trim() || `My ${t} Documentation Guide`,
        aliases: aliases.value.split(",").map((a) => a.trim()).filter(Boolean), intro: introFor(t), sections: [{ heading: "", level: 0, items: [] }] } });
      location.hash = `g=${r.guideId}`;
    } }, "Create"), el("a", { href: "#" }, "Cancel"))));
  topic.focus();
}

// ---------- editor ----------

let cur = null; // {g}

async function editorView(id) {
  const { guide } = await helper("guide_get", { id });
  cur = { g: guide };
  renderEditor();
}

async function save() {
  const g = cur.g;
  try {
    await helper("guide_save", { id: g.id, revision: g.revision, guide: g });
  } catch (e) {
    if (e.code === "stale_revision") {
      view.prepend(el("div", { class: "panel warn" }, "This guide changed in another browser or window. ",
        el("button", { onclick: () => editorView(g.id) }, "Reload")));
      return;
    }
    toast(`Couldn't save: ${e.message}`, true);
    return;
  }
  const y = scrollY;
  await editorView(g.id);
  scrollTo(0, y);
}

function renderEditor() {
  const g = cur.g;
  const field = (label, input) => el("label", { class: "field" }, el("span", {}, label), input);
  const topic = el("input", { value: g.topic, onchange: (e) => { g.topic = e.target.value; save(); } });
  const aliases = el("input", { value: g.aliases.join(", "), placeholder: "comma separated", onchange: (e) => { g.aliases = e.target.value.split(",").map((a) => a.trim()).filter(Boolean); save(); } });
  const title = el("input", { value: g.title, onchange: (e) => { g.title = e.target.value; save(); } });
  const intro = el("textarea", { rows: 2, onchange: (e) => { g.intro = e.target.value; save(); } });
  intro.value = g.intro;
  const notes = el("input", { type: "checkbox", checked: true });
  const dead = el("input", { type: "checkbox", checked: true });
  const isHttpSource = /^https?:/i.test(g.sourceUrl || "");
  const n = linkCount(g);
  const pending = g.sections.flatMap((s) => s.items).filter((i) => i.status === "pending").length;

  view.replaceChildren(
    el("div", { class: "panel" },
      el("div", { class: "ghead" },
        field("Topic", topic), field("Other names", aliases), field("Title", title)),
      field("Intro", intro),
      g.sourceUrl ? el("p", { class: "muted small" }, isHttpSource ? "Imported from " : "Source: ",
        isHttpSource ? el("a", { href: g.sourceUrl, target: "_blank", rel: "noreferrer" }, g.sourceUrl) : g.sourceUrl,
        g.sourceImportedAt ? ` · ${ago(g.sourceImportedAt)}` : "") : null,
      el("div", { class: "row-btns" },
        el("button", { class: pending ? "primary" : "", onclick: () => crawl({ guideIds: [g.id] }, n) }, pending ? `Capture ${pending} pending` : "Capture pending"),
        el("button", { onclick: () => crawl({ guideIds: [g.id], refresh: true }, n) }, "Refresh all"),
        el("button", { onclick: () => crawl({ guideIds: [g.id], recheckDead: true }, 0) }, "Recheck dead links"),
        isHttpSource ? el("button", { onclick: () => reimport(g) }, "Re-import from source") : null,
        el("span", { class: "sep" }),
        el("button", { onclick: () => exportMd(g.id, notes.checked, dead.checked) }, "Export Markdown"),
        el("label", { class: "inline small" }, notes, " notes"),
        el("label", { class: "inline small" }, dead, " dead links"),
        el("span", { class: "sep" }),
        el("button", { class: "subtle", onclick: () => toggleHistory(g.id) }, "History"),
        el("button", { class: "subtle", onclick: () => deleteGuide(g) }, "Delete guide")),
      el("div", { id: "history" })),
    deadPanel(g),
    ...g.sections.map((s, si) => sectionEl(s, si)),
    el("div", { class: "row-btns" }, el("button", { onclick: () => {
      const h = prompt("Section heading:");
      if (h == null) return;
      g.sections.push({ heading: h.trim(), level: 2, items: [] });
      save();
    } }, "+ Section")));
}

async function crawl(opts, links) {
  if (links > 100 && !confirm(`This will open ${links} links in a minimised window, 3 at a time. Continue?`)) return; // G13
  const r = await send({ t: "crawl_start", ...opts });
  if (r && r.ok === false) { toast(`Couldn't start: ${r.error}`, true); return; }
  toast(r.front ? `Rechecking ${opts.itemIds.length === 1 ? "it" : opts.itemIds.length + " links"} next.`
    : r.queued ? `Capturing ${r.queued} links in a minimised window.` + (r.freshMarked ? ` ${r.freshMarked} were captured recently, so they were skipped.` : "")
    : "Nothing to capture." + (r.freshMarked ? ` ${r.freshMarked} captured recently.` : ""));
  refreshCrawl();
}

async function exportMd(id, notes, dead) {
  const r = await helper("guide_export", { id, includeNotes: notes, includeDead: dead });
  download(r.filename, r.markdown, "text/markdown");
}

async function toggleHistory(id) {
  const box = $("history");
  if (box.childElementCount) { box.replaceChildren(); return; }
  const { revisions } = await helper("guide_history", { id });
  box.replaceChildren(el("ul", { class: "hist" }, revisions.map((r, i) => el("li", {},
    `Revision ${r.revision} · ${new Date(r.savedAt).toLocaleString()}`,
    i === 0 ? el("span", { class: "muted" }, " (current)") : el("button", { class: "subtle", onclick: async () => {
      await helper("guide_restore", { id, revision: r.revision });
      toast(`Restored revision ${r.revision} as a new revision.`);
      editorView(id);
    } }, "Restore")))));
}

async function deleteGuide(g) {
  if (!confirm(`Delete the guide "${g.topic}"? The pages stay in Tabitis; only the guide, its sections and notes go.`)) return;
  await helper("guide_delete", { id: g.id });
  location.hash = "";
}

async function reimport(g) {
  toast("Reading the source page in a minimised window…");
  const r = await send({ t: "open_and_parse", url: g.sourceUrl, kind: g.kind === "page" ? "page" : "guide" });
  if (!r || !r.ok) { toast(r && r.error === "flagged" ? "The source page looks like it holds personal or health information, so it wasn't read." : "Couldn't read the source page. Are you signed in?", true); return; }
  await api.storage.local.set({ pendingDiff: { id: g.id, parsed: r.guide } });
  location.hash = `diff=${g.id}`;
}

function deadPanel(g) {
  const dead = [];
  g.sections.forEach((s) => s.items.forEach((it) => { if (it.status === "dead" || it.status === "needs-login") dead.push({ it, s }); }));
  if (!dead.length) return null;
  const groups = {};
  for (const d of dead) (groups[d.it.status === "needs-login" ? "needs-login" : d.it.deadReason] ||= []).push(d);
  const order = ["not-found", "host-gone", "moved", "no-access", "network", "needs-login"];
  return el("div", { class: "panel dead" },
    el("h2", {}, `Dead links (${dead.length})`),
    el("p", { class: "hint" }, "A link that fails for you may work for someone you share the guide with, and the other way round. Each one says which it probably is."),
    el("div", { class: "row-btns" },
      el("button", { onclick: () => crawl({ itemIds: dead.map((d) => d.it.id) }, 0) }, "Recheck all"),
      el("button", { onclick: () => copyDeadList(g, dead) }, "Copy dead-link list")),
    order.filter((k) => groups[k]).map((k) => el("div", { class: "dgroup" },
      el("h3", {}, `${REASON[k][0]} · ${REASON[k][1]} (${groups[k].length}) `,
        groups[k].length > 1 ? el("button", { class: "subtle", onclick: () => crawl({ itemIds: groups[k].map((d) => d.it.id) }, 0) }, `Recheck these ${groups[k].length}`) : null),
      el("ul", { class: "dlist" }, groups[k].map(({ it }) => el("li", {},
        el("a", { href: it.url, target: "_blank", rel: "noreferrer" }, it.text || it.url),
        it.deadConfirmed ? el("span", { class: "badge bad", title: "Failed twice, at least 7 days apart" }, "confirmed") : null,
        it.movedTo ? el("span", { class: "muted small" }, " → ", el("a", { href: it.movedTo, target: "_blank", rel: "noreferrer" }, it.movedTo)) : null,
        el("span", { class: "acts" },
          ["not-found", "host-gone", "moved"].includes(k) ? archivedLink(it.url) : null,
          el("button", { class: "subtle", onclick: () => crawl({ itemIds: [it.id] }, 0) }, "Recheck"),
          el("button", { class: "subtle", onclick: () => removeItem(it.id) }, "Remove from guide"))))))));
}

function copyDeadList(g, dead) {
  const lines = [`Dead links in "${g.title || g.topic}" (checked by Tabitis, ${new Date().toLocaleDateString()}):`, ""];
  for (const { it } of dead) {
    const [name, who] = REASON[it.status === "needs-login" ? "needs-login" : it.deadReason] || ["Dead", ""];
    lines.push(`- [${it.text || it.url}](${it.url}) - ${name} (${who})` + (it.movedTo ? ` → ${it.movedTo}` : ""));
  }
  navigator.clipboard.writeText(lines.join("\n") + "\n").then(() => toast("Copied as Markdown."), () => toast("Couldn't copy.", true));
}

function findItem(id) {
  for (const s of cur.g.sections) { const i = s.items.findIndex((x) => x.id === id); if (i >= 0) return { s, i }; }
  return null;
}
function removeItem(id) { const f = findItem(id); if (f) { f.s.items.splice(f.i, 1); save(); } }

function sectionEl(s, si) {
  const g = cur.g;
  const heading = el("input", { class: "sh", value: s.heading, placeholder: si === 0 ? "(no heading)" : "Section heading", onchange: (e) => { s.heading = e.target.value; save(); } });
  const note = el("input", { class: "snote", value: s.note || "", placeholder: "section note", onchange: (e) => { s.note = e.target.value; save(); } });
  const move = (d) => { const j = si + d; if (j < 0 || j >= g.sections.length) return; [g.sections[si], g.sections[j]] = [g.sections[j], g.sections[si]]; save(); };
  return el("section", { class: "panel gsec" },
    el("div", { class: "shead" }, heading, note,
      el("span", { class: "acts" },
        el("button", { class: "subtle", title: "Move section up", onclick: () => move(-1) }, "↑"),
        el("button", { class: "subtle", title: "Move section down", onclick: () => move(1) }, "↓"),
        el("button", { class: "subtle", onclick: () => addLink(s) }, "+ Link"),
        el("button", { class: "subtle", onclick: () => addNote(s) }, "+ Note"),
        el("button", { class: "subtle", title: "Delete section", onclick: () => {
          if (s.items.length && !confirm(`Delete "${s.heading || "this section"}" and its ${s.items.length} items?`)) return;
          g.sections.splice(si, 1); save();
        } }, "✕"))),
    el("ul", { class: "items" }, s.items.map((it, ii) => itemEl(s, it, ii))));
}

function addLink(s) {
  const url = prompt("Link address (http or https):");
  if (!url) return;
  if (!/^https?:\/\//i.test(url.trim())) { toast("That isn't an http(s) address.", true); return; }
  const text = prompt("Link text:", "") || url;
  s.items.push({ kind: "link", url: url.trim(), text: text.trim() });
  save();
}
function addNote(s) {
  const text = prompt("Note text:");
  if (!text) return;
  s.items.push({ kind: "note", text: text.trim() });
  save();
}

function itemEl(s, it, ii) {
  const move = (d) => { const j = ii + d; if (j < 0 || j >= s.items.length) return; [s.items[ii], s.items[j]] = [s.items[j], s.items[ii]]; save(); };
  const indent = (d) => { it.depth = Math.max(0, Math.min(6, (it.depth || 0) + d)); save(); };
  const acts = el("span", { class: "acts" },
    it.kind === "link" ? el("button", { class: "subtle", title: "Edit text and address", onclick: () => {
      const text = prompt("Link text:", it.text || ""); if (text == null) return;
      const url = prompt("Link address:", it.url || ""); if (url == null) return;
      it.text = text.trim(); it.url = url.trim(); save();
    } }, "✎") : el("button", { class: "subtle", title: "Edit", onclick: () => {
      const text = prompt("Text:", it.text || ""); if (text == null) return; it.text = text.trim(); save();
    } }, "✎"),
    el("button", { class: "subtle", title: "Up", onclick: () => move(-1) }, "↑"),
    el("button", { class: "subtle", title: "Down", onclick: () => move(1) }, "↓"),
    el("button", { class: "subtle", title: "Outdent", onclick: () => indent(-1) }, "⇤"),
    el("button", { class: "subtle", title: "Indent", onclick: () => indent(1) }, "⇥"),
    el("button", { class: "subtle", title: "Remove from guide (the page stays in Tabitis)", onclick: () => { s.items.splice(ii, 1); save(); } }, "✕"));
  const li = el("li", { class: `gitem k-${it.kind}`, style: `padding-left:${(it.depth || 0) * 22 + 6}px` });
  if (it.kind === "link") {
    const star = el("button", { class: `starbtn ${it.starred ? "on" : ""}`, title: it.starred ? "Where I spend most of my time (click to unstar)" : "Star: where I spend most of my time",
      onclick: () => { it.starred = !it.starred; save(); } }, it.starred ? "★" : "☆");
    const note = el("input", { class: "inote", value: it.note || "", placeholder: "note", onchange: (e) => { it.note = e.target.value; save(); } });
    const p = it.page;
    const facts = p ? (p.openCount ? `opened ${p.openCount}× · ${ago(p.lastViewed || p.lastOpened)}` : "never opened by you") : "";
    li.append(star, it.prefix ? el("span", { class: "muted" }, it.prefix + " ") : "",
      el("a", { href: it.url, target: "_blank", rel: "noreferrer", class: it.starred ? "strong" : "", title: it.url }, it.text || it.url),
      statusBadge(it) || "", el("span", { class: "muted small facts" }, facts), note, acts);
  } else if (it.kind === "note") {
    li.append(el("span", { class: "notetext" }, it.text), acts);
  } else {
    li.append(el("span", { class: "muted" }, `📎 ${it.text}`), acts);
  }
  return li;
}

// ---------- import preview ----------

async function previewView() {
  const { pendingImport } = await api.storage.local.get("pendingImport");
  if (!pendingImport) { view.replaceChildren(el("p", { class: "muted" }, "Nothing waiting to import. ", el("a", { href: "#" }, "Back to guides"))); return; }
  const g = pendingImport.guide;
  const items = g.sections.flatMap((s) => s.items);
  const links = items.filter((i) => i.kind === "link");
  const urls = links.map((l) => l.url);
  const dup = urls.length - new Set(urls).size;
  const linkOnly = links.filter((l) => isLinkOnlyUrl(l.url)).length;
  const topic = el("input", { value: g.topic });
  const aliases = el("input", { value: g.aliases.join(", "), placeholder: "comma separated" });
  const kind = el("select", {}, el("option", { value: "guide" }, "Documentation Guide"), el("option", { value: "page" }, "Page of links"));
  kind.value = g.kind;
  const existing = g.sourceUrl ? await helper("guide_find", { sourceUrl: g.sourceUrl }) : { guideId: 0 };
  const stat = (n, label) => el("li", {}, el("b", {}, String(n)), ` ${label}`);
  view.replaceChildren(el("div", { class: "panel form" },
    el("h2", {}, "Import preview"),
    el("p", {}, el("b", {}, g.title || "(untitled page)"), el("br"), el("span", { class: "muted small" }, g.sourceUrl)),
    el("label", { class: "field" }, el("span", {}, "Topic"), topic),
    el("label", { class: "field" }, el("span", {}, "Other names"), aliases),
    el("label", { class: "field" }, el("span", {}, "Kind"), kind),
    g.intro ? el("p", { class: "muted small" }, `Intro: ${g.intro}`) : null,
    el("ul", { class: "stats" }, stat(g.sections.length, "sections"), stat(links.length, "links"), stat(links.filter((l) => l.starred).length, "★ starred"),
      stat(items.filter((i) => i.kind === "note").length, "notes"), stat(items.filter((i) => i.kind === "embed").length, "embedded pictures or files"),
      dup ? stat(dup, "duplicate links") : null, linkOnly ? stat(linkOnly, "links Tabitis can only keep the title of (files, boards, video)") : null),
    el("details", {}, el("summary", {}, "Sections"), el("ul", {}, g.sections.map((s) => el("li", {}, `${s.heading || "(top)"}: ${s.items.length} items`)))),
    existing.guideId ? el("p", { class: "warn-text" }, "You've imported this page before. Compare it with your copy instead, so your edits are kept.") : null,
    el("div", { class: "row-btns" },
      existing.guideId
        ? el("button", { class: "primary", onclick: async () => {
          await api.storage.local.set({ pendingDiff: { id: existing.guideId, parsed: g } });
          await api.storage.local.remove("pendingImport");
          location.hash = `diff=${existing.guideId}`;
        } }, "Compare with my copy")
        : el("button", { class: "primary", onclick: async () => {
          g.topic = topic.value.trim() || g.topic;
          g.aliases = aliases.value.split(",").map((a) => a.trim()).filter(Boolean);
          g.kind = kind.value;
          const r = await helper("guide_create", { guide: g });
          await api.storage.local.remove("pendingImport");
          location.hash = `g=${r.guideId}`;
          await crawl({ guideIds: [r.guideId] }, links.length);
        } }, `Import and capture ${links.length} links`),
      el("button", { onclick: async () => { await api.storage.local.remove("pendingImport"); location.hash = ""; } }, "Cancel"))));
}

// ---------- re-import diff (D40) ----------

async function diffView(id) {
  const { pendingDiff } = await api.storage.local.get("pendingDiff");
  if (!pendingDiff || pendingDiff.id !== id) { location.hash = `g=${id}`; return; }
  const d = await helper("guide_diff", { id, parsed: pendingDiff.parsed });
  const boxes = [];
  const row = (prefix, e, checked, extra) => {
    const cb = el("input", { type: "checkbox", checked });
    boxes.push({ cb, take: `${prefix}:${e.key}` });
    return el("li", {}, el("label", {}, cb, " ", e.kind === "link" ? el("b", {}, e.text || e.url) : e.text,
      e.section ? el("span", { class: "muted small" }, `  in ${e.section}`) : null), extra || null);
  };
  view.replaceChildren(el("div", { class: "panel" },
    el("h2", {}, "Re-import: what changed in the source"),
    el("p", { class: "hint" }, "Tabitis is the master copy. Only the changes you tick are applied, as one new revision."),
    el("h3", {}, `New in the source (${d.added.length})`),
    d.added.length ? el("ul", { class: "diff" }, d.added.map((e) => row("add", e, true, e.note ? el("div", { class: "muted small" }, e.note) : null))) : el("p", { class: "muted" }, "None."),
    el("h3", {}, `Gone from the source (${d.removed.length})`),
    el("p", { class: "hint" }, "Ticked items are removed from your guide. Unticked ones stay."),
    d.removed.length ? el("ul", { class: "diff" }, d.removed.map((e) => row("remove", e, false))) : el("p", { class: "muted" }, "None."),
    el("h3", {}, `Changed (${d.changed.length})`),
    d.changed.length ? el("ul", { class: "diff" }, d.changed.map((e) => row("change", e, false, el("div", { class: "small" },
      e.changes.includes("note") ? el("div", {}, el("span", { class: "muted" }, "yours: "), e.localNote || "(none)", el("br"), el("span", { class: "muted" }, "source: "), e.note || "(none)") : null,
      e.changes.includes("starred") ? el("div", {}, `★ yours: ${e.localStarred ? "yes" : "no"} · source: ${e.starred ? "yes" : "no"}`) : null,
      e.changes.includes("section") ? el("div", {}, `section yours: ${e.localSection || "(top)"} · source: ${e.section || "(top)"}`) : null)))) : el("p", { class: "muted" }, "None."),
    el("div", { class: "row-btns" },
      el("button", { class: "primary", onclick: async () => {
        const take = boxes.filter((b) => b.cb.checked).map((b) => b.take);
        const r = await helper("guide_merge", { id, revision: d.revision, parsed: pendingDiff.parsed, take });
        await api.storage.local.remove("pendingDiff");
        toast(`Applied: ${r.counts.added || 0} added, ${r.counts.removed || 0} removed, ${r.counts.changed || 0} changed.`);
        location.hash = `g=${id}`;
        if (r.counts.added) await crawl({ guideIds: [id] }, r.counts.added);
      } }, "Apply ticked changes"),
      el("button", { onclick: async () => { await api.storage.local.remove("pendingDiff"); location.hash = `g=${id}`; } }, "Cancel"))));
}

// ---------- add to guide ----------

async function addView(params) {
  const url = params.get("url") || "";
  const title = params.get("title") || "";
  const { guides } = await helper("guide_list", {});
  const mine = guides.filter((g) => g.kind !== "bookmarks");
  const gsel = el("select", {}, el("option", { value: "" }, "Choose a guide…"), mine.map((g) => el("option", { value: g.id }, g.topic)), el("option", { value: "new" }, "+ New guide…"));
  const ssel = el("select", {});
  const newSec = el("input", { placeholder: "…or a new section" });
  const star = el("input", { type: "checkbox" });
  const note = el("input", { placeholder: "Note (searchable)" });
  const text = el("input", { value: title });
  const last = (await api.storage.local.get("lastGuide")).lastGuide;
  gsel.onchange = async () => {
    ssel.replaceChildren();
    if (gsel.value === "new") {
      const t = prompt("Topic for the new guide:");
      if (!t) { gsel.value = ""; return; }
      const r = await helper("guide_create", { guide: { kind: "guide", topic: t.trim(), title: `My ${t.trim()} Documentation Guide`, intro: introFor(t.trim()), aliases: [], sections: [] } });
      gsel.prepend(el("option", { value: r.guideId }, t.trim()));
      gsel.value = String(r.guideId);
    }
    if (!gsel.value) return;
    const { guide } = await helper("guide_get", { id: Number(gsel.value) });
    guide.sections.forEach((s) => ssel.append(el("option", { value: s.id }, s.heading || "(top)")));
    ssel.value = String(guide.sections[guide.sections.length - 1]?.id || "");
  };
  if (last && mine.some((g) => g.id === last)) { gsel.value = String(last); gsel.onchange(); }
  view.replaceChildren(el("div", { class: "panel form" },
    el("h2", {}, "Add to guide"),
    el("p", { class: "muted small" }, url),
    el("label", { class: "field" }, el("span", {}, "Link text"), text),
    el("label", { class: "field" }, el("span", {}, "Guide"), gsel),
    el("label", { class: "field" }, el("span", {}, "Section"), ssel), newSec,
    el("label", { class: "inline" }, star, " ★ Where I spend most of my time"),
    note,
    el("div", { class: "row-btns" }, el("button", { class: "primary", onclick: async () => {
      if (!gsel.value || gsel.value === "new") { gsel.focus(); return; }
      if (!/^https?:/i.test(url)) { toast("Only http(s) pages can go in a guide.", true); return; }
      await helper("guide_add_item", { guideId: Number(gsel.value), sectionId: Number(ssel.value) || 0, newSection: newSec.value.trim(),
        url, title: text.value.trim() || url, starred: star.checked, note: note.value.trim() });
      await api.storage.local.set({ lastGuide: Number(gsel.value) });
      location.hash = `g=${gsel.value}`;
      toast("Added.");
    } }, "Add"), el("a", { href: "#" }, "Cancel"))));
}

// ---------- bookmark cleanup (docs/11) ----------

async function ensureBackup() {
  if (sessionStorage.getItem("bmBackedUp")) return true;
  const r = await send({ t: "bookmarks_backup" });
  if (!r || !r.html) { toast("Couldn't make a bookmark backup, so nothing was changed.", true); return false; }
  download(r.filename, r.html, "text/html");
  sessionStorage.setItem("bmBackedUp", "1");
  toast(`Bookmark backup saved: ${r.filename}`);
  return true;
}

async function cleanupView() {
  const st = await send({ t: "ext_status" });
  const c = await helper("guide_cleanup", { label: st.label });
  const by = {};
  for (const it of c.items) (by[it.group] ||= []).push(it);
  const n = (k) => c.counts[k] || 0;
  const where = (it) => el("span", { class: "muted small" }, ` ${it.folder}${it.section ? " › " + it.section : ""}`);
  const remove = async (items, what) => {
    if (!confirm(`Remove ${items.length === 1 ? "this bookmark" : items.length + " bookmarks"} from ${st.label}?${what ? "\n\n" + what : ""}\n\nA backup of all your bookmarks is downloaded first. The pages stay searchable in Tabitis.`)) return;
    if (!(await ensureBackup())) return;
    const r = await send({ t: "bookmark_remove", items: items.map((i) => ({ itemId: i.itemId, extRef: i.extRef })) });
    toast(`Removed ${r.removed}.` + (r.alreadyGone ? ` ${r.alreadyGone} were already gone.` : ""));
    route();
  };
  const linkTo = (it) => el("a", { href: it.url, target: "_blank", rel: "noreferrer" }, it.text || it.url);
  const recheck = (items) => crawl({ itemIds: items.map((i) => i.itemId) }, 0);
  const group = (key, title, hint, rowFn, bulk) => (by[key] && by[key].length ? el("div", { class: "panel" },
    el("h2", {}, `${title} (${by[key].length})`), hint ? el("p", { class: "hint" }, hint) : null,
    bulk ? el("div", { class: "row-btns" }, bulk) : null,
    el("ul", { class: "dlist" }, by[key].slice(0, 500).map(rowFn)),
    by[key].length > 500 ? el("p", { class: "muted" }, `…and ${by[key].length - 500} more.`) : null) : null);

  view.replaceChildren(
    el("div", { class: "panel" },
      el("h2", {}, `Bookmark cleanup · ${st.label}`),
      el("ul", { class: "stats" },
        el("li", {}, el("b", {}, String(n("alive"))), " alive"),
        el("li", {}, el("b", {}, String(n("dead-everyone"))), " dead for everyone"),
        el("li", {}, el("b", {}, String(n("moved"))), " moved"),
        el("li", {}, el("b", {}, String(n("dead-me"))), " dead for me"),
        el("li", {}, el("b", {}, String(n("unreadable"))), " title only"),
        el("li", {}, el("b", {}, String(n("pending"))), " not checked yet"),
        n("tombstone") ? el("li", {}, el("b", {}, String(n("tombstone"))), " removed from the browser, still searchable") : null),
      el("p", { class: "hint" }, "Nothing is removed automatically. Before the first change, Tabitis downloads a backup of all your bookmarks that any browser can import."),
      el("div", { class: "row-btns" },
        el("button", { onclick: startBookmarkImport }, "Re-import bookmarks"),
        n("pending") ? el("button", { class: "primary", onclick: async () => {
          const { guides } = await helper("guide_list", { kind: "bookmarks" });
          crawl({ guideIds: guides.map((g) => g.id) }, n("pending"));
        } }, `Check ${n("pending")} pending`) : null,
        el("button", { onclick: async () => { sessionStorage.removeItem("bmBackedUp"); await ensureBackup(); } }, "Download bookmarks backup"))),
    group("dead-everyone", "Dead for everyone", "Not found, or the site no longer exists. They stay searchable in Tabitis after you remove the bookmark.",
      (it) => el("li", {}, linkTo(it), where(it), el("span", { class: "badge bad" }, REASON[it.reason]?.[0] || it.reason),
        it.confirmed ? el("span", { class: "badge bad", title: "Failed twice, at least 7 days apart" }, "confirmed") : null,
        el("span", { class: "acts" }, archivedLink(it.url), el("button", { class: "subtle", onclick: () => remove([it]) }, "Remove bookmark"))),
      el("button", { onclick: () => remove(by["dead-everyone"], "These links are dead for everyone.") }, `Remove all ${by["dead-everyone"]?.length || 0} bookmarks`)),
    group("moved", "Moved", "These now redirect to a landing or search page. Update the bookmark if the new address is right.",
      (it) => el("li", {}, linkTo(it), where(it), el("div", { class: "small" }, "→ ", el("a", { href: it.movedTo, target: "_blank", rel: "noreferrer" }, it.movedTo || "?")),
        el("span", { class: "acts" }, archivedLink(it.url),
          it.movedTo ? el("button", { class: "subtle", onclick: async () => {
            if (!(await ensureBackup())) return;
            const r = await send({ t: "bookmark_update", itemId: it.itemId, extRef: it.extRef, url: it.movedTo });
            toast(r.ok ? "Bookmark updated. Checking the new address." : "That bookmark is already gone.", !r.ok);
            route();
          } }, "Update bookmark") : null,
          el("button", { class: "subtle", onclick: () => remove([it]) }, "Remove bookmark")))),
    group("dead-me", "Dead for me", "No access, needs sign-in, or unreachable from here. They may work on VPN, on the office network, or for someone else. Recheck them later; they're never removed in bulk.",
      (it) => el("li", {}, linkTo(it), where(it), el("span", { class: "badge warn" }, it.status === "needs-login" ? "needs sign-in" : REASON[it.reason]?.[0] || it.reason),
        el("span", { class: "acts" }, el("button", { class: "subtle", onclick: () => recheck([it]) }, "Recheck"), el("button", { class: "subtle", onclick: () => remove([it]) }, "Remove bookmark"))),
      el("button", { onclick: () => recheck(by["dead-me"]) }, "Recheck all")),
    by.unreadable ? el("details", { class: "panel" }, el("summary", {}, `Title only (${by.unreadable.length}): files, boards, video`),
      el("ul", { class: "dlist" }, by.unreadable.slice(0, 500).map((it) => el("li", {}, linkTo(it), where(it))))) : null,
    by.tombstone ? el("details", { class: "panel" }, el("summary", {}, `Removed from the browser, still searchable (${by.tombstone.length})`),
      el("ul", { class: "dlist" }, by.tombstone.slice(0, 500).map((it) => el("li", {}, linkTo(it), where(it), el("span", { class: "acts" }, archivedLink(it.url)))))) : null);
}

route();
