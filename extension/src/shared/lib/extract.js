// Tabitis page text + summary extraction (docs/03 · Text extraction / Summary).
(function (root) {
  "use strict";

  const MAX_TEXT = 100 * 1024;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE", "IFRAME", "CANVAS", "VIDEO", "AUDIO",
    "INPUT", "TEXTAREA", "SELECT", "OPTION", "BUTTON", "NAV", "HEADER", "FOOTER", "ASIDE"]);

  function collapse(s) { return String(s || "").replace(/\s+/g, " ").trim(); }

  function cap(s, n) {
    s = collapse(s);
    return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
  }

  // FNV-1a 32-bit, hex. Only used to skip sending unchanged text.
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function visible(el) {
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility()) {
      // A display:contents element has no box of its own, so checkVisibility()
      // says false even though its children render. Confluence wraps the whole
      // page in one (layout-main-wrapper). Let the walker look at the children.
      const view = el.ownerDocument && el.ownerDocument.defaultView;
      return !!(view && view.getComputedStyle(el).display === "contents");
    }
    return true;
  }

  function pickRoot(doc) {
    const main = doc.querySelector("main, [role=main]");
    if (main && collapse(main.textContent).length >= 200) return main;
    const arts = [...doc.querySelectorAll("article")];
    if (arts.length) {
      let best = arts[0], bestLen = 0;
      for (const a of arts) {
        const l = a.textContent.length;
        if (l > bestLen) { best = a; bestLen = l; }
      }
      if (bestLen >= 200) return best;
    }
    return doc.body;
  }

  function extractText(rootEl, doc) {
    if (!rootEl) return "";
    const NodeFilter_ = (doc.defaultView && doc.defaultView.NodeFilter) || root.NodeFilter;
    const useSkipList = rootEl === doc.body;
    const parts = [];
    let len = 0;
    const walker = doc.createTreeWalker(rootEl, NodeFilter_.SHOW_ELEMENT | NodeFilter_.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 3) return NodeFilter_.FILTER_ACCEPT;
        const tag = node.tagName;
        if (useSkipList ? SKIP_TAGS.has(tag) : (SKIP_TAGS.has(tag) && !["HEADER", "FOOTER", "ASIDE", "NAV"].includes(tag))) {
          return NodeFilter_.FILTER_REJECT;
        }
        // Never capture what the user is typing (P07).
        if (node.isContentEditable && node.getAttribute("contenteditable") !== null) return NodeFilter_.FILTER_REJECT;
        if (!visible(node)) return NodeFilter_.FILTER_REJECT;
        return NodeFilter_.FILTER_SKIP;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      const t = n.nodeValue;
      if (t && t.trim()) {
        parts.push(t);
        len += t.length + 1;
        if (len > MAX_TEXT * 1.2) break;
      }
    }
    return collapse(parts.join(" ")).slice(0, MAX_TEXT);
  }

  function meta(doc, sel) {
    const el = doc.querySelector(sel);
    return el ? collapse(el.getAttribute("content")) : "";
  }

  function summarize(doc, rootEl, text) {
    const m = meta(doc, 'meta[name="description" i]') || meta(doc, 'meta[property="og:description"]') || meta(doc, 'meta[name="twitter:description"]');
    if (m.length >= 30) return cap(m, 300);
    if (rootEl) {
      for (const p of rootEl.querySelectorAll("p")) {
        if (p.isContentEditable) continue;
        const t = collapse(p.textContent);
        if (t.length >= 80 && visible(p)) return cap(t, 300);
      }
    }
    return cap(m || text, 300);
  }

  function hasVisiblePassword(doc) {
    for (const el of doc.querySelectorAll('input[type="password"]')) {
      if (visible(el)) return true;
    }
    return false;
  }

  function extract(doc) {
    const rootEl = pickRoot(doc);
    let text = extractText(rootEl, doc);
    if (rootEl !== doc.body && text.length < 200) text = extractText(doc.body, doc);
    return { text, summary: summarize(doc, rootEl, text), hasPassword: hasVisiblePassword(doc) };
  }

  const api = { extract, collapse, cap, hash, visible, MAX_TEXT };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TabitisExtract = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
