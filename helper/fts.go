package main

import "strings"

// refreshFTS rebuilds the search row for a page from pages, snapshots and
// every guide item that points at it (docs/10 · Topic search).
func (s *Store) refreshFTS(id int64) error {
	var title, url, note, kw string
	if err := s.qr("SELECT title,url,note,keywords FROM pages WHERE id=?", id).Scan(&title, &url, &note, &kw); err != nil {
		return err
	}
	rows, err := s.qs("SELECT text FROM snapshots WHERE page_id=? ORDER BY captured_at DESC, id DESC", id)
	if err != nil {
		return err
	}
	var body strings.Builder
	for rows.Next() {
		var t string
		rows.Scan(&t)
		if body.Len()+len(t) > maxFTSBodyBytes {
			t = truncateUTF8(t, maxFTSBodyBytes-body.Len())
		}
		body.WriteString(t)
		body.WriteString("\n")
		if body.Len() >= maxFTSBodyBytes {
			break
		}
	}
	rows.Close()
	guides, err := s.guideTextFor(id)
	if err != nil {
		return err
	}
	if _, err := s.ex("DELETE FROM page_fts WHERE rowid=?", id); err != nil {
		return err
	}
	_, err = s.ex("INSERT INTO page_fts(rowid,title,url,note,keywords,body,guides) VALUES(?,?,?,?,?,?,?)",
		id, title, url, note, kw, body.String(), guides)
	return err
}

// guideTextFor returns topic, aliases, section heading, link text, prefix and
// note for every guide item pointing at the page.
func (s *Store) guideTextFor(pageID int64) (string, error) {
	rows, err := s.qs(`SELECT g.topic, g.aliases, s.heading, i.link_text, i.prefix, i.note
		FROM guide_items i JOIN guides g ON g.id = i.guide_id JOIN guide_sections s ON s.id = i.section_id
		WHERE i.page_id = ?`, pageID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var b strings.Builder
	for rows.Next() {
		var f [6]string
		if err := rows.Scan(&f[0], &f[1], &f[2], &f[3], &f[4], &f[5]); err != nil {
			return "", err
		}
		for _, x := range f {
			if x != "" {
				b.WriteString(strings.ReplaceAll(x, ",", " "))
				b.WriteString(" ")
			}
		}
		b.WriteString("\n")
	}
	return b.String(), rows.Err()
}

func (s *Store) rebuildAllFTS() error {
	rows, err := s.qs("SELECT id FROM pages")
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		if err := s.refreshFTS(id); err != nil {
			return err
		}
	}
	return nil
}
