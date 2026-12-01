// Tabitis new-tab page: search, status (D36), review queue (D30).
const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const IS_FIREFOX = typeof api.runtime.getBrowserInfo === "function";
// Tabitis for Android keeps its database inside the add-on and has no guides,
// bookmarks or history check (docs/12). Elements marked data-desktop are hidden.
const ANDROID = api.runtime.id === "tabitis-android@tabitis";
const STORE_NAME = ANDROID ? "database" : "helper";
if (ANDROID) {
  document.body.classList.add("android");
  $("q").placeholder = "Search every page you've opened"; // short: phone width
  $("q").removeAttribute("autofocus"); // don't open the phone keyboard over the page
}

async function helper(type, data) {
  const r = await api.runtime.sendMessage({ t: "helper", type, data });
  if (!r || !r.ok) throw new Error((r && r.error) || "helper unavailable");
  return r.data;
}

// ---------- formatting ----------

function ago(ms) {
  if (!ms) return "";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); if (d < 14) return `${d} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
const dateStr = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");
function bytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"]; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
// Plain-words reason for a helper connection failure. Browsers give vague
// messages here (Firefox: "An unexpected error occurred").
function helperProblem(err) {
  const e = String(err || "");
  if (/needs helper .* or newer/.test(e)) return e; // HelperOutdated: already plain words with the fix
  if (/not found|no such native application|not registered/i.test(e)) return "The Tabitis helper isn't installed or registered for this browser.";
  if (/forbidden|access .*denied|not allowed/i.test(e)) return "This browser isn't allowed to use the Tabitis helper.";
  return "The browser couldn't start the Tabitis helper. It may be missing, renamed or blocked.";
}
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

// Snippets come from page text: build DOM nodes, never innerHTML.
function snippetNodes(s) {
  const frag = document.createDocumentFragment();
  const parts = String(s).split(/(\u0002[^\u0003]*\u0003)/);
  for (const p of parts) {
    if (p.startsWith("\u0002")) frag.append(el("mark", { text: p.slice(1, -1) }));
    else if (p) frag.append(document.createTextNode(p));
  }
  return frag;
}

// ---------- results ----------

// "Jira ticket created by Ana Diaz on 5 Mar 2024" (D53); "" for other pages.
function sourceLine(r) {
  const what = { confluence: "Confluence page", jira: "Jira ticket" }[r.sourceKind];
  if (!what || (!r.sourceAuthor && !r.sourceCreated)) return "";
  let s = what + " created";
  if (r.sourceAuthor) s += " by " + r.sourceAuthor;
  if (r.sourceCreated) s += (r.sourceAuthor ? " on " : " ") + dateStr(r.sourceCreated);
  return s;
}

const tpl = $("tpl-result");

function renderResult(r, searching) {
  const li = tpl.content.firstElementChild.cloneNode(true);
  const a = li.querySelector(".r-title");
  a.textContent = r.title || r.url;
  a.href = r.url;
  a.title = r.url;
  a.addEventListener("click", (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // let the browser open new tabs/windows
    e.preventDefault();
    openPage(r.url);
  });
  li.querySelector(".open").addEventListener("click", () => openPage(r.url));
  li.querySelector(".forget").addEventListener("click", async () => {
    if (!confirm(`Forget everything Tabitis stored about this page?\n\n${r.url}`)) return;
    await helper("forget_page", { url: r.url });
    li.remove();
  });
  const fav = li.querySelector(".fav");
  if (IS_FIREFOX) fav.remove();
  else fav.src = api.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(r.url)}&size=16`); // local cache, no network
  if (r.bookmarkedAt) { const st = li.querySelector(".star"); st.hidden = false; st.title = `Bookmarked ${dateStr(r.bookmarkedAt)}`; }
  li.querySelector(".r-url").textContent = r.url;
  const src = sourceLine(r);
  if (src) { const se = li.querySelector(".r-source"); se.hidden = false; se.textContent = src; }
  const sum = li.querySelector(".r-sum");
  if (searching && r.snippet && r.snippet.includes("\u0002")) sum.append(snippetNodes(r.snippet));
  else sum.textContent = r.summary || (r.imported ? "Imported from browser history: text is captured on your next visit." : "");
  const noteEl = li.querySelector(".r-note");
  const showNote = (t) => { noteEl.hidden = !t; noteEl.textContent = t ? "📝 " + t : ""; };
  showNote(r.note);
  // Edit or remove just the note; everything else about the page stays.
  li.querySelector(".editnote").addEventListener("click", async () => {
    const t = prompt("Note for this page (leave empty to remove it):", r.note || "");
    if (t === null) return; // cancelled
    try {
      await helper("note", { url: r.url, note: t.trim() });
      r.note = t.trim();
      showNote(r.note);
    } catch (_) { alert(`Couldn't save the note. Is the ${STORE_NAME} connected?`); }
  });
  // Guide lines (docs/10 · Topic search): 📘 Topic › Section ★ "note"
  const gbox = li.querySelector(".r-guides");
  const DEAD = { "not-found": "dead: not found", "host-gone": "dead: site gone", "no-access": "no access for me", network: "unreachable for me", moved: "moved" };
  for (const g of r.guides || []) {
    gbox.append(el("div", { class: "r-guide" },
      "📘 ", el("a", { href: `guides.html#g=${g.guideId}`, text: g.topic }), g.section ? ` › ${g.section}` : "",
      g.starred ? el("span", { class: "gstar", text: " ★" }) : null,
      g.note ? ` "${g.note}"` : "",
      g.status === "dead" ? el("span", { class: "badge bad", text: DEAD[g.deadReason] || "dead" }) : null));
  }
  li.querySelector(".addguide").addEventListener("click", () => {
    const q = new URLSearchParams({ url: r.url, title: r.title || "" });
    location.href = `guides.html#add?${q}`;
  });
  const kw = li.querySelector(".r-kw");
  for (const k of (r.keywords || "").split(" ").filter(Boolean)) kw.append(el("span", { text: k }));

  const meta = [];
  meta.push(r.firstOpened ? `First ${dateStr(r.firstOpened)}` : r.imported ? "First: before Tabitis" : "");
  if (r.lastOpened) meta.push(`Last opened ${ago(r.lastOpened)}`);
  if (r.lastViewed && r.lastViewed !== r.lastOpened) meta.push(`viewed ${ago(r.lastViewed)}`);
  meta.push(`${r.openCount} open${r.openCount === 1 ? "" : "s"}`);
  if (r.restoredCount) meta.push(`${r.restoredCount} restored`);
  if (r.dwellMs > 60000) meta.push(`${Math.round(r.dwellMs / 60000)} min read`);
  if (r.lastBrowser) meta.push(r.lastBrowser);
  if (r.bookmarkedAt) meta.push(`★ ${dateStr(r.bookmarkedAt)}`);
  li.querySelector(".r-meta").textContent = meta.filter(Boolean).join(" · ");
  return li;
}

// S03: switch to an existing tab; otherwise reuse this new tab.
async function openPage(url) {
  const strip = (u) => String(u || "").replace(/#.*$/, "");
  try {
    const tabs = await api.tabs.query({});
    const cur = await api.tabs.getCurrent();
    const hit = tabs.find((t) => (cur ? t.id !== cur.id : true) && strip(t.url) === strip(url));
    if (hit) {
      await api.tabs.update(hit.id, { active: true });
      if (api.windows) await api.windows.update(hit.windowId, { focused: true }); // no windows API on Android (docs/12)
      return;
    }
    if (cur) { await api.tabs.update(cur.id, { url }); return; }
  } catch (_) {}
  location.href = url;
}

function fill(list, results, searching) {
  list.replaceChildren(...results.map((r) => renderResult(r, searching)));
}

let searchSeq = 0;
async function runSearch() {
  const q = $("q").value.trim();
  syncChips(q);
  const seq = ++searchSeq;
  if (!q) {
    $("results").replaceChildren(); $("results-head").textContent = ""; $("home").hidden = false;
    return;
  }
  $("home").hidden = true;
  try {
    const r = await helper("search", { q, limit: 50 });
    if (seq !== searchSeq) return;
    $("results-head").textContent = r.total === 0 ? "No pages match." : `${r.capped ? "300+" : r.total} page${r.total === 1 ? "" : "s"} · ${r.tookMs} ms`;
    fill($("results"), r.results, true);
  } catch (e) {
    if (seq === searchSeq) $("results-head").textContent = `Search unavailable: ${e.message}`;
  }
}

let debounce;
$("q").addEventListener("input", () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 150); });
$("q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const first = document.querySelector("#results .r-title, #recent .r-title");
    if (first) { e.preventDefault(); first.click(); }
  }
  if (e.key === "Escape") { $("q").value = ""; runSearch(); }
});

// ---------- chips: they edit the query text, so the syntax is visible ----------

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
let chipDefs = [
  ...(ANDROID ? [] : [{ label: "★ Bookmarked", token: "is:bookmarked" }]), // no bookmarks on Android
  { label: "📝 Has note", token: "has:note" },
  { label: "Today", token: () => `after:${isoDay(Date.now() - DAY)}`, group: "date" },
  { label: "This week", token: () => `after:${isoDay(Date.now() - 7 * DAY)}`, group: "date" },
  { label: "This month", token: () => `after:${isoDay(Date.now() - 30 * DAY)}`, group: "date" },
];
const tokenOf = (c) => (typeof c.token === "function" ? c.token() : c.token);

function renderChips(installs) {
  const browserChips = (installs || []).map((i) => ({ label: i.label, token: `browser:${i.label.toLowerCase().replace(/\s+/g, "")}`, group: "browser" }));
  const all = [...chipDefs, ...browserChips];
  $("chips").replaceChildren(...all.map((c) => el("button", {
    class: "chip", "data-token": tokenOf(c), text: c.label,
    onclick: () => {
      let q = $("q").value;
      const tok = tokenOf(c);
      const has = q.split(/\s+/).includes(tok);
      if (c.group) for (const o of all.filter((x) => x.group === c.group)) q = q.split(/\s+/).filter((t) => t !== tokenOf(o)).join(" ");
      else q = q.split(/\s+/).filter((t) => t !== tok).join(" ");
      if (!has) q = `${q} ${tok}`;
      $("q").value = q.trim() + " ";
      $("q").focus();
      runSearch();
    },
  })));
  syncChips($("q").value);
}
function syncChips(q) {
  const toks = new Set(q.split(/\s+/));
  for (const b of $("chips").children) b.classList.toggle("on", toks.has(b.dataset.token));
}

// ---------- home lists ----------

async function loadHome() {
  try {
    const [rec, freq] = await Promise.all([helper("recent", { limit: 15 }), helper("frequent", { limit: 8 })]);
    fill($("recent"), rec.results, false);
    if (!rec.results.length) $("recent").replaceChildren(el("li", { class: "muted", text: "Nothing yet. Pages you open will show up here." }));
    $("frequent-wrap").hidden = !freq.results.length;
    fill($("frequent"), freq.results, false);
  } catch (_) {
    $("recent").replaceChildren(el("li", { class: "muted", text: `Can't reach the Tabitis ${STORE_NAME}. See Status.` }));
  }
}

// ---------- review queue ----------

const REASON_TEXT = {
  sin: "SIN-like number", bc_phn: "BC PHN-like number", on_hcn: "Ontario health card-like number", ab_phn: "Alberta PHN-like number",
  labelled_id: "labelled patient/chart ID", dob: "date of birth", clinical: "clinical terms", url_param: "sensitive URL parameter", url_id: "ID-like number in URL",
};

async function loadReview() {
  let items = [];
  try { items = (await helper("flagged_list", {})).items; } catch (_) {}
  $("review").hidden = !items.length;
  $("review-count").textContent = items.length ? `(${items.length})` : "";
  $("review-list").replaceChildren(...items.map((it) => {
    const act = (action, label, cls) => el("button", {
      class: cls || "", text: label,
      onclick: async () => {
        if (action === "ignore_site" && !confirm(`Never capture anything from ${it.domain}?`)) return;
        const r = await helper("flag_resolve", { id: it.id, action });
        if (r.reopenUrl) api.tabs.create({ url: r.reopenUrl, active: false });
        loadReview(); loadStatus();
      },
    });
    return el("li", {},
      el("div", { class: "u", text: it.urlStripped }),
      el("div", { class: "muted", text: `${it.reasons.map((r) => REASON_TEXT[r] || r).join(", ")} · seen ${it.seenCount}× · last ${ago(it.lastSeen)} · ${it.browser}` }),
      el("div", { class: "acts" },
        act("allow_page", "Allow page & reopen", "primary"), act("allow_site", "Allow whole site"),
        act("ignore_site", "Never capture site"), act("dismiss", "Dismiss", "subtle")));
  }));
}

// ---------- status (always visible, D36) ----------

function row(dt, dd, cls) { return [el("dt", { text: dt }), el("dd", { text: dd, class: cls || "" })]; }

async function loadStatus() {
  const body = $("status-body");
  let ext;
  try { ext = await api.runtime.sendMessage({ t: "ext_status" }); } catch (e) { body.replaceChildren(el("p", { class: "bad-text", text: "Extension background not responding." })); return; }
  $("label").value = ext.label || "";
  const kids = [];
  const paused = ext.pausedUntil > Date.now();

  if (!ext.hostAccess) {
    kids.push(el("p", { class: "warn-text", text: "Tabitis needs permission to read pages." }),
      el("button", { class: "primary", text: "Grant access to websites", onclick: async () => {
        await api.permissions.request({ origins: ["http://*/*", "https://*/*"] }); loadStatus();
      } }));
  }

  if (!ext.connected && ANDROID) {
    kids.push(el("div", { class: "pill" }, el("span", { class: "dot bad" }), "Database not available"),
      el("p", { text: "Tabitis couldn't open its database on this phone. Captures are being queued and nothing is lost for 7 days." }),
      el("p", { class: "hint", text: "Restart Firefox. If it keeps happening, remove and reinstall Tabitis for Android (this deletes what it stored)." }));
    if (ext.error) kids.push(el("p", { class: "muted", text: `Message: ${ext.error}` }));
  } else if (!ext.connected) {
    kids.push(el("div", { class: "pill" }, el("span", { class: "dot bad" }), "Helper not reachable"),
      el("p", { text: helperProblem(ext.error) }),
      el("p", { class: "hint", text: "Run installer\\install.ps1, then restart the browser. Captures are being queued and nothing is lost for 7 days." }));
    if (ext.error) kids.push(el("p", { class: "muted", text: `Browser's message: ${ext.error}` }));
  } else {
    kids.push(el("div", { class: "pill" }, el("span", { class: `dot ${paused ? "warn" : "ok"}` }),
      paused ? `Paused until ${new Date(ext.pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : `Recording · ${ext.label}`));
  }

  let st = null;
  if (ext.connected) { try { st = await helper("status", {}); } catch (_) {} }
  const dl = el("dl");
  if (st) {
    renderChips(st.installs);
    const missedTotal = (st.reconcile || []).reduce((s, r) => s + r.missed, 0);
    dl.append(...row("Pages", st.pages.toLocaleString()), ...row("Text versions", st.snapshots.toLocaleString()),
      ...row("Needs review", String(st.flaggedPending), st.flaggedPending ? "warn-text" : ""),
      ...(ANDROID ? [] : row("Missed captures", st.reconcile.length ? String(missedTotal) : "not checked yet", missedTotal ? "bad-text" : st.reconcile.length ? "good-text" : "muted")),
      ...(ANDROID ? [] : row("Last backup", st.lastBackupAt ? ago(st.lastBackupAt) : "none yet", st.lastBackupAt && Date.now() - st.lastBackupAt > 2 * DAY ? "warn-text" : "")),
      ...(ANDROID ? [] : row("Integrity", (st.lastIntegrity || "not checked").split(":")[0], (st.lastIntegrity || "").startsWith("failed") ? "bad-text" : "")),
      ...row("Database", bytes(st.dbBytes)),
      ...(ANDROID
        ? [...row("Kept safe", ext.persisted ? "yes" : "no: Firefox may clear it when the phone is low on space", ext.persisted ? "" : "warn-text"),
          ...row("Version", `v${ext.extVersion}`)]
        : row("Helper", `v${st.helperVersion} · ext v${ext.extVersion}`)));
  }
  dl.append(...row("Offline queue", ext.queue.length ? `${ext.queue.length} (${bytes(ext.queue.bytes)})` : "empty", ext.queue.length ? "bad-text" : ""));
  kids.push(dl);

  if (st) {
    if (st.today.length) {
      const t = el("table", {}, el("tr", {}, el("th", { text: "Today" }), el("th", { class: "n", text: "Opens" }), el("th", { class: "n", text: "Captures" })));
      for (const r of st.today) t.append(el("tr", {}, el("td", { text: r.browser }), el("td", { class: "n", text: String(r.opens) }), el("td", { class: "n", text: String(r.captures) })));
      kids.push(t);
    } else kids.push(el("p", { class: "muted", text: "No captures yet today." }));
    for (const r of st.reconcile) {
      if (!r.missed) continue;
      kids.push(el("details", {}, el("summary", { class: "bad-text", text: `${r.browser}: ${r.missed} of ${r.checked} missed (${r.day})` }),
        el("ul", {}, ...(r.sample || []).map((u) => el("li", { text: u })))));
    }
    if (st.restoredFromBackupAt) kids.push(el("p", { class: "warn-text", text: `Database was restored from a backup ${ago(st.restoredFromBackupAt)}. Pages between that backup and the failure were lost.` }));
  }
  const imp = ext.importState;
  if (imp && imp.phase !== "done") {
    kids.push(el("p", { class: imp.phase === "error" ? "bad-text" : "muted",
      text: imp.phase === "error" ? `Import failed: ${imp.error}` : `Importing ${imp.phase}… ${imp.done || 0}${imp.total ? " / " + imp.total : ""}` }));
  }
  body.replaceChildren(...kids);
}

// ---------- settings ----------

$("save-label").addEventListener("click", async () => {
  await api.runtime.sendMessage({ t: "set_label", label: $("label").value.trim() });
  loadStatus();
});
$("export").addEventListener("click", async () => {
  const data = await helper("export_settings", {});
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  el("a", { href: url, download: "tabitis-rules.json" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
$("import").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const r = await helper("import_settings", JSON.parse(await f.text()));
    alert(`Imported ${r.imported} rules.`);
    loadRules();
  } catch (err) { alert(`Import failed: ${err.message}`); }
  e.target.value = "";
});
$("reconcile").addEventListener("click", async () => {
  const r = await api.runtime.sendMessage({ t: "reconcile_now" });
  if (r && r.checked !== undefined) alert(`Checked ${r.checked} history entries, ${r.missed} missed.`);
  else alert("Couldn't run the check now (helper offline or queue not empty).");
  loadStatus();
});
const LEVEL_TEXT = { full: "capture", title: "title only", ignore: "never capture", allow_pii: "capture (PII allowed)" };
async function loadRules() {
  try {
    const { rules } = await helper("rules_list", {});
    $("rules").replaceChildren(...(rules.length ? rules.map((r) => el("li", {},
      el("span", { text: `${r.scope === "site" ? "🌐" : "📄"} ${r.key} → ${LEVEL_TEXT[r.level] || r.level}` }),
      el("button", { class: "subtle", text: "✕", title: "Remove rule", onclick: async () => { await helper("rule_delete", { id: r.id }); loadRules(); } })))
      : [el("li", { class: "muted", text: "No rules yet." })]));
  } catch (_) {}
}

// ---------- start ----------

renderChips([]);
loadStatus();
loadHome();
loadReview();
loadRules();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { loadStatus(); loadReview(); if (!$("q").value.trim()) loadHome(); } });
