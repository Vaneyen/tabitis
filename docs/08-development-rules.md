# 08 · Development rules

1. **Claude never opens, queries or copies the real Tabitis database**
   (`%LOCALAPPDATA%\Tabitis\tabitis.db` or its backups) on any machine. On the
   work laptop it may hold work content. Debugging uses a database built from
   synthetic fixtures (`--db <temp path>`).
2. Tests and fixtures use made-up content only. ID numbers in tests are
   synthetic numbers built to pass checksums, or officially published sample
   numbers.
3. No telemetry, analytics, crash reporting or network calls from the helper or
   the extension. The helper never opens a socket. One exception (D53): on a
   Confluence page or Jira ticket, the content script asks that same site, read
   only and with the page's own login, who created it and when (03 · Source
   details). Nothing goes to any other site.
4. Logs never contain URLs, titles or page text. Error codes and counts only.
5. No runtime dependencies in the extension. The helper's only third-party
   dependency is the pure-Go SQLite driver (`modernc.org/sqlite`).
6. Any change to capture or privacy behaviour updates 03/04/05 in the same
   change.
