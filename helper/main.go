// Command tabitis-helper is the native-messaging host for the Tabitis
// browser extension. Browsers start it; it reads length-prefixed JSON
// requests on stdin and writes responses on stdout (docs/09-protocol.md).
package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

const maxInFrame = 64 << 20 // 64 MB; captures are capped far below this

func readFrame(r io.Reader) ([]byte, error) {
	var n uint32
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		return nil, err
	}
	if n == 0 || n > maxInFrame {
		return nil, fmt.Errorf("bad frame length %d", n)
	}
	buf := make([]byte, n)
	_, err := io.ReadFull(r, buf)
	return buf, err
}

func writeFrame(w io.Writer, b []byte) error {
	if err := binary.Write(w, binary.LittleEndian, uint32(len(b))); err != nil {
		return err
	}
	_, err := w.Write(b)
	return err
}

// serve runs the request loop until stdin closes (the browser disconnected).
func serve(r io.Reader, w io.Writer, h *Handler) error {
	br := bufio.NewReader(r)
	var mu sync.Mutex
	for {
		frame, err := readFrame(br)
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}
		var req Request
		var resp Response
		if err := json.Unmarshal(frame, &req); err != nil {
			resp = Response{ID: json.RawMessage(`null`), Error: &apiError{"bad_request", "invalid json"}}
		} else {
			resp = h.Handle(req)
		}
		out, err := json.Marshal(resp)
		if err != nil {
			out, _ = json.Marshal(Response{ID: req.ID, Error: &apiError{"internal", "response encoding failed"}})
		}
		mu.Lock()
		err = writeFrame(w, out)
		mu.Unlock()
		if err != nil {
			return err
		}
	}
}

// dataDir is per-user, local (never roaming or cloud-synced).
func dataDir() string {
	switch runtime.GOOS {
	case "windows":
		if d := os.Getenv("LOCALAPPDATA"); d != "" {
			return filepath.Join(d, "Tabitis")
		}
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Application Support", "Tabitis")
		}
	default:
		if d := os.Getenv("XDG_DATA_HOME"); d != "" {
			return filepath.Join(d, "tabitis")
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, ".local", "share", "tabitis")
		}
	}
	return "."
}

var (
	logMu   sync.Mutex
	logPath string
)

// logf appends to helper.log. Callers must never pass URLs, titles or page text (docs/08 rule 4).
func logf(format string, a ...any) {
	if logPath == "" {
		return
	}
	logMu.Lock()
	defer logMu.Unlock()
	if fi, err := os.Stat(logPath); err == nil && fi.Size() > 1<<20 {
		os.Rename(logPath, logPath+".old")
	}
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", time.Now().UTC().Format(time.RFC3339), fmt.Sprintf(format, a...))
}

func usage() {
	fmt.Fprintf(os.Stderr, `tabitis-helper %s
Native-messaging host for the Tabitis extension. Browsers start it automatically.

  --version         print version
  --selftest        create a temporary database, capture and search a synthetic page, then delete it
  --db PATH         use this database instead of the default (%s)
`, helperVersion, filepath.Join(dataDir(), "tabitis.db"))
}

func main() {
	dbPath := ""
	mode := "native"
	args := os.Args[1:]
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--version":
			mode = "version"
		case "--selftest":
			mode = "selftest"
		case "--help", "-h":
			mode = "help"
		case "--db":
			if i+1 < len(args) {
				dbPath = args[i+1]
				i++
			}
		default:
			// Browsers pass their own arguments (origin, manifest path,
			// --parent-window=...). They are ignored.
		}
	}
	switch mode {
	case "version":
		fmt.Println(helperVersion)
		return
	case "help":
		usage()
		return
	case "selftest":
		if err := selftest(); err != nil {
			fmt.Fprintln(os.Stderr, "selftest FAILED:", err)
			os.Exit(1)
		}
		fmt.Println("selftest OK")
		return
	}

	if dbPath == "" {
		dbPath = filepath.Join(dataDir(), "tabitis.db")
	}
	os.MkdirAll(filepath.Dir(dbPath), 0o700)
	logPath = filepath.Join(filepath.Dir(dbPath), "helper.log")
	s, err := OpenStore(dbPath)
	if err != nil {
		logf("open store: %s", errCode(err))
		// Still answer, so the extension can show a useful status.
		failLoop(os.Stdin, os.Stdout, err)
		return
	}
	defer s.Close()
	h := NewHandler(s)
	var wg sync.WaitGroup
	h.OnBackup = func() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := s.RunBackup(); err != nil {
				logf("backup: %s", errCode(err))
			}
		}()
	}
	if err := serve(os.Stdin, os.Stdout, h); err != nil {
		logf("serve: %s", errCode(err))
	}
	wg.Wait() // let a running backup finish before exiting
}

func failLoop(r io.Reader, w io.Writer, cause error) {
	br := bufio.NewReader(r)
	for {
		frame, err := readFrame(br)
		if err != nil {
			return
		}
		var req Request
		json.Unmarshal(frame, &req)
		out, _ := json.Marshal(Response{ID: req.ID, Error: &apiError{"store_unavailable", errCode(cause)}})
		if writeFrame(w, out) != nil {
			return
		}
	}
}

func selftest() error {
	dir, err := os.MkdirTemp("", "tabitis-selftest-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	s, err := OpenStore(filepath.Join(dir, "t.db"))
	if err != nil {
		return err
	}
	defer s.Close()
	h := NewHandler(s)
	call := func(typ string, data any) (map[string]any, error) {
		raw, _ := json.Marshal(data)
		resp := h.Handle(Request{V: 1, ID: json.RawMessage(`1`), Type: typ, Data: raw})
		if !resp.OK {
			return nil, resp.Error
		}
		b, _ := json.Marshal(resp.Data)
		var m map[string]any
		json.Unmarshal(b, &m)
		return m, nil
	}
	if _, err := call("capture", map[string]any{"url": "https://example.test/selftest", "title": "Selftest page",
		"text": "zebra crossings are striped", "visit": "open", "browser": "selftest"}); err != nil {
		return err
	}
	m, err := call("search", map[string]any{"q": "zebra"})
	if err != nil {
		return err
	}
	if m["total"].(float64) != 1 {
		return errors.New("search did not find the synthetic page")
	}
	return nil
}
