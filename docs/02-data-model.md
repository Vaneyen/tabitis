# 02 · Data model

SQLite, schema version in `PRAGMA user_version`. All times are Unix
milliseconds (UTC). The authoritative DDL is `helper/schema.go`. This page
explains it.

## Tables

### `pages`: one row per normalised URL
| Column | Notes |
|---|---|
| `id` | PK |
| `url_norm` | UNIQUE identity key (see 03 · normalisation) |
| `url` | Last URL actually seen, with tracking params removed. Used to reopen |
| `domain` | Lowercased host without `www.` |
| `title`, `summary`, `keywords` | Latest values. Keywords are the top ~8 terms, space-separated |
| `category` | `page`, `search` (search-engine results) or `login` (password form seen, so no text kept) |
| `first_opened`, `last_opened`, `last_viewed` | `last_viewed` = last time the tab was focused |
| `open_count`, `restored_count` | Counted visits vs session-restore loads |
| `dwell_ms` | Total visible time |
| `last_browser` | Install label, e.g. `Edge-Work` |
| `bookmarked_at`, `bookmark_removed_at`, `bookmark_folder`, `bookmark_source` | `bookmark_source` = `event` (seen live) or `import` |
| `note` | Free text from Close & keep. Searchable |
| `source_kind`, `source_author`, `source_created` | Confluence/Jira only (D53, schema v6): `confluence` or `jira`, the creator's display name, and when the page or ticket was created (ms). Empty/NULL for other pages |
| `imported` | 1 = came from history import with no text yet |
| `created_at`, `updated_at` | |

### `snapshots`: captured text versions (≤ 5 distinct per page)
`id, page_id, captured_at, trigger (load|blur|periodic|close|manual|import), text_hash, text`.
A new snapshot is stored only if its hash differs from the newest one. Past
5, the oldest is deleted.

### `visits`: one row per counted open or restore
`id, page_id, at, browser, kind (open|restored), tab_key`.

### `page_fts`: FTS5 index (`unicode61 remove_diacritics 2`)
Columns `title, url, note, keywords, body`. `rowid = pages.id`. `body` is the
newest text plus older distinct snapshot text (capped at 200 KB). The helper
rebuilds the row whenever any of these change.

### `flagged`: possible-PII/PHI pages, address only
`id, url_stripped UNIQUE (origin + path, no query or fragment, long digit runs masked if they look like IDs), domain, reasons (category names only, never the matched values), first_seen, last_seen, seen_count, browser, status (pending|allowed_page|allowed_site|ignored_site|dismissed)`.
Never joined into search results.

### `rules`: per-site / per-page capture levels
`id, scope (site|page), key (domain | url_norm), level (full|title|ignore|allow_pii), created_at`.
Page rules beat site rules. A site rule matches the domain and all its subdomains.

### `installs`: each browser install that has said hello
`label PK, browser, ext_version, first_seen, last_seen`.

### `reconcile`: daily missed-capture check
`id, browser, day (YYYY-MM-DD), checked, missed, sample (JSON array of up to 20 missed URLs), at`.

### `meta`: key/value
`last_backup_at, last_integrity, restored_from_backup_at, installed_at, …`

## Guides (schema v2, planned)

Tables `guides`, `guide_sections`, `guide_items`, `guide_revisions`, a new
`guides` column on `page_fts`, `visits.kind = guide-import` and snapshot
trigger `guide`. Full definitions in 10 · Documentation Guides.

## Size estimate

About 100 KB cap per snapshot, but typical readable text is 5–30 KB. Allowing
5 versions on busy pages and about 150 pages a day, that's roughly 1–2 GB after
several years. `VACUUM` runs only in backups (`VACUUM INTO`), never on the
live file.
