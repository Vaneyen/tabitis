// Tabitis guide parser (docs/10 · Import · Parsing rules).
// Two steps, so the rules can be tested without a browser:
//   blocksFromDom(root, env) → flat list of blocks read from the rendered page
//   blocksToGuide(blocks, meta) → GuideJSON for the helper
// Classic script (injected into the guide's tab); also loadable from Node.
(function (root) {
  "use strict";

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "BUTTON", "INPUT", "TEXTAREA", "SELECT",
    "NAV", "HEADER", "FOOTER", "ASIDE", "IFRAME", "CANVAS", "VIDEO", "AUDIO"]);
  const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "MAIN", "BLOCKQUOTE", "UL", "OL", "LI", "TABLE", "THEAD",
    "TBODY", "TR", "TD", "TH", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "DL", "DT", "DD", "FIGURE", "HR", "FORM", "DETAILS"]);
  const HEADING = /^H([1-6])$/;
  const INTRO_RE = /personal guide to all things\s+(.+?)\s+related/i;
  const BOLDED_RE = /^bolded links are/i;
  const NOTE_SEP = /^[\s ]*(?:[-–—:|]+)[\s ]*/;

  const collapse = (s) => String(s || "").replace(/[\s ]+/g, " ").trim();

  // ---------- DOM → blocks ----------

  function defaultEnv() {
    return {
      isBold(el) {
        try {
          const w = getComputedStyle(el).fontWeight;
          return w === "bold" || Number(w) >= 600;
        } catch (_) { return false; }
      },
      indentOf(el) {
        try {
          const cs = getComputedStyle(el);
          return (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.paddingLeft) || 0);
        } catch (_) { return 0; }
      },
    };
  }

  const isBlock = (n) => n.nodeType === 1 && BLOCK.has(n.nodeName);
  const hasBlockChild = (el) => Array.from(el.childNodes || []).some((c) => isBlock(c) && !SKIP.has(c.nodeName));

  function inlineSegments(el, env, bold, out) {
    for (const n of Array.from(el.childNodes || [])) {
      if (n.nodeType === 3) {
        if (n.nodeValue) out.push({ text: n.nodeValue, bold });
        continue;
      }
      if (n.nodeType !== 1 || SKIP.has(n.nodeName)) continue;
      if (n.nodeName === "BR") { out.push({ br: true }); continue; }
      if (n.nodeName === "IMG") continue;
      const b = bold || n.nodeName === "STRONG" || n.nodeName === "B" || env.isBold(n);
      if (n.nodeName === "A" && n.getAttribute("href")) {
        const inner = [];
        inlineSegments(n, env, b, inner);
        const text = collapse(inner.map((s) => s.text || " ").join(""));
        const allBold = b || (inner.length > 0 && inner.filter((s) => collapse(s.text)).every((s) => s.bold));
        out.push({ text: text || collapse(n.getAttribute("title")) || "", href: n.href || n.getAttribute("href"), bold: allBold });
        continue;
      }
      inlineSegments(n, env, b, out);
    }
    return out;
  }

  // Split segment lists at <br>, so each line is its own block.
  function splitLines(segs) {
    const lines = [[]];
    for (const s of segs) {
      if (s.br) lines.push([]);
      else lines[lines.length - 1].push(s);
    }
    return lines.filter((l) => l.some((s) => s.href || collapse(s.text)));
  }

  function embedText(el) {
    const cap = el.querySelector ? el.querySelector("figcaption, .caption") : null;
    if (cap && collapse(cap.textContent)) return collapse(cap.textContent);
    const img = el.nodeName === "IMG" ? el : (el.querySelector ? el.querySelector("img") : null);
    if (img) {
      const alt = collapse(img.getAttribute("alt"));
      if (alt) return alt;
      const src = img.getAttribute("src") || "";
      const name = decodeURIComponent(src.split("?")[0].split("/").pop() || "");
      if (name) return name;
    }
    return collapse(el.getAttribute && (el.getAttribute("data-macro-name") || el.getAttribute("aria-label"))) || "embedded content";
  }

  function blocksFromDom(rootEl, env) {
    env = env || defaultEnv();
    const blocks = [];
    const baseIndent = env.indentOf(rootEl) || 0;
    const boldEl = (el) => el.nodeName === "STRONG" || el.nodeName === "B" || env.isBold(el);

    // A leaf block: inline content of `nodes`, indented and bolded like `el`.
    function leaf(el, nodes, depth) {
      const segs = inlineSegments({ childNodes: nodes }, env, boldEl(el), []);
      const extra = Math.max(0, Math.round(((env.indentOf(el) || 0) - baseIndent) / 30));
      for (const line of splitLines(segs)) blocks.push({ type: "para", depth: depth + extra, segments: line });
    }

    function walkNodes(nodes, depth) {
      let inline = [];
      const flush = (parent) => {
        if (inline.length) { leaf(parent, inline, depth); inline = []; }
      };
      for (const n of nodes) {
        if (n.nodeType === 3) { inline.push(n); continue; }
        if (n.nodeType !== 1 || SKIP.has(n.nodeName) || n.hidden || (n.getAttribute && n.getAttribute("aria-hidden") === "true")) continue;
        if (!isBlock(n) && n.nodeName !== "IMG" && n.nodeName !== "FIGURE" && !isEmbed(n)) { inline.push(n); continue; }
        flush(n.parentNode || n);
        const name = n.nodeName;
        const h = HEADING.exec(name);
        if (h) {
          const text = collapse(n.textContent);
          if (text) blocks.push({ type: "heading", level: Number(h[1]), text });
        } else if (name === "UL" || name === "OL") {
          for (const li of Array.from(n.childNodes || [])) {
            if (li.nodeName !== "LI") continue;
            const kids = Array.from(li.childNodes || []);
            const own = kids.filter((c) => c.nodeName !== "UL" && c.nodeName !== "OL");
            if (own.some((c) => isBlock(c))) walkNodes(own, depth);
            else leaf(li, own, depth);
            for (const sub of kids) if (sub.nodeName === "UL" || sub.nodeName === "OL") walkNodes([sub], depth + 1);
          }
        } else if (name === "TABLE") {
          for (const tr of n.querySelectorAll ? Array.from(n.querySelectorAll("tr")) : []) {
            const segs = [];
            Array.from(tr.children || []).forEach((cell, i) => {
              if (i > 0) segs.push({ text: " \u00b7 ", bold: false });
              inlineSegments(cell, env, false, segs);
            });
            const line = segs.filter((x) => !x.br);
            if (line.some((x) => x.href || collapse(x.text))) blocks.push({ type: "para", depth, segments: line, row: true });
          }
        } else if (name === "FIGURE" || name === "IMG" || isEmbed(n)) {
          blocks.push({ type: "embed", depth, text: embedText(n) });
        } else if (name === "PRE") {
          const text = collapse(n.textContent);
          if (text) blocks.push({ type: "para", depth, segments: [{ text: "`" + text + "`", bold: false }] });
        } else if (hasBlockChild(n)) {
          walkNodes(Array.from(n.childNodes || []), depth);
        } else {
          leaf(n, Array.from(n.childNodes || []), depth);
        }
      }
      if (inline.length) leaf({ nodeName: "#inline", nodeType: 0 }, inline, depth);
    }

    walkNodes(Array.from(rootEl.childNodes || []), 0);
    return blocks;
  }

  function isEmbed(n) {
    return !!(n.getAttribute && /drawio|gliffy|view-file|image/i.test(n.getAttribute("data-macro-name") || ""));
  }

  // ---------- blocks → guide ----------

  function topicFromTitle(title) {
    let t = collapse(title);
    const aliases = [];
    t = t.replace(/\s*\((?:was|formerly)\s+([^)]+)\)\s*/i, (_, a) => { aliases.push(collapse(a)); return " "; });
    t = collapse(t).replace(/^(my|the)\s+/i, "").replace(/\s*documentation guide\s*$/i, "");
    return { topic: collapse(t) || collapse(title) || "Untitled", aliases };
  }

  const segText = (segs) => collapse(segs.map((s) => s.text || "").join(""));

  function linkItems(segs, depth) {
    const items = [];
    let prefix = "";
    let cur = null;
    for (const s of segs) {
      const href = s.href || "";
      const isLink = href && !href.startsWith("#") && !/^javascript:\s*(void|;|$)/i.test(href) && !/^mailto:/i.test(href);
      if (isLink) {
        if (cur) items.push(cur);
        cur = { kind: "link", url: href, text: collapse(s.text) || href, starred: !!s.bold, note: "", depth: Math.max(0, depth) };
        if (prefix && items.length === 0) { cur.prefix = collapse(prefix); }
        prefix = "";
      } else if (cur) {
        cur.note += s.text || "";
      } else {
        prefix += s.text || "";
      }
    }
    if (cur) items.push(cur);
    for (const it of items) {
      it.note = collapse(collapse(it.note).replace(NOTE_SEP, ""));
      if (!it.note) delete it.note;
      if (!it.prefix) delete it.prefix;
      if (!it.starred) delete it.starred;
      if (!it.depth) delete it.depth;
    }
    return items;
  }

  function blocksToGuide(blocks, meta) {
    meta = meta || {};
    const kind = meta.kind || "guide";
    const fromTitle = topicFromTitle(meta.title || "");
    let topic = fromTitle.topic;
    const aliases = fromTitle.aliases.slice();
    let intro = "";
    const body = blocks.slice();

    if (kind === "guide") {
      for (let i = 0; i < Math.min(body.length, 8); i++) {
        const b = body[i];
        if (b.type !== "para") continue;
        const text = segText(b.segments);
        const m = INTRO_RE.exec(text);
        if (!m) continue;
        topic = collapse(m[1]);
        const lines = [text.replace(/^\(\s*/, "")];
        const next = body[i + 1];
        if (next && next.type === "para" && BOLDED_RE.test(segText(next.segments))) {
          lines.push(segText(next.segments));
          body.splice(i, 2);
        } else body.splice(i, 1);
        intro = lines.join("\n");
        break;
      }
      const tt = fromTitle.topic;
      if (tt && tt.toLowerCase() !== topic.toLowerCase() && !aliases.some((a) => a.toLowerCase() === tt.toLowerCase())) aliases.unshift(tt);
    }

    const sections = [];
    let sec = null;
    const ensure = () => { if (!sec) { sec = { heading: "", level: 0, items: [] }; sections.push(sec); } return sec; };
    for (const b of body) {
      if (b.type === "heading") {
        sec = { heading: b.text, level: b.level, items: [] };
        sections.push(sec);
        continue;
      }
      if (b.type === "embed") {
        ensure().items.push({ kind: "embed", text: b.text, ...(b.depth > 0 ? { depth: b.depth } : {}) });
        continue;
      }
      const segs = b.segments || [];
      const hasLink = segs.some((s) => s.href && !String(s.href).startsWith("#"));
      const text = segText(segs);
      if (!text && !hasLink) continue;
      if (!hasLink) {
        // A short paragraph that starts bold and has no link is a section heading (C10).
        const lead = [];
        for (const s of segs) { if (s.bold || !collapse(s.text)) lead.push(s); else break; }
        const leadText = segText(lead);
        if (!b.row && leadText && leadText.length <= 120 && text.length <= 200 && segs.some((s) => s.bold) && text.startsWith(leadText)) {
          sec = { heading: leadText, level: 0, items: [] };
          const rest = collapse(text.slice(leadText.length));
          if (rest) sec.note = rest;
          sections.push(sec);
          continue;
        }
        ensure().items.push({ kind: "note", text, ...(b.depth > 0 ? { depth: b.depth } : {}) });
        continue;
      }
      for (const it of linkItems(segs, b.depth)) ensure().items.push(it);
    }
    const kept = sections.filter((s) => s.items.length || s.note || s.heading);
    return {
      kind, topic, aliases, title: collapse(meta.title || ""), intro,
      sourceUrl: meta.url || "", sections: kept.length ? kept : [{ heading: "", level: 0, items: [] }],
    };
  }

  // ---------- in-page entry point ----------

  const ROOTS = [
    "#main-content", ".wiki-content", "[data-testid='renderer-page']", ".ak-renderer-document", // Confluence
    "#content .markdown-body", "article .markdown-body", ".markdown-body",                      // GitHub-style
    "main article", "article", "main", "[role='main']",
  ];
  const TITLES = ["#title-text", "h1[data-testid='title-text']", "[data-test-id='page-title']", "h1"];

  function parse(doc, meta) {
    meta = meta || {};
    let rootEl = null;
    for (const sel of ROOTS) { rootEl = doc.querySelector(sel); if (rootEl && collapse(rootEl.textContent).length > 20) break; rootEl = null; }
    rootEl = rootEl || doc.body;
    let title = "";
    for (const sel of TITLES) { const t = doc.querySelector(sel); if (t && collapse(t.textContent)) { title = collapse(t.textContent); break; } }
    if (!title) title = collapse(String(doc.title || "").split(/\s[-|–]\s/)[0]);
    const blocks = blocksFromDom(rootEl, defaultEnv());
    // the page title heading is not a section
    if (blocks.length && blocks[0].type === "heading" && collapse(blocks[0].text) === title) blocks.shift();
    return blocksToGuide(blocks, { title, url: meta.url || doc.location?.href || "", kind: meta.kind || "guide" });
  }

  const api = { parse, blocksFromDom, blocksToGuide, topicFromTitle, linkItems, collapse };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TabitisGuide = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
