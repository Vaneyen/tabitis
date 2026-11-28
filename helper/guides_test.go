package main

// All guide content here is synthetic (docs/08 rule 2).

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fixtureGuide() map[string]any {
	return map[string]any{
		"kind": "guide", "topic": "Widget Platform", "aliases": []string{"Gadgets"},
		"title":     "My Widget Platform Documentation Guide",
		"intro":     "This is my personal guide to all things Widget Platform related, and where to find them, so I don't keep getting lost.\nBolded links are where I spend most of my time.",
		"sourceUrl": "https://wiki.example.test/guides/widgets",
		"sections": []map[string]any{
			{"heading": "Design", "level": 1, "items": []map[string]any{
				{"kind": "link", "url": "https://wiki.example.test/widget-ui", "text": "Widget UI Designs", "note": "If it isn't in here, it isn't in scope.", "starred": true},
				{"kind": "link", "url": "https://wiki.example.test/widget-arch", "text": "Widget Architecture", "note": "The architect's working notes."},
				{"kind": "link", "url": "https://wiki.example.test/widget-arch/context", "text": "Context diagram", "depth": 1},
			}},
			{"heading": "Progress", "level": 0, "note": "(newest first)", "items": []map[string]any{
				{"kind": "link", "url": "https://tracker.example.test/WID-1", "text": "Rollout ticket", "prefix": "Project:"},
				{"kind": "note", "text": "Fixed 30-day cycles for now."},
				{"kind": "embed", "text": "Widget context diagram"},
				{"kind": "link", "url": "https://old-wiki.example.test/page/1", "text": "Old spec"},
				{"kind": "link", "url": "javascript:void(0)", "text": "Bookmarklet"},
			}},
		},
	}
}

func (e *tenv) createFixture() int64 {
	e.t.Helper()
	r := e.call("guide_create", map[string]any{"guide": fixtureGuide()})
	return int64(r["guideId"].(float64))
}

func (e *tenv) guide(id int64) Guide {
	e.t.Helper()
	r := e.call("guide_get", map[string]any{"id": id})
	b, _ := json.Marshal(r["guide"])
	var g Guide
	json.Unmarshal(b, &g)
	return g
}

func itemByText(g Guide, text string) GItem {
	for _, s := range g.Sections {
		for _, it := range s.Items {
			if it.Text == text {
				return it
			}
		}
	}
	return GItem{}
}

func TestGuideCreateAndTopicSearch(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	g := e.guide(id)
	if len(g.Sections) != 2 || len(g.Sections[1].Items) != 5 {
		t.Fatalf("sections/items: %+v", g.Sections)
	}
	if it := itemByText(g, "Widget UI Designs"); it.Status != "pending" || !it.Starred || it.PageID == 0 {
		t.Fatalf("link item: %+v", it)
	}
	if it := itemByText(g, "Bookmarklet"); it.Status != "skipped" || it.PageID != 0 {
		t.Fatalf("javascript: item should be skipped: %+v", it)
	}
	// Topic search returns every linked page (docs/10 test 4), even with no text captured.
	res := e.results("search", map[string]any{"q": "widget platform"})
	if len(res) != 5 {
		t.Fatalf("topic search: want 5 pages, got %d", len(res))
	}
	if res := e.results("search", map[string]any{"q": "gadgets"}); len(res) != 5 {
		t.Fatalf("alias search: got %d", len(res))
	}
	if res := e.results("search", map[string]any{"q": "guide:gadgets"}); len(res) != 5 {
		t.Fatalf("guide: filter: got %d", len(res))
	}
	if res := e.results("search", map[string]any{"q": "is:starred"}); len(res) != 1 {
		t.Fatalf("is:starred: got %d", len(res))
	}
	// Notes are searchable and the result carries the guide line.
	res = e.results("search", map[string]any{"q": "scope"})
	if len(res) != 1 {
		t.Fatalf("note search: got %d", len(res))
	}
	gl := res[0]["guides"].([]any)[0].(map[string]any)
	if gl["topic"] != "Widget Platform" || gl["section"] != "Design" || gl["starred"] != true {
		t.Fatalf("guide line: %v", gl)
	}
	// Starred ranks first among equal text matches.
	res = e.results("search", map[string]any{"q": "widget"})
	if res[0]["title"] != "Widget UI Designs" {
		t.Fatalf("starred should rank first, got %v", res[0]["title"])
	}
}

func TestGuideImportVisitIsNotAnOpen(t *testing.T) {
	e := newEnv(t)
	e.createFixture()
	r := e.call("capture", map[string]any{"url": "https://wiki.example.test/widget-ui", "title": "Widget UI Designs",
		"text": "synthetic widget design page text", "trigger": "load", "visit": "guide-import", "browser": "Edge-Test"})
	if r["visitCounted"] != false {
		t.Fatal("guide-import must not count as an open (D39)")
	}
	if rec := e.results("recent", map[string]any{}); len(rec) != 0 {
		t.Fatalf("guide-imported pages must not crowd Recent: %d", len(rec))
	}
	var opens int64
	var lastOpened sql.NullInt64
	var kind string
	e.s.qr("SELECT open_count, last_opened FROM pages WHERE url_norm='https://wiki.example.test/widget-ui'").Scan(&opens, &lastOpened)
	e.s.qr("SELECT kind FROM visits").Scan(&kind)
	if opens != 0 || lastOpened.Valid || kind != "guide-import" {
		t.Fatalf("opens=%d lastOpened=%v kind=%q", opens, lastOpened, kind)
	}
}

func TestGuidePendingAndFresh(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	e.call("capture", map[string]any{"url": "https://wiki.example.test/widget-arch", "title": "Arch", "text": "fresh text",
		"trigger": "load", "visit": "open", "browser": "B"})
	r := e.call("guide_pending", map[string]any{"ids": []int64{id}})
	if n := len(r["items"].([]any)); n != 4 || r["freshMarked"].(float64) != 1 {
		t.Fatalf("pending=%d fresh=%v", n, r["freshMarked"])
	}
	if it := itemByText(e.guide(id), "Widget Architecture"); it.Status != "ok" {
		t.Fatalf("fresh page should be ok, got %q", it.Status)
	}
	r = e.call("guide_pending", map[string]any{"ids": []int64{id}, "refresh": true})
	if n := len(r["items"].([]any)); n != 5 {
		t.Fatalf("refresh: want 5, got %d", n)
	}
}

func TestDeadLinkReasons(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	old := itemByText(e.guide(id), "Old spec")
	r := e.call("guide_item_status", map[string]any{"itemId": old.ID, "status": "dead", "reason": "host-gone"})
	if r["deadConfirmed"] != false {
		t.Fatal("first failure must not confirm")
	}
	e.now = e.now.Add(3 * 24 * time.Hour)
	if r = e.call("guide_item_status", map[string]any{"itemId": old.ID, "status": "dead", "reason": "not-found"}); r["deadConfirmed"] != false {
		t.Fatal("3 days apart must not confirm")
	}
	e.now = e.now.Add(5 * 24 * time.Hour)
	if r = e.call("guide_item_status", map[string]any{"itemId": old.ID, "status": "dead", "reason": "not-found"}); r["deadConfirmed"] != true {
		t.Fatal("8 days apart should confirm (D43)")
	}
	// "me only" never confirms, and is always rechecked.
	arch := itemByText(e.guide(id), "Widget Architecture")
	e.call("guide_item_status", map[string]any{"itemId": arch.ID, "status": "dead", "reason": "network"})
	e.now = e.now.Add(30 * 24 * time.Hour)
	if r = e.call("guide_item_status", map[string]any{"itemId": arch.ID, "status": "dead", "reason": "network"}); r["deadConfirmed"] != false {
		t.Fatal("network failures never confirm (G16)")
	}
	pend := e.call("guide_pending", map[string]any{"ids": []int64{id}})
	found := false
	for _, x := range pend["items"].([]any) {
		if int64(x.(map[string]any)["itemId"].(float64)) == arch.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("dead-for-me item should be rechecked")
	}
	if _, err := e.try("guide_item_status", map[string]any{"itemId": arch.ID, "status": "dead", "reason": "gremlins"}); err == nil {
		t.Fatal("unknown reason must be rejected")
	}
	// Moved keeps the new address; ok clears it all.
	e.call("guide_item_status", map[string]any{"itemId": arch.ID, "status": "dead", "reason": "moved", "finalUrl": "https://wiki.example.test/new-arch"})
	if it := itemByText(e.guide(id), "Widget Architecture"); it.MovedTo != "https://wiki.example.test/new-arch" {
		t.Fatalf("moved_to: %+v", it)
	}
	e.call("guide_item_status", map[string]any{"itemId": arch.ID, "status": "ok"})
	if it := itemByText(e.guide(id), "Widget Architecture"); it.Status != "ok" || it.DeadReason != "" || it.MovedTo != "" {
		t.Fatalf("ok should clear: %+v", it)
	}
}

func TestGuideSaveRevisionsAndStatusSurvives(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	g := e.guide(id)
	ui := itemByText(g, "Widget UI Designs")
	e.call("guide_item_status", map[string]any{"itemId": ui.ID, "status": "ok"})
	g = e.guide(id)
	// Edit: change a note, move the starred item to the end of section 2, indent, delete the embed.
	g.Sections[0].Items[0].Note = "Edited note"
	moved := g.Sections[0].Items[0]
	g.Sections[0].Items = g.Sections[0].Items[1:]
	var keep []GItem
	for _, it := range g.Sections[1].Items {
		if it.Kind != "embed" {
			keep = append(keep, it)
		}
	}
	g.Sections[1].Items = append(keep, moved)
	r := e.call("guide_save", map[string]any{"id": id, "revision": g.Revision, "guide": g})
	if r["revision"].(float64) != 2 {
		t.Fatalf("revision: %v", r["revision"])
	}
	g2 := e.guide(id)
	it := itemByText(g2, "Widget UI Designs")
	if it.ID != ui.ID || it.Status != "ok" || it.Note != "Edited note" {
		t.Fatalf("item should keep id and status: %+v", it)
	}
	if itemByText(g2, "Widget context diagram").ID != 0 {
		t.Fatal("embed should be deleted")
	}
	// Stale revision is refused (G11).
	if _, err := e.try("guide_save", map[string]any{"id": id, "revision": 1, "guide": g}); err == nil || !strings.Contains(err.Error(), "stale_revision") {
		t.Fatalf("want stale_revision, got %v", err)
	}
	// Undo via history.
	h := e.call("guide_history", map[string]any{"id": id})
	if len(h["revisions"].([]any)) != 2 {
		t.Fatalf("history: %v", h)
	}
	e.call("guide_restore", map[string]any{"id": id, "revision": 1})
	if it := itemByText(e.guide(id), "Widget UI Designs"); it.Note != "If it isn't in here, it isn't in scope." {
		t.Fatalf("restore: %+v", it)
	}
	if itemByText(e.guide(id), "Widget context diagram").Kind != "embed" {
		t.Fatal("restore should bring the embed back")
	}
}

func TestGuideAddItem(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	r := e.call("guide_add_item", map[string]any{"guideId": id, "newSection": "Reading", "url": "https://blog.example.test/widgets",
		"title": "Widget blog", "starred": true, "note": "Good intro"})
	if r["itemId"].(float64) == 0 {
		t.Fatal("no item id")
	}
	g := e.guide(id)
	last := g.Sections[len(g.Sections)-1]
	if last.Heading != "Reading" || len(last.Items) != 1 || !last.Items[0].Starred {
		t.Fatalf("add item: %+v", last)
	}
	if res := e.results("search", map[string]any{"q": "good intro"}); len(res) != 1 {
		t.Fatalf("added note searchable: %d", len(res))
	}
}

func TestGuideDiffAndMerge(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	parsed := fixtureGuide()
	secs := parsed["sections"].([]map[string]any)
	d0 := secs[0]["items"].([]map[string]any)
	d0[1]["note"] = "Changed upstream"                                                                                            // changed
	secs[0]["items"] = append(d0[:2], map[string]any{"kind": "link", "url": "https://wiki.example.test/new", "text": "New page"}) // add, drop child
	r := e.call("guide_diff", map[string]any{"id": id, "parsed": parsed})
	if len(r["added"].([]any)) != 1 || len(r["removed"].([]any)) != 1 || len(r["changed"].([]any)) != 1 {
		t.Fatalf("diff: %v", r)
	}
	rem := r["removed"].([]any)[0].(map[string]any)
	if rem["text"] != "Context diagram" {
		t.Fatalf("removed: %v", rem)
	}
	add := r["added"].([]any)[0].(map[string]any)["key"].(string)
	chg := r["changed"].([]any)[0].(map[string]any)["key"].(string)
	m := e.call("guide_merge", map[string]any{"id": id, "revision": r["revision"], "parsed": parsed,
		"take": []string{"add:" + add, "mark:" + rem["key"].(string)}}) // change not taken: keep local
	if m["counts"].(map[string]any)["added"].(float64) != 1 {
		t.Fatalf("merge counts: %v", m)
	}
	g := e.guide(id)
	if itemByText(g, "New page").ID == 0 {
		t.Fatal("added item missing")
	}
	if it := itemByText(g, "Context diagram"); it.Status != "removed" {
		t.Fatalf("marked item: %+v", it)
	}
	if it := itemByText(g, "Widget Architecture"); it.Note != "The architect's working notes." {
		t.Fatalf("untaken change should keep local note: %+v", it)
	}
	// Taking the change applies it.
	r = e.call("guide_diff", map[string]any{"id": id, "parsed": parsed})
	e.call("guide_merge", map[string]any{"id": id, "revision": r["revision"], "parsed": parsed, "take": []string{"change:" + chg}})
	if it := itemByText(e.guide(id), "Widget Architecture"); it.Note != "Changed upstream" {
		t.Fatalf("taken change: %+v", it)
	}
	// A removed-marked item isn't reported as removed again.
	r = e.call("guide_diff", map[string]any{"id": id, "parsed": parsed})
	if len(r["removed"].([]any)) != 0 {
		t.Fatalf("marked item reported again: %v", r["removed"])
	}
}

func TestGuideExportMarkdown(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	g := e.guide(id)
	e.call("guide_item_status", map[string]any{"itemId": itemByText(g, "Old spec").ID, "status": "dead", "reason": "host-gone"})
	e.call("guide_item_status", map[string]any{"itemId": itemByText(g, "Widget Architecture").ID, "status": "dead", "reason": "no-access"})
	r := e.call("guide_export", map[string]any{"id": id})
	want := `# My Widget Platform Documentation Guide

This is my personal guide to all things Widget Platform related, and where to find them, so I don't keep getting lost.
Bolded links are where I spend most of my time.

## Design

- **[Widget UI Designs](https://wiki.example.test/widget-ui)** - If it isn't in here, it isn't in scope.
- [Widget Architecture](https://wiki.example.test/widget-arch) - The architect's working notes. (no access for me)
  - [Context diagram](https://wiki.example.test/widget-arch/context)

## Progress

(newest first)

- Project: [Rollout ticket](https://tracker.example.test/WID-1)

Fixed 30-day cycles for now.

- *[embed: Widget context diagram](https://wiki.example.test/guides/widgets)*
- [Old spec](https://old-wiki.example.test/page/1) (dead: host gone)
- [Bookmarklet](javascript:void%280%29)
`
	if r["markdown"] != want {
		t.Fatalf("markdown mismatch.\n--- got ---\n%s\n--- want ---\n%s", r["markdown"], want)
	}
	if r["filename"] != "widget-platform-documentation-guide.md" {
		t.Fatalf("filename: %v", r["filename"])
	}
	r = e.call("guide_export", map[string]any{"id": id, "includeNotes": false, "includeDead": false})
	md := r["markdown"].(string)
	if strings.Contains(md, "scope") || strings.Contains(md, "Old spec") || strings.Contains(md, "30-day") {
		t.Fatalf("options ignored:\n%s", md)
	}
}

func TestBookmarkCleanupAndDelete(t *testing.T) {
	e := newEnv(t)
	bm := map[string]any{"kind": "bookmarks", "topic": "Recipes", "sourceUrl": "bookmarks://Edge-Test/Bookmarks bar/Recipes",
		"sections": []map[string]any{{"heading": "", "items": []map[string]any{
			{"kind": "link", "url": "https://food.example.test/a", "text": "A", "extRef": "11"},
			{"kind": "link", "url": "https://food.example.test/b", "text": "B", "extRef": "12"},
			{"kind": "link", "url": "https://gone.example.test/c", "text": "C", "extRef": "13"},
		}}}}
	r := e.call("guide_create", map[string]any{"guide": bm})
	id := int64(r["guideId"].(float64))
	g := e.guide(id)
	e.call("guide_item_status", map[string]any{"itemId": itemByText(g, "A").ID, "status": "ok"})
	e.call("guide_item_status", map[string]any{"itemId": itemByText(g, "B").ID, "status": "dead", "reason": "moved", "finalUrl": "https://food.example.test/b2"})
	e.call("guide_item_status", map[string]any{"itemId": itemByText(g, "C").ID, "status": "dead", "reason": "host-gone"})
	c := e.call("guide_cleanup", map[string]any{"label": "Edge-Test"})
	counts := c["counts"].(map[string]any)
	if counts["alive"].(float64) != 1 || counts["moved"].(float64) != 1 || counts["dead-everyone"].(float64) != 1 {
		t.Fatalf("cleanup counts: %v", counts)
	}
	if items := c["items"].([]any); len(items) != 2 || items[0].(map[string]any)["extRef"] == "" {
		t.Fatalf("cleanup items: %v", items)
	}
	// Update bookmark (moved) re-points the item and queues it.
	b := itemByText(g, "B")
	e.call("guide_item_url", map[string]any{"itemId": b.ID, "url": "https://food.example.test/b2"})
	if it := itemByText(e.guide(id), "B"); it.URL != "https://food.example.test/b2" || it.Status != "pending" {
		t.Fatalf("guide_item_url: %+v", it)
	}
	// Remove bookmark: ext_ref cleared, item kept as a tombstone.
	cItem := itemByText(g, "C")
	e.call("guide_item_status", map[string]any{"itemId": cItem.ID, "status": "keep", "clearExtRef": true})
	c = e.call("guide_cleanup", map[string]any{"label": "Edge-Test"})
	if c["counts"].(map[string]any)["tombstone"].(float64) != 1 {
		t.Fatalf("tombstone: %v", c["counts"])
	}
	if res := e.results("search", map[string]any{"q": "recipes"}); len(res) != 3 {
		t.Fatalf("tombstone should stay searchable: %d", len(res))
	} else {
		for _, r := range res {
			if r["title"] == "C" {
				gl := r["guides"].([]any)[0].(map[string]any)
				if gl["status"] != "dead" || gl["deadReason"] != "host-gone" {
					t.Fatalf("tombstone guide line: %v", gl)
				}
			}
		}
	}
	if c := e.call("guide_cleanup", map[string]any{"label": "Firefox-Other"}); len(c["items"].([]any)) != 0 {
		t.Fatal("other browser's bookmarks must not show")
	}
	if f := e.call("guide_find", map[string]any{"sourceUrl": "bookmarks://Edge-Test/Bookmarks bar/Recipes"}); int64(f["guideId"].(float64)) != id {
		t.Fatalf("guide_find: %v", f)
	}
	// Deleting the guide keeps the pages but drops the topic from search.
	e.call("guide_delete", map[string]any{"id": id})
	if res := e.results("search", map[string]any{"q": "recipes"}); len(res) != 0 {
		t.Fatalf("topic should be gone: %d", len(res))
	}
	var n int
	e.s.qr("SELECT COUNT(*) FROM pages").Scan(&n)
	if n != 4 { // A, B, B2 (after Update bookmark), C
		t.Fatalf("pages should stay: %d", n)
	}
}

func TestMigrationV1ToV2(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "v1.db")
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{migrations[1], "PRAGMA user_version = 1",
		`INSERT INTO pages(id,url_norm,url,domain,title,created_at,updated_at) VALUES(1,'https://a.example.test/','https://a.example.test/','a.example.test','Synthetic page',1,1)`,
		`INSERT INTO page_fts(rowid,title,url,note,keywords,body) VALUES(1,'Synthetic page','https://a.example.test/','','','zebra text')`,
		`INSERT INTO snapshots(page_id,captured_at,trigger,text_hash,text) VALUES(1,1,'load','h','zebra text')`} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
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
	if v != schemaVersion {
		t.Fatalf("user_version %d", v)
	}
	h := NewHandler(s)
	res, _, err := h.runSearch("zebra", 10, 0)
	if err != nil || len(res) != 1 {
		t.Fatalf("search after migration: %v %d", err, len(res))
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "backups", "tabitis-pre-migrate-v1-*.db"))
	if len(matches) != 1 {
		t.Fatalf("pre-migration backup missing: %v", matches)
	}
}

// v2 -> v3: Confluence pages that differ only by title slug are merged (E05b).
func TestMigrationV2MergesConfluenceSlugs(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "v2.db")
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		t.Fatal(err)
	}
	const oldU = "https://wiki.example.test/wiki/spaces/TPD/pages/123/Old+Title"
	const newU = "https://wiki.example.test/wiki/spaces/TPD/pages/123/New+Title"
	for _, q := range []string{migrations[1], migrations[2], "PRAGMA user_version = 2",
		`INSERT INTO pages(id,url_norm,url,domain,title,open_count,restored_count,first_opened,last_opened,last_activity,note,created_at,updated_at)
		 VALUES(1,'` + oldU + `','` + oldU + `','wiki.example.test','Old title',49,1,100,200,200,'old note',1,1)`,
		`INSERT INTO pages(id,url_norm,url,domain,title,open_count,restored_count,first_opened,last_opened,last_activity,created_at,updated_at)
		 VALUES(2,'` + newU + `','` + newU + `','wiki.example.test','New title',5,3,150,900,900,2,2)`,
		`INSERT INTO visits(page_id,at,browser,kind) VALUES(1,100,'B','open'),(2,900,'B','open')`,
		`INSERT INTO snapshots(page_id,captured_at,trigger,text_hash,text) VALUES(1,100,'blur','same','same text'),(2,900,'blur','same','same text'),(2,950,'blur','h2','zebra otel01')`,
		`INSERT INTO rules(scope,key,level,created_at) VALUES('page','` + oldU + `','title',1)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var n, opens, restored, visits, snaps int
	var url, title, note string
	var first, last int64
	s.qr("SELECT COUNT(*) FROM pages").Scan(&n)
	s.qr("SELECT url,title,open_count,restored_count,first_opened,last_opened,note FROM pages").Scan(&url, &title, &opens, &restored, &first, &last, &note)
	s.qr("SELECT COUNT(*) FROM visits").Scan(&visits)
	s.qr("SELECT COUNT(*) FROM snapshots").Scan(&snaps)
	if n != 1 || url != newU || title != "New title" || opens != 54 || restored != 4 || first != 100 || last != 900 || note != "old note" || visits != 2 || snaps != 2 {
		t.Fatalf("merge: n=%d url=%s title=%s opens=%d restored=%d first=%d last=%d note=%q visits=%d snaps=%d", n, url, title, opens, restored, first, last, note, visits, snaps)
	}
	var key string
	s.qr("SELECT key FROM rules WHERE scope='page'").Scan(&key)
	if key != "https://wiki.example.test/wiki/spaces/TPD/pages/123" {
		t.Fatalf("rule key %q", key)
	}
	h := NewHandler(s)
	res, _, err := h.runSearch("otel01", 10, 0)
	if err != nil || len(res) != 1 {
		t.Fatalf("search after merge: %v %d", err, len(res))
	}
}

// G18: opening a "needs sign-in" link yourself, signed in, clears it.
func TestSignedInVisitClearsNeedsLogin(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	it := itemByText(e.guide(id), "Widget Architecture")
	e.call("guide_item_status", map[string]any{"itemId": it.ID, "status": "needs-login"})
	// A guide-import capture or a short page (an in-app sign-in prompt) doesn't count.
	e.call("capture", map[string]any{"url": it.URL, "title": "Sign in", "text": "Sign in to continue",
		"trigger": "load", "visit": "open", "browser": "B"})
	if got := itemByText(e.guide(id), "Widget Architecture").Status; got != "needs-login" {
		t.Fatalf("short page cleared it: %q", got)
	}
	e.call("capture", map[string]any{"url": it.URL, "title": "Arch", "text": strings.Repeat("architecture detail ", 20),
		"trigger": "load", "visit": "guide-import", "browser": "B"})
	if got := itemByText(e.guide(id), "Widget Architecture").Status; got != "needs-login" {
		t.Fatalf("guide-import capture cleared it: %q", got)
	}
	e.call("capture", map[string]any{"url": it.URL, "title": "Arch", "text": strings.Repeat("architecture detail ", 20),
		"trigger": "blur", "visit": "none", "browser": "B"})
	if got := itemByText(e.guide(id), "Widget Architecture").Status; got != "ok" {
		t.Fatalf("signed-in visit should clear it, got %q", got)
	}
}

// G21: a capture-window "needs sign-in" doesn't override a recent signed-in visit.
func TestNeedsLoginAfterSignedInVisitStaysOK(t *testing.T) {
	e := newEnv(t)
	id := e.createFixture()
	it := itemByText(e.guide(id), "Widget Architecture")
	e.call("capture", map[string]any{"url": it.URL, "title": "Arch", "text": strings.Repeat("architecture detail ", 20),
		"trigger": "load", "visit": "open", "browser": "B"})
	r := e.call("guide_item_status", map[string]any{"itemId": it.ID, "status": "needs-login"})
	if r["status"] != "ok" || itemByText(e.guide(id), "Widget Architecture").Status != "ok" {
		t.Fatalf("recent signed-in visit should win, got %v", r["status"])
	}
	other := itemByText(e.guide(id), "Old spec")
	if r := e.call("guide_item_status", map[string]any{"itemId": other.ID, "status": "needs-login"}); r["status"] != "needs-login" {
		t.Fatalf("never seen: want needs-login, got %v", r["status"])
	}
}
