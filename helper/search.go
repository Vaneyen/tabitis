package main

import (
	"database/sql"
	"encoding/json"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"
)

type Result struct {
	ID            int64      `json:"id"`
	URL           string     `json:"url"`
	Title         string     `json:"title"`
	Domain        string     `json:"domain"`
	Summary       string     `json:"summary"`
	Keywords      string     `json:"keywords"`
	Snippet       string     `json:"snippet"`
	Category      string     `json:"category"`
	FirstOpened   *int64     `json:"firstOpened"`
	LastOpened    *int64     `json:"lastOpened"`
	LastViewed    *int64     `json:"lastViewed"`
	OpenCount     int64      `json:"openCount"`
	RestoredCount int64      `json:"restoredCount"`
	DwellMs       int64      `json:"dwellMs"`
	LastBrowser   string     `json:"lastBrowser"`
	BookmarkedAt  *int64     `json:"bookmarkedAt"`
	Note          string     `json:"note"`
	Imported      bool       `json:"imported"`
	Guides        []GuideRef `json:"guides,omitempty"`
	// Confluence/Jira creator and created date (D53); empty for other pages.
	SourceKind    string `json:"sourceKind,omitempty"`
	SourceAuthor  string `json:"sourceAuthor,omitempty"`
	SourceCreated *int64 `json:"sourceCreated,omitempty"`

	inGuide bool
	starred bool
	score   float64
}

// pageCols must match scanResult.
const pageCols = `p.id,p.url,p.title,p.domain,p.summary,p.keywords,p.category,p.first_opened,p.last_opened,p.last_viewed,
p.open_count,p.restored_count,p.dwell_ms,p.last_browser,
CASE WHEN p.bookmarked_at IS NOT NULL AND (p.bookmark_removed_at IS NULL OR p.bookmark_removed_at < p.bookmarked_at) THEN p.bookmarked_at END,
p.note,p.imported,p.source_kind,p.source_author,p.source_created,
EXISTS(SELECT 1 FROM guide_items gi WHERE gi.page_id=p.id AND gi.status<>'removed'),
EXISTS(SELECT 1 FROM guide_items gi WHERE gi.page_id=p.id AND gi.starred=1 AND gi.status<>'removed')`

func scanResult(sc interface{ Scan(...any) error }, extra ...any) (Result, error) {
	var r Result
	var fo, lo, lv, bm, srcAt sql.NullInt64
	var imp int64
	dest := []any{&r.ID, &r.URL, &r.Title, &r.Domain, &r.Summary, &r.Keywords, &r.Category, &fo, &lo, &lv,
		&r.OpenCount, &r.RestoredCount, &r.DwellMs, &r.LastBrowser, &bm, &r.Note, &imp, &r.SourceKind, &r.SourceAuthor, &srcAt, &r.inGuide, &r.starred}
	if err := sc.Scan(append(dest, extra...)...); err != nil {
		return r, err
	}
	ptr := func(n sql.NullInt64) *int64 {
		if !n.Valid {
			return nil
		}
		v := n.Int64
		return &v
	}
	r.FirstOpened, r.LastOpened, r.LastViewed, r.BookmarkedAt = ptr(fo), ptr(lo), ptr(lv), ptr(bm)
	r.Imported = imp == 1
	r.SourceCreated = ptr(srcAt)
	return r, nil
}

// parsedQuery is a user query split into FTS terms and filters (D27).
type parsedQuery struct {
	terms   []string // already FTS-quoted
	where   []string
	args    []any
	hasText bool
}

func splitQuery(q string) []string {
	var out []string
	var b strings.Builder
	inQ := false
	for _, r := range q {
		switch {
		case r == '"':
			if inQ {
				out = append(out, `"`+b.String()+`"`)
				b.Reset()
			} else if b.Len() > 0 {
				out = append(out, b.String())
				b.Reset()
			}
			inQ = !inQ
		case unicode.IsSpace(r) && !inQ:
			if b.Len() > 0 {
				out = append(out, b.String())
				b.Reset()
			}
		default:
			b.WriteRune(r)
		}
	}
	if b.Len() > 0 {
		if inQ {
			out = append(out, `"`+b.String()+`"`)
		} else {
			out = append(out, b.String())
		}
	}
	return out
}

func hasWordChar(s string) bool {
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return true
		}
	}
	return false
}

func parseDate(s string, endOfDay bool) (int64, bool) {
	t, err := time.ParseInLocation("2006-01-02", s, time.Local)
	if err != nil {
		return 0, false
	}
	if endOfDay {
		t = t.Add(24 * time.Hour)
	}
	return t.UnixMilli(), true
}

const activityExpr = "COALESCE(p.last_viewed, p.last_opened, p.created_at)"

func parseQuery(q string) parsedQuery {
	var pq parsedQuery
	toks := splitQuery(q)
	for i, t := range toks {
		lower := strings.ToLower(t)
		phrase := strings.HasPrefix(t, `"`)
		if !phrase {
			if k, v, ok := strings.Cut(lower, ":"); ok && v != "" {
				switch k {
				case "site":
					v = strings.TrimPrefix(v, "www.")
					pq.where = append(pq.where, "(p.domain = ? OR p.domain LIKE ?)")
					pq.args = append(pq.args, v, "%."+v)
					continue
				case "browser":
					pq.where = append(pq.where, "p.last_browser LIKE ?")
					pq.args = append(pq.args, "%"+v+"%")
					continue
				case "before":
					if ms, ok := parseDate(v, false); ok {
						pq.where = append(pq.where, activityExpr+" < ?")
						pq.args = append(pq.args, ms)
						continue
					}
				case "after":
					if ms, ok := parseDate(v, true); ok {
						pq.where = append(pq.where, activityExpr+" >= ?")
						pq.args = append(pq.args, ms)
						continue
					}
				case "guide":
					pq.where = append(pq.where, `EXISTS(SELECT 1 FROM guide_items gi JOIN guides g ON g.id=gi.guide_id
						WHERE gi.page_id=p.id AND gi.status<>'removed' AND (g.topic LIKE ? OR g.aliases LIKE ?))`)
					pq.args = append(pq.args, "%"+v+"%", "%"+v+"%")
					continue
				case "is":
					if v == "starred" {
						pq.where = append(pq.where, "EXISTS(SELECT 1 FROM guide_items gi WHERE gi.page_id=p.id AND gi.starred=1 AND gi.status<>'removed')")
						continue
					}
					if v == "bookmarked" {
						pq.where = append(pq.where, "p.bookmarked_at IS NOT NULL AND (p.bookmark_removed_at IS NULL OR p.bookmark_removed_at < p.bookmarked_at)")
						continue
					}
				case "has":
					if v == "note" {
						pq.where = append(pq.where, "p.note <> ''")
						continue
					}
				}
			}
		}
		if !hasWordChar(t) {
			continue
		}
		if phrase {
			inner := strings.Trim(t, `"`)
			pq.terms = append(pq.terms, `"`+strings.ReplaceAll(inner, `"`, `""`)+`"`)
		} else {
			term := `"` + strings.ReplaceAll(t, `"`, `""`) + `"`
			if i == len(toks)-1 {
				term += "*" // prefix match while typing (S01)
			}
			pq.terms = append(pq.terms, term)
		}
	}
	pq.hasText = len(pq.terms) > 0
	return pq
}

func boost(r *Result, now time.Time) float64 {
	last := int64(0)
	for _, p := range []*int64{r.LastViewed, r.LastOpened} {
		if p != nil && *p > last {
			last = *p
		}
	}
	rec := 0.0
	if last > 0 {
		days := now.Sub(time.UnixMilli(last)).Hours() / 24
		rec = math.Exp(-math.Max(days, 0) / 30)
	}
	b := 1 + 0.5*rec + 0.15*math.Log1p(float64(r.OpenCount)) + 0.1*math.Log1p(float64(r.DwellMs)/60000)
	if r.inGuide {
		b += 0.15
	}
	if r.starred { // ★ = "where I spend most of my time"
		b += 0.3
	}
	return b
}

const maxCandidates = 300

func (h *Handler) runSearch(q string, limit, offset int) ([]Result, int, error) {
	if limit <= 0 || limit > 50 {
		limit = 50 // H09: keep responses well under the 1 MB host->browser limit
	}
	if offset < 0 {
		offset = 0
	}
	pq := parseQuery(q)
	where := ""
	if len(pq.where) > 0 {
		where = " AND " + strings.Join(pq.where, " AND ")
	}
	var results []Result
	now := h.S.Now()
	if pq.hasText {
		sqlq := `SELECT ` + pageCols + `, bm25(page_fts, 5.0, 2.0, 4.0, 3.0, 1.0, 4.0), snippet(page_fts, 4, char(2), char(3), '…', 14)
			FROM page_fts JOIN pages p ON p.id = page_fts.rowid
			WHERE page_fts MATCH ?` + where + ` ORDER BY bm25(page_fts, 5.0, 2.0, 4.0, 3.0, 1.0, 4.0) LIMIT ?`
		args := append([]any{strings.Join(pq.terms, " ")}, pq.args...)
		args = append(args, maxCandidates)
		rows, err := h.S.qs(sqlq, args...)
		if err != nil {
			return nil, 0, err
		}
		defer rows.Close()
		for rows.Next() {
			var rank float64
			var snip string
			r, err := scanResult(rows, &rank, &snip)
			if err != nil {
				return nil, 0, err
			}
			r.Snippet = snip
			r.score = -rank * boost(&r, now)
			results = append(results, r)
		}
		if err := rows.Err(); err != nil {
			return nil, 0, err
		}
		sort.SliceStable(results, func(i, j int) bool { return results[i].score > results[j].score })
	} else {
		sqlq := `SELECT ` + pageCols + ` FROM pages p WHERE 1=1` + where + ` ORDER BY ` + activityExpr + ` DESC LIMIT ?`
		rows, err := h.S.qs(sqlq, append(pq.args, maxCandidates)...)
		if err != nil {
			return nil, 0, err
		}
		defer rows.Close()
		for rows.Next() {
			r, err := scanResult(rows)
			if err != nil {
				return nil, 0, err
			}
			results = append(results, r)
		}
		if err := rows.Err(); err != nil {
			return nil, 0, err
		}
	}
	total := len(results)
	if offset >= total {
		return []Result{}, total, nil
	}
	end := offset + limit
	if end > total {
		end = total
	}
	page := results[offset:end]
	return page, total, h.attachGuides(page)
}

func (h *Handler) search(raw json.RawMessage) (any, error) {
	var in struct {
		Q      string `json:"q"`
		Limit  int    `json:"limit"`
		Offset int    `json:"offset"`
	}
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	start := time.Now()
	res, total, err := h.runSearch(in.Q, in.Limit, in.Offset)
	if err != nil {
		return nil, err
	}
	return map[string]any{"results": res, "total": total, "capped": total >= maxCandidates, "tookMs": time.Since(start).Milliseconds()}, nil
}

func (h *Handler) listPages(where, order string, limit int, args ...any) ([]Result, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := h.S.qs(`SELECT `+pageCols+` FROM pages p WHERE `+where+` ORDER BY `+order+` LIMIT ?`, append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Result{}
	for rows.Next() {
		r, err := scanResult(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, h.attachGuides(out)
}

func (h *Handler) recent(raw json.RawMessage) (any, error) {
	var in struct{ Limit int }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	r, err := h.listPages("p.imported = 0 AND (p.last_viewed IS NOT NULL OR p.last_opened IS NOT NULL)", "MAX(COALESCE(p.last_viewed,0), COALESCE(p.last_opened,0)) DESC", in.Limit)
	return map[string]any{"results": r}, err
}

func (h *Handler) frequent(raw json.RawMessage) (any, error) {
	var in struct{ Limit, MinOpens int }
	if err := decode(raw, &in); err != nil {
		return nil, err
	}
	if in.MinOpens <= 0 {
		in.MinOpens = 3
	}
	r, err := h.listPages(`p.open_count >= ? AND p.category = 'page' AND p.imported = 0
		AND NOT (p.bookmarked_at IS NOT NULL AND (p.bookmark_removed_at IS NULL OR p.bookmark_removed_at < p.bookmarked_at))`,
		"p.open_count DESC, p.last_opened DESC", in.Limit, in.MinOpens)
	return map[string]any{"results": r}, err
}
