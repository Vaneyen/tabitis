package main

import "database/sql"

// renormalizePages recomputes url_norm for every page after a change to
// normalizeURL. A page whose new identity is already taken is merged into
// that page: visits, snapshots and guide links move over, counts add up,
// and the most recently active row's address and title win. Returns how
// many pages were merged away.
func (s *Store) renormalizePages() (int, error) {
	type row struct {
		id       int64
		url, old string
	}
	rows, err := s.qs("SELECT id,url,url_norm FROM pages ORDER BY id")
	if err != nil {
		return 0, err
	}
	var all []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.url, &r.old); err != nil {
			rows.Close()
			return 0, err
		}
		all = append(all, r)
	}
	rows.Close()

	merged := 0
	for _, r := range all {
		n, err := normalizeURL(r.url)
		if err != nil || n.Norm == r.old {
			continue
		}
		var keep int64
		err = s.qr("SELECT id FROM pages WHERE url_norm=?", n.Norm).Scan(&keep)
		switch {
		case err == sql.ErrNoRows:
			if _, err := s.ex("UPDATE pages SET url_norm=? WHERE id=?", n.Norm, r.id); err != nil {
				return merged, err
			}
		case err != nil:
			return merged, err
		default:
			if err := s.mergePage(r.id, keep); err != nil {
				return merged, err
			}
			merged++
		}
		// A per-page rule follows the page's identity; an existing rule for
		// the new identity wins.
		if _, err := s.ex(`UPDATE OR IGNORE rules SET key=? WHERE scope='page' AND key=?`, n.Norm, r.old); err != nil {
			return merged, err
		}
		if _, err := s.ex(`DELETE FROM rules WHERE scope='page' AND key=?`, r.old); err != nil {
			return merged, err
		}
	}
	return merged, nil
}

// mergePage folds page `from` into page `into` and deletes `from`.
func (s *Store) mergePage(from, into int64) error {
	// The newer row (by last activity) supplies address, title and summary.
	if _, err := s.ex(`UPDATE pages SET
		url      = CASE WHEN COALESCE(f.last_activity,0) > COALESCE(pages.last_activity,0) THEN f.url ELSE pages.url END,
		title    = CASE WHEN COALESCE(f.last_activity,0) > COALESCE(pages.last_activity,0) AND f.title <> '' THEN f.title ELSE pages.title END,
		summary  = CASE WHEN COALESCE(f.last_activity,0) > COALESCE(pages.last_activity,0) AND f.summary <> '' THEN f.summary ELSE pages.summary END,
		keywords = CASE WHEN pages.keywords = '' THEN f.keywords ELSE pages.keywords END,
		first_opened  = CASE WHEN pages.first_opened IS NULL THEN f.first_opened WHEN f.first_opened IS NULL THEN pages.first_opened ELSE MIN(pages.first_opened, f.first_opened) END,
		last_opened   = MAX(COALESCE(pages.last_opened,0), COALESCE(f.last_opened,0)),
		last_viewed   = NULLIF(MAX(COALESCE(pages.last_viewed,0), COALESCE(f.last_viewed,0)), 0),
		last_activity = MAX(COALESCE(pages.last_activity,0), COALESCE(f.last_activity,0)),
		open_count     = pages.open_count + f.open_count,
		restored_count = pages.restored_count + f.restored_count,
		dwell_ms       = pages.dwell_ms + f.dwell_ms,
		bookmarked_at       = COALESCE(pages.bookmarked_at, f.bookmarked_at),
		bookmark_removed_at = CASE WHEN COALESCE(pages.bookmarked_at, f.bookmarked_at) IS NULL THEN COALESCE(pages.bookmark_removed_at, f.bookmark_removed_at) ELSE pages.bookmark_removed_at END,
		bookmark_folder = CASE WHEN pages.bookmark_folder = '' THEN f.bookmark_folder ELSE pages.bookmark_folder END,
		bookmark_source = CASE WHEN pages.bookmark_source = '' THEN f.bookmark_source ELSE pages.bookmark_source END,
		note = CASE WHEN pages.note = '' THEN f.note WHEN f.note = '' OR f.note = pages.note THEN pages.note ELSE pages.note || char(10) || f.note END,
		category = CASE WHEN pages.category = 'page' THEN f.category ELSE pages.category END,
		imported = MIN(pages.imported, f.imported),
		created_at = MIN(pages.created_at, f.created_at),
		updated_at = MAX(pages.updated_at, f.updated_at)
		FROM (SELECT * FROM pages WHERE id=?) AS f WHERE pages.id=?`, from, into); err != nil {
		return err
	}
	// Schema 6 columns (D53). Older migrations (3, 5) merge before they exist.
	var hasSource int
	s.qr(`SELECT COUNT(*) FROM pragma_table_info('pages') WHERE name='source_kind'`).Scan(&hasSource)
	if hasSource > 0 {
		if _, err := s.ex(`UPDATE pages SET
		source_kind    = CASE WHEN pages.source_kind = '' THEN f.source_kind ELSE pages.source_kind END,
		source_author  = CASE WHEN pages.source_author = '' THEN f.source_author ELSE pages.source_author END,
		source_created = COALESCE(pages.source_created, f.source_created)
		FROM (SELECT * FROM pages WHERE id=?) AS f WHERE pages.id=?`, from, into); err != nil {
			return err
		}
	}
	for _, q := range []string{
		"UPDATE visits SET page_id=? WHERE page_id=?",
		"UPDATE snapshots SET page_id=? WHERE page_id=?",
		"UPDATE guide_items SET page_id=? WHERE page_id=?",
	} {
		if _, err := s.ex(q, into, from); err != nil {
			return err
		}
	}
	// Same text captured under both addresses: keep one copy, then the cap.
	if _, err := s.ex(`DELETE FROM snapshots WHERE page_id=? AND id NOT IN
		(SELECT MAX(id) FROM snapshots WHERE page_id=? GROUP BY text_hash)`, into, into); err != nil {
		return err
	}
	if _, err := s.ex(`DELETE FROM snapshots WHERE page_id=? AND id NOT IN
		(SELECT id FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC LIMIT ?)`, into, into, maxSnapshots); err != nil {
		return err
	}
	if _, err := s.ex("DELETE FROM page_fts WHERE rowid=?", from); err != nil {
		return err
	}
	if _, err := s.ex("DELETE FROM pages WHERE id=?", from); err != nil {
		return err
	}
	return s.refreshFTS(into)
}
