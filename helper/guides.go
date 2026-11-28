package main

// Documentation Guides (docs/10) and Bookmark Import (docs/11).

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

const (
	maxRevisions      = 20
	freshMs           = 7 * 24 * 60 * 60 * 1000 // C09: captured in the last 7 days → don't reopen
	deadConfirmGapMs  = 7 * 24 * 60 * 60 * 1000 // D43: two "everyone" failures 7+ days apart confirm
	maxGuideItems     = 20000
	maxGuideTextBytes = 4000
)

type GPage struct {
	Title      string `json:"title"`
	LastOpened *int64 `json:"lastOpened"`
	LastViewed *int64 `json:"lastViewed"`
	OpenCount  int64  `json:"openCount"`
	HasText    bool   `json:"hasText"`
}

type GItem struct {
	ID      int64  `json:"id,omitempty"`
	Kind    string `json:"kind"`
	URL     string `json:"url,omitempty"`
	Text    string `json:"text,omitempty"`
	Prefix  string `json:"prefix,omitempty"`
	Note    string `json:"note,omitempty"`
	Starred bool   `json:"starred,omitempty"`
	Depth   int    `json:"depth,omitempty"`
	ExtRef  string `json:"extRef,omitempty"`
	// Owned by the helper; ignored on save.
	Status        string `json:"status,omitempty"`
	DeadReason    string `json:"deadReason,omitempty"`
	DeadConfirmed bool   `json:"deadConfirmed,omitempty"`
	MovedTo       string `json:"movedTo,omitempty"`
	PageID        int64  `json:"pageId,omitempty"`
	Page          *GPage `json:"page,omitempty"`
}

type GSection struct {
	ID      int64   `json:"id,omitempty"`
	Heading string  `json:"heading"`
	Level   int     `json:"level"`
	Note    string  `json:"note,omitempty"`
	Items   []GItem `json:"items"`
}

type Guide struct {
	ID               int64      `json:"id,omitempty"`
	Kind             string     `json:"kind"`
	Topic            string     `json:"topic"`
	Aliases          []string   `json:"aliases"`
	Title            string     `json:"title"`
	Intro            string     `json:"intro"`
	SourceURL        string     `json:"sourceUrl"`
	SourceImportedAt int64      `json:"sourceImportedAt,omitempty"`
	Revision         int64      `json:"revision"`
	UpdatedAt        int64      `json:"updatedAt,omitempty"`
	Sections         []GSection `json:"sections"`
}

var deadReasons = map[string]string{ // reason → who it's likely dead for
	"no-access": "me", "network": "me", "not-found": "everyone", "host-gone": "everyone", "moved": "everyone",
}

var itemStatuses = map[string]bool{"pending": true, "ok": true, "needs-login": true, "dead": true, "link-only": true,
	"flagged": true, "skipped": true, "removed": true}

func (h *Handler) registerGuides() {
	for k, f := range map[string]func(json.RawMessage) (any, error){
		"guide_create":      h.guideCreate,
		"guide_list":        h.guideList,
		"guide_get":         h.guideGet,
		"guide_save":        h.guideSave,
		"guide_add_item":    h.guideAddItem,
		"guide_item_status": h.guideItemStatus,
		"guide_pending":     h.guidePending,
		"guide_diff":        h.guideDiff,
		"guide_merge":       h.guideMerge,
		"guide_history":     h.guideHistory,
		"guide_restore":     h.guideRestore,
		"guide_export":      h.guideExport,
		"guide_delete":      h.guideDelete,
		"guide_find":        h.guideFind,
		"guide_cleanup":     h.guideCleanup,
		"guide_item_url":    h.guideItemURL,
	} {
		h.handlers[k] = f
	}
}

// ---------- validation ----------

func clean(s string, n int) string { return truncateUTF8(strings.TrimSpace(s), n) }

func (g *Guide) normalise() error {
	g.Topic = clean(g.Topic, 200)
	if g.Topic == "" {
		return badReq("a guide needs a topic")
	}
	switch g.Kind {
	case "":
		g.Kind = "guide"
	case "guide", "page", "bookmarks":
	default:
		return badReq("kind must be guide, page or bookmarks")
	}
	var al []string
	seen := map[string]bool{}
	for _, a := range g.Aliases {
		a = clean(strings.ReplaceAll(a, ",", " "), 200)
		if a != "" && !seen[strings.ToLower(a)] && !strings.EqualFold(a, g.Topic) {
			seen[strings.ToLower(a)] = true
			al = append(al, a)
		}
	}
	g.Aliases = al
	g.Title = clean(g.Title, 500)
	g.Intro = clean(g.Intro, maxGuideTextBytes)
	g.SourceURL = clean(g.SourceURL, 2000)
	if len(g.Sections) == 0 {
		g.Sections = []GSection{{Heading: "", Level: 0}}
	}
	n := 0
	for si := range g.Sections {
		s := &g.Sections[si]
		s.Heading = clean(s.Heading, 500)
		s.Note = clean(s.Note, maxGuideTextBytes)
		if s.Level < 0 || s.Level > 6 {
			s.Level = 2
		}
		for ii := range s.Items {
			it := &s.Items[ii]
			n++
			switch it.Kind {
			case "link", "note", "embed":
			default:
				return badReq("item kind must be link, note or embed")
			}
			it.URL = clean(it.URL, 4000)
			it.Text = clean(it.Text, 1000)
			it.Prefix = clean(it.Prefix, 500)
			it.Note = clean(it.Note, maxGuideTextBytes)
			it.ExtRef = clean(it.ExtRef, 100)
			if it.Depth < 0 {
				it.Depth = 0
			} else if it.Depth > 6 {
				it.Depth = 6
			}
			if it.Kind == "link" && it.URL == "" {
				return badReq("a link item needs a url")
			}
		}
	}
	if n > maxGuideItems {
		return badReq("too many items in one guide")
	}
	return nil
}

// ---------- load ----------

func (s *Store) loadGuide(id int64, withPages bool) (*Guide, error) {
	g := &Guide{ID: id}
	var aliases string
	var sia sql.NullInt64
	err := s.qr(`SELECT kind,topic,aliases,title,intro,source_url,source_imported_at,revision,updated_at FROM guides WHERE id=?`, id).
		Scan(&g.Kind, &g.Topic, &aliases, &g.Title, &g.Intro, &g.SourceURL, &sia, &g.Revision, &g.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &apiError{"not_found", "no such guide"}
	} else if err != nil {
		return nil, err
	}
	g.SourceImportedAt = sia.Int64
	g.Aliases = splitAliases(aliases)
	rows, err := s.qs("SELECT id,heading,level,note FROM guide_sections WHERE guide_id=? ORDER BY ord", id)
	if err != nil {
		return nil, err
	}
	idx := map[int64]int{}
	for rows.Next() {
		var sec GSection
		rows.Scan(&sec.ID, &sec.Heading, &sec.Level, &sec.Note)
		sec.Items = []GItem{}
		idx[sec.ID] = len(g.Sections)
		g.Sections = append(g.Sections, sec)
	}
	rows.Close()
	q := `SELECT i.id,i.section_id,i.kind,i.url_as_written,i.link_text,i.prefix,i.note,i.starred,i.depth,i.ext_ref,
		i.status,i.dead_reason,i.dead_confirmed,i.moved_to,COALESCE(i.page_id,0)`
	if withPages {
		q += `,COALESCE(p.title,''),p.last_opened,p.last_viewed,COALESCE(p.open_count,0),
			EXISTS(SELECT 1 FROM snapshots sn WHERE sn.page_id=i.page_id)`
	}
	q += ` FROM guide_items i LEFT JOIN pages p ON p.id=i.page_id WHERE i.guide_id=? ORDER BY i.ord`
	rows, err = s.qs(q, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var it GItem
		var sid int64
		var star, conf int
		dest := []any{&it.ID, &sid, &it.Kind, &it.URL, &it.Text, &it.Prefix, &it.Note, &star, &it.Depth, &it.ExtRef,
			&it.Status, &it.DeadReason, &conf, &it.MovedTo, &it.PageID}
		var pg GPage
		var lo, lv sql.NullInt64
		if withPages {
			dest = append(dest, &pg.Title, &lo, &lv, &pg.OpenCount, &pg.HasText)
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		it.Starred, it.DeadConfirmed = star == 1, conf == 1
		if withPages && it.PageID != 0 {
			if lo.Valid {
				v := lo.Int64
				pg.LastOpened = &v
			}
			if lv.Valid {
				v := lv.Int64
				pg.LastViewed = &v
			}
			it.Page = &pg
		}
		if si, ok := idx[sid]; ok {
			g.Sections[si].Items = append(g.Sections[si].Items, it)
		}
	}
	if g.Sections == nil {
		g.Sections = []GSection{}
	}
	return g, rows.Err()
}

func splitAliases(s string) []string {
	out := []string{}
	for _, a := range strings.Split(s, ",") {
		if a = strings.TrimSpace(a); a != "" {
			out = append(out, a)
		}
	}
	return out
}

// ---------- write ----------

// writeGuide inserts (g.ID == 0) or replaces a guide's content inside the
// caller's transaction. Items and sections keep their ids when given, so
// helper-owned status survives edits. Returns the new revision.
func (h *Handler) writeGuide(g *Guide, expectRevision int64) (int64, error) {
	s := h.S
	now := s.nowMs()
	aliases := strings.Join(g.Aliases, ",")
	affected := map[int64]bool{}
	if g.ID == 0 {
		res, err := s.ex(`INSERT INTO guides(kind,topic,aliases,title,intro,source_url,source_imported_at,revision,created_at,updated_at)
			VALUES(?,?,?,?,?,?,?,1,?,?)`, g.Kind, g.Topic, aliases, g.Title, g.Intro, g.SourceURL, nullIfZero(g.SourceImportedAt), now, now)
		if err != nil {
			return 0, err
		}
		g.ID, _ = res.LastInsertId()
		g.Revision = 1
	} else {
		var rev int64
		if err := s.qr("SELECT revision FROM guides WHERE id=?", g.ID).Scan(&rev); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return 0, &apiError{"not_found", "no such guide"}
			}
			return 0, err
		}
		if expectRevision != rev {
			return 0, &apiError{"stale_revision", "this guide changed in another browser or window; reload it"}
		}
		g.Revision = rev + 1
		if _, err := s.ex(`UPDATE guides SET kind=?,topic=?,aliases=?,title=?,intro=?,source_url=?,source_imported_at=COALESCE(?,source_imported_at),
			revision=?,updated_at=? WHERE id=?`, g.Kind, g.Topic, aliases, g.Title, g.Intro, g.SourceURL, nullIfZero(g.SourceImportedAt),
			g.Revision, now, g.ID); err != nil {
			return 0, err
		}
		rows, err := s.qs("SELECT DISTINCT page_id FROM guide_items WHERE guide_id=? AND page_id IS NOT NULL", g.ID)
		if err != nil {
			return 0, err
		}
		for rows.Next() {
			var p int64
			rows.Scan(&p)
			affected[p] = true
		}
		rows.Close()
	}

	ownSec := map[int64]bool{}
	ownItem := map[int64]struct{ url string }{}
	if rows, err := s.qs("SELECT id FROM guide_sections WHERE guide_id=?", g.ID); err == nil {
		for rows.Next() {
			var id int64
			rows.Scan(&id)
			ownSec[id] = true
		}
		rows.Close()
	} else {
		return 0, err
	}
	if rows, err := s.qs("SELECT id,url_as_written FROM guide_items WHERE guide_id=?", g.ID); err == nil {
		for rows.Next() {
			var id int64
			var u string
			rows.Scan(&id, &u)
			ownItem[id] = struct{ url string }{u}
		}
		rows.Close()
	} else {
		return 0, err
	}

	keepSec, keepItem := map[int64]bool{}, map[int64]bool{}
	ord := 0
	for si := range g.Sections {
		sec := &g.Sections[si]
		if sec.ID != 0 && ownSec[sec.ID] {
			if _, err := s.ex("UPDATE guide_sections SET ord=?,level=?,heading=?,note=? WHERE id=?", si, sec.Level, sec.Heading, sec.Note, sec.ID); err != nil {
				return 0, err
			}
		} else {
			res, err := s.ex("INSERT INTO guide_sections(guide_id,ord,level,heading,note) VALUES(?,?,?,?,?)", g.ID, si, sec.Level, sec.Heading, sec.Note)
			if err != nil {
				return 0, err
			}
			sec.ID, _ = res.LastInsertId()
		}
		keepSec[sec.ID] = true
		for ii := range sec.Items {
			it := &sec.Items[ii]
			ord++
			var pageID any
			status := ""
			if it.Kind == "link" {
				status = "skipped"
				if n, err := normalizeURL(it.URL); err == nil {
					id, _, err := h.upsertPage(n, it.Text, now)
					if err != nil {
						return 0, err
					}
					pageID = id
					affected[id] = true
					status = "pending"
				}
			}
			old, mine := ownItem[it.ID]
			if it.ID != 0 && mine {
				q := `UPDATE guide_items SET section_id=?,ord=?,depth=?,kind=?,page_id=?,url_as_written=?,link_text=?,prefix=?,note=?,starred=?,ext_ref=?`
				args := []any{sec.ID, ord, it.Depth, it.Kind, pageID, it.URL, it.Text, it.Prefix, it.Note, boolInt(it.Starred), it.ExtRef}
				if old.url != it.URL { // address changed: check it again
					q += `,status=?,dead_reason='',dead_first_seen=NULL,dead_confirmed=0,moved_to='',status_at=?`
					args = append(args, status, now)
				}
				if _, err := s.ex(q+" WHERE id=?", append(args, it.ID)...); err != nil {
					return 0, err
				}
			} else {
				res, err := s.ex(`INSERT INTO guide_items(guide_id,section_id,ord,depth,kind,page_id,url_as_written,link_text,prefix,note,starred,ext_ref,status,status_at)
					VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, g.ID, sec.ID, ord, it.Depth, it.Kind, pageID, it.URL, it.Text, it.Prefix, it.Note,
					boolInt(it.Starred), it.ExtRef, status, now)
				if err != nil {
					return 0, err
				}
				it.ID, _ = res.LastInsertId()
			}
			keepItem[it.ID] = true
		}
	}
	for id := range ownItem {
		if !keepItem[id] {
			if _, err := s.ex("DELETE FROM guide_items WHERE id=?", id); err != nil {
				return 0, err
			}
		}
	}
	for id := range ownSec {
		if !keepSec[id] {
			if _, err := s.ex("DELETE FROM guide_sections WHERE id=?", id); err != nil {
				return 0, err
			}
		}
	}
	for p := range affected {
		if err := s.refreshFTS(p); err != nil {
			return 0, err
		}
	}
	return g.Revision, h.saveRevision(g.ID, g.Revision, now)
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (h *Handler) saveRevision(id, rev, now int64) error {
	g, err := h.S.loadGuide(id, false)
	if err != nil {
		return err
	}
	b, _ := json.Marshal(g)
	if _, err := h.S.ex("INSERT OR REPLACE INTO guide_revisions(guide_id,revision,saved_at,json) VALUES(?,?,?,?)", id, rev, now, string(b)); err != nil {
		return err
	}
	_, err = h.S.ex("DELETE FROM guide_revisions WHERE guide_id=? AND revision <= ?", id, rev-maxRevisions)
	return err
}

// ---------- handlers ----------

func (h *Handler) guideCreate(raw json.RawMessage) (any, error) {
	var in struct {
		Guide Guide `json:"guide"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	g := in.Guide
	g.ID = 0
	if err := g.normalise(); err != nil {
		return nil, err
	}
	if g.SourceURL != "" && g.SourceImportedAt == 0 {
		g.SourceImportedAt = h.S.nowMs()
	}
	for si := range g.Sections {
		g.Sections[si].ID = 0
		for ii := range g.Sections[si].Items {
			g.Sections[si].Items[ii].ID = 0
		}
	}
	var rev int64
	err := h.S.tx(func() error {
		var err error
		rev, err = h.writeGuide(&g, 0)
		return err
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"guideId": g.ID, "revision": rev}, nil
}

func (h *Handler) guideList(raw json.RawMessage) (any, error) {
	var in struct {
		Kind string `json:"kind"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	q := `SELECT g.id,g.kind,g.topic,g.aliases,g.title,g.source_url,g.updated_at,
		(SELECT COUNT(*) FROM guide_items i WHERE i.guide_id=g.id AND i.kind='link'),
		(SELECT COUNT(*) FROM guide_items i WHERE i.guide_id=g.id AND i.starred=1),
		(SELECT COUNT(*) FROM guide_items i WHERE i.guide_id=g.id AND i.status='pending'),
		(SELECT COUNT(*) FROM guide_items i WHERE i.guide_id=g.id AND i.status IN ('dead','needs-login'))
		FROM guides g`
	args := []any{}
	if in.Kind != "" {
		q += " WHERE g.kind=?"
		args = append(args, in.Kind)
	}
	q += " ORDER BY g.kind, g.topic COLLATE NOCASE"
	rows, err := h.S.qs(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, upd, links, stars, pend, dead int64
		var kind, topic, al, title, src string
		if err := rows.Scan(&id, &kind, &topic, &al, &title, &src, &upd, &links, &stars, &pend, &dead); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": id, "kind": kind, "topic": topic, "aliases": splitAliases(al), "title": title,
			"sourceUrl": src, "updatedAt": upd, "links": links, "starred": stars, "pending": pend, "dead": dead})
	}
	return map[string]any{"guides": out}, rows.Err()
}

func (h *Handler) guideGet(raw json.RawMessage) (any, error) {
	var in struct {
		ID int64 `json:"id"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	g, err := h.S.loadGuide(in.ID, true)
	if err != nil {
		return nil, err
	}
	return map[string]any{"guide": g}, nil
}

func (h *Handler) guideSave(raw json.RawMessage) (any, error) {
	var in struct {
		ID       int64 `json:"id"`
		Revision int64 `json:"revision"`
		Guide    Guide `json:"guide"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	g := in.Guide
	g.ID = in.ID
	if g.ID == 0 {
		return nil, badReq("id is required")
	}
	if err := g.normalise(); err != nil {
		return nil, err
	}
	g.SourceImportedAt = 0
	var rev int64
	err := h.S.tx(func() error {
		var err error
		rev, err = h.writeGuide(&g, in.Revision)
		return err
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"revision": rev}, nil
}

func (h *Handler) guideAddItem(raw json.RawMessage) (any, error) {
	var in struct {
		GuideID    int64  `json:"guideId"`
		SectionID  int64  `json:"sectionId"`
		NewSection string `json:"newSection"`
		URL        string `json:"url"`
		Title      string `json:"title"`
		Starred    bool   `json:"starred"`
		Note       string `json:"note"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if _, err := normalizeURL(in.URL); err != nil {
		return nil, badReq("url must be http(s)")
	}
	var itemID, rev int64
	err := h.S.tx(func() error {
		g, err := h.S.loadGuide(in.GuideID, false)
		if err != nil {
			return err
		}
		item := GItem{Kind: "link", URL: in.URL, Text: in.Title, Starred: in.Starred, Note: in.Note}
		target := -1
		if ns := strings.TrimSpace(in.NewSection); ns != "" {
			g.Sections = append(g.Sections, GSection{Heading: ns, Level: 2})
			target = len(g.Sections) - 1
		} else {
			for i, s := range g.Sections {
				if s.ID == in.SectionID {
					target = i
				}
			}
			if target < 0 {
				target = len(g.Sections) - 1
			}
		}
		if target < 0 {
			g.Sections = append(g.Sections, GSection{})
			target = 0
		}
		g.Sections[target].Items = append(g.Sections[target].Items, item)
		if err := g.normalise(); err != nil {
			return err
		}
		rev, err = h.writeGuide(g, g.Revision)
		if err != nil {
			return err
		}
		items := g.Sections[target].Items
		itemID = items[len(items)-1].ID
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"itemId": itemID, "revision": rev}, nil
}

// guideItemStatus records a capture-run result (D43 dead-link reasons).
func (h *Handler) guideItemStatus(raw json.RawMessage) (any, error) {
	var in struct {
		ItemID      int64  `json:"itemId"`
		Status      string `json:"status"`
		Reason      string `json:"reason"`
		FinalURL    string `json:"finalUrl"`
		ClearExtRef bool   `json:"clearExtRef"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if !itemStatuses[in.Status] && !(in.ClearExtRef && (in.Status == "" || in.Status == "keep")) {
		return nil, badReq("unknown status")
	}
	if in.Status == "dead" {
		if _, ok := deadReasons[in.Reason]; !ok {
			return nil, badReq("unknown dead reason")
		}
	} else {
		in.Reason = ""
	}
	now := h.S.nowMs()
	var confirmed bool
	err := h.S.tx(func() error {
		var first sql.NullInt64
		var prevReason string
		if err := h.S.qr("SELECT dead_first_seen, dead_reason FROM guide_items WHERE id=?", in.ItemID).Scan(&first, &prevReason); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return &apiError{"not_found", "no such item"}
			}
			return err
		}
		// G15: the browser history now holds this load, so reconcile must see activity.
		if _, err := h.S.ex(`UPDATE pages SET last_activity=MAX(COALESCE(last_activity,0),?)
			WHERE id=(SELECT page_id FROM guide_items WHERE id=?)`, now, in.ItemID); err != nil {
			return err
		}
		if in.ClearExtRef { // the browser bookmark was removed; the item stays as a tombstone
			if _, err := h.S.ex("UPDATE guide_items SET ext_ref='' WHERE id=?", in.ItemID); err != nil {
				return err
			}
			if in.Status == "" || in.Status == "keep" {
				return nil
			}
		}
		// G21: the capture window hit a sign-in page it can't get past (account
		// picker, MFA), but you saw the real page yourself in the last 7 days,
		// so the link works for you.
		if in.Status == "needs-login" {
			var seen sql.NullInt64
			h.S.qr("SELECT p.seen_real_at FROM pages p JOIN guide_items i ON i.page_id=p.id WHERE i.id=?", in.ItemID).Scan(&seen)
			if seen.Valid && now-seen.Int64 < freshMs {
				in.Status = "ok"
			}
		}
		if in.Status != "dead" {
			_, err := h.S.ex(`UPDATE guide_items SET status=?,dead_reason='',dead_first_seen=NULL,dead_confirmed=0,moved_to='',status_at=? WHERE id=?`,
				in.Status, now, in.ItemID)
			return err
		}
		everyone := deadReasons[in.Reason] == "everyone"
		firstSeen := now
		if everyone && first.Valid && deadReasons[prevReason] == "everyone" {
			firstSeen = first.Int64
			confirmed = now-first.Int64 >= deadConfirmGapMs
		}
		moved := ""
		if in.Reason == "moved" {
			moved = clean(in.FinalURL, 4000)
		}
		var fs any = firstSeen
		if !everyone {
			fs = nil // "me only" reasons never start the confirmation clock (G16)
		}
		_, err := h.S.ex(`UPDATE guide_items SET status='dead',dead_reason=?,dead_first_seen=?,dead_confirmed=?,moved_to=?,status_at=? WHERE id=?`,
			in.Reason, fs, boolInt(confirmed), moved, now, in.ItemID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"status": in.Status, "deadConfirmed": confirmed}, nil
}

// guidePending lists link items the capture run should open. Items whose page
// was captured in the last 7 days are marked ok without reopening (C09)
// unless refresh is set. Dead-for-me items are always rechecked.
func (h *Handler) guidePending(raw json.RawMessage) (any, error) {
	var in struct {
		IDs         []int64 `json:"ids"`
		Refresh     bool    `json:"refresh"`
		RecheckDead bool    `json:"recheckDead"`
		ItemIDs     []int64 `json:"itemIds"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if len(in.IDs) == 0 && len(in.ItemIDs) == 0 {
		return nil, badReq("ids or itemIds required")
	}
	now := h.S.nowMs()
	type row struct {
		guideID, itemID, pageID int64
		url, status, reason     string
		confirmed               int
	}
	var all []row
	collect := func(q string, args ...any) error {
		rows, err := h.S.qs(q, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r row
			rows.Scan(&r.guideID, &r.itemID, &r.pageID, &r.url, &r.status, &r.reason, &r.confirmed)
			all = append(all, r)
		}
		return rows.Err()
	}
	base := `SELECT guide_id,id,COALESCE(page_id,0),url_as_written,status,dead_reason,dead_confirmed FROM guide_items WHERE kind='link' AND page_id IS NOT NULL AND `
	for _, id := range in.IDs {
		if err := collect(base+"guide_id=? ORDER BY ord", id); err != nil {
			return nil, err
		}
	}
	explicit := len(in.ItemIDs) > 0
	for _, id := range in.ItemIDs {
		if err := collect(base+"id=?", id); err != nil {
			return nil, err
		}
	}
	items := []map[string]any{}
	freshMarked := 0
	err := h.S.tx(func() error {
		for _, r := range all {
			want := explicit || in.Refresh || r.status == "pending" ||
				(r.status == "dead" && (deadReasons[r.reason] == "me" || in.RecheckDead && r.confirmed == 0)) ||
				(r.status == "needs-login" && in.RecheckDead)
			if !want || r.status == "removed" {
				continue
			}
			if r.status == "pending" && !in.Refresh && !explicit {
				var newest sql.NullInt64
				h.S.qr("SELECT MAX(captured_at) FROM snapshots WHERE page_id=?", r.pageID).Scan(&newest)
				if newest.Valid && now-newest.Int64 < freshMs {
					if _, err := h.S.ex("UPDATE guide_items SET status='ok',status_at=? WHERE id=?", now, r.itemID); err != nil {
						return err
					}
					freshMarked++
					continue
				}
			}
			items = append(items, map[string]any{"guideId": r.guideID, "itemId": r.itemID, "url": r.url})
		}
		return nil
	})
	return map[string]any{"items": items, "freshMarked": freshMarked}, err
}

// ---------- re-import: diff and merge (D40) ----------

type diffEntry struct {
	Key          string   `json:"key"`
	Kind         string   `json:"kind"`
	Text         string   `json:"text"`
	URL          string   `json:"url,omitempty"`
	Section      string   `json:"section"`
	Note         string   `json:"note,omitempty"`
	Starred      bool     `json:"starred,omitempty"`
	LocalSection string   `json:"localSection,omitempty"`
	LocalNote    string   `json:"localNote,omitempty"`
	LocalStarred bool     `json:"localStarred,omitempty"`
	Changes      []string `json:"changes,omitempty"`
}

func itemKey(it GItem) string {
	if it.Kind == "link" {
		if n, err := normalizeURL(it.URL); err == nil {
			return "u:" + n.Norm
		}
		return "u:" + it.URL
	}
	t := strings.Join(strings.Fields(strings.ToLower(it.Text+" "+it.Note)), " ")
	return "t:" + truncateUTF8(t, 200)
}

type located struct {
	sec  int
	idx  int
	item GItem
}

func indexItems(g *Guide) (map[string]located, []string) {
	m := map[string]located{}
	var order []string
	for si, s := range g.Sections {
		for ii, it := range s.Items {
			k := itemKey(it)
			if _, dup := m[k]; dup {
				continue
			}
			m[k] = located{si, ii, it}
			order = append(order, k)
		}
	}
	return m, order
}

func computeDiff(local, parsed *Guide) (added, removed, changed []diffEntry) {
	lm, lorder := indexItems(local)
	pm, porder := indexItems(parsed)
	for _, k := range porder {
		p := pm[k]
		ps := parsed.Sections[p.sec].Heading
		l, ok := lm[k]
		if !ok {
			added = append(added, diffEntry{Key: k, Kind: p.item.Kind, Text: p.item.Text, URL: p.item.URL, Section: ps, Note: p.item.Note, Starred: p.item.Starred})
			continue
		}
		ls := local.Sections[l.sec].Heading
		var ch []string
		if p.item.Note != l.item.Note {
			ch = append(ch, "note")
		}
		if p.item.Starred != l.item.Starred {
			ch = append(ch, "starred")
		}
		if p.item.Prefix != l.item.Prefix || p.item.Text != l.item.Text {
			ch = append(ch, "text")
		}
		if !strings.EqualFold(ps, ls) {
			ch = append(ch, "section")
		}
		if len(ch) > 0 {
			changed = append(changed, diffEntry{Key: k, Kind: p.item.Kind, Text: p.item.Text, URL: p.item.URL, Section: ps, Note: p.item.Note,
				Starred: p.item.Starred, LocalSection: ls, LocalNote: l.item.Note, LocalStarred: l.item.Starred, Changes: ch})
		}
	}
	for _, k := range lorder {
		if _, ok := pm[k]; ok {
			continue
		}
		l := lm[k]
		if l.item.Status == "removed" {
			continue
		}
		removed = append(removed, diffEntry{Key: k, Kind: l.item.Kind, Text: l.item.Text, URL: l.item.URL, Section: local.Sections[l.sec].Heading, Note: l.item.Note, Starred: l.item.Starred})
	}
	return
}

func (h *Handler) guideDiff(raw json.RawMessage) (any, error) {
	var in struct {
		ID     int64 `json:"id"`
		Parsed Guide `json:"parsed"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	local, err := h.S.loadGuide(in.ID, false)
	if err != nil {
		return nil, err
	}
	p := in.Parsed
	p.Topic = local.Topic
	if err := p.normalise(); err != nil {
		return nil, err
	}
	a, r, c := computeDiff(local, &p)
	return map[string]any{"revision": local.Revision, "added": nz(a), "removed": nz(r), "changed": nz(c)}, nil
}

func nz(d []diffEntry) []diffEntry {
	if d == nil {
		return []diffEntry{}
	}
	return d
}

// guideMerge applies chosen diff entries. take holds "add:<key>",
// "remove:<key>" (delete the item), "mark:<key>" (keep it, status removed)
// and "change:<key>".
func (h *Handler) guideMerge(raw json.RawMessage) (any, error) {
	var in struct {
		ID       int64    `json:"id"`
		Revision int64    `json:"revision"`
		Parsed   Guide    `json:"parsed"`
		Take     []string `json:"take"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	var rev int64
	counts := map[string]int{}
	err := h.S.tx(func() error {
		g, err := h.S.loadGuide(in.ID, false)
		if err != nil {
			return err
		}
		p := in.Parsed
		p.Topic = g.Topic
		if err := p.normalise(); err != nil {
			return err
		}
		pm, _ := indexItems(&p)
		take := map[string]bool{}
		for _, t := range in.Take {
			take[t] = true
		}
		secByHeading := func(heading string, level int) int {
			for i, s := range g.Sections {
				if strings.EqualFold(s.Heading, heading) {
					return i
				}
			}
			g.Sections = append(g.Sections, GSection{Heading: heading, Level: level})
			return len(g.Sections) - 1
		}
		var marks []string
		// changes and removals on existing items
		for si := range g.Sections {
			kept := g.Sections[si].Items[:0]
			for _, it := range g.Sections[si].Items {
				k := itemKey(it)
				if take["remove:"+k] {
					counts["removed"]++
					continue
				}
				if take["mark:"+k] {
					marks = append(marks, k)
				}
				kept = append(kept, it)
			}
			g.Sections[si].Items = kept
		}
		type move struct {
			item GItem
			to   int
		}
		var moves []move
		for si := range g.Sections {
			kept := g.Sections[si].Items[:0]
			for _, it := range g.Sections[si].Items {
				k := itemKey(it)
				if pl, ok := pm[k]; ok && take["change:"+k] {
					it.Note, it.Starred, it.Prefix, it.Text = pl.item.Note, pl.item.Starred, pl.item.Prefix, pl.item.Text
					counts["changed"]++
					ps := p.Sections[pl.sec]
					if !strings.EqualFold(ps.Heading, g.Sections[si].Heading) {
						moves = append(moves, move{it, -1})
						moves[len(moves)-1].to = secByHeading(ps.Heading, ps.Level)
						continue
					}
				}
				kept = append(kept, it)
			}
			g.Sections[si].Items = kept
		}
		for _, m := range moves {
			g.Sections[m.to].Items = append(g.Sections[m.to].Items, m.item)
		}
		// additions, in source order
		for _, ps := range p.Sections {
			for _, it := range ps.Items {
				if take["add:"+itemKey(it)] {
					to := secByHeading(ps.Heading, ps.Level)
					it.ID = 0
					g.Sections[to].Items = append(g.Sections[to].Items, it)
					counts["added"]++
				}
			}
		}
		g.SourceImportedAt = h.S.nowMs()
		if err := g.normalise(); err != nil {
			return err
		}
		rev, err = h.writeGuide(g, in.Revision)
		if err != nil {
			return err
		}
		if len(marks) > 0 {
			fresh, err := h.S.loadGuide(g.ID, false)
			if err != nil {
				return err
			}
			want := map[string]bool{}
			for _, k := range marks {
				want[k] = true
			}
			for _, s := range fresh.Sections {
				for _, it := range s.Items {
					if want[itemKey(it)] {
						if _, err := h.S.ex("UPDATE guide_items SET status='removed',status_at=? WHERE id=?", h.S.nowMs(), it.ID); err != nil {
							return err
						}
						counts["marked"]++
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"revision": rev, "counts": counts}, nil
}

// ---------- history ----------

func (h *Handler) guideHistory(raw json.RawMessage) (any, error) {
	var in struct {
		ID int64 `json:"id"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	rows, err := h.S.qs("SELECT revision, saved_at FROM guide_revisions WHERE guide_id=? ORDER BY revision DESC", in.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var r, at int64
		rows.Scan(&r, &at)
		out = append(out, map[string]any{"revision": r, "savedAt": at})
	}
	return map[string]any{"revisions": out}, rows.Err()
}

func (h *Handler) guideRestore(raw json.RawMessage) (any, error) {
	var in struct {
		ID       int64 `json:"id"`
		Revision int64 `json:"revision"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	var rev int64
	err := h.S.tx(func() error {
		var js string
		if err := h.S.qr("SELECT json FROM guide_revisions WHERE guide_id=? AND revision=?", in.ID, in.Revision).Scan(&js); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return &apiError{"not_found", "no such revision"}
			}
			return err
		}
		var old Guide
		if err := json.Unmarshal([]byte(js), &old); err != nil {
			return err
		}
		var cur int64
		h.S.qr("SELECT revision FROM guides WHERE id=?", in.ID).Scan(&cur)
		old.ID = in.ID
		old.SourceImportedAt = 0
		if err := old.normalise(); err != nil {
			return err
		}
		var err error
		rev, err = h.writeGuide(&old, cur)
		return err
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"revision": rev}, nil
}

func (h *Handler) guideDelete(raw json.RawMessage) (any, error) {
	var in struct {
		ID int64 `json:"id"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	err := h.S.tx(func() error {
		var pages []int64
		rows, err := h.S.qs("SELECT DISTINCT page_id FROM guide_items WHERE guide_id=? AND page_id IS NOT NULL", in.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var p int64
			rows.Scan(&p)
			pages = append(pages, p)
		}
		rows.Close()
		if _, err := h.S.ex("DELETE FROM guides WHERE id=?", in.ID); err != nil {
			return err
		}
		for _, p := range pages {
			if err := h.S.refreshFTS(p); err != nil {
				return err
			}
		}
		return nil
	})
	return map[string]any{}, err
}

func (h *Handler) guideFind(raw json.RawMessage) (any, error) {
	var in struct {
		SourceURL string `json:"sourceUrl"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	var id, rev int64
	err := h.S.qr("SELECT id, revision FROM guides WHERE source_url=? ORDER BY id LIMIT 1", in.SourceURL).Scan(&id, &rev)
	if errors.Is(err, sql.ErrNoRows) {
		return map[string]any{"guideId": 0}, nil
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"guideId": id, "revision": rev}, nil
}

// guideCleanup lists every non-ok item in this browser's bookmark guides (docs/11).
func (h *Handler) guideCleanup(raw json.RawMessage) (any, error) {
	var in struct {
		Label string `json:"label"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	rows, err := h.S.qs(`SELECT i.id, g.id, g.topic, s.heading, i.link_text, i.url_as_written, CASE WHEN i.ext_ref='' AND i.status='dead' THEN 'tombstone' ELSE i.status END, i.dead_reason, i.dead_confirmed,
		i.moved_to, i.ext_ref FROM guide_items i JOIN guides g ON g.id=i.guide_id JOIN guide_sections s ON s.id=i.section_id
		WHERE g.kind='bookmarks' AND g.source_url LIKE ? AND i.kind='link' ORDER BY g.topic, s.ord, i.ord`, "bookmarks://"+in.Label+"/%")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int{}
	items := []map[string]any{}
	for rows.Next() {
		var iid, gid int64
		var conf int
		var topic, sec, text, u, st, reason, moved, ref string
		if err := rows.Scan(&iid, &gid, &topic, &sec, &text, &u, &st, &reason, &conf, &moved, &ref); err != nil {
			return nil, err
		}
		group := cleanupGroup(st, reason)
		counts[group]++
		if group == "alive" {
			continue
		}
		items = append(items, map[string]any{"itemId": iid, "guideId": gid, "folder": topic, "section": sec, "text": text, "url": u,
			"status": st, "reason": reason, "confirmed": conf == 1, "movedTo": moved, "extRef": ref, "group": group})
	}
	return map[string]any{"counts": counts, "items": items}, rows.Err()
}

func cleanupGroup(status, reason string) string {
	switch status {
	case "ok":
		return "alive"
	case "dead":
		if reason == "moved" {
			return "moved"
		}
		if deadReasons[reason] == "me" {
			return "dead-me"
		}
		return "dead-everyone"
	case "needs-login":
		return "dead-me"
	case "link-only", "skipped":
		return "unreadable"
	case "flagged":
		return "flagged"
	case "removed":
		return "removed"
	case "tombstone":
		return "tombstone"
	}
	return "pending"
}

// ---------- export (docs/10 §4, D41) ----------

func (h *Handler) guideExport(raw json.RawMessage) (any, error) {
	var in struct {
		ID           int64 `json:"id"`
		IncludeNotes *bool `json:"includeNotes"`
		IncludeDead  *bool `json:"includeDead"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	g, err := h.S.loadGuide(in.ID, false)
	if err != nil {
		return nil, err
	}
	notes, dead := in.IncludeNotes == nil || *in.IncludeNotes, in.IncludeDead == nil || *in.IncludeDead
	return map[string]any{"filename": exportFilename(g.Topic), "markdown": guideMarkdown(g, notes, dead)}, nil
}

func exportFilename(topic string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(topic) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	s := strings.TrimSuffix(b.String(), "-")
	if s == "" {
		s = "guide"
	}
	return s + "-documentation-guide.md"
}

var deadLabel = map[string]string{
	"not-found": "(dead: not found)", "host-gone": "(dead: host gone)", "no-access": "(no access for me)",
	"network": "(unreachable for me)", "moved": "(moved)",
}

func mdText(s string) string {
	r := strings.NewReplacer(`\`, `\\`, "[", `\[`, "]", `\]`, "*", `\*`, "_", `\_`, "`", "\\`")
	return r.Replace(s)
}

func mdURL(u string) string {
	return strings.NewReplacer(" ", "%20", "(", "%28", ")", "%29", "<", "%3C", ">", "%3E").Replace(u)
}

func guideMarkdown(g *Guide, includeNotes, includeDead bool) string {
	var lines []string
	last := "" // "", "para", "list", "head"
	emit := func(kind, line string) {
		if len(lines) > 0 && (kind != last || kind == "para" || kind == "head") {
			lines = append(lines, "")
		}
		lines = append(lines, line)
		last = kind
	}
	title := g.Title
	if title == "" {
		title = "My " + g.Topic + " Documentation Guide"
	}
	emit("head", "# "+title)
	if g.Intro != "" {
		emit("para", g.Intro)
	}
	for _, s := range g.Sections {
		if s.Heading != "" {
			lvl := s.Level + 1
			if s.Level <= 0 {
				lvl = 2
			}
			if lvl > 6 {
				lvl = 6
			}
			emit("head", strings.Repeat("#", lvl)+" "+s.Heading)
		}
		if s.Note != "" && includeNotes {
			emit("para", s.Note)
		}
		for _, it := range s.Items {
			if it.Status == "removed" {
				continue
			}
			indent := strings.Repeat("  ", it.Depth)
			switch it.Kind {
			case "note":
				if !includeNotes {
					continue
				}
				text := strings.TrimSpace(strings.Join([]string{it.Text, it.Note}, " "))
				if it.Depth == 0 {
					emit("para", text)
				} else {
					emit("list", indent+"- "+text)
				}
			case "embed":
				label := "*\\[embed: " + mdText(it.Text) + "\\]*"
				if g.SourceURL != "" && strings.HasPrefix(g.SourceURL, "http") {
					label = "*[embed: " + mdText(it.Text) + "](" + mdURL(g.SourceURL) + ")*"
				}
				emit("list", indent+"- "+label)
			case "link":
				if it.Status == "dead" && !includeDead {
					continue
				}
				text := it.Text
				if text == "" {
					text = it.URL
				}
				link := "[" + mdText(text) + "](" + mdURL(it.URL) + ")"
				if it.Starred {
					link = "**" + link + "**"
				}
				line := indent + "- "
				if it.Prefix != "" {
					line += it.Prefix + " "
				}
				line += link
				if it.Note != "" && includeNotes {
					line += " - " + it.Note
				}
				if it.Status == "dead" {
					line += " " + deadLabel[it.DeadReason]
				}
				emit("list", line)
			}
		}
	}
	return strings.Join(lines, "\n") + "\n"
}

// ---------- search support ----------

type GuideRef struct {
	GuideID    int64  `json:"guideId"`
	Topic      string `json:"topic"`
	Section    string `json:"section"`
	Note       string `json:"note"`
	Starred    bool   `json:"starred"`
	Status     string `json:"status,omitempty"`
	DeadReason string `json:"deadReason,omitempty"`
}

func (h *Handler) attachGuides(rs []Result) error {
	for i := range rs {
		rows, err := h.S.qs(`SELECT g.id, g.topic, s.heading, i.note, i.starred, i.status, i.dead_reason FROM guide_items i
			JOIN guides g ON g.id=i.guide_id JOIN guide_sections s ON s.id=i.section_id
			WHERE i.page_id=? AND i.status <> 'removed' ORDER BY i.starred DESC, g.topic LIMIT 5`, rs[i].ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var r GuideRef
			var st int
			rows.Scan(&r.GuideID, &r.Topic, &r.Section, &r.Note, &st, &r.Status, &r.DeadReason)
			r.Starred = st == 1
			rs[i].Guides = append(rs[i].Guides, r)
		}
		rows.Close()
	}
	return nil
}

// guideItemURL points an item at a new address (Update bookmark for a moved
// link) and queues it to be checked again.
func (h *Handler) guideItemURL(raw json.RawMessage) (any, error) {
	var in struct {
		ItemID int64  `json:"itemId"`
		URL    string `json:"url"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	n, err := normalizeURL(in.URL)
	if err != nil {
		return nil, badReq("url must be http(s)")
	}
	now := h.S.nowMs()
	err = h.S.tx(func() error {
		var oldPage sql.NullInt64
		var text string
		if err := h.S.qr("SELECT page_id, link_text FROM guide_items WHERE id=? AND kind='link'", in.ItemID).Scan(&oldPage, &text); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return &apiError{"not_found", "no such link item"}
			}
			return err
		}
		pid, _, err := h.upsertPage(n, text, now)
		if err != nil {
			return err
		}
		if _, err := h.S.ex(`UPDATE guide_items SET url_as_written=?,page_id=?,status='pending',dead_reason='',dead_first_seen=NULL,
			dead_confirmed=0,moved_to='',status_at=? WHERE id=?`, clean(in.URL, 4000), pid, now, in.ItemID); err != nil {
			return err
		}
		if oldPage.Valid {
			if err := h.S.refreshFTS(oldPage.Int64); err != nil {
				return err
			}
		}
		return h.S.refreshFTS(pid)
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{}, nil
}
