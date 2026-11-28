package main

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const backupInterval = 20 * time.Hour

// backupTo writes a consistent copy of the live database with VACUUM INTO.
func (s *Store) backupTo(dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	os.Remove(dst) // VACUUM INTO refuses an existing file
	_, err := s.ex("VACUUM INTO ?", dst)
	return err
}

// ClaimDailyBackup records today's backup in a transaction so two helper
// processes never both run it. Returns true if this process should run it.
func (s *Store) ClaimDailyBackup() (bool, error) {
	now := s.nowMs()
	claimed := false
	err := s.tx(func() error {
		last := s.metaInt("last_backup_at")
		if last != 0 && time.Duration(now-last)*time.Millisecond < backupInterval {
			return nil
		}
		claimed = true
		return s.setMeta("last_backup_at", strconv.FormatInt(now, 10))
	})
	return claimed && err == nil, err
}

// RunBackup checks integrity, then backs up and prunes. It uses its own
// connection only, so it can run in a goroutine beside the message loop.
func (s *Store) RunBackup() error {
	now := s.nowMs()
	db, err := sql.Open("sqlite", dsn(s.Path))
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	setMeta := func(k, v string) {
		db.Exec("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, v)
	}

	var res string
	if err := db.QueryRow("PRAGMA quick_check").Scan(&res); err != nil || res != "ok" {
		// Never overwrite good backups with a corrupt copy. Restore on next open (D34).
		os.WriteFile(filepath.Join(s.DataDir, "RESTORE_PENDING"), []byte(strconv.FormatInt(now, 10)), 0o600)
		setMeta("last_integrity", "failed:"+strconv.FormatInt(now, 10))
		logf("quick_check failed; restore scheduled")
		return errors.New("integrity check failed")
	}
	setMeta("last_integrity", "ok:"+strconv.FormatInt(now, 10))

	dir := filepath.Join(s.DataDir, "backups")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	dst := filepath.Join(dir, "tabitis-"+s.Now().Format("2006-01-02")+".db")
	tmp := dst + ".tmp"
	os.Remove(tmp)
	if _, err := db.Exec("VACUUM INTO ?", tmp); err != nil {
		os.Remove(tmp)
		return err
	}
	os.Remove(dst)
	if err := os.Rename(tmp, dst); err != nil {
		return err
	}
	pruneBackups(dir)
	setMeta("last_backup_ok_at", strconv.FormatInt(now, 10))
	return nil
}

// pruneBackups keeps the 7 newest daily files plus the newest file from each
// of the next 4 ISO weeks (D33). Pre-migration backups are kept 30 days.
func pruneBackups(dir string) {
	entries, _ := os.ReadDir(dir)
	type bk struct {
		name string
		day  time.Time
	}
	var daily []bk
	for _, e := range entries {
		n := e.Name()
		if strings.HasPrefix(n, "tabitis-pre-migrate-") {
			if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > 30*24*time.Hour {
				os.Remove(filepath.Join(dir, n))
			}
			continue
		}
		if !strings.HasPrefix(n, "tabitis-") || !strings.HasSuffix(n, ".db") {
			continue
		}
		d, err := time.Parse("2006-01-02", strings.TrimSuffix(strings.TrimPrefix(n, "tabitis-"), ".db"))
		if err != nil {
			continue
		}
		daily = append(daily, bk{n, d})
	}
	sort.Slice(daily, func(i, j int) bool { return daily[i].day.After(daily[j].day) })
	keep := map[string]bool{}
	weeks := map[string]bool{}
	for i, b := range daily {
		if i < 7 {
			keep[b.name] = true
			continue
		}
		y, w := b.day.ISOWeek()
		wk := fmt.Sprintf("%d-%d", y, w)
		if !weeks[wk] && len(weeks) < 4 {
			weeks[wk] = true
			keep[b.name] = true
		}
	}
	for _, b := range daily {
		if !keep[b.name] {
			os.Remove(filepath.Join(dir, b.name))
		}
	}
}

func latestBackup(dataDir string) string {
	dir := filepath.Join(dataDir, "backups")
	entries, _ := os.ReadDir(dir)
	best := ""
	for _, e := range entries {
		n := e.Name()
		if strings.HasPrefix(n, "tabitis-") && strings.HasSuffix(n, ".db") && !strings.HasPrefix(n, "tabitis-pre-migrate-") && n > best {
			best = n
		}
	}
	if best == "" {
		return ""
	}
	return filepath.Join(dir, best)
}

// restoreLatestBackup moves the damaged file aside and copies in the newest
// backup. With no backup, the damaged file is moved aside and a fresh database
// will be created.
func restoreLatestBackup(path, dataDir string) error {
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	for _, suf := range []string{"", "-wal", "-shm"} {
		if fileExists(path + suf) {
			if err := os.Rename(path+suf, path+suf+".corrupt-"+ts); err != nil {
				return err
			}
		}
	}
	if b := latestBackup(dataDir); b != "" {
		return copyFile(b, path)
	}
	return nil
}
