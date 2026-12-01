package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"sort"
	"strings"
	"time"
)

const (
	maxTextBytes      = 100 * 1024
	maxFTSBodyBytes   = 200 * 1024
	maxSnapshots      = 5
	minSignedInText   = 200 // G18: less than this may be a sign-in prompt drawn inside the app
	reconcileSlackMs  = 5 * 60 * 1000
	maxDwellPerMsg    = 24 * 60 * 60 * 1000
	protocolVersion   = 1
	minProtocol       = 0
	maxImportPerBatch = 500
)

// The helper versions independently of the extension (docs/06 D50): bump this
// only when the helper itself changes. If the extension then needs the newer
// helper, raise MIN_HELPER_VERSION in extension/src/lib/native.js too.
var helperVersion = "0.2.3"

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *apiError) Error() string { return e.Code + ": " + e.Message }
func badReq(msg string) error     { return &apiError{"bad_request", msg} }

// Handler maps message types to store operations.
type Handler struct {
	S        *Store
	OnBackup func() // called when a daily backup should run (async in production)
	handlers map[string]func(json.RawMessage) (any, error)
}

func NewHandler(s *Store) *Handler {
	h := &Handler{S: s}
	h.handlers = map[string]func(json.RawMessage) (any, error){
		"ping":            func(json.RawMessage) (any, error) { return map[string]bool{"pong": true}, nil },
		"hello":           h.hello,
		"policy":          h.policy,
		"capture":         h.capture,
		"flag":            h.flag,
		"viewed":          h.viewed,
		"bookmark":        h.bookmark,
		"import_history":  h.importHistory,
		"search":          h.search,
		"recent":          h.recent,
		"frequent":        h.frequent,
		"status":          h.status,
		"flagged_list":    h.flaggedList,
		"flag_resolve":    h.flagResolve,
		"rules_list":      h.rulesList,
		"rule_set":        h.ruleSet,
		"rule_delete":     h.ruleDelete,
		"forget_page":     h.forgetPage,
		"forget_site":     h.forgetSite,
		"note":            h.note,
		"reconcile":       h.reconcile,
		"export_settings": h.exportSettings,
		"import_settings": h.importSettings,
	}
	h.registerGuides()
	return h
}

type Request struct {
	V    int             `json:"v"`
	ID   json.RawMessage `json:"id"`
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

type Response struct {
	ID    json.RawMessage `json:"id"`
	OK    bool            `json:"ok"`
	Data  any             `json:"data,omitempty"`
	Error *apiError       `json:"error,omitempty"`
}

func (h *Handler) Handle(req Request) Response {
	resp := Response{ID: req.ID}
	if req.V < minProtocol || req.V > protocolVersion {
		resp.Error = &apiError{"protocol", "unsupported protocol version; update the helper or extension"}
		return resp
	}
	fn, ok := h.handlers[req.Type]
	if !ok {
		resp.Error = &apiError{"unknown_type", req.Type}
		return resp
	}
	if len(req.Data) == 0 {
		req.Data = json.RawMessage("{}")
	}
	data, err := fn(req.Data)
	if err != nil {
		var ae *apiError
		if errors.As(err, &ae) {
			resp.Error = ae
		} else {
			logf("%s failed: %s", req.Type, errCode(err))
			resp.Error = &apiError{"internal", errCode(err)}
		}
		return resp
	}
	resp.OK = true
	resp.Data = data
	return resp
}

func decode(raw json.RawMessage, v any) error {
	if err := json.Unmarshal(raw, v); err != nil {
		return badReq("invalid data: " + err.Error())
	}
	return nil
}

func hashText(t string) string {
	sum := sha256.Sum256([]byte(t))
	return hex.EncodeToString(sum[:16])
}

func truncateUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && (s[n]&0xC0) == 0x80 {
		n--
	}
	return s[:n]
}

// ---------- hello / policy ----------

func (h *Handler) hello(raw json.RawMessage) (any, error) {
	var in struct{ Browser, Label, ExtVersion string }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	now := h.S.nowMs()
	if in.Label != "" {
		_, err := h.S.ex(`INSERT INTO installs(label,browser,ext_version,first_seen,last_seen) VALUES(?,?,?,?,?)
			ON CONFLICT(label) DO UPDATE SET browser=excluded.browser, ext_version=excluded.ext_version, last_seen=excluded.last_seen`,
			in.Label, in.Browser, in.ExtVersion, now, now)
		if err != nil {
			return nil, err
		}
	}
	if claimed, _ := h.S.ClaimDailyBackup(); claimed && h.OnBackup != nil {
		h.OnBackup()
	}
	return map[string]any{
		"helperVersion": helperVersion, "protocol": protocolVersion, "schema": schemaVersion,
		"installedAt": h.S.metaInt("installed_at"),
	}, nil
}

// levelFor returns the capture level for a normalised URL: page rule beats
// site rule; the most specific (longest) site rule wins.
func (h *Handler) levelFor(n NormURL) (string, error) {
	var lvl string
	err := h.S.qr("SELECT level FROM rules WHERE scope='page' AND key=?", n.Norm).Scan(&lvl)
	if err == nil {
		return lvl, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	rows, err := h.S.qs("SELECT key, level FROM rules WHERE scope='site'")
	if err != nil {
		return "", err
	}
	defer rows.Close()
	best, bestLen := "full", -1
	for rows.Next() {
		var k, l string
		rows.Scan(&k, &l)
		if domainMatches(n.Domain, k) && len(k) > bestLen {
			best, bestLen = l, len(k)
		}
	}
	return best, rows.Err()
}

func (h *Handler) policy(raw json.RawMessage) (any, error) {
	var in struct{ URL string }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return map[string]string{"level": "reject"}, nil
	}
	lvl, err := h.levelFor(n)
	if err != nil {
		return nil, err
	}
	cat := "page"
	if isSearchPage(n.Clean) {
		cat = "search"
	}
	return map[string]string{"level": lvl, "urlNorm": n.Norm, "category": cat}, nil
}

// ---------- capture ----------

type captureIn struct {
	URL      string `json:"url"`
	Title    string `json:"title"`
	Text     string `json:"text"`
	Summary  string `json:"summary"`
	Trigger  string `json:"trigger"`
	Visit    string `json:"visit"`
	At       int64  `json:"at"`
	Browser  string `json:"browser"`
	TabKey   string `json:"tabKey"`
	DwellMs  int64  `json:"dwellMs"`
	Category string `json:"category"`
	// Confluence/Jira creator and created date (D53). Optional.
	SourceKind    string `json:"sourceKind"`
	SourceAuthor  string `json:"sourceAuthor"`
	SourceCreated int64  `json:"sourceCreated"`
}

// upsertPage returns the page id for n, creating the row if needed.
func (h *Handler) upsertPage(n NormURL, title string, now int64) (int64, bool, error) {
	var id int64
	err := h.S.qr("SELECT id FROM pages WHERE url_norm=?", n.Norm).Scan(&id)
	if err == nil {
		return id, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}
	cat := "page"
	if isSearchPage(n.Clean) {
		cat = "search"
	}
	res, err := h.S.ex(`INSERT INTO pages(url_norm,url,domain,title,category,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`,
		n.Norm, n.Clean, n.Domain, title, cat, now, now)
	if err != nil {
		return 0, false, err
	}
	id, err = res.LastInsertId()
	return id, true, err
}

func (h *Handler) capture(raw json.RawMessage) (any, error) {
	var in captureIn
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return nil, badReq("url must be http(s)")
	}
	if in.At == 0 {
		in.At = h.S.nowMs()
	}
	if in.Trigger == "" {
		in.Trigger = "load"
	}
	if in.DwellMs < 0 || in.DwellMs > maxDwellPerMsg {
		in.DwellMs = 0
	}
	in.Text = truncateUTF8(strings.TrimSpace(in.Text), maxTextBytes)
	in.Title = truncateUTF8(strings.TrimSpace(in.Title), 1000)
	in.Summary = truncateUTF8(strings.TrimSpace(in.Summary), 1000)

	var pageID int64
	stored, counted := false, false
	err = h.S.tx(func() error {
		id, created, err := h.upsertPage(n, in.Title, in.At)
		if err != nil {
			return err
		}
		pageID = id
		set := []string{"url=?", "last_browser=?", "updated_at=?", "last_activity=MAX(COALESCE(last_activity,0),?)"}
		args := []any{n.Clean, in.Browser, in.At, in.At}
		if in.Title != "" {
			set = append(set, "title=?")
			args = append(args, in.Title)
		}
		if in.Summary != "" {
			set = append(set, "summary=?")
			args = append(args, in.Summary)
		}
		if in.Category == "login" || in.Category == "search" {
			set = append(set, "category=?")
			args = append(args, in.Category)
		}
		if in.DwellMs > 0 {
			set = append(set, "dwell_ms=dwell_ms+?")
			args = append(args, in.DwellMs)
		}
		if in.SourceKind == "confluence" || in.SourceKind == "jira" {
			set = append(set, "source_kind=?")
			args = append(args, in.SourceKind)
			if a := truncateUTF8(strings.TrimSpace(in.SourceAuthor), 200); a != "" {
				set = append(set, "source_author=?")
				args = append(args, a)
			}
			if in.SourceCreated > 0 {
				set = append(set, "source_created=?")
				args = append(args, in.SourceCreated)
			}
		}
		switch in.Visit {
		case "open":
			set = append(set, "open_count=open_count+1", "last_opened=?", "first_opened=COALESCE(first_opened,?)",
				"last_viewed=MAX(COALESCE(last_viewed,0),?)", "imported=0")
			args = append(args, in.At, in.At, in.At)
			counted = true
		case "restored":
			set = append(set, "restored_count=restored_count+1", "first_opened=COALESCE(first_opened,?)", "imported=0")
			args = append(args, in.At)
		case "guide-import":
			// D39: captured by a guide or bookmark import, not opened by hand.
		}
		args = append(args, id)
		if _, err := h.S.ex("UPDATE pages SET "+strings.Join(set, ",")+" WHERE id=?", args...); err != nil {
			return err
		}
		if in.Visit == "open" || in.Visit == "restored" || in.Visit == "guide-import" {
			if _, err := h.S.ex("INSERT INTO visits(page_id,at,browser,kind,tab_key) VALUES(?,?,?,?,?)",
				id, in.At, in.Browser, in.Visit, in.TabKey); err != nil {
				return err
			}
		}
		if in.Text != "" {
			hash := hashText(in.Text)
			var last string
			h.S.qr("SELECT text_hash FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC LIMIT 1", id).Scan(&last)
			if last != hash {
				if _, err := h.S.ex("INSERT INTO snapshots(page_id,captured_at,trigger,browser,text_hash,text) VALUES(?,?,?,?,?,?)",
					id, in.At, in.Trigger, in.Browser, hash, in.Text); err != nil {
					return err
				}
				if _, err := h.S.ex(`DELETE FROM snapshots WHERE page_id=? AND id NOT IN
					(SELECT id FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC LIMIT ?)`, id, id, maxSnapshots); err != nil {
					return err
				}
				title := in.Title
				if title == "" {
					h.S.qr("SELECT title FROM pages WHERE id=?", id).Scan(&title)
				}
				if _, err := h.S.ex("UPDATE pages SET keywords=?, imported=0 WHERE id=?", computeKeywords(title, in.Text, 8), id); err != nil {
					return err
				}
				stored = true
			}
		}
		// G18: you opened a "needs sign-in" guide link yourself and it showed
		// the real page, so the link works for you now.
		if in.Visit != "guide-import" && in.Category != "login" && len(in.Text) >= minSignedInText {
			if _, err := h.S.ex(`UPDATE pages SET seen_real_at=MAX(COALESCE(seen_real_at,0),?) WHERE id=?`, in.At, id); err != nil {
				return err
			}
			if _, err := h.S.ex(`UPDATE guide_items SET status='ok',status_at=? WHERE page_id=? AND status='needs-login'`, in.At, id); err != nil {
				return err
			}
		}
		if stored || created || in.Title != "" {
			return h.refreshFTS(id)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"pageId": pageID, "snapshotStored": stored, "visitCounted": counted}, nil
}

// refreshFTS rebuilds the search row for a page.
func (h *Handler) refreshFTS(id int64) error { return h.S.refreshFTS(id) }

// ---------- flagged (PII/PHI review queue) ----------

func (h *Handler) flag(raw json.RawMessage) (any, error) {
	var in struct {
		URLStripped string   `json:"urlStripped"`
		Reasons     []string `json:"reasons"`
		At          int64    `json:"at"`
		Browser     string   `json:"browser"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	stripped, domain, err := stripURL(in.URLStripped) // defensive: re-strip
	if err != nil {
		return nil, badReq("url must be http(s)")
	}
	if in.At == 0 {
		in.At = h.S.nowMs()
	}
	var id int64
	err = h.S.tx(func() error {
		var reasons, status string
		e := h.S.qr("SELECT id, reasons, status FROM flagged WHERE url_stripped=?", stripped).Scan(&id, &reasons, &status)
		if errors.Is(e, sql.ErrNoRows) {
			res, err := h.S.ex(`INSERT INTO flagged(url_stripped,domain,reasons,first_seen,last_seen,browser) VALUES(?,?,?,?,?,?)`,
				stripped, domain, mergeReasons("", in.Reasons), in.At, in.At, in.Browser)
			if err != nil {
				return err
			}
			id, err = res.LastInsertId()
			return err
		} else if e != nil {
			return e
		}
		if status == "dismissed" {
			status = "pending"
		}
		_, err := h.S.ex(`UPDATE flagged SET reasons=?, last_seen=MAX(last_seen,?), seen_count=seen_count+1, browser=?, status=? WHERE id=?`,
			mergeReasons(reasons, in.Reasons), in.At, in.Browser, status, id)
		return err
	})
	if err != nil {
		return nil, err
	}
	return map[string]int64{"flagId": id}, nil
}

var allowedReasons = map[string]bool{"sin": true, "bc_phn": true, "on_hcn": true, "ab_phn": true, "labelled_id": true,
	"dob": true, "clinical": true, "url_param": true, "url_id": true}

// mergeReasons keeps only known category names, so a buggy or hostile caller
// can't smuggle values into the database through this field.
func mergeReasons(existing string, add []string) string {
	set := map[string]bool{}
	for _, r := range strings.Split(existing, ",") {
		if allowedReasons[r] {
			set[r] = true
		}
	}
	for _, r := range add {
		if allowedReasons[r] {
			set[r] = true
		}
	}
	var out []string
	for r := range set {
		out = append(out, r)
	}
	sort.Strings(out)
	return strings.Join(out, ",")
}

func (h *Handler) flaggedList(raw json.RawMessage) (any, error) {
	rows, err := h.S.qs(`SELECT id,url_stripped,domain,reasons,first_seen,last_seen,seen_count,browser FROM flagged
		WHERE status='pending' ORDER BY last_seen DESC LIMIT 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, fs, ls, sc int64
		var u, d, r, b string
		if err := rows.Scan(&id, &u, &d, &r, &fs, &ls, &sc, &b); err != nil {
			return nil, err
		}
		items = append(items, map[string]any{"id": id, "urlStripped": u, "domain": d, "reasons": strings.Split(r, ","),
			"firstSeen": fs, "lastSeen": ls, "seenCount": sc, "browser": b})
	}
	return map[string]any{"items": items}, rows.Err()
}

const maskToken = "_masked_"

func (h *Handler) flagResolve(raw json.RawMessage) (any, error) {
	var in struct {
		ID     int64  `json:"id"`
		Action string `json:"action"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	var u, domain string
	if err := h.S.qr("SELECT url_stripped, domain FROM flagged WHERE id=?", in.ID).Scan(&u, &domain); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &apiError{"not_found", "no such flagged page"}
		}
		return nil, err
	}
	now := h.S.nowMs()
	reopen := u
	if strings.Contains(u, maskToken) {
		if i := strings.Index(u[len("https://"):], "/"); i >= 0 {
			reopen = u[:len("https://")+i+1]
		}
	}
	err := h.S.tx(func() error {
		var status string
		switch in.Action {
		case "allow_page":
			n, err := normalizeURL(u)
			if err != nil {
				return err
			}
			if err := h.setRule("page", n.Norm, "allow_pii", now); err != nil {
				return err
			}
			status = "allowed_page"
		case "allow_site":
			if err := h.setRule("site", domain, "allow_pii", now); err != nil {
				return err
			}
			status = "allowed_site"
		case "ignore_site":
			if err := h.setRule("site", domain, "ignore", now); err != nil {
				return err
			}
			status = "ignored_site"
		case "dismiss":
			status = "dismissed"
		default:
			return badReq("unknown action")
		}
		_, err := h.S.ex("UPDATE flagged SET status=? WHERE id=?", status, in.ID)
		return err
	})
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	if in.Action == "allow_page" || in.Action == "allow_site" {
		out["reopenUrl"] = reopen
	}
	return out, nil
}

// ---------- rules ----------

func (h *Handler) setRule(scope, key, level string, now int64) error {
	_, err := h.S.ex(`INSERT INTO rules(scope,key,level,created_at) VALUES(?,?,?,?)
		ON CONFLICT(scope,key) DO UPDATE SET level=excluded.level`, scope, key, level, now)
	return err
}

func (h *Handler) rulesList(json.RawMessage) (any, error) {
	rows, err := h.S.qs("SELECT id,scope,key,level FROM rules ORDER BY scope,key")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id int64
		var sc, k, l string
		rows.Scan(&id, &sc, &k, &l)
		out = append(out, map[string]any{"id": id, "scope": sc, "key": k, "level": l})
	}
	return map[string]any{"rules": out}, rows.Err()
}

func ruleKey(scope, key string) (string, error) {
	key = strings.TrimSpace(key)
	if scope == "page" {
		n, err := normalizeURL(key)
		if err != nil {
			return "", badReq("page rule needs an http(s) url")
		}
		return n.Norm, nil
	}
	if strings.Contains(key, "://") {
		n, err := normalizeURL(key)
		if err != nil {
			return "", badReq("bad site")
		}
		return n.Domain, nil
	}
	key = strings.TrimPrefix(strings.ToLower(key), "www.")
	if key == "" || strings.ContainsAny(key, "/ ") {
		return "", badReq("bad site")
	}
	return key, nil
}

func (h *Handler) ruleSet(raw json.RawMessage) (any, error) {
	var in struct{ Scope, Key, Level string }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if in.Scope != "site" && in.Scope != "page" {
		return nil, badReq("scope must be site or page")
	}
	switch in.Level {
	case "full", "title", "ignore", "allow_pii":
	default:
		return nil, badReq("bad level")
	}
	key, err := ruleKey(in.Scope, in.Key)
	if err != nil {
		return nil, err
	}
	if err := h.setRule(in.Scope, key, in.Level, h.S.nowMs()); err != nil {
		return nil, err
	}
	var id int64
	h.S.qr("SELECT id FROM rules WHERE scope=? AND key=?", in.Scope, key).Scan(&id)
	return map[string]int64{"id": id}, nil
}

func (h *Handler) ruleDelete(raw json.RawMessage) (any, error) {
	var in struct{ ID int64 }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	_, err := h.S.ex("DELETE FROM rules WHERE id=?", in.ID)
	return map[string]any{}, err
}

func (h *Handler) exportSettings(json.RawMessage) (any, error) {
	r, err := h.rulesList(nil)
	if err != nil {
		return nil, err
	}
	rules := r.(map[string]any)["rules"].([]map[string]any)
	for _, x := range rules {
		delete(x, "id")
	}
	return map[string]any{"format": "tabitis-settings", "version": 1, "rules": rules}, nil
}

func (h *Handler) importSettings(raw json.RawMessage) (any, error) {
	var in struct {
		Format string
		Rules  []struct{ Scope, Key, Level string }
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if in.Format != "tabitis-settings" {
		return nil, badReq("not a tabitis settings file")
	}
	n := 0
	now := h.S.nowMs()
	err := h.S.tx(func() error {
		for _, r := range in.Rules {
			switch r.Level {
			case "full", "title", "ignore", "allow_pii":
			default:
				continue
			}
			if r.Scope != "site" && r.Scope != "page" {
				continue
			}
			key, err := ruleKey(r.Scope, r.Key)
			if err != nil {
				continue
			}
			if err := h.setRule(r.Scope, key, r.Level, now); err != nil {
				return err
			}
			n++
		}
		return nil
	})
	return map[string]int{"imported": n}, err
}

// ---------- viewed / bookmark / note / forget ----------

func (h *Handler) viewed(raw json.RawMessage) (any, error) {
	var in struct {
		URL     string
		At      int64
		Browser string
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return map[string]bool{"updated": false}, nil
	}
	if in.At == 0 {
		in.At = h.S.nowMs()
	}
	res, err := h.S.ex(`UPDATE pages SET last_viewed=?, last_activity=MAX(COALESCE(last_activity,0),?), last_browser=?
		WHERE url_norm=? AND COALESCE(last_viewed,0) < ?`, in.At, in.At, in.Browser, n.Norm, in.At)
	if err != nil {
		return nil, err
	}
	c, _ := res.RowsAffected()
	return map[string]bool{"updated": c > 0}, nil
}

func (h *Handler) bookmark(raw json.RawMessage) (any, error) {
	var in struct {
		URL, Title, Event, Folder, Source string
		At                                int64
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return nil, badReq("url must be http(s)")
	}
	if in.At == 0 {
		in.At = h.S.nowMs()
	}
	if in.Source != "import" {
		in.Source = "event"
	}
	var id int64
	err = h.S.tx(func() error {
		var created bool
		var err error
		id, created, err = h.upsertPage(n, in.Title, in.At)
		if err != nil {
			return err
		}
		switch in.Event {
		case "added":
			_, err = h.S.ex(`UPDATE pages SET bookmarked_at=?, bookmark_removed_at=NULL, bookmark_folder=?, bookmark_source=?, updated_at=? WHERE id=?`,
				in.At, in.Folder, in.Source, in.At, id)
		case "removed":
			_, err = h.S.ex(`UPDATE pages SET bookmark_removed_at=?, updated_at=? WHERE id=?`, in.At, in.At, id)
		case "moved":
			_, err = h.S.ex(`UPDATE pages SET bookmark_folder=?, updated_at=? WHERE id=?`, in.Folder, in.At, id)
		default:
			return badReq("event must be added, removed or moved")
		}
		if err != nil {
			return err
		}
		if created {
			return h.refreshFTS(id)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]int64{"pageId": id}, nil
}

func (h *Handler) note(raw json.RawMessage) (any, error) {
	var in struct{ URL, Note string }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return nil, badReq("url must be http(s)")
	}
	now := h.S.nowMs()
	var id int64
	err = h.S.tx(func() error {
		var err error
		id, _, err = h.upsertPage(n, "", now)
		if err != nil {
			return err
		}
		if _, err := h.S.ex("UPDATE pages SET note=?, updated_at=? WHERE id=?", truncateUTF8(strings.TrimSpace(in.Note), 2000), now, id); err != nil {
			return err
		}
		return h.refreshFTS(id)
	})
	return map[string]int64{"pageId": id}, err
}

func (h *Handler) deletePages(where string, args ...any) (int64, error) {
	var n int64
	err := h.S.tx(func() error {
		if _, err := h.S.ex("DELETE FROM page_fts WHERE rowid IN (SELECT id FROM pages WHERE "+where+")", args...); err != nil {
			return err
		}
		res, err := h.S.ex("DELETE FROM pages WHERE "+where, args...)
		if err != nil {
			return err
		}
		n, _ = res.RowsAffected()
		return nil
	})
	return n, err
}

func (h *Handler) forgetPage(raw json.RawMessage) (any, error) {
	var in struct{ URL string }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return nil, badReq("url must be http(s)")
	}
	c, err := h.deletePages("url_norm=?", n.Norm)
	return map[string]int64{"deleted": c}, err
}

func (h *Handler) forgetSite(raw json.RawMessage) (any, error) {
	var in struct{ Domain string }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	d, err := ruleKey("site", in.Domain)
	if err != nil {
		return nil, err
	}
	c, err := h.deletePages("domain=? OR domain LIKE ?", d, "%."+d)
	return map[string]int64{"deleted": c}, err
}

// ---------- history import / reconcile ----------

func (h *Handler) importHistory(raw json.RawMessage) (any, error) {
	var in struct {
		Items []struct {
			URL        string `json:"url"`
			Title      string `json:"title"`
			LastVisit  int64  `json:"lastVisit"`
			VisitCount int64  `json:"visitCount"`
		}
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if len(in.Items) > maxImportPerBatch {
		return nil, badReq("too many items in one batch")
	}
	now := h.S.nowMs()
	count := 0
	err := h.S.tx(func() error {
		for _, it := range in.Items {
			n, err := normalizeURL(it.URL)
			if err != nil {
				continue
			}
			var exists int64
			if h.S.qr("SELECT id FROM pages WHERE url_norm=?", n.Norm).Scan(&exists) == nil {
				continue
			}
			cat := "page"
			if isSearchPage(n.Clean) {
				cat = "search"
			}
			res, err := h.S.ex(`INSERT INTO pages(url_norm,url,domain,title,category,last_opened,last_activity,open_count,imported,created_at,updated_at)
				VALUES(?,?,?,?,?,?,?,?,1,?,?)`, n.Norm, n.Clean, n.Domain, truncateUTF8(it.Title, 1000), cat, nullIfZero(it.LastVisit),
				nullIfZero(it.LastVisit), it.VisitCount, now, now)
			if err != nil {
				return err
			}
			id, _ := res.LastInsertId()
			if err := h.refreshFTS(id); err != nil {
				return err
			}
			count++
		}
		return nil
	})
	return map[string]int{"imported": count}, err
}

func nullIfZero(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func (h *Handler) reconcile(raw json.RawMessage) (any, error) {
	var in struct {
		Browser string `json:"browser"`
		Day     string `json:"day"`
		Items   []struct {
			URL       string `json:"url"`
			LastVisit int64  `json:"lastVisit"`
		}
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if in.Day == "" {
		in.Day = h.S.Now().Format("2006-01-02")
	}
	checked, missed := 0, 0
	sample := []string{}
	for _, it := range in.Items {
		n, err := normalizeURL(it.URL)
		if err != nil || isRedirectHop(it.URL) { // R05: redirect/sign-in hops aren't pages
			continue
		}
		checked++
		var act sql.NullInt64
		if h.S.qr("SELECT last_activity FROM pages WHERE url_norm=?", n.Norm).Scan(&act) == nil && act.Valid && act.Int64 >= it.LastVisit-reconcileSlackMs {
			continue
		}
		var fid int64
		if h.S.qr("SELECT id FROM flagged WHERE domain=? AND last_seen>=?", n.Domain, it.LastVisit-reconcileSlackMs).Scan(&fid) == nil {
			continue
		}
		if lvl, err := h.levelFor(n); err == nil && lvl == "ignore" {
			continue
		}
		missed++
		if len(sample) < 20 {
			sample = append(sample, n.Clean)
		}
	}
	sj, _ := json.Marshal(sample)
	_, err := h.S.ex(`INSERT INTO reconcile(browser,day,checked,missed,sample,at) VALUES(?,?,?,?,?,?)
		ON CONFLICT(browser,day) DO UPDATE SET checked=excluded.checked, missed=excluded.missed, sample=excluded.sample, at=excluded.at`,
		in.Browser, in.Day, checked, missed, string(sj), h.S.nowMs())
	return map[string]int{"checked": checked, "missed": missed}, err
}

// ---------- status ----------

func startOfLocalDay(t time.Time) int64 {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location()).UnixMilli()
}

func (h *Handler) status(json.RawMessage) (any, error) {
	s := h.S
	out := map[string]any{"helperVersion": helperVersion, "protocol": protocolVersion, "schema": schemaVersion}
	var size int64
	for _, suf := range []string{"", "-wal"} {
		if fi, err := os.Stat(s.Path + suf); err == nil {
			size += fi.Size()
		}
	}
	out["dbBytes"] = size
	var pages, snaps, flagged int64
	s.qr("SELECT COUNT(*) FROM pages").Scan(&pages)
	s.qr("SELECT COUNT(*) FROM snapshots").Scan(&snaps)
	s.qr("SELECT COUNT(*) FROM flagged WHERE status='pending'").Scan(&flagged)
	out["pages"], out["snapshots"], out["flaggedPending"] = pages, snaps, flagged

	sod := startOfLocalDay(s.Now())
	today := map[string]map[string]int64{}
	add := func(q, field string) error {
		rows, err := s.qs(q, sod)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var b string
			var c int64
			rows.Scan(&b, &c)
			if today[b] == nil {
				today[b] = map[string]int64{"opens": 0, "captures": 0}
			}
			today[b][field] = c
		}
		return rows.Err()
	}
	if err := add("SELECT browser, COUNT(*) FROM visits WHERE at>=? AND kind='open' GROUP BY browser", "opens"); err != nil {
		return nil, err
	}
	if err := add("SELECT browser, COUNT(*) FROM snapshots WHERE captured_at>=? GROUP BY browser", "captures"); err != nil {
		return nil, err
	}
	todayList := []map[string]any{}
	for b, v := range today {
		todayList = append(todayList, map[string]any{"browser": b, "opens": v["opens"], "captures": v["captures"]})
	}
	sort.Slice(todayList, func(i, j int) bool { return todayList[i]["browser"].(string) < todayList[j]["browser"].(string) })
	out["today"] = todayList

	installs := []map[string]any{}
	if rows, err := s.qs("SELECT label,browser,ext_version,last_seen FROM installs ORDER BY last_seen DESC"); err == nil {
		for rows.Next() {
			var l, b, v string
			var ls int64
			rows.Scan(&l, &b, &v, &ls)
			installs = append(installs, map[string]any{"label": l, "browser": b, "extVersion": v, "lastSeen": ls})
		}
		rows.Close()
	}
	out["installs"] = installs

	rec := []map[string]any{}
	if rows, err := s.qs(`SELECT browser,day,checked,missed,sample FROM reconcile r
		WHERE day = (SELECT MAX(day) FROM reconcile r2 WHERE r2.browser=r.browser) ORDER BY browser`); err == nil {
		for rows.Next() {
			var b, d, sm string
			var c, m int64
			rows.Scan(&b, &d, &c, &m, &sm)
			var sample []string
			json.Unmarshal([]byte(sm), &sample)
			rec = append(rec, map[string]any{"browser": b, "day": d, "checked": c, "missed": m, "sample": sample})
		}
		rows.Close()
	}
	out["reconcile"] = rec
	out["lastBackupAt"] = s.metaInt("last_backup_ok_at")
	out["lastIntegrity"] = s.getMeta("last_integrity")
	out["restoredFromBackupAt"] = s.metaInt("restored_from_backup_at")
	out["installedAt"] = s.metaInt("installed_at")
	return out, nil
}
