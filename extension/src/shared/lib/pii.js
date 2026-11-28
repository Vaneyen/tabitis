// Tabitis PII/PHI detector (docs/04-pii-filter.md).
// Runs inside the page, before any text leaves it. Returns category names
// only, never the matched values.
(function (root) {
  "use strict";

  function luhn(d) {
    let sum = 0, alt = false;
    for (let i = d.length - 1; i >= 0; i--) {
      let n = d.charCodeAt(i) - 48;
      if (alt) { n *= 2; if (n > 9) n -= 9; }
      sum += n; alt = !alt;
    }
    return sum % 10 === 0;
  }

  function sinValid(d) {
    return d.length === 9 && d[0] !== "0" && d[0] !== "8" && luhn(d);
  }

  // BC PHN: 10 digits starting with 9; digits 2-9 weighted 2,4,8,5,10,9,7,3;
  // check digit = 11 - (sum mod 11), valid when < 10.
  function bcPhnValid(d) {
    if (d.length !== 10 || d[0] !== "9") return false;
    const w = [2, 4, 8, 5, 10, 9, 7, 3];
    let s = 0;
    for (let i = 0; i < 8; i++) s += (Number(d[i + 1]) * w[i]) % 11;
    const c = 11 - (s % 11);
    return c < 10 && c === Number(d[9]);
  }

  function onHcnValid(d) { return d.length === 10 && luhn(d); }

  const digits = (s) => s.replace(/\D/g, "");

  function labelBefore(text, idx, re, win) {
    return re.test(text.slice(Math.max(0, idx - win), idx));
  }

  const SIN_LABEL = /\b(SIN|S\.I\.N\.|social\s+insurance)\b/i;
  const BC_LABEL = /\b(PHN|personal\s+health)\b/i;
  const ON_LABEL = /\b(health\s*card|HCN|OHIP)\b/i;
  const AB_LABEL = /\b(PHN|ULI|alberta\s+health)\b/i;
  const LABELLED_ID = /\b(MRN|chart\s*(?:#|no\.?|number)|patient\s*(?:id|#|no\.?|number)|health\s*card(?:\s*(?:#|no\.?|number))?|HCN|PHN)\b[^0-9\n]{0,20}\d{5,}/i;
  const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
  const DATE = `(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|${MONTH}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+${MONTH}\\s+\\d{4})`;
  // "born" is deliberately excluded: every encyclopedia biography has it.
  const DOB = new RegExp(`\\b(?:DOB|D\\.O\\.B\\.?|date\\s+of\\s+birth|birth\\s*date)\\b[\\s:#\\-]{0,5}.{0,20}?${DATE}`, "i");
  const CLINICAL = ["patient", "diagnosis", "prescription", "medication", "allergy", "allergies", "lab result",
    "icd", "encounter", "chart note", "vitals", "referral", "dosage", "symptom", "treatment plan"];
  const CLINICAL_RE = new RegExp(`\\b(${CLINICAL.map((t) => t.replace(/ /g, "\\s+")).join("|")})\\b`, "gi");
  const URL_PARAM = /^(patient\w*|hcn|phn|sin|dob|mrn|healthcard|health_card)$/i;

  function scanText(text, add) {
    let m;
    // SIN formatted (strong) and bare 9 digits near a label (weak)
    const sinFmt = /(?<!\d)(\d{3})[- ](\d{3})[- ](\d{3})(?![\d])/g;
    while ((m = sinFmt.exec(text))) {
      if (sinValid(m[1] + m[2] + m[3])) { add("sin", "strong"); break; }
    }
    const nine = /(?<![\d-])\d{9}(?![\d-])/g;
    while ((m = nine.exec(text))) {
      if (sinValid(m[0]) && labelBefore(text, m.index, SIN_LABEL, 40)) { add("sin", "weak"); }
      if (labelBefore(text, m.index, AB_LABEL, 40)) { add("ab_phn", "strong"); }
    }
    const abFmt = /(?<!\d)\d{5}-\d{4}(?!\d)/g;
    while ((m = abFmt.exec(text))) {
      if (labelBefore(text, m.index, AB_LABEL, 40)) { add("ab_phn", "strong"); break; }
    }
    // BC PHN: formatted, or labelled
    const bc = /(?<!\d)9\d{3}([ -]?)\d{3}\1\d{3}(?!\d)/g;
    while ((m = bc.exec(text))) {
      const d = digits(m[0]);
      if (bcPhnValid(d) && (m[1] !== "" || labelBefore(text, m.index, BC_LABEL, 40))) { add("bc_phn", "strong"); break; }
    }
    // Ontario HCN: with version code (strong) or labelled bare 10 digits (weak)
    const on = /(?<!\d)(\d{4})[- ]?(\d{3})[- ]?(\d{3})[- ]?([A-Z]{2})(?![A-Za-z0-9])/g;
    while ((m = on.exec(text))) {
      if (onHcnValid(m[1] + m[2] + m[3])) { add("on_hcn", "strong"); break; }
    }
    const ten = /(?<!\d)\d{4}[- ]?\d{3}[- ]?\d{3}(?!\d)/g;
    while ((m = ten.exec(text))) {
      if (onHcnValid(digits(m[0])) && labelBefore(text, m.index, ON_LABEL, 40)) { add("on_hcn", "weak"); break; }
    }
    if (LABELLED_ID.test(text)) add("labelled_id", "strong");
    if (DOB.test(text)) add("dob", "strong");
    const terms = new Set();
    CLINICAL_RE.lastIndex = 0;
    while ((m = CLINICAL_RE.exec(text))) {
      terms.add(m[1].toLowerCase().replace(/\s+/g, " ").replace("allergies", "allergy"));
      if (terms.size >= 4) { add("clinical", "weak"); break; }
    }
  }

  function idLikeSegment(seg) {
    const runs = seg.match(/\d{9,10}/g) || [];
    return runs.some((d) => sinValid(d) || bcPhnValid(d) || onHcnValid(d));
  }

  function scanUrl(url, add) {
    let u;
    try { u = new URL(url); } catch (_) { return; }
    // Parse u.search ourselves: in a Firefox content script, URL comes through
    // an Xray wrapper and u.searchParams.keys() isn't iterable (docs/05 E30).
    for (const pair of u.search.replace(/^\?/, "").split("&")) {
      let k = pair.split("=")[0].replace(/\+/g, " ");
      try { k = decodeURIComponent(k); } catch (_) {}
      if (k && URL_PARAM.test(k)) { add("url_param", "strong"); break; }
    }
    if (u.pathname.split("/").some((s) => idLikeSegment(s))) add("url_id", "weak");
  }

  // detect(text, url) -> { flagged, reasons: [category...] }
  // Flag when >= 1 strong hit or >= 2 weak hits from different categories.
  function detect(text, url) {
    const strong = new Set(), weak = new Set();
    const add = (cat, level) => (level === "strong" ? strong : weak).add(cat);
    if (text) scanText(text, add);
    if (url) scanUrl(url, add);
    for (const c of strong) weak.delete(c);
    const flagged = strong.size >= 1 || weak.size >= 2;
    const reasons = flagged ? [...new Set([...strong, ...weak])].sort() : [];
    return { flagged, reasons };
  }

  // stripUrl: origin + path, no query/fragment, ID-like segments masked.
  function stripUrl(url) {
    const u = new URL(url);
    const path = u.pathname.split("/").map((s) => (idLikeSegment(s) ? "_masked_" : s)).join("/");
    return u.origin + path;
  }

  const api = { detect, stripUrl, _internal: { luhn, sinValid, bcPhnValid, onHcnValid } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TabitisPII = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
