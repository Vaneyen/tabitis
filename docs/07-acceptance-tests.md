# 07 · Acceptance tests

## Automated (run on every change)

* `helper`: `go test ./...` covers normalisation, rules, capture/visit
  accounting, snapshot dedupe and 5-version cap, FTS search and operators,
  ranking, flagged queue, reconcile, backup/prune, corrupt-DB restore, and
  the native-messaging framing round trip.
* `extension`: `node --test test/` covers the PII detector (strong/weak/URL,
  no leaks of matched values), summary/extraction helpers, and hashing.

## Manual smoke test (each browser, after install)

1. Open a new tab: the Tabitis page shows, the status panel says **helper
   connected** with the label and version.
2. Visit three pages. Within a few seconds they appear under Recent, with
   opens = 1.
3. Reload one: opens stays at 1. Switch away and back: last viewed changes.
4. Search for a word that's only visible after scrolling or clicking on a
   page: it's found after a tab switch (blur capture).
5. Bookmark a page: the result shows a ★ and the bookmark date.
6. Open a synthetic PHI test page (`extension/test/fixtures/phi-sample.html`
   served locally, or any page containing `DOB: 1970-01-01` and
   the synthetic SIN `130 456 288`): it appears in **Needs review** with no title. Search for
   its words finds nothing.
7. Popup → Close & keep with a note. The tab closes, and searching the note
   finds the page.
8. Quit and restart the browser with session restore on. Restored tabs show
   `restored`, not extra opens.
9. Rename the helper exe, wait a minute without browsing (the open helper
   connection only closes after 60 s idle, and Windows lets a running exe be
   renamed), then browse 3 pages. The badge shows `!` and the queue count
   rises. Restore the exe, and within a minute the queue drains and the
   pages appear.

## Go/no-go (D37)

1. **Shadow run, 2 weeks**: use the browsers normally with Tabitis running.
   Each day the status panel should show **missed captures = 0** (or every
   miss explained by a known limitation in 05).
2. **Retrieval test**: pick 20 real "I'll need this someday" tabs, note one
   phrase you'd remember about each, and close them. A week later, find each
   one from a new tab.
   **Pass** = 20/20 found, each in under 10 seconds.
3. Pass → switch every browser's startup to "Open the new tab page" and close
   browsers at the end of the day.

## Documentation Guides (planned)

Tests 1–9 are listed in 10 · Documentation Guides. Automated now: Go
`guides_test.go` (topic search, ★ ranking, guide-import visits, fresh skip,
dead-link reasons and confirmation, revisions and stale refusal, add item,
diff/merge, Markdown export byte for byte, bookmark cleanup and tombstones,
v1→v2 migration) and JS `test/guides.test.mjs` (parser on a synthetic guide,
topic and aliases, dead-link classification, bookmark folders, capture order,
backup file).

### Manual (browser) checks for Guides and bookmarks

1. Popup → **Import as guide** on a guide page: preview shows the right topic,
   counts and sections. Import → a minimised window opens links 3 at a time
   and closes them. Opens count stays 0 for those pages.
2. Search the topic and an alias from a new tab: every page shows, with the
   📘 guide line. ★ pages come first.
3. Edit: star, note, reorder, indent, delete, add a section. Undo from History.
4. **Export Markdown** downloads a file matching the guide.
5. **Re-import from source** after changing the source page: the diff lists
   the change.
6. **Import bookmarks**: folders appear as guides, the capture run starts with
   recently visited bookmarks, and **Bookmark cleanup** groups the results.
   Removing a bookmark downloads a backup first.
