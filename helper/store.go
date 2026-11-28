package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store wraps the SQLite database. One Store per helper process; a single
// connection is used so explicit BEGIN IMMEDIATE transactions are safe.
type Store struct {
	db      *sql.DB
	c       *sql.Conn
	Path    string
	DataDir string
	Now     func() time.Time
}

var ctx = context.Background()

func dsn(path string) string {
	return path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)&_pragma=synchronous(NORMAL)"
}

// OpenStore opens (creating, migrating or restoring as needed) the database.
func OpenStore(path string) (*Store, error) {
	dataDir := filepath.Dir(path)
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	marker := filepath.Join(dataDir, "RESTORE_PENDING")
	_, markerErr := os.Stat(marker)
	s, err := openRaw(path, dataDir)
	if err == nil && markerErr == nil {
		s.Close()
		err = errors.New("integrity check failed earlier")
	}
	if err != nil && fileExists(path) {
		logf("open failed (%v); restoring from backup", errCode(err))
		if rerr := restoreLatestBackup(path, dataDir); rerr != nil {
			logf("restore failed: %v", errCode(rerr))
			return nil, fmt.Errorf("database unusable and restore failed: %w", rerr)
		}
		os.Remove(marker)
		s, err = openRaw(path, dataDir)
		if err != nil {
			return nil, err
		}
		s.setMeta("restored_from_backup_at", strconv.FormatInt(s.nowMs(), 10))
	} else if err != nil {
		return nil, err
	}
	if s.getMeta("installed_at") == "" {
		s.setMeta("installed_at", strconv.FormatInt(s.nowMs(), 10))
	}
	return s, nil
}

func openRaw(path, dataDir string) (*Store, error) {
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	c, err := db.Conn(ctx)
	if err != nil {
		db.Close()
		return nil, err
	}
	s := &Store{db: db, c: c, Path: path, DataDir: dataDir, Now: time.Now}
	if err := s.migrate(); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() {
	if s.c != nil {
		s.c.Close()
	}
	if s.db != nil {
		s.db.Close()
	}
}

func (s *Store) nowMs() int64 { return s.Now().UnixMilli() }

func (s *Store) ex(q string, a ...any) (sql.Result, error) { return s.c.ExecContext(ctx, q, a...) }
func (s *Store) qr(q string, a ...any) *sql.Row            { return s.c.QueryRowContext(ctx, q, a...) }
func (s *Store) qs(q string, a ...any) (*sql.Rows, error)  { return s.c.QueryContext(ctx, q, a...) }

// tx runs fn inside BEGIN IMMEDIATE so concurrent helper processes never
// deadlock upgrading a read lock to a write lock.
func (s *Store) tx(fn func() error) error {
	if _, err := s.ex("BEGIN IMMEDIATE"); err != nil {
		return err
	}
	if err := fn(); err != nil {
		s.ex("ROLLBACK")
		return err
	}
	_, err := s.ex("COMMIT")
	if err != nil {
		s.ex("ROLLBACK")
	}
	return err
}

func (s *Store) migrate() error {
	var v int
	if err := s.qr("PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > schemaVersion {
		return fmt.Errorf("database schema %d is newer than this helper (%d); update the helper", v, schemaVersion)
	}
	if v == schemaVersion {
		return nil
	}
	if v > 0 { // existing data: back up before changing structure (D32)
		if err := s.backupTo(filepath.Join(s.DataDir, "backups", fmt.Sprintf("tabitis-pre-migrate-v%d-%d.db", v, s.nowMs()))); err != nil {
			return fmt.Errorf("pre-migration backup: %w", err)
		}
	}
	for next := v + 1; next <= schemaVersion; next++ {
		ddl := migrations[next]
		err := s.tx(func() error {
			if _, err := s.ex(ddl); err != nil {
				return err
			}
			if post := postMigrations[next]; post != nil {
				if err := post(s); err != nil {
					return err
				}
			}
			_, err := s.ex(fmt.Sprintf("PRAGMA user_version = %d", next))
			return err
		})
		if err != nil {
			return fmt.Errorf("migration %d: %w", next, err)
		}
	}
	return nil
}

func (s *Store) getMeta(k string) string {
	var v string
	s.qr("SELECT value FROM meta WHERE key=?", k).Scan(&v)
	return v
}

func (s *Store) setMeta(k, v string) error {
	_, err := s.ex("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, v)
	return err
}

func (s *Store) metaInt(k string) int64 {
	n, _ := strconv.ParseInt(s.getMeta(k), 10, 64)
	return n
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// errCode reduces an error to a short code-ish string safe for the log
// (SQLite errors never include bound values because we always use params).
func errCode(err error) string {
	if err == nil {
		return ""
	}
	s := err.Error()
	if len(s) > 160 {
		s = s[:160]
	}
	return strings.ReplaceAll(s, "\n", " ")
}
