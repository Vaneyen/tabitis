// All numbers here are synthetic, generated to pass checksums (docs/08 rule 2).
// Note: the published sample SIN 046 454 286 starts with 0, which real SINs
// never do, so the detector deliberately ignores it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PII = require("../src/shared/lib/pii.js");
const X = require("../src/shared/lib/extract.js");
const { luhn, sinValid, bcPhnValid, onHcnValid } = PII._internal;

function luhnCheckDigit(body) {
  for (let c = 0; c <= 9; c++) if (luhn(body + c)) return String(c);
}
function makeBcPhn(body8) { // "9" + 8 digits + check
  for (let c = 0; c <= 9; c++) if (bcPhnValid("9" + body8 + c)) return "9" + body8 + c;
  return null;
}
function makeBcPhnAny() {
  for (let n = 12345670; n < 12346670; n++) { const p = makeBcPhn(String(n)); if (p) return p; }
}

const SIN = "13045628" + luhnCheckDigit("13045628"); // 130456288
const HCN10 = "123456789" + luhnCheckDigit("123456789");
const PHN = makeBcPhnAny();
const fmt3 = (d) => `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
const fmtBc = (d) => `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;

test("checksum helpers", () => {
  assert.ok(sinValid(SIN));
  assert.ok(!sinValid("130456289"));
  assert.ok(!sinValid("046454286"), "SINs starting with 0 are not issued");
  assert.ok(onHcnValid(HCN10));
  assert.ok(PHN && bcPhnValid(PHN));
});

const cases = [
  ["formatted SIN is strong", `Applicant SIN: ${fmt3(SIN)}`, true, ["sin"]],
  ["bare 9 digits without label is ignored", `Order number ${SIN} shipped`, false, []],
  ["bare 9 digits with SIN label is weak only", `social insurance ${SIN}`, false, []],
  ["formatted BC PHN is strong", `PHN ${fmtBc(PHN)}`, true, ["bc_phn"]],
  ["Ontario HCN with version code is strong", `Card ${HCN10.slice(0, 4)}-${HCN10.slice(4, 7)}-${HCN10.slice(7)}-AB`, true, ["on_hcn"]],
  ["labelled MRN is strong", "MRN: 00482913", true, ["labelled_id"]],
  ["DOB with date is strong", "Name: Test Person  DOB: 1970-01-01", true, ["dob"]],
  ["date of birth long form", "Date of birth Jan 5, 1980", true, ["dob"]],
  ["encyclopedia 'born' is not DOB", "Ada Lovelace (born December 10, 1815) was a mathematician.", false, []],
  ["clinical vocabulary alone is one weak hit", "The patient record holds diagnosis, medication and allergy lists. Product docs.", false, []],
  ["clinical + labelled-weak ON number flags", `patient diagnosis medication allergy. Health card ${HCN10}`, true, ["clinical", "labelled_id", "on_hcn"]],
  ["phone numbers do not flag", "Call 416-555-0199 or 1-800-555-0100 today", false, []],
  ["ordinary Jira text does not flag", "SUBS-1218 bill soft delete; build 20261126 passed; 3 of 9 tests skipped", false, []],
];

for (const [name, text, flagged, reasons] of cases) {
  test(name, () => {
    const r = PII.detect(text, "https://example.test/page");
    assert.equal(r.flagged, flagged, JSON.stringify(r));
    if (flagged) assert.deepEqual(r.reasons, [...reasons].sort());
  });
}

test("URL parameters and path IDs", () => {
  assert.deepEqual(PII.detect("", "https://emr.test/view?patientId=7").reasons, ["url_param"]);
  assert.equal(PII.detect("", `https://emr.test/people/${SIN}`).flagged, false, "url_id alone is weak");
  const r = PII.detect("patient diagnosis medication allergy", `https://emr.test/people/${SIN}`);
  assert.deepEqual(r.reasons, ["clinical", "url_id"]);
});

test("reasons never contain matched values", () => {
  const r = PII.detect(`SIN ${fmt3(SIN)} DOB: 1970-01-01 MRN 12345678`, `https://x.test/?hcn=${HCN10}`);
  const s = JSON.stringify(r);
  for (const v of [SIN, "1970", "12345678", HCN10]) assert.ok(!s.includes(v), `leaked ${v}`);
});

test("stripUrl drops query and fragment and masks ID-like segments", () => {
  assert.equal(PII.stripUrl("https://emr.test/a/b?patient=1#x"), "https://emr.test/a/b");
  assert.equal(PII.stripUrl(`https://emr.test/people/${SIN}/chart`), "https://emr.test/people/_masked_/chart");
  assert.equal(PII.stripUrl("https://emr.test/orders/123456/view"), "https://emr.test/orders/123456/view");
});

test("detector is fast on 100 KB of text", () => {
  const big = "lorem ipsum 123456789 dolor sit amet 4165550199 ".repeat(2200).slice(0, 100 * 1024);
  const t = performance.now();
  PII.detect(big, "https://x.test/");
  assert.ok(performance.now() - t < 200, "too slow");
});

test("extract helpers", () => {
  assert.equal(X.collapse("  a \n\t b  "), "a b");
  assert.equal(X.cap("x".repeat(400), 300).length, 300);
  assert.equal(X.hash("abc"), X.hash("abc"));
  assert.notEqual(X.hash("abc"), X.hash("abd"));
});

test("visible: display:contents wrapper is walked, not rejected (Confluence)", () => {
  const el = (display, checkVis) => ({
    hidden: false,
    getAttribute: () => null,
    checkVisibility: () => checkVis,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ display }) } },
  });
  assert.equal(X.visible(el("contents", false)), true);
  assert.equal(X.visible(el("none", false)), false);
  assert.equal(X.visible(el("block", true)), true);
  assert.equal(X.visible({ hidden: true, getAttribute: () => null }), false);
});

test("URL params when searchParams isn't iterable (Firefox content-script Xray, E30)", () => {
  const Real = globalThis.URL;
  globalThis.URL = class extends Real {
    get searchParams() { const sp = super.searchParams; return { has: (k) => sp.has(k), get: (k) => sp.get(k), keys: () => ({}) }; }
  };
  try {
    assert.deepEqual(PII.detect("", "https://emr.test/view?patientId=7").reasons, ["url_param"]);
    assert.deepEqual(PII.detect("", "https://emr.test/view?a=1&health%5Fcard=2").reasons, ["url_param"]);
    assert.equal(PII.detect("", "https://en.wikipedia.org/wiki/Mollusca?x=1").flagged, false);
    assert.equal(PII.detect("", "https://example.test/").flagged, false);
  } finally { globalThis.URL = Real; }
});
