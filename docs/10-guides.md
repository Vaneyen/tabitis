# 10 · Documentation Guides

Status: **built in v0.2** (2026-11-26), not yet tried in a real browser. D42's "after the smoke test" was superseded the same day.

## Why

Before Tabitis, Vaneyen's cure for tabitis was a hand-written **Documentation
Guide** per topic: a Confluence page of links grouped under headings, each with
a short note, starting with:

> This is my personal guide to all things <topic> related, and where to find
> them, so I don't keep getting lost.
> Bolded links are where I spend most of my time.

A guide records two things tabs and tab groups can't:
**relevance** ("all things <topic>") and **intent** (bold = where I spend my time).

Tabitis Guides make those guides a first-class part of the database:

1. **Import** a guide: open and capture every linked page, as if Vaneyen had opened them.
2. **Topic**: every page in the guide is tagged with its topic, so searching the topic returns them all.
3. **Notes**: each page carries the note text written next to it in the guide.
4. **Export** a guide back out, notes included, as Markdown for sharing.
5. **Edit locally**: add to an existing guide or start a blank one, with no
   Confluence page unless he chooses to share.

## Concepts

| Term | Meaning |
|---|---|
| **Guide** | A topic, title, intro, an ordered list of sections, and its source URL if it was imported |
| **Topic** | The searchable name ("Widgets"), plus **aliases** ("Widget Platform", "Gadgets") |
| **Section** | A heading (any level) with optional note text, e.g. "Historical documents (newest first)" |
| **Item** | One entry in a section: `link` (points at a page), `note` (text with no link: glossary entries, explanations), or `embed` (image, diagram, file, shown as a placeholder) |
| **Starred** | A bolded link: "where I spend most of my time". Shown as ★ |
| **Child item** | An indented item (nested list or indented paragraph) under the item above it |

A page can be in any number of guides. Removing an item never deletes the page.

## 1 · Import

### Trigger
Open the guide in any browser and choose **Import as guide** in the popup.
The extension reads the **rendered page** (DOM), not the Confluence API:

* It works for anything readable in the browser: Confluence (cloud or self-hosted),
  SharePoint pages, wikis, a local HTML file.
* Confluence title-based links (`ri:page`), smart links and Jira macros are
  already real `<a href>`s in the rendered page.
* No token is needed, and nothing in Tabitis goes near the Atlassian API. That
  matches the read-only rule and D03 (no network calls from the helper).

### Parsing rules
A per-site adapter picks the content root (Confluence: the page body renderer;
default: `<main>`, then `<article>`, then `<body>`). Then the extension walks
the blocks in order:

| Block | Becomes |
|---|---|
| `h1`–`h6` | Section (level kept) |
| A paragraph whose whole text is bold and has no link (`**Progress**`) | Section. Text after the bold part is the section note ("(newest first)") |
| A block with one or more links | One `link` item per link. Text before the first link is its **prefix** ("Project:"). Text after link *n*, up to link *n+1*, is link *n*'s **note**, with leading `-`, `–`, `:` removed |
| A link that is bold, or whose text is all inside `<strong>`/`<b>`/weight ≥ 600 | `starred = 1` |
| Nested list item, or an indented paragraph (margin/padding-left) | Child of the nearest previous item with less indent |
| A block with no links (definition, explanation, bracketed aside) | `note` item, kept in order |
| Table | One `note` item per row, cells joined with ` · `. Links in a cell become link items in that row's position |
| Code block or inline code | Kept in the note with code formatting |
| Image, diagram (draw.io), attached-file viewer | `embed` item: caption or file name, linking back to the guide's source page |

**Intro and topic**: if a paragraph near the top matches
`personal guide to all things (.+?) related`, it is stored as the intro and the
match becomes the suggested topic. Otherwise the topic comes from the title,
with `My `, `The ` and `Documentation Guide` removed. A parenthetical
`(was X)` becomes an alias, so "The Widget Platform (was Gadgets)
Documentation Guide" gives the topic *Widget Platform* and alias *Gadgets*.

### Preview
Before anything opens, a preview shows: topic and aliases (editable), section
count, links (★ count), notes, embeds, duplicate links, and links that look
dead or link-only (below). Vaneyen confirms, or cancels.

### Opening and capturing
* Links open in **one minimised background window**, 3 at a time (`focused: false`).
* Each tab: wait for load, settle 5 s, capture, close. Timeout 30 s.
* The load is recorded as a **guide import**: a `visits` row with `kind =
  guide-import`, snapshot trigger `guide`. `open_count` and `last_opened` don't
  change (D39). A page never opened by hand shows "from guide Widgets, never opened".
* Pages with a snapshot newer than 7 days aren't reopened. **Refresh all** overrides this.
* The PII/PHI detector runs as normal. A flagged page stays address-only
  (04), but its guide item keeps the link text and note Vaneyen wrote.
* Progress shows on the guide view. **Pause**, **Cancel**, and **Resume**
  (items still `pending` carry on, including after a browser restart).
* Over 100 links in one run: asks before continuing.

Each link item ends with a status:

| Status | When |
|---|---|
| `ok` | Captured |
| `needs-login` | Final URL landed on a sign-in page. **Retry** after signing in |
| `dead` | The link didn't load. A **reason** says whether it's likely dead for Vaneyen only or for everyone (see *Dead links*) |
| `link-only` | Content Tabitis can't read: Office web viewers, Miro/Lucid canvases, PDFs and video (v2, D11). Title only |
| `flagged` | PII/PHI detector fired. In the review queue |
| `pending` | Not opened yet |

Dead and link-only items stay in the guide and stay searchable through
their link text and note.

### Dead links: dead for me, or dead for everyone?
A link that fails for Vaneyen may work for a reader he shares the guide with,
and the other way round. So a dead link is never just "dead". It carries a reason:

| Reason | Signal | Likely dead for |
|---|---|---|
| `no-access` | 401/403, or the site's "you don't have permission" page | **Me only**: others may have access |
| `network` | DNS or connection failure on a private-looking host (no public DNS suffix, `*.private.*`, VPN-only), or a timeout | **Me only, right now**: retry on VPN or the office network |
| `not-found` | 404/410, or the site's "page not found" / "page deleted" page | **Everyone** |
| `host-gone` | DNS failure on a public host (the domain no longer exists) | **Everyone** |
| `moved` | Redirected to a different page that looks like a landing or search page | **Everyone, probably**: check where it went |

* Status codes come from `webRequest.onCompleted` / `onErrorOccurred` for the
  tab's main frame. Sites that show errors with a 200 status (Confluence Cloud,
  SharePoint) are recognised by per-site adapters that match their error-page
  text, the same way the importer picks a site's content root.
* Each group in the panel has its own **Recheck these N** button (e.g. just the
  sign-in links after signing in).
* "Me only" reasons are re-checked on the next import or with **Recheck dead
  links**. Two `not-found`/`host-gone` results at least 7 days apart confirm a
  link as dead for everyone.
* The guide view shows a **Dead links** panel grouped by reason, with
  **Recheck**, **Remove**, and **Copy dead-link list** (Markdown, so it can be
  sent to the page's owner).
* Export marks them: `(dead: not found)`, `(dead: host gone)`, or
  `(no access for me)`. Readers can tell whether to try the link themselves.

### Importing links from any page (not just guides)
The same importer works on any page full of links, such as a team's
onboarding guide. **Import links from page** uses the same parser and capture
run, and creates a guide marked `kind = page`: topic from the page title,
headings and notes kept, and no intro. It can be renamed, edited or exported
like any guide, and its Dead links panel is the report for the page's owner.
Re-importing shows the diff (D40), so link rot on someone else's page shows up
as items that changed to `dead`.

## 2 · Topic search

* `page_fts` gets a new column, **`guides`**. For each page it holds every guide
  item pointing at it: topic, aliases, section heading, link text, prefix and note.
  A search for `Widgets` therefore matches every page in the Widgets guide.
* Filters: `guide:Widgets` (only pages in that guide, alias or topic), `is:starred`.
* Ranking (D28) adds a boost for a guide match and another for ★.
* A result card shows a guide line for each guide the page is in:
  `📘 Widgets › Design ★ "If it isn't in here, it isn't in scope."`

## 3 · Notes

Guide notes live on the **item** (`guide_items.note`), not on the page. They're
separate from the Close & keep note (`pages.note`). A page in two guides can
have two different notes, and both show and are searchable.

## 4 · Export (Markdown)

**Export** on the guide view downloads `<topic>-documentation-guide.md`
(saved with a Blob download link, so no extra permission is needed):

```markdown
# My Widgets Documentation Guide

This is my personal guide to all things Widgets related, and where to find them,
so I don't keep getting lost.
Bolded links are where I spend most of my time.

## Design

- **[Widget UI Designs](https://…)** - If it isn't in here, it isn't in scope.
- [Widget Architecture](https://…) - The architect's working notes.
  - [Child page](https://…) - note

A note paragraph stays a paragraph.

- Project: [Widget Rollout](https://…)
- *[diagram: Widget context](https://…source page)*
```

Options: **include my notes** (on), **include dead links** (on, marked with
their reason, as above). Export reads only guide data, never captured page text.

## 5 · Editing locally

* **New guide**: topic, title, optional aliases. The intro is pre-filled with
  the standard two sentences, with `<topic>` filled in.
* **Add to guide** from the popup (current tab) or from any search result:
  pick a guide, a section (or a new one), ★, and a note. The page is captured
  normally if it isn't already.
* Guide view: edit notes inline, ★ toggle, drag or ↑/↓ to reorder, Tab /
  Shift+Tab to indent or outdent, add sections and note items, delete items.
* Each save bumps `revision`. The last 20 revisions are kept for **Undo /
  History**. Saving from a second browser with a stale revision is refused
  with "changed in another browser, reload".

### Re-import (Tabitis is the master, D40)
A guide remembers its `source_url`. **Re-import from source** reparses the
page and shows a diff, matching items by normalised URL (note items by text):

* **New** in source → ticked by default.
* **Removed** from source → unticked (local copy kept).
* **Changed** (note, ★, section or order) → shows both. Default: keep local.

Only the ticked changes are applied, as one new revision.

## Data model (schema v2)

The authoritative DDL is `helper/schema.go` (migration 2).

| Table | Columns |
|---|---|
| `guides` | `id, kind (guide\|page\|bookmarks), topic, aliases (comma-separated), title, intro, source_url, source_imported_at, revision, created_at, updated_at` |
| `guide_sections` | `id, guide_id, ord, level (0 = bold-paragraph heading or none), heading, note` |
| `guide_items` | `id, guide_id, section_id, ord, depth (0–6 indent), kind (link\|note\|embed), page_id (null for note/embed and non-http links), url_as_written, link_text, prefix, note, starred, ext_ref (browser bookmark id), status, dead_reason, dead_first_seen, dead_confirmed, moved_to, status_at` |
| `guide_revisions` | `guide_id, revision, saved_at, json` (last 20 kept) |

Changes to existing tables: `visits.kind` adds `guide-import`; `page_fts` is
rebuilt with a sixth column, `guides` (in the v1→v2 migration, after the
automatic backup, D32). A guide item's status change also updates the page's
`last_activity`, so daily reconcile (D35) doesn't count guide-import loads,
including dead ones, as missed. The Recent list now needs a real open or view,
so imported pages don't crowd it.

## Protocol additions

| type | data → | ← data |
|---|---|---|
| `guide_create` | `{guide: GuideJSON}` | `{guideId, revision}` |
| `guide_list` | `{kind?}` | `{guides:[{id, kind, topic, aliases, title, sourceUrl, updatedAt, links, starred, pending, dead}]}` |
| `guide_get` | `{id}` | `{guide: GuideJSON with ids, statuses and page facts}` |
| `guide_save` | `{id, revision, guide: GuideJSON}` | `{revision}` or `stale_revision` error |
| `guide_add_item` | `{guideId, sectionId?, newSection?, url, title, starred, note}` | `{itemId, revision}` |
| `guide_pending` | `{ids?, itemIds?, refresh?, recheckDead?}` | `{items:[{guideId, itemId, url}], freshMarked}` (extension background only) |
| `guide_item_status` | `{itemId, status, reason?, finalUrl?, clearExtRef?}` | `{status, deadConfirmed}` (extension background only) |
| `guide_item_url` | `{itemId, url}` | `{}` (Update bookmark; item goes back to `pending`) |
| `guide_diff` | `{id, parsed: GuideJSON}` | `{revision, added[], removed[], changed[]}` (each with a `key`) |
| `guide_merge` | `{id, revision, parsed, take:["add:key", "remove:key", "mark:key", "change:key"]}` | `{revision, counts}` |
| `guide_history` / `guide_restore` | `{id}` / `{id, revision}` | `{revisions[]}` / `{revision}` |
| `guide_export` | `{id, includeNotes?, includeDead?}` | `{filename, markdown}` |
| `guide_find` | `{sourceUrl}` | `{guideId, revision}` (0 if none) |
| `guide_cleanup` | `{label}` | `{counts, items[]}` for that browser's bookmark guides |
| `guide_delete` | `{id}` | `{}` (pages stay) |

GuideJSON: `{id?, kind, topic, aliases[], title, intro, sourceUrl, revision,
sections:[{id?, heading, level, note?, items:[{id?, kind, url?, text, prefix?,
note?, starred?, depth?, extRef?}]}]}`. Item ids are kept on save, so status
survives edits; an item whose address changes goes back to `pending`.
`capture` accepts `visit: guide-import`. `search` understands `guide:` and
`is:starred`, and each result carries `guides:[{guideId, topic, section, note,
starred, status, deadReason}]`.

## Edge cases

| # | Case | Handling |
|---|---|---|
| G01 | Same link twice in one guide | Two items, one page |
| G02 | Same page in several guides | Many items, one page. Each guide's note shows |
| G03 | Link with `#anchor` | Same page (anchor stripped, 03), link text kept |
| G04 | Link to another Documentation Guide | Captured as a page. v2: offer to import it as a guide too |
| G05 | Guide page itself is flagged by the PII detector | Import refused with a message. The guide stays address-only |
| G06 | Browser closed mid-import | Items stay `pending`. Resume on the guide view |
| G07 | Link needs SSO in a pop-up | `needs-login`, Retry once signed in |
| G08 | Office viewer, Miro, Lucid, PDF | `link-only` (title only) until v2 handles PDFs |
| G09 | Dead host (retired wiki, old Jira server) | `dead` with reason `host-gone` or `network`. Item and note still searchable |
| G10 | Import started in a private window | Refused (D06) |
| G11 | Guide edited in two browsers | Revision check, "reload" prompt (no silent overwrite) |
| G12 | Glossary or table content | Note items, so it round-trips to Markdown |
| G13 | Very large guide (>100 links) | Asks before continuing. 3 at a time keeps the browser responsive |
| G14 | Guide import tabs and the visit count | `guide-import` visits, never counted as opens (D39) |
| G15 | Reconcile sees the import loads in browser history | Counted as captured, not missed |
| G16 | Link works for Vaneyen off VPN but not on it, or the reverse | `network` reason, rechecked later. Never confirmed dead from a `network` failure |
| G17 | **Recheck** clicked while a long capture is running | The chosen links jump to the front of the queue (moved up if already waiting), so the answer comes back within the next few links while the rest carries on. A whole-guide run still goes to the back |
| G18 | You sign in in your own tab and open the link there | When Tabitis captures the real page in your tab (not a sign-in page, at least 200 characters), every guide link to that page marked `needs-login` becomes `ok` |
| G19 | Single sign-on (Microsoft, Google) passes through a sign-in page and redirects back | Every completed load restarts the 5 s settle wait, and a tab still on a sign-in address gets up to 20 s from opening to redirect back before it's called `needs-login`. Pages that need a click (account picker, MFA) stay `needs-login`; G18 clears them |
| G20 | Capture bar stays up after the run is done (a timer was lost while the service worker slept) | The Guides page's status poll re-runs the queue check every 10 s; tabs open over 65 s are finished and the run goes idle |
| G21 | Capture window lands on a sign-in page it can't get past (account picker, MFA; seen with Microsoft Fabric), but you've opened the page yourself, signed in | Each page records when you last saw the real page (`seen_real_at`, schema v4). A `needs-login` result within 7 days of that is stored as `ok`. After the 20 s grace, further loads stop restarting the settle wait |
| G17 | Site shows "not found" or "no permission" with HTTP 200 | Per-site error-page adapter. With no adapter, the page is captured as `ok` (limit) |
| G18 | Importing links from a non-guide page | `kind = page` guide. Its Dead links panel is the report for the page's owner |
| G19 | A link redirects (e.g. old wiki → new wiki) and the browser history records the new address | Reconcile may count the redirect target as missed once (limit) |
| G20 | A guide or bookmark folder with thousands of links | The helper→browser message limit is 1 MB, so a single guide over roughly 2,500 links may fail to open in the editor (limit). Bookmark folders that big are rare; split the folder if it happens |

## Acceptance tests (added to 07)

Fixtures are **synthetic** guides built to copy the real guides' structure
(sections as h1/h3 and bold-only paragraphs, starred links, prefixes, trailing
notes, nested and indented children, a glossary table, a draw.io placeholder,
a dead link, a duplicate). No real guide content goes in the repo (08 rule 2).

1. **Parse**: the fixture gives the expected sections, items, ★, prefixes,
   notes, children and embeds (JS unit test against expected JSON).
2. **Topic**: intro sentence → topic. Title-only → topic. `(was Gadgets)` → alias.
3. **Import run** (helper test + manual): links captured as `guide-import`,
   `open_count` unchanged, statuses correct for dead and link-only links.
4. **Search**: `<topic>` returns every linked page. `guide:<alias>` works.
   ★ pages rank above unstarred ones with equal text match.
5. **Export**: the fixture exports to the expected Markdown file, byte for byte.
6. **Edit**: add-to-guide, reorder, indent, stale-revision refusal, undo.
7. **Dead links**: fixture links returning 403, 404, a DNS failure on a public
   and on a private host, and a 200 "page not found" page each get the
   right reason. Export marks them correctly.
8. **Re-import diff**: change the fixture (add, remove, edit a note). The diff
   lists each change and defaults match D40.
9. **Real guide (manual, Vaneyen)**: import his smallest real guide first, then
   a large one. Search the topic and spot-check 5 notes.

## Calls Claude made (for review)

| # | Call | Why |
|---|---|---|
| C07 | Parse the rendered page in the browser, not the Confluence API | Works on any site, uses Vaneyen's own logins, needs no token, and keeps the helper network-free |
| C08 | 3 tabs at a time in a minimised background window, each closed after capture | Fast enough (about 2–3 min for 80 links) without stealing focus or leaving tabs open |
| C09 | Pages captured in the last 7 days aren't reopened | Re-importing a big guide stays quick |
| C10 | A bold-only paragraph with no link is a section heading | Some of Vaneyen's guides mark sections that way instead of with headings |
| C11 | Text after a link, up to the next link, is that link's note | Matches the "link - note" habit across Vaneyen's guides |
| C12 | `(was X)` in the title becomes an alias | Old names stay searchable |
| C13 | Keep the last 20 guide revisions | Cheap undo for local editing |

C07–C13 accepted by Vaneyen 2026-11-26. Dead-link reasons and page imports added the same day (D43, D44).
