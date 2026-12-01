# 03 · Capture rules

## Pipeline for each page

1. `content.js` runs at `document_idle` on http/https pages. If the page is
   being prerendered, it waits for activation first.
2. It sends `page_loaded {url, navType}` to background.
3. Background answers with a **policy**. Background checks these in order:
   private window → `skip`; paused → `skip`; then the helper's rule lookup
   (`ignore` / `title` / `full` / `allow_pii`). If the helper is unreachable,
   the policy defaults to `full` with the detector on.
4. Content script:
   * `skip`/`ignore`: does nothing more.
   * `title`: sends capture without text.
   * A visible password field means a login page: sends capture without text, category `login`.
   * `full`: extracts text and summary, runs the PII/PHI detector on the URL and text.
     * Hit: sends **`flag {urlStripped, reasons}` only**. The text never leaves the page.
     * Clean: sends `capture {text, summary, title, trigger}`.
   * `allow_pii`: like `full` but without the detector.
5. Background adds the visit kind and browser label and forwards to the
   helper, or queues it if the helper is offline.

## Triggers (when a snapshot is taken)

| Trigger | When | Counts as a visit? |
|---|---|---|
| `load` | First idle after navigation (incl. back/forward & bfcache `pageshow persisted`) | yes: `open`, or `restored` (see below), or none for a quick reload |
| `blur` | `visibilitychange → hidden` (tab switch, minimise, **tab close**) | no. Also reports dwell time |
| `close` | `pagehide` (best effort, the browser may not deliver it) | no |
| `periodic` | 30 s after becoming visible, then every 5 min while visible | no |
| `manual` | Close & keep, or popup "capture now" | no |
| `import` | Tabs open at install time | yes, `open` |

Every snapshot is hashed in the page (FNV-1a over the text), and repeats are
not sent. The helper also dedupes by hash.

## Visits

* **open**: a new navigation, or back/forward to the page.
* **reload**: not counted if the same tab loaded the same URL less than 30 min ago.
* **restored**: the first load of a tab that already existed when the browser
  started (`runtime.onStartup` snapshot of tab IDs, kept in `storage.session`).
  This also covers Firefox's lazy-restored tabs. Restored loads increment
  `restored_count`, not `open_count`, and still capture text.
* **SPA navigation**: `webNavigation.onHistoryStateUpdated` and
  `onReferenceFragmentUpdated`, but only for hash-routes. Background tells the
  tab to re-run the pipeline as a new `load` of the new URL.
* **last viewed**: `tabs.onActivated`, `windows.onFocusChanged`, and `load`.
  Throttled to once a minute per URL.

## URL normalisation (helper only, single implementation)

1. Only `http`/`https`. Everything else is rejected (`chrome://`, `edge://`,
   `about:`, `file:`, `moz-extension:`, `data:`, `blob:`, `view-source:` …).
2. Lowercase the scheme and host, drop default ports, drop a leading `www.`
   for identity only.
3. Drop the fragment **unless** it is a hash-route (`#/…` or `#!…`).
4. Remove tracking params: `utm_*`, `fbclid`, `gclid`, `dclid`, `gbraid`,
   `wbraid`, `msclkid`, `mc_cid`, `mc_eid`, `_ga`, `_gl`, `igshid`, `yclid`,
   `ref_src`, `spm`, `_hsenc`, `_hsmi`, `mkt_tok`, `oly_enc_id`, `oly_anon_id`,
   `vero_id`, `rb_clickid`, `s_cid`.
5. Sort the remaining query params for identity. The reopen URL keeps the
   original order.
6. Strip a trailing `/` from paths other than `/`.

## Text extraction

* Prefer `<main>`, `[role=main]`, or the single largest `<article>`. Otherwise
  use `<body>` minus `nav, header, footer, aside, script, style, noscript,
  svg, [aria-hidden=true], [hidden]`.
* Visible text nodes only (`checkVisibility()`), collapsed whitespace, capped at 100 KB.
* Form fields and `contenteditable` regions are skipped, so typed text (an email being written) is never captured.
* Favicons on the new-tab page come from the browser's own cache (Chromium `_favicon`). Nothing is fetched from the network. Firefox shows no favicon.

## Summary (extractive, no AI)

The first that exists: `meta[name=description]` → `og:description` → the
first `<p>` in the content root with ≥ 80 characters → the first 300
characters of text. Capped at 300 characters.

## Keywords

Computed by the helper: tokens of ≥ 3 letters, English stopwords removed,
title tokens weighted ×3, top 8.

## Source details (Confluence, Jira) · D53

On a Confluence page or Jira ticket the New Tab result also says who created it
and when ("Jira ticket created by Ana Example on Mar 5, 2024"). The content
script (`lib/atlassian.js`) gets this from the site itself:

* **Which pages.** Jira `…/browse/KEY-123`; Confluence `…/spaces/KEY/pages/<id>/…`,
  blog posts, `…/pages/viewpage.action?pageId=<id>`, and Data Center
  `…/display/…` pages (page ID from the `ajs-page-id` meta tag). The host must
  be Atlassian Cloud (`*.atlassian.net`, `*.jira.com`) or the page must carry
  Atlassian's own markers (`ajs-` meta tags, `application-name` JIRA or
  Confluence). Boards, lists and other sites with `/browse/` addresses are left
  alone.
* **The request.** One read-only GET to the same site, with the page's login
  (Firefox: `content.fetch`, so it runs as the page): Jira
  `<base>/rest/api/2/issue/<key>?fields=creator,created`, Confluence
  `<base>/rest/api/content/<id>?expand=history`. `<base>` is `/wiki` on
  Cloud or the Data Center context path. 5 s timeout. Any failure (no access,
  not JSON, offline) just means no source details.
* **Jira shows the creator**, not the reporter (they differ when a ticket is
  logged on someone's behalf).
* **Only pages whose text is kept** (`full` or `allow_pii`). Title-only and
  ignored sites, login pages and pages sent to Needs review never trigger it.
* **Delivery.** The load capture waits up to 2 s for the answer. If it comes
  later, the next capture (blur, periodic, close) carries it. Sent once per
  page load. Stored as `source_kind`, `source_author`, `source_created`
  (02). A later capture without them keeps what's stored.
* Needs helper 0.2.3 or newer. An older helper ignores the fields, so nothing
  breaks; the line just doesn't appear.

## Categories

* `search`: the URL is a known search engine results page (Google, Bing,
  DuckDuckGo, Brave Search, Ecosia, Yahoo, Startpage, Kagi with a `q`/`p`
  param). Stored, but left out of "frequent".
* `login`: a password field was visible. Title only.
