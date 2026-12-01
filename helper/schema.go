package main

// schemaVersion is stored in PRAGMA user_version. Add a new entry to
// migrations for every change; never edit an applied one.
const schemaVersion = 6

var migrations = map[int]string{
	1: `
CREATE TABLE pages(
  id INTEGER PRIMARY KEY,
  url_norm TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  domain TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  keywords TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'page',
  first_opened INTEGER,
  last_opened INTEGER,
  last_viewed INTEGER,
  open_count INTEGER NOT NULL DEFAULT 0,
  restored_count INTEGER NOT NULL DEFAULT 0,
  dwell_ms INTEGER NOT NULL DEFAULT 0,
  last_browser TEXT NOT NULL DEFAULT '',
  bookmarked_at INTEGER,
  bookmark_removed_at INTEGER,
  bookmark_folder TEXT NOT NULL DEFAULT '',
  bookmark_source TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  imported INTEGER NOT NULL DEFAULT 0,
  last_activity INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX pages_domain ON pages(domain);
CREATE INDEX pages_last_viewed ON pages(last_viewed);
CREATE INDEX pages_last_activity ON pages(last_activity);
CREATE INDEX pages_open_count ON pages(open_count);

CREATE TABLE snapshots(
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  captured_at INTEGER NOT NULL,
  trigger TEXT NOT NULL,
  browser TEXT NOT NULL DEFAULT '',
  text_hash TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX snapshots_page ON snapshots(page_id, captured_at);
CREATE INDEX snapshots_at ON snapshots(captured_at);

CREATE TABLE visits(
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  browser TEXT NOT NULL,
  kind TEXT NOT NULL,
  tab_key TEXT NOT NULL DEFAULT ''
);
CREATE INDEX visits_at ON visits(at);
CREATE INDEX visits_page ON visits(page_id);

CREATE VIRTUAL TABLE page_fts USING fts5(
  title, url, note, keywords, body,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE flagged(
  id INTEGER PRIMARY KEY,
  url_stripped TEXT NOT NULL UNIQUE,
  domain TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  seen_count INTEGER NOT NULL DEFAULT 1,
  browser TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX flagged_status ON flagged(status);

CREATE TABLE rules(
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('site','page')),
  key TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('full','title','ignore','allow_pii')),
  created_at INTEGER NOT NULL,
  UNIQUE(scope, key)
);

CREATE TABLE installs(
  label TEXT PRIMARY KEY,
  browser TEXT NOT NULL DEFAULT '',
  ext_version TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE reconcile(
  id INTEGER PRIMARY KEY,
  browser TEXT NOT NULL,
  day TEXT NOT NULL,
  checked INTEGER NOT NULL,
  missed INTEGER NOT NULL,
  sample TEXT NOT NULL DEFAULT '[]',
  at INTEGER NOT NULL,
  UNIQUE(browser, day)
);

CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`,
	// 2: Documentation Guides (docs/10) and Bookmark Import (docs/11).
	2: `
CREATE TABLE guides(
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'guide' CHECK (kind IN ('guide','page','bookmarks')),
  topic TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  intro TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  source_imported_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX guides_source ON guides(source_url);

CREATE TABLE guide_sections(
  id INTEGER PRIMARY KEY,
  guide_id INTEGER NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  level INTEGER NOT NULL DEFAULT 0,
  heading TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX guide_sections_guide ON guide_sections(guide_id, ord);

CREATE TABLE guide_items(
  id INTEGER PRIMARY KEY,
  guide_id INTEGER NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  section_id INTEGER NOT NULL REFERENCES guide_sections(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL CHECK (kind IN ('link','note','embed')),
  page_id INTEGER REFERENCES pages(id) ON DELETE SET NULL,
  url_as_written TEXT NOT NULL DEFAULT '',
  link_text TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  starred INTEGER NOT NULL DEFAULT 0,
  ext_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  dead_reason TEXT NOT NULL DEFAULT '',
  dead_first_seen INTEGER,
  dead_confirmed INTEGER NOT NULL DEFAULT 0,
  moved_to TEXT NOT NULL DEFAULT '',
  status_at INTEGER
);
CREATE INDEX guide_items_guide ON guide_items(guide_id, section_id, ord);
CREATE INDEX guide_items_page ON guide_items(page_id);

CREATE TABLE guide_revisions(
  guide_id INTEGER NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (guide_id, revision)
);

DROP TABLE page_fts;
CREATE VIRTUAL TABLE page_fts USING fts5(
  title, url, note, keywords, body, guides,
  tokenize = 'unicode61 remove_diacritics 2'
);
`,
	// 3: no structure change. Re-normalise every page address and merge rows
	// that now share one (Confluence page ID, E05b).
	3: `SELECT 1`,
	// 4: when you last saw the real page yourself (G18/G21).
	4: `ALTER TABLE pages ADD COLUMN seen_real_at INTEGER`,
	// 5: more Atlassian tracking params dropped; merge rows again (E05b).
	5: `SELECT 1`,
	// 6: who created a Confluence page or Jira ticket, and when (D53).
	6: `
ALTER TABLE pages ADD COLUMN source_kind TEXT NOT NULL DEFAULT '';
ALTER TABLE pages ADD COLUMN source_author TEXT NOT NULL DEFAULT '';
ALTER TABLE pages ADD COLUMN source_created INTEGER;
`,
}

// postMigrations run in the same transaction, after a migration's DDL.
var postMigrations = map[int]func(*Store) error{
	2: func(s *Store) error { return s.rebuildAllFTS() },
	3: func(s *Store) error { _, err := s.renormalizePages(); return err },
	5: func(s *Store) error { _, err := s.renormalizePages(); return err },
}
