# 04 · PII/PHI filter

## Purpose

Vaneyen rarely opens PII/PHI in a browser, but when he does, it must not end up
in the database. Instead of maintaining a list of sensitive sites, a
lightweight detector runs on every capture. A page with *potential* PII/PHI is
recorded **by address only** in a separate review queue on the new-tab page.

## Where it runs

In `content.js`, inside the page, **before any text leaves the page**. If it
fires, the only thing sent anywhere is the stripped URL plus the names of the
categories that matched. The matched values are never sent, stored or logged.

## Detectors

Each detector returns `strong`, `weak` or nothing. A page is **flagged when it
has at least one strong hit or at least two weak hits from different
categories**.

| Category | Strong when | Weak when |
|---|---|---|
| `sin` (Canadian SIN) | `ddd-ddd-ddd` / `ddd ddd ddd`, Luhn-valid, first digit not 0 or 8 | 9 contiguous digits, Luhn-valid, within 40 characters of "SIN" / "social insurance" |
| `bc_phn` | `9ddd ddd ddd` with mod-11 check digit valid, or a valid 10 digits within 40 characters of "PHN"/"personal health" | — |
| `on_hcn` | 10 digits Luhn-valid + 2-letter version code (`1234-567-890-AB`) | Luhn-valid 10 digits within 40 characters of "health card"/"HCN"/"OHIP" |
| `ab_phn` | 9 digits within 40 characters of "PHN"/"ULI"/"Alberta health" | — |
| `labelled_id` | "MRN", "chart #", "patient id", "health card", "HCN", "PHN" followed within 20 characters by 5+ digits | — |
| `dob` | "DOB", "date of birth" or "birth date" followed within 25 characters by a date. "born" is left out on purpose, since every encyclopedia biography uses it | — |
| `clinical` | — | ≥ 4 distinct clinical terms (patient, diagnosis, prescription, medication, allergy, lab result, ICD, encounter, chart note, vitals, referral, dosage, symptom, treatment plan) |
| `url_param` | URL query has a param named `patient*`, `hcn`, `phn`, `sin`, `dob`, `mrn`, `healthcard` | — |
| `url_id` | — | URL path segment contains a checksum-valid SIN/PHN/HCN-shaped number |

Names are not detected. That would need an ML model, which is too heavy and
flags almost every page.

### Known false positives (accepted)

* Healthcare product docs and wiki specs use clinical words. On their own
  they're only one weak category, so they aren't flagged.
* Test data in specs (e.g. a sample PHN) **will** flag. Approve the page or the
  site once.
* Random 9- or 10-digit numbers pass a checksum about 10% of the time. That's
  why bare numbers count only when a label is nearby.

## What is stored for a flagged page

`url_stripped` = origin + path, without query or fragment. Path segments with
a checksum-valid ID-shaped number are masked as `_masked_`. Also stored:
domain, category names, first/last seen, seen count, browser. **No title.**

## Review flow (new-tab page, "Needs review")

| Action | Effect |
|---|---|
| **Allow page** | `rules(page, url_norm, allow_pii)`. The page is captured fully next time. The button also reopens it now so that capture happens right away |
| **Allow site** | `rules(site, domain, allow_pii)` |
| **Never capture site** | `rules(site, domain, ignore)`. The flagged row is kept as `ignored_site` |
| **Dismiss** | Removes it from the queue and records nothing more. The next flag re-queues it |

If a masked URL can't be reopened, the button opens the site's root instead.

## Pages that change

Every snapshot is re-scanned. If a page was clean earlier and later shows PHI
(a web app opening a record), only that snapshot is dropped and the page is
added to the queue. Earlier clean snapshots stay.

## Tests

`extension/test/pii.test.mjs` uses only **made-up** numbers built to pass the
checksums. The published sample SIN `046 454 286` is *not* detected on purpose:
real SINs never start with 0.
