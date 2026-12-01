# 05 · Edge-case catalogue

Status: **v1** = handled in v0.1 code · **v2** = planned · **limit** = known
limitation, documented and accepted.

## Capture and visits

| # | Case | Handling | Status |
|---|---|---|---|
| E01 | Reload of the same page in the same tab | Not a visit if less than 30 min since the last counted open in that tab. Snapshot still taken if the text changed | v1 |
| E02 | Back/forward, including bfcache restore (`pageshow.persisted`) | Counted as `open`. bfcache doesn't re-run content scripts, so `pageshow` re-triggers the pipeline | v1 |
| E03 | Browser restart restores 40 tabs | On the first event of a browser session (detected with `storage.session`), every existing web tab is marked, and its first load is `restored`. A link opened from another app that starts the browser is also marked restored | v1 / limit |
| E04 | Firefox lazily restores tabs (loads only when clicked) | Same mechanism: the tab existed at startup, so its first load is `restored` | v1 |
| E05 | SPA route change (Jira, Gmail, Teams) | `onHistoryStateUpdated` → background tells the tab to re-run as a new `load` for the new URL | v1 |
| E05a | SPA tidies its own address right after loading (Confluence swaps the slug, adds or strips query params) | An SPA change is not an open if it's the same page (normalised URL) as the tab's last counted load, or comes within 5 s of it (`lib/visits.js`). Limit: a real click to another page within 5 s of a load isn't counted as an open, though the page is still captured | v1 / limit |
| E05b | Confluence page renamed, or reached by an old-title link or a tracked link from Slack/Teams | Identity is `/wiki/spaces/<space>/pages/<id>`. The slug and Atlassian tracking params (`xpis`, `atlOrigin`, `additional_analytics`, `search_id`, `atl_f`, `rovoJourneyId`) are dropped; migration v5 re-merges. Migration v3 re-normalises every page and merges rows that now match (counts add up, the newest address and title win), D49 | v1 |
| E06 | Hash-only change on a non-SPA page (`#section`) | Ignored, since the fragment is stripped from identity | v1 |
| E07 | Same URL open in 2 tabs | Each tab's load counts once. Snapshots dedupe by hash | v1 |
| E08 | Tab closed before any blur fires | `visibilitychange→hidden` fires on close in all 4 browsers. `pagehide` is a backup, and the periodic capture is the safety net | v1 |
| E09 | Chrome Efficiency Mode / Edge sleeping tabs unload a tab | Its last periodic or blur snapshot stands. A discarded tab can't be scripted | v1 / limit |
| E10 | Browser crash or killed | Same as E09. Anything still in the offline queue survives in `storage.local` | v1 |
| E11 | Prerendered page (speculation rules) | Wait for `prerenderingchange`. Pages prerendered but never shown are never captured | v1 |
| E11a | A `display: contents` wrapper (Confluence's `layout-main-wrapper`) has no box, so `checkVisibility()` says false even though its children show | `visible()` treats a `display: contents` element as visible and checks its children one by one. Found in the v0.2 smoke test: before the fix, every Confluence page saved only its "Skip to" links | v1 |
| E12 | Redirect chains (`t.co` → article) | Only the final document runs the content script, so only the destination is recorded | v1 |
| E13 | Page still loading or infinite scroll | `load` captures what's there. `blur`/`periodic` pick up later content (the reason for the blur trigger) | v1 |
| E14 | Very large pages | Text capped at 100 KB per snapshot and the FTS body at 200 KB | v1 |
| E15 | iframes (embedded docs, players) | Top frame only (`all_frames: false`) | limit |
| E16 | PDFs opened in the browser viewer | Not scriptable. The visit is recorded from `tabs`/history but has no text. The daily check doesn't count it as missed if it has any record | v2 (text) |
| E17 | Video pages (YouTube) | Title, description and summary only. No transcript | v2 |
| E18 | Canvas-rendered apps (Google Docs editor, Figma) | Little or no `innerText`. Title and summary only | limit |
| E19 | Pages behind login | Captured like any page (it's your rendered view). The PII detector applies | v1 |
| E20 | Login page itself (password field visible) | Title only, category `login` | v1 |
| E21 | Search engine results pages | Stored with category `search`. Left out of "frequent" | v1 |
| E22 | Internal pages (`edge://`, `about:`, store pages, `file://`) | Not recorded. Browsers block scripts on extension stores anyway | v1 / limit |
| E23 | Private / InPrivate / incognito windows | Never recorded, even if the user allows the extension in private mode | v1 |
| E24 | Extension updated or reloaded while pages are open | Old content scripts lose their connection. Each catches the error and stops. New loads work. Background re-injects into open tabs on update | v1 |
| E25 | Multiple browser profiles | Each profile is its own install with its own label. One database | v1 |
| E26 | Time spent on page | Visible time per page, from content-script visibility. Sent with blur/close | v1 |
| E27 | Tracking params make the "same" page look new | Normalisation removes them (03) | v1 |
| E28 | `http` vs `https` versions of the same page | Treated as different pages | limit |
| E29 | Clock changes / DST | Times are UTC ms. The display uses local time | v1 |
| E30 | Firefox content scripts see page objects such as `URL` through Xray wrappers, where `searchParams.keys()` isn't iterable (threw on every page, so nothing was captured in Firefox) | The PII detector parses `url.search` itself instead of iterating `searchParams` | v1 |
| E31 | Firefox content scripts get page objects through Xray wrappers; a parsed `res.json()` object from `content.fetch` may not read cleanly | `lib/atlassian.js` reads the answer with `res.text()` and parses it in the content script | v1 |

## Bookmarks

| # | Case | Handling | Status |
|---|---|---|---|
| B01 | Bookmark added, removed or moved | `bookmarked_at`, `bookmark_removed_at`, folder | v1 |
| B02 | Bookmarks arriving via the browser's own sync | Indistinguishable from local adds in the API, so recorded as `event` | limit |
| B03 | Bookmark for a page never visited | A page row is created with no visits (`open_count` 0) | v1 |
| B04 | Folder deleted with 500 bookmarks | `onRemoved` gives the node tree. Each URL is marked removed | v1 |
| B05 | Bulk import into the browser (HTML file) | Chromium fires `onImportBegan`/`Ended`. Events in between are tagged `import` | v1 |

## Privacy

| # | Case | Handling | Status |
|---|---|---|---|
| P01 | Page with PHI | Detector in the page. Address only goes to the review queue | v1 |
| P02 | PHI in the URL query | The query is never stored for flagged pages. `url_param` detector | v1 |
| P03 | PHI in the URL path | Checksum-valid ID-shaped segments are masked | v1 |
| P04 | PHI in the title of a flagged page | The title is not stored for flagged pages | v1 |
| P05 | PHI in the title of an *unflagged* page (e.g. an Outlook subject) | Not caught unless the text also triggers. Add a `title`/`ignore` rule for that site | limit |
| P06 | Clean page later shows PHI (web app) | That snapshot is dropped and the page is queued. Earlier snapshots stay | v1 |
| P07 | Typed form data (incl. rich-text editors such as an email being written) | Form fields and `contenteditable` regions are skipped by the text walker | v1 |
| P08 | Helper log leaking content | The log holds error codes only, never URLs or text | v1 |
| P09 | Someone else on the PC | The database inherits Windows account protection. No encryption in v1 | limit |
| P11 | Source details request (D53) | Only to the site the page is on, only for Confluence/Jira pages whose text is kept, read only, with the page's login. Stores the creator's display name and the created date, nothing else from the answer | v1 |
| P10 | AI tools reading the database | Claude never reads the real database (08). Any future AI search over it stays off for work data | v1 (rule) |

## Helper, database and install

| # | Case | Handling | Status |
|---|---|---|---|
| H01 | Helper not installed or crashes | Captures queue in `storage.local` (≤ 50 MB / 7 days, oldest dropped first). Warning badge `!`. Flushed every minute and on reconnect | v1 |
| H02 | Two or more browsers write at once | WAL + `busy_timeout 5000` + short transactions | v1 |
| H03 | Database corrupt | `quick_check` on open. If it fails, the file is renamed `*.corrupt-<ts>` and the latest backup restored. The status panel says so | v1 |
| H04 | Disk full | The write fails and the item stays queued. The status panel shows the error | v1 |
| H05 | Schema upgrade | Backup first, then migrate inside a transaction | v1 |
| H06 | Extension newer than helper (or older) | Protocol version in `hello`. The helper accepts N and N-1. Otherwise the status panel says "update helper" | v1 |
| H07 | Native-messaging host blocked by IT policy later | Status panel: "helper unreachable". Queue protects data for 7 days | limit |
| H08 | Antivirus quarantines the unsigned helper | Same as H07. Discuss signing (task #53 with Drew) | limit |
| H09 | Host → browser message over 1 MB (Chromium limit) | Search results are capped at 50 rows with snippets, never full text | v1 |
| H10 | Backups competing between two helpers | `last_backup_at` is claimed in a transaction before `VACUUM INTO` | v1 |

## Search and UI

| # | Case | Handling | Status |
|---|---|---|---|
| S01 | FTS syntax characters typed by the user | Each token is quoted. The last token gets a prefix `*` | v1 |
| S02 | Empty query | Recent pages (by last viewed) | v1 |
| S03 | Reopen when already open | Switches to that tab and window in this browser | v1 |
| S04 | Reopen a page last seen in another browser | Opens in the current browser. "Last opened from" is just a label | v1 |
| S05 | New tab must feel instant | Status and recent pages load in parallel. The search box gets focus immediately. Results debounced 150 ms | v1 |
| S06 | Another extension also overrides the new tab | The browser decides (the last-installed one wins). Documented | limit |
| S07 | Chrome's "Change back to Google?" prompt | One-time. Documented in the install guide | limit |

## Import and reconcile

| # | Case | Handling | Status |
|---|---|---|---|
| R01 | First install | Imports bookmarks, then history (all, chunked by 500), then captures every open tab (scripted). Discarded tabs record title and URL only | v1 |
| R02 | History import has no text | `imported = 1`. Text arrives on the next visit | v1 |
| R03 | Daily missed-capture check | Browser history for the last 24 h vs Tabitis. Missed = no page, flag or ignore rule, **or** no Tabitis activity within 5 min of the browser's last visit time | v1 |
| R04 | History disabled or cleared by the user | The check reports 0 checked and the panel shows it | v1 |
| R05 | Redirect and sign-in hops in history (Outlook/Teams Safe Links, `atp-safelinks` on teams.public.onecdn.static.microsoft, SSO pages like `/users/login?returnUrlOverride=`) | Gone before a content script runs, so not counted by the daily check (neither checked nor missed). Rules in `helper/hops.go`: Safe Links hosts, plus a sign-in path word (login, signin, sso, oauth, authorize, saml…) **and** a return parameter (returnUrl, redirect_uri, RelayState, continue, next…) | v1 |

## Documentation Guides (planned)

Guide edge cases G01–G18 are listed in 10 · Documentation Guides.
