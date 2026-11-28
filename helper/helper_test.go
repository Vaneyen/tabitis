package main

// All test content is synthetic (docs/08 rule 2).

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type tenv struct {
	t   *testing.T
	s   *Store
	h   *Handler
	now time.Time
}

func newEnv(t *testing.T) *tenv {
	t.Helper()
	dir := t.TempDir()
	s, err := OpenStore(filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	e := &tenv{t: t, s: s, now: time.Date(2026, 11, 26, 12, 0, 0, 0, time.Local)}
	s.Now = func() time.Time { return e.now }
	e.h = NewHandler(s)
	return e
}

func (e *tenv) call(typ string, data any) map[string]any {
	e.t.Helper()
	m, err := e.try(typ, data)
	if err != nil {
		e.t.Fatalf("%s: %v", typ, err)
	}
	return m
}

func (e *tenv) try(typ string, data any) (map[string]any, error) {
	raw, _ := json.Marshal(data)
	resp := e.h.Handle(Request{V: 1, ID: json.RawMessage(`"1"`), Type: typ, Data: raw})
	if !resp.OK {
		return nil, resp.Error
	}
	b, _ := json.Marshal(resp.Data)
	var m map[string]any
	json.Unmarshal(b, &m)
	return m, nil
}

func (e *tenv) results(typ string, data any) []map[string]any {
	e.t.Helper()
	m := e.call(typ, data)
	var out []map[string]any
	for _, r := range m["results"].([]any) {
		out = append(out, r.(map[string]any))
	}
	return out
}

func ms(t time.Time) int64 { return t.UnixMilli() }

// ---------- normalisation ----------

func TestNormalize(t *testing.T) {
	cases := []struct{ in, norm, clean, domain string }{
		{"https://WWW.Example.com:443/a/b/?utm_source=x&b=2&a=1#section", "https://example.com/a/b?a=1&b=2", "https://www.example.com/a/b/?b=2&a=1", "example.com"},
		{"http://example.com", "http://example.com/", "http://example.com/", "example.com"},
		{"https://app.test/#/board/7?x=1", "https://app.test/#/board/7?x=1", "https://app.test/#/board/7?x=1", "app.test"},
		{"https://x.test/p?fbclid=abc&gclid=1", "https://x.test/p", "https://x.test/p", "x.test"},
		{"https://x.test:8443/p", "https://x.test:8443/p", "https://x.test:8443/p", "x.test"},
		{"https://wiki.example.test/wiki/spaces/TPD/pages/123/Old+Title", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123/Old+Title", "wiki.example.test"},
		{"https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "wiki.example.test"},
		{"https://wiki.example.test/wiki/spaces/TPD/pages/123/T?xpis=abc&atlOrigin=x&additional_analytics=queryHash---1&search_id=s&atl_f=PAGETREE&rovoJourneyId=r", "https://wiki.example.test/wiki/spaces/TPD/pages/123", "https://wiki.example.test/wiki/spaces/TPD/pages/123/T", "wiki.example.test"},
		{"https://wiki.example.test/wiki/spaces/TPD/pages/edit-v2/123", "https://wiki.example.test/wiki/spaces/TPD/pages/edit-v2/123", "https://wiki.example.test/wiki/spaces/TPD/pages/edit-v2/123", "wiki.example.test"},
	}
	for _, c := range cases {
		n, err := normalizeURL(c.in)
		if err != nil {
			t.Fatalf("%s: %v", c.in, err)
		}
		if n.Norm != c.norm || n.Clean != c.clean || n.Domain != c.domain {
			t.Errorf("%s:\n got  %+v\n want norm=%s clean=%s domain=%s", c.in, n, c.norm, c.clean, c.domain)
		}
	}
	for _, bad := range []string{"chrome://settings", "about:blank", "file:///c:/x", "edge://newtab", "moz-extension://x/y", "data:text/html,hi", ""} {
		if _, err := normalizeURL(bad); err == nil {
			t.Errorf("%q should be rejected", bad)
		}
	}
	if !isSearchPage("https://www.google.ca/search?q=go+sqlite") || isSearchPage("https://www.google.ca/maps") {
		t.Error("search page detection")
	}
}

// ---------- capture & visits ----------

func TestCaptureVisitsAndSnapshots(t *testing.T) {
	e := newEnv(t)
	u := "https://docs.test/guide?utm_campaign=z"
	r := e.call("capture", map[string]any{"url": u, "title": "Guide", "text": "alpha bravo charlie", "trigger": "load",
		"visit": "open", "at": ms(e.now), "browser": "Edge-Work", "summary": "A guide"})
	if r["visitCounted"] != true || r["snapshotStored"] != true {
		t.Fatalf("first capture: %v", r)
	}
	// blur with same text: no new snapshot, no visit, but dwell added
	r = e.call("capture", map[string]any{"url": "https://docs.test/guide", "text": "alpha bravo charlie", "trigger": "blur",
		"visit": "none", "at": ms(e.now) + 1000, "browser": "Edge-Work", "dwellMs": 45000})
	if r["snapshotStored"] != false || r["visitCounted"] != false {
		t.Fatalf("dup blur: %v", r)
	}
	// restored load
	e.call("capture", map[string]any{"url": u, "visit": "restored", "at": ms(e.now) + 2000, "browser": "Edge-Work"})
	// 7 changing snapshots -> capped at 5
	for i := 0; i < 7; i++ {
		e.call("capture", map[string]any{"url": u, "text": "version " + string(rune('a'+i)) + " delta echo", "trigger": "periodic",
			"visit": "none", "at": ms(e.now) + int64(3000+i), "browser": "Edge-Work"})
	}
	var opens, restored, dwell, snaps int64
	e.s.qr("SELECT open_count, restored_count, dwell_ms FROM pages").Scan(&opens, &restored, &dwell)
	e.s.qr("SELECT COUNT(*) FROM snapshots").Scan(&snaps)
	if opens != 1 || restored != 1 || dwell != 45000 || snaps != 5 {
		t.Fatalf("opens=%d restored=%d dwell=%d snaps=%d", opens, restored, dwell, snaps)
	}
	var visits int64
	e.s.qr("SELECT COUNT(*) FROM visits").Scan(&visits)
	if visits != 2 {
		t.Fatalf("visits=%d want 2 (open+restored)", visits)
	}
	// oldest text dropped from search, newest present
	if n := len(e.results("search", map[string]any{"q": "alpha"})); n != 0 {
		t.Errorf("alpha should be gone after 5-version cap, got %d", n)
	}
	if n := len(e.results("search", map[string]any{"q": "version"})); n != 1 {
		t.Errorf("version search got %d", n)
	}
	if _, err := e.try("capture", map[string]any{"url": "chrome://history"}); err == nil {
		t.Error("internal page should be rejected")
	}
}

func TestTextCapAndUTF8(t *testing.T) {
	e := newEnv(t)
	big := strings.Repeat("é", 80*1024) // 160 KB
	e.call("capture", map[string]any{"url": "https://big.test/", "text": big, "visit": "open", "browser": "b"})
	var n int
	var txt string
	e.s.qr("SELECT length(CAST(text AS BLOB)), text FROM snapshots").Scan(&n, &txt)
	if n > maxTextBytes || !strings.HasSuffix(txt, "é") {
		t.Fatalf("cap failed: %d bytes", n)
	}
}

// ---------- search ----------

func seed(e *tenv) {
	day := 24 * time.Hour
	pages := []struct {
		url, title, text, browser string
		ago                       time.Duration
		opens                     int
	}{
		{"https://blog.test/pooling", "Connection pooling in Go", "database connection pooling explained with pgx", "Edge-Work", 1 * day, 5},
		{"https://news.test/old", "Old pooling article", "connection pooling for mainframes", "Firefox", 300 * day, 1},
		{"https://wiki.test/otel", "OpenTelemetry collector", "collector pipelines receivers exporters", "Chrome", 2 * day, 2},
		{"https://shop.test/kettle", "Kettle", "stainless kettle 1.7L", "Brave", 10 * day, 1},
	}
	for _, p := range pages {
		at := ms(e.now.Add(-p.ago))
		for i := 0; i < p.opens; i++ {
			e.call("capture", map[string]any{"url": p.url, "title": p.title, "text": p.text, "visit": "open", "at": at + int64(i), "browser": p.browser})
		}
	}
}

func TestSearchRankingAndOperators(t *testing.T) {
	e := newEnv(t)
	seed(e)
	r := e.results("search", map[string]any{"q": "pooling"})
	if len(r) != 2 || r[0]["url"] != "https://blog.test/pooling" {
		t.Fatalf("ranking: %v", r)
	}
	if sn := r[0]["snippet"].(string); !strings.Contains(sn, "\u0002") || !strings.Contains(sn, "pgx") {
		t.Errorf("snippet markers missing: %q", r[0]["snippet"])
	}
	if r := e.results("search", map[string]any{"q": "pool"}); len(r) != 2 {
		t.Errorf("prefix match on last token: %d", len(r))
	}
	if r := e.results("search", map[string]any{"q": "pooling site:news.test"}); len(r) != 1 || r[0]["url"] != "https://news.test/old" {
		t.Errorf("site: %v", r)
	}
	if r := e.results("search", map[string]any{"q": "browser:edge"}); len(r) != 1 {
		t.Errorf("browser: %d", len(r))
	}
	if r := e.results("search", map[string]any{"q": "pooling before:2026-02-15"}); len(r) != 1 {
		t.Errorf("before: %d", len(r))
	}
	if r := e.results("search", map[string]any{"q": "after:2026-11-20"}); len(r) != 2 {
		t.Errorf("after: %d", len(r))
	}
	if r := e.results("search", map[string]any{"q": `"connection pooling" mainframes`}); len(r) != 1 {
		t.Errorf("phrase: %d", len(r))
	}
	// FTS syntax characters must not error (S01)
	for _, q := range []string{`"unclosed`, `a AND OR NOT`, `(*)`, `-`, `col:val`, `NEAR(x y)`, `'`, `"" ""`} {
		if _, err := e.try("search", map[string]any{"q": q}); err != nil {
			t.Errorf("query %q errored: %v", q, err)
		}
	}
	// Bookmark + has:note + is:bookmarked
	e.call("bookmark", map[string]any{"url": "https://shop.test/kettle", "event": "added", "folder": "Home", "at": ms(e.now)})
	e.call("note", map[string]any{"url": "https://wiki.test/otel", "note": "needed for the ADR"})
	if r := e.results("search", map[string]any{"q": "is:bookmarked"}); len(r) != 1 || r[0]["bookmarkedAt"] == nil {
		t.Errorf("is:bookmarked: %v", r)
	}
	if r := e.results("search", map[string]any{"q": "adr"}); len(r) != 1 {
		t.Errorf("note search: %d", len(r))
	}
	e.call("bookmark", map[string]any{"url": "https://shop.test/kettle", "event": "removed", "at": ms(e.now) + 5})
	if r := e.results("search", map[string]any{"q": "is:bookmarked"}); len(r) != 0 {
		t.Errorf("removed bookmark still listed")
	}
	if r := e.results("search", map[string]any{"q": "has:note"}); len(r) != 1 {
		t.Errorf("has:note: %d", len(r))
	}
	// empty query = recent
	if r := e.results("search", map[string]any{"q": ""}); len(r) != 4 {
		t.Errorf("empty query: %d", len(r))
	}
	if r := e.results("frequent", map[string]any{}); len(r) != 1 || r[0]["url"] != "https://blog.test/pooling" {
		t.Errorf("frequent: %v", r)
	}
}

// ---------- rules, policy, flagged ----------

func TestPolicyAndFlagged(t *testing.T) {
	e := newEnv(t)
	pol := func(u string) string { return e.call("policy", map[string]any{"url": u})["level"].(string) }
	if pol("https://anything.test/") != "full" || pol("edge://settings") != "reject" {
		t.Fatal("defaults")
	}
	e.call("rule_set", map[string]any{"scope": "site", "key": "mail.test", "level": "ignore"})
	e.call("rule_set", map[string]any{"scope": "site", "key": "inbox.mail.test", "level": "title"})
	e.call("rule_set", map[string]any{"scope": "page", "key": "https://inbox.mail.test/ok?utm_source=a", "level": "full"})
	if pol("https://www.mail.test/x") != "ignore" || pol("https://inbox.mail.test/y") != "title" || pol("https://inbox.mail.test/ok") != "full" {
		t.Error("rule precedence")
	}

	f := e.call("flag", map[string]any{"urlStripped": "https://clinic.test/patient/view?id=1#top", "reasons": []string{"dob", "evil value 123"}, "browser": "Edge-Work"})
	e.call("flag", map[string]any{"urlStripped": "https://clinic.test/patient/view", "reasons": []string{"sin"}, "browser": "Edge-Work"})
	items := e.call("flagged_list", map[string]any{})["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("flagged items %d", len(items))
	}
	it := items[0].(map[string]any)
	if it["urlStripped"] != "https://clinic.test/patient/view" || it["seenCount"].(float64) != 2 {
		t.Errorf("flag row: %v", it)
	}
	rs := it["reasons"].([]any)
	if len(rs) != 2 || rs[0] != "dob" || rs[1] != "sin" {
		t.Errorf("reasons should be whitelisted category names only: %v", rs)
	}
	var pages int64
	e.s.qr("SELECT COUNT(*) FROM pages").Scan(&pages)
	if pages != 0 {
		t.Error("flag must not create a page or visit (C03)")
	}
	id := f["flagId"]
	res := e.call("flag_resolve", map[string]any{"id": id, "action": "allow_page"})
	if res["reopenUrl"] != "https://clinic.test/patient/view" || pol("https://clinic.test/patient/view") != "allow_pii" {
		t.Errorf("allow_page: %v", res)
	}
	if len(e.call("flagged_list", map[string]any{})["items"].([]any)) != 0 {
		t.Error("resolved item still pending")
	}
	// masked URL reopens site root
	f2 := e.call("flag", map[string]any{"urlStripped": "https://clinic.test/p/_masked_", "reasons": []string{"url_id"}})
	res = e.call("flag_resolve", map[string]any{"id": f2["flagId"], "action": "allow_site"})
	if res["reopenUrl"] != "https://clinic.test/" {
		t.Errorf("masked reopen: %v", res)
	}
	// dismissed re-queues on next flag
	f3 := e.call("flag", map[string]any{"urlStripped": "https://lab.test/r", "reasons": []string{"dob"}})
	e.call("flag_resolve", map[string]any{"id": f3["flagId"], "action": "dismiss"})
	e.call("flag", map[string]any{"urlStripped": "https://lab.test/r", "reasons": []string{"dob"}})
	if len(e.call("flagged_list", map[string]any{})["items"].([]any)) != 1 {
		t.Error("dismissed flag should re-queue")
	}
	// settings round trip
	exp := e.call("export_settings", map[string]any{})
	e2 := newEnv(t)
	imp := e2.call("import_settings", exp)
	if imp["imported"].(float64) < 4 {
		t.Errorf("import_settings: %v", imp)
	}
}

// ---------- forget, import, reconcile, status ----------

func TestForgetImportReconcileStatus(t *testing.T) {
	e := newEnv(t)
	seed(e)
	e.call("forget_page", map[string]any{"url": "https://shop.test/kettle"})
	if r := e.results("search", map[string]any{"q": "kettle"}); len(r) != 0 {
		t.Error("forget_page left search data")
	}
	e.call("forget_site", map[string]any{"domain": "blog.test"})
	if r := e.results("search", map[string]any{"q": "pgx"}); len(r) != 0 {
		t.Error("forget_site left search data")
	}

	imp := e.call("import_history", map[string]any{"items": []map[string]any{
		{"url": "https://hist.test/a", "title": "History A", "lastVisit": ms(e.now.Add(-48 * time.Hour)), "visitCount": 7},
		{"url": "https://wiki.test/otel", "title": "dup", "lastVisit": 1, "visitCount": 1},
		{"url": "about:blank"},
	}})
	if imp["imported"].(float64) != 1 {
		t.Errorf("import: %v", imp)
	}
	r := e.results("search", map[string]any{"q": "history"})
	if len(r) != 1 || r[0]["imported"] != true || r[0]["firstOpened"] != nil || r[0]["openCount"].(float64) != 7 {
		t.Errorf("imported row: %v", r)
	}
	if rec := e.results("recent", map[string]any{}); len(rec) != 2 {
		t.Errorf("recent should exclude imported-only pages, got %d", len(rec))
	}

	e.call("rule_set", map[string]any{"scope": "site", "key": "ignored.test", "level": "ignore"})
	e.call("flag", map[string]any{"urlStripped": "https://flagged.test/x", "reasons": []string{"dob"}, "at": ms(e.now)})
	rc := e.call("reconcile", map[string]any{"browser": "Chrome", "items": []map[string]any{
		{"url": "https://wiki.test/otel", "lastVisit": ms(e.now.Add(-48 * time.Hour))}, // captured
		{"url": "https://hist.test/a", "lastVisit": ms(e.now)},                         // imported but today's visit not seen
		{"url": "https://ignored.test/x", "lastVisit": ms(e.now)},
		{"url": "https://flagged.test/x?q=1", "lastVisit": ms(e.now)},
		{"url": "https://never.test/", "lastVisit": ms(e.now)},
		{"url": "chrome://newtab", "lastVisit": ms(e.now)},
		{"url": "https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.test%2F", "lastVisit": ms(e.now)}, // R05 hop
		{"url": "https://app.example.test/users/login?returnUrlOverride=%2Fdocs", "lastVisit": ms(e.now)},                    // R05 hop
	}})
	if rc["checked"].(float64) != 5 || rc["missed"].(float64) != 2 {
		t.Errorf("reconcile: %v", rc)
	}

	e.call("hello", map[string]any{"browser": "chrome", "label": "Chrome", "extVersion": "0.1.0"})
	st := e.call("status", map[string]any{})
	if st["pages"].(float64) < 2 || st["flaggedPending"].(float64) != 1 || len(st["installs"].([]any)) != 1 || len(st["reconcile"].([]any)) != 1 {
		t.Errorf("status: %v", st)
	}
}

// ---------- backups & corruption ----------

func TestBackupPruneAndRestore(t *testing.T) {
	e := newEnv(t)
	e.call("capture", map[string]any{"url": "https://keep.test/", "title": "Keep me", "text": "precious words", "visit": "open", "browser": "b"})
	if ok, _ := e.s.ClaimDailyBackup(); !ok {
		t.Fatal("first claim should succeed")
	}
	if ok, _ := e.s.ClaimDailyBackup(); ok {
		t.Fatal("second claim within 20h should be refused (H10)")
	}
	if err := e.s.RunBackup(); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(e.s.DataDir, "backups")
	if latestBackup(e.s.DataDir) == "" {
		t.Fatal("no backup written")
	}
	// prune: 40 fake daily files -> 7 daily + 4 weekly
	for i := 1; i <= 40; i++ {
		d := e.now.AddDate(0, 0, -i).Format("2006-01-02")
		os.WriteFile(filepath.Join(dir, "tabitis-"+d+".db"), []byte("x"), 0o600)
	}
	pruneBackups(dir)
	ents, _ := os.ReadDir(dir)
	if len(ents) != 11 {
		t.Errorf("after prune %d files, want 11", len(ents))
	}

	// corrupt the live DB, then reopen: should restore the newest backup
	path, dataDir := e.s.Path, e.s.DataDir
	for _, f := range ents { // keep only the real backup so restore uses it
		if !strings.Contains(f.Name(), e.now.Format("2006-01-02")) {
			os.Remove(filepath.Join(dir, f.Name()))
		}
	}
	e.s.Close()
	os.Remove(path + "-wal")
	os.Remove(path + "-shm")
	os.WriteFile(path, bytes.Repeat([]byte("garbage!"), 4096), 0o600)
	s2, err := OpenStore(path)
	if err != nil {
		t.Fatalf("reopen after corruption: %v", err)
	}
	defer s2.Close()
	h2 := NewHandler(s2)
	raw, _ := json.Marshal(map[string]any{"q": "precious"})
	resp := h2.Handle(Request{V: 1, Type: "search", Data: raw})
	b, _ := json.Marshal(resp.Data)
	if !resp.OK || !strings.Contains(string(b), "keep.test") {
		t.Fatalf("restored DB missing data: %s", b)
	}
	if s2.metaInt("restored_from_backup_at") == 0 {
		t.Error("restore not recorded for the status panel")
	}
	m, _ := filepath.Glob(filepath.Join(dataDir, "t.db.corrupt-*"))
	if len(m) == 0 {
		t.Error("corrupt file should be kept aside")
	}
}

// ---------- native messaging framing ----------

func TestServeRoundTrip(t *testing.T) {
	e := newEnv(t)
	var in bytes.Buffer
	for _, req := range []string{
		`{"v":1,"id":"a","type":"ping"}`,
		`{"v":1,"id":"b","type":"nope"}`,
		`not json`,
		`{"v":9,"id":"c","type":"ping"}`,
	} {
		writeFrame(&in, []byte(req))
	}
	var out bytes.Buffer
	if err := serve(&in, &out, e.h); err != nil {
		t.Fatal(err)
	}
	out0 := append([]byte(nil), out.Bytes()...)
	var got []Response
	for out.Len() > 0 {
		f, err := readFrame(&out)
		if err != nil {
			t.Fatal(err)
		}
		var r Response
		json.Unmarshal(f, &r)
		got = append(got, r)
	}
	if !bytes.Contains(out0, []byte(`"code":"unknown_type"`)) {
		t.Errorf("error JSON must use lowercase keys: %s", out0)
	}
	if len(got) != 4 || !got[0].OK || got[1].Error.Code != "unknown_type" || got[2].Error.Code != "bad_request" || got[3].Error.Code != "protocol" {
		t.Fatalf("responses: %+v", got)
	}
}

func TestKeywords(t *testing.T) {
	k := computeKeywords("Connection pooling", "the pool of connections; pooling pooling database database database the and", 3)
	if k != "pooling connection database" {
		t.Errorf("keywords: %q", k)
	}
}

func TestIsRedirectHop(t *testing.T) {
	hops := []string{
		"https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.test%2F&data=x",
		"https://teams.public.onecdn.static.microsoft/evergreen-assets/safelinks/2/atp-safelinks.html?url=x",
		"https://lucid.app/users/login?returnUrlOverride=%2Fdocuments",
		"https://idp.example.test/saml2/sso?SAMLRequest=abc&RelayState=x",
		"https://auth.example.test/oauth2/authorize?client_id=1&redirect_uri=https%3A%2F%2Fa.test",
		"https://example.test/signin?continue=%2Fhome",
	}
	for _, u := range hops {
		if !isRedirectHop(u) {
			t.Errorf("should be a hop: %s", u)
		}
	}
	pages := []string{
		"https://en.wikipedia.org/wiki/Login",                // sign-in word, no return param
		"https://example.test/blog?next=2",                   // return-ish param, no sign-in path
		"https://example.test/users/login",                   // sign-in page with no return param: a real page
		"https://outlook.office.com/mail/",                   // not Safe Links
		"https://teams.public.onecdn.static.microsoft/other", // same host, other path
		"not a url ::",
	}
	for _, u := range pages {
		if isRedirectHop(u) {
			t.Errorf("should NOT be a hop: %s", u)
		}
	}
}
