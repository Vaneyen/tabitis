# 09 · Native-messaging protocol (v1)

Frames: a 4-byte little-endian length followed by UTF-8 JSON, in both
directions. The helper writes nothing else to stdout.

```
request  {"v":1, "id":"42", "type":"search", "data":{...}}
response {"id":"42", "ok":true,  "data":{...}}
         {"id":"42", "ok":false, "error":{"code":"bad_request","message":"..."}}
```

The helper accepts protocol `v` = 1 (current) and 0 (previous) once it exists.
Unknown `type` returns `unknown_type`.

Versions (D50): the extension compares `hello`'s `helperVersion` with its
`MIN_HELPER_VERSION`. An older helper is treated as unreachable: captures
queue, and the Status panel asks for that helper version or newer (Install.cmd).

| type | data → | ← data |
|---|---|---|
| `ping` | – | `{pong:true}` |
| `hello` | `{browser, label, extVersion}` | `{helperVersion, protocol, schema, installedAt}` |
| `policy` | `{url}` | `{level: full\|title\|ignore\|allow_pii\|reject, urlNorm, category}` |
| `capture` | `{url, title, text?, summary?, trigger, visit: open\|restored\|none, at, browser, tabKey?, dwellMs?, category?, sourceKind?: confluence\|jira, sourceAuthor?, sourceCreated?}` (source fields: D53, helper 0.2.3+) | `{pageId, snapshotStored, visitCounted}` |
| `flag` | `{urlStripped, reasons[], at, browser}` | `{flagId}` |
| `viewed` | `{url, at, browser}` | `{updated}` |
| `bookmark` | `{url, title, event: added\|removed\|moved, folder?, at, source: event\|import}` | `{pageId}` |
| `import_history` | `{items:[{url, title, lastVisit, visitCount}]}` (≤ 500) | `{imported}` |
| `search` | `{q, limit?, offset?}` | `{results:[Result], total, tookMs}` |
| `recent` | `{limit?}` | `{results:[Result]}` |
| `frequent` | `{limit?, minOpens?}` | `{results:[Result]}` (not bookmarked, not `search`) |
| `status` | `{}` | see below |
| `flagged_list` | `{}` | `{items:[{id, urlStripped, domain, reasons, firstSeen, lastSeen, seenCount, browser}]}` |
| `flag_resolve` | `{id, action: allow_page\|allow_site\|ignore_site\|dismiss}` | `{reopenUrl?}` |
| `rules_list` | `{}` | `{rules:[{id, scope, key, level}]}` |
| `rule_set` | `{scope: site\|page, key, level}` (`key` may be a URL; normalised) | `{id}` |
| `rule_delete` | `{id}` | `{}` |
| `forget_page` | `{url}` | `{deleted}` |
| `forget_site` | `{domain}` | `{deleted}` |
| `note` | `{url, note}` | `{pageId}` |
| `reconcile` | `{browser, day, items:[{url, lastVisit}]}` | `{checked, missed}` |
| `export_settings` | `{}` | `{format:"tabitis-settings", version:1, rules:[…]}` |
| `import_settings` | same shape as the export | `{imported}` |

**Result**: `{id, url, title, domain, summary, keywords, snippet, category,
firstOpened, lastOpened, lastViewed, openCount, restoredCount, dwellMs,
lastBrowser, bookmarkedAt, note, imported, sourceKind?, sourceAuthor?,
sourceCreated?}`. The source fields appear only for Confluence/Jira pages (D53). `snippet` is an FTS excerpt with
matches wrapped in `\u0002…\u0003` markers. The UI turns these into `<mark>`
after escaping the text.

**status**: `{helperVersion, protocol, schema, dbBytes, pages, snapshots,
flaggedPending, today:[{browser, opens, captures}], installs:[{label,
browser, lastSeen}], lastBackupAt, lastIntegrity, restoredFromBackupAt,
reconcile:[{browser, day, checked, missed, sample}]}`

## Guides (planned, protocol v1 additions)

`guide_create`, `guide_list`, `guide_get`, `guide_save`, `guide_add_item`,
`guide_item_status`, `guide_diff`, `guide_history`, `guide_restore`,
`guide_export`, `guide_delete`, plus `capture.visit = guide-import` and the
`guide:` / `is:starred` search filters. Shapes are in 10 · Documentation Guides.
