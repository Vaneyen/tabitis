# 06 · Decision log

All decided by Vaneyen on 2026-11-26 unless noted.

| # | Decision |
|---|---|
| D01 | Design first: architecture, edge cases and framework documented before code |
| D02 | Name **Tabitis**. Home `claude-memory/tabitis/` |
| D03 | Native messaging to a local Go helper. No localhost server |
| D04 | SQLite + FTS5, storing readable text (not just keywords). Keywords derived for display |
| D05 | One database per machine, **permanently**. No sync, no cross-machine search |
| D06 | Must run on a work laptop that handles health data. Private windows are never recorded. Pause and per-site rules available |
| D07 | Instead of a sensitive-site list: an in-page PII/PHI detector → address-only review queue → allow page/site (04) |
| D08 | Visits counted at initial load. Snapshots also taken when the page loses focus or the tab closes (that state often holds the value) |
| D09 | Show both **last opened** and **last viewed** |
| D10 | Session-restore loads recorded as `restored`, not visits. Vaneyen's end goal is to close browsers fully or start with a new page |
| D11 | Normalise URLs (strip tracking params and anchors). Skip internal pages and login forms. Search pages flagged. PDFs and video transcripts are v2 |
| D12 | Import bookmarks, history and open tabs on install |
| D13 | Extractive summaries (no AI). An optional AI summary is a possible later add-on |
| D14 | Search on an extension page in every browser **and as the new-tab page** |
| D15 | Reopen in the browser you're searching from. Switch to an existing tab if it's open |
| D16 | Record bookmark add/remove/folder |
| D17 | Keep forever. Text capped at 100 KB per snapshot. Forget page/site available |
| D18 | No encryption at rest in v1 |
| D19 | Windows first, Go helper builds for macOS and Linux too. MIT licence, GitHub. Stores eventually, sideload while developing |
| D20 | Up to 5 distinct text versions per URL are searchable |
| D21 | Re-capture on every blur, stored only if changed. Refocus updates last viewed, not visits |
| D22 | Safety-net capture at 30 s, then every 5 min while visible. Record dwell time |
| D23 | Claude never reads the real database. Tests use synthetic pages only |
| D24 | Toolbar popup: pause 1 h, never record this site, forget this page, Close & keep (tab or window) with an optional searchable note |
| D25 | Self-built unsigned helper on the work laptop is OK for now. Raise with Drew (task #53) |
| D26 | Install labels per browser profile, e.g. `Edge-Work` |
| D27 | Plain keywords + filter chips + `site:` `browser:` `before:` `after:` `is:bookmarked` `has:note` |
| D28 | Ranking: text match, boosted by recency, visit count and dwell |
| D29 | Settings and rules exportable/importable as JSON. **No telemetry, ever** |
| D30 | PII detector: strong-or-2-weak rule, address-only storage (no title), approval captures on next open, re-scan every snapshot, runs everywhere |
| D31 | Per-user installer, no admin. Firefox signed as unlisted |
| D32 | Offline queue in the extension. Automatic backups before migrations |
| D33 | Daily local backups (7 daily + 4 weekly). Never OneDrive |
| D34 | Integrity check on start, auto-restore |
| D35 | Daily reconcile against browser history = missed-capture count |
| D36 | **Status data shown directly on the new-tab page**, not behind a link |
| D37 | Go/no-go: 2 weeks of shadow running, then the 20-tab retrieval test (07) |
| D38 | **Documentation Guides** (10): import a guide and capture every link, tag pages with the topic, keep each link's note, export, and edit guides locally. Confluence only when Vaneyen chooses to share |
| D39 | Pages loaded by a guide import are `guide-import` visits, not opens. `open_count` and last opened stay honest |
| D40 | Tabitis is the master copy once a guide is imported. Re-import shows a diff, and Vaneyen picks what to take |
| D41 | Guide export is a Markdown file (no Confluence clipboard copy or HTML file for now) |
| D42 | ~~Guides built after the v0.1 smoke test~~ Superseded 2026-11-26: Guides and Bookmark Import built now |
| D43 | Dead links are flagged with a reason that says whether they're probably dead for Vaneyen only (`no-access`, `network`) or for everyone (`not-found`, `host-gone`, `moved`). Shown in a Dead links panel and in exports |
| D44 | The importer also works on non-guide pages full of links (e.g. an onboarding guide), as a `kind = page` guide |
| D45 | **Bookmark Import** (11): folders become `kind = bookmarks` guides, every bookmark is checked and captured (recently visited first), and a cleanup view groups Alive / Dead for me / Dead for everyone / Moved. Nothing is removed automatically, and bookmarks are backed up before any change |
| D46 | Wayback Machine lookups are opt-in per item, never automatic |
| D47 | Bookmarks are imported per browser. The same URL in two browsers is one page in both browsers' folder guides |
| D48 | The browser's own visit count, copied in by the history import, stays in Opens (no separate field). Accepted: heavily used single-page-app sites start inflated |
| D49 | Confluence pages are one page per page ID: the title slug and Atlassian tracking params (`xpis`, `atlOrigin`, and since v5 `additional_analytics`, `search_id`, `atl_f`, `rovoJourneyId`) are dropped from identity, and existing duplicates are merged (schema v3) |
| D50 | Helper and extension version independently. The helper is bumped (and needs reinstalling) only when it changes. The extension declares the oldest helper it works with (`MIN_HELPER_VERSION` in `extension/src/desktop/lib/native.js`); with an older helper it stops using it, queues captures, and the Status panel says which helper version is needed and to run Install.cmd. `package.ps1` checks the bundled helper meets that minimum |
| D51 | (2026-11-28) Firefox for Android gets its **own add-on** (own ID, own AMO entry, own version), built from the same codebase; it's the next project after desktop. The desktop add-on lists Firefox desktop only. Source is split into `extension/src/shared/` (content script, PII, extraction, visit rules, page pipeline behind a store interface, search page) and one folder per add-on (`desktop/` now, `android/` later); the version lives in the platform manifest. Details and the Android gap list: 12 |
| D52 | (2026-11-28) Downloads live on GitHub (Vaneyen/tabitis): the release zip, its .sha256 and the signed xpi are Release assets; GitHub Pages (`gh-pages` branch) has the downloads page, `firefox/updates.json` and its own copy of each xpi. The add-on stays unlisted on AMO and updates itself through `gecko.update_url` (since 0.2.5). The public repo is a separate single-history copy of this one |
| D53 | (2026-12-01) Confluence pages and Jira tickets show who created them and when on the New Tab page. The content script asks the same Atlassian site (read only, the page's login, no token; the helper stays offline). This is the one exception to 08 rule 3. Jira shows the **creator**, not the reporter. Guides keep parsing the rendered page (C07) |
| D54 | (2026-12-01) Tabitis for Android (`tabitis-android@tabitis`, Firefox for Android only) keeps its database **inside the add-on**: SQLite compiled to WebAssembly (`@sqlite.org/sqlite-wasm`, vendored unmodified in `extension/vendor/`), in a Worker owned by the background, with the helper's schema, search and handlers ported to JavaScript. This is the Android exception to C04; desktop is unchanged. Nothing leaves the phone and there is no sync (D05). Details: 12 |

## Calls Claude made while writing (for Vaneyen to review)

| # | Call | Why |
|---|---|---|
| C01 | The helper connects on demand and disconnects after 60 s idle, rather than one spawn per message | Spawning a process per tab switch is wasteful. A permanent connection keeps a process alive all day |
| C02 | The helper owns URL normalisation and rule matching. The extension asks it for the policy | One implementation, so Chromium and Firefox can never disagree |
| C03 | A flagged page records **no visit row** | A visit would store the title, and titles can contain PHI |
| C04 | The extension stores nothing searchable. `storage.local` holds only the label, pause and queue | The database is the single source of truth |
| C05 | Native host name `tabitis.helper`, Firefox ID `tabitis@tabitis` | Generic, nothing personal, easy to share |
| C06 | Plain JavaScript, no framework or bundler. The Node build script only copies files and writes manifests | Lightweight, auditable, easy for friends to read |
| C07–C13 | Guides calls: see the table at the end of 10 | |
