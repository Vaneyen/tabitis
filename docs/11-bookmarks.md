# 11 · Bookmark Import

Status: **built in v0.2** (2026-11-26), not yet tried in a real browser. Uses the Guides importer (10).

## Why

Years of bookmarks: many are link-rotted, some still matter, and none are
searchable by what's on the page. D12 already imports bookmark titles and
addresses at install. This feature checks every bookmark, captures the live
ones, and gives a cleanup view for the rest.

## How it works

1. **Folders become guides.** Each top-level bookmark folder becomes a guide
   with `kind = bookmarks`. Subfolders become sections (nested folders are
   flattened into `Parent › Child` section headings). Bookmark titles become
   link text. Loose bookmarks on the bar or in "Other bookmarks" go in a guide
   named after that root. Searching a folder name finds its pages, and
   `guide:<folder>` filters to them.
2. **Check and capture.** Every bookmark goes through the Guides capture run
   (10): minimised background window, 3 tabs at a time, at most 1 tab per
   host at a time, pause/resume, `guide-import` visits (D39), dead-link
   reasons (D43).
3. **Live ones first.** Bookmarks visited in the last 90 days (browser
   history) are queued first, then the rest, newest bookmark first.
4. **Cleanup view** (on the Guides page, **Bookmark cleanup**):

| Group | Meaning | Actions |
|---|---|---|
| **Alive** | Captured and searchable | none needed |
| **Dead for me** | `no-access` or `network` | Recheck (e.g. on VPN). Never removed in bulk |
| **Dead for everyone** | `not-found`, `host-gone` | Kept in Tabitis as a tombstone, so searching its title still answers "I had this once, and it's gone". **Remove bookmark** from the browser (per item or all in the group, after a confirm) |
| **Moved** | Redirected somewhere else | Shows the new address. **Update bookmark** points it there |
| **Unreadable** | `link-only` | Kept, title only |

5. **Nothing is removed automatically.** Before the first removal or update in
   a session, Tabitis downloads a backup of the browser's bookmarks
   (`bookmarks-backup-<browser>-<date>.html`, the standard Netscape bookmark
   format every browser can import). Every change is a button press.
6. **Wayback Machine (D46).** A dead item has an **Archived copy?** link that
   opens `https://web.archive.org/web/*/<url>` in a new tab. Only when Vaneyen
   clicks it, since it sends the address to archive.org.
7. **Per browser (D47).** Each browser imports its own bookmarks into its own
   machine's database (D05). The same URL bookmarked in two browsers is one
   page, in both browsers' folder guides.

## Re-running

**Import bookmarks** can be run again. Folder guides are matched by browser +
folder path and re-imported with the diff (D40). New bookmarks are added, and
removed ones are left in the guide (marked removed) until Vaneyen deletes them.

## Data

No new tables. Guides get `kind = bookmarks` and `source_url =
bookmarks://<browser label>/<root>/<folder>`. Items keep the browser bookmark
id in `ext_ref` so Remove/Update can find the bookmark. Removing a bookmark
clears `ext_ref` and keeps the item as a tombstone. Status and dead reasons are
the guide item's.

## Edge cases

| # | Case | Handling |
|---|---|---|
| B01 | Thousands of bookmarks | Background, throttled, resumable. Dead hosts fail in a second or two |
| B02 | `javascript:` bookmarklets, `file:`, `chrome://`, `edge://`, `about:` | Not opened. Kept as items with status `skipped` |
| B03 | Same URL bookmarked in several folders | One page, an item in each folder guide |
| B04 | Bookmark removed in the browser after import | Item marked removed on the next re-import |
| B05 | Remove clicked but the bookmark was already moved or deleted | Reported as "already gone", no error |
| B06 | Firefox's Mobile bookmarks root | Imported like any root folder |
| B07 | Empty folders | No guide created |
| B08 | Bookmarks of pages the PII detector flags | `flagged` as usual. Address only |

## Decisions

D45–D47 in 06.
