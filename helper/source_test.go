package main

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// D53: Confluence/Jira creator and created date. Names and sites are invented.

func TestCaptureStoresSourceDetails(t *testing.T) {
	e := newEnv(t)
	const u = "https://example-team.atlassian.net/browse/ABC-42"
	const created = int64(1709634153000)
	e.call("capture", map[string]any{"url": u, "title": "ABC-42 Fix the widget", "text": "steps to reproduce the widget bug",
		"trigger": "load", "visit": "open", "at": ms(e.now), "browser": "Firefox",
		"sourceKind": "jira", "sourceAuthor": "  Ana   Example ", "sourceCreated": created})

	// A later capture without the fields keeps what was stored.
	e.call("capture", map[string]any{"url": u, "text": "steps to reproduce the widget bug, updated", "trigger": "periodic",
		"visit": "none", "at": ms(e.now) + 1000, "browser": "Firefox"})

	for _, typ := range []string{"recent", "search"} {
		res := e.results(typ, map[string]any{"q": "widget"})
		if len(res) != 1 {
			t.Fatalf("%s: %d results", typ, len(res))
		}
		r := res[0]
		if r["sourceKind"] != "jira" || r["sourceAuthor"] != "Ana   Example" || r["sourceCreated"] != float64(created) {
			t.Fatalf("%s: source fields %v %q %v", typ, r["sourceKind"], r["sourceAuthor"], r["sourceCreated"])
		}
	}

	// Ordinary pages carry no source fields at all.
	e.call("capture", map[string]any{"url": "https://news.example.test/a", "title": "News", "text": "plain page text",
		"trigger": "load", "visit": "open", "at": ms(e.now) + 2000, "browser": "Firefox"})
	for _, r := range e.results("search", map[string]any{"q": "plain"}) {
		if _, ok := r["sourceKind"]; ok {
			t.Fatalf("plain page has source fields: %v", r)
		}
		if _, ok := r["sourceCreated"]; ok {
			t.Fatalf("plain page has sourceCreated: %v", r)
		}
	}
}

func TestCaptureIgnoresUnknownSourceKind(t *testing.T) {
	e := newEnv(t)
	e.call("capture", map[string]any{"url": "https://docs.example.test/p", "title": "P", "text": "some text here",
		"trigger": "load", "visit": "open", "at": ms(e.now), "browser": "Firefox",
		"sourceKind": "github", "sourceAuthor": "Someone", "sourceCreated": 5})
	r := e.results("recent", map[string]any{})[0]
	if _, ok := r["sourceAuthor"]; ok {
		t.Fatalf("unknown kind stored: %v", r)
	}
}

func TestMergeKeepsSourceDetails(t *testing.T) {
	e := newEnv(t)
	e.s.ex(`INSERT INTO pages(id,url_norm,url,domain,title,created_at,updated_at,source_kind,source_author,source_created)
		VALUES(1,'a','https://w.test/a','w.test','A',1,1,'confluence','Ben Example',100)`)
	e.s.ex(`INSERT INTO pages(id,url_norm,url,domain,title,created_at,updated_at) VALUES(2,'b','https://w.test/b','w.test','B',1,1)`)
	if err := e.s.mergePage(1, 2); err != nil {
		t.Fatal(err)
	}
	var kind, author string
	var at sql.NullInt64
	e.s.qr("SELECT source_kind,source_author,source_created FROM pages WHERE id=2").Scan(&kind, &author, &at)
	if kind != "confluence" || author != "Ben Example" || at.Int64 != 100 {
		t.Fatalf("after merge: %q %q %v", kind, author, at)
	}
}

func TestMigrationV5ToV6AddsSourceColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v5.db")
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{migrations[1], migrations[2], migrations[4], "PRAGMA user_version = 5",
		`INSERT INTO pages(id,url_norm,url,domain,title,created_at,updated_at) VALUES(1,'https://w.test/x','https://w.test/x','w.test','X',1,1)`} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v int
	s.qr("PRAGMA user_version").Scan(&v)
	if v != 6 {
		t.Fatalf("user_version %d", v)
	}
	var kind, author string
	var at sql.NullInt64
	if err := s.qr("SELECT source_kind,source_author,source_created FROM pages WHERE id=1").Scan(&kind, &author, &at); err != nil {
		t.Fatal(err)
	}
	if kind != "" || author != "" || at.Valid {
		t.Fatalf("defaults: %q %q %v", kind, author, at)
	}
}
