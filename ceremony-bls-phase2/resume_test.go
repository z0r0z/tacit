package ceremony

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRestartContribution(t *testing.T) {
	t.Run("gnark", func(t *testing.T) {
		restartContribution(t, newFixture(t).chain(t))
	})
	t.Run("zkey", func(t *testing.T) {
		f := zkeyFixture(t)
		c, err := InitFormat(filepath.Join(f.dir, "chain"), f.z0, BaseIndex, "restart", FormatZkey)
		if err != nil {
			t.Fatal(err)
		}
		c.MinFree = 1
		restartContribution(t, c)
	})
}

func restartContribution(t *testing.T, c *Coordinator) {
	data, err := os.ReadFile(c.path(BaseIndex))
	if err != nil {
		t.Fatal(err)
	}
	half := len(data) / 2
	h := c.Handler()
	var first sync.Once
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/f/") {
			drop := false
			first.Do(func() { drop = true })
			if drop {
				w.Header().Set("Content-Length", fmt.Sprint(len(data)))
				w.Write(data[:half])
				return
			}
			if got := r.Header.Get("Range"); got != fmt.Sprintf("bytes=%d-", half) {
				t.Errorf("restart Range = %q, want offset %d", got, half)
			}
		}
		h.ServeHTTP(w, r)
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	o := ClientOptions{Coordinator: srv.URL, CoordinatorKey: c.State().CoordPubKey, Name: "alice",
		DownloadDir: t.TempDir(), Workdir: t.TempDir(), Poll: 10 * time.Millisecond,
		Log: func(s string) {
			if strings.Contains(s, "resuming in") {
				cancel()
			}
		}}
	cl := NewClient(o)
	_, _, err = cl.Contribute(ctx)
	cl.Cleanup()
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("interrupted download: %v", err)
	}
	o.Workdir, o.Log = t.TempDir(), nil
	cl = NewClient(o)
	defer cl.Cleanup()
	rec, hash, err := cl.Contribute(context.Background())
	if err != nil || rec.Index != BaseIndex+1 || rec.ContributionHash != hash || !VerifyReceipt(*rec, o.CoordinatorKey) {
		t.Fatalf("restart: %v %+v", err, rec)
	}
}

func TestHeadCache(t *testing.T) {
	data := []byte("0123456789abcdef")
	slot := Slot{Index: 7, Size: int64(len(data)), SHA256: fmt.Sprintf("%x", sha256.Sum256(data)), URL: "/head"}
	for _, tc := range []struct {
		name, prefix, want string
	}{
		{"resume", "01234", "bytes=5-"},
		{"floor", string(data), "bytes=12-"},
		{"oversize", string(data) + "x", "full"},
		{"stale", "01234", "full"},
		{"ignored range", "xxxxx", "bytes=5-"},
		{"corrupt prefix", "xxxxx", "bytes=5- full"},
		{"bad server", "xxxxx", "bytes=5- full"},
		{"busy", "01234", "full"},
		{"temporary", "01234", "full"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			dir := filepath.Join(root, ".tacit-p2-gnark-download")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			index := slot.Index
			if tc.name == "stale" {
				index--
			}
			part := filepath.Join(dir, fmt.Sprintf("head-%d-%d-%s.part", index, slot.Size, slot.SHA256))
			if err := os.WriteFile(part, []byte(tc.prefix), 0600); err != nil {
				t.Fatal(err)
			}
			if tc.name == "busy" {
				f, err := openDownloadLock(filepath.Join(dir, "lock"))
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if err := lockDownload(f); err != nil {
					t.Fatal(err)
				}
			}
			if tc.name == "temporary" {
				root = ""
			}
			var mu sync.Mutex
			var requests []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				rangeHeader := r.Header.Get("Range")
				if rangeHeader == "" {
					rangeHeader = "full"
				}
				mu.Lock()
				requests = append(requests, rangeHeader)
				mu.Unlock()
				if tc.name == "ignored range" {
					r.Header.Del("Range")
				}
				body := data
				if tc.name == "bad server" {
					body = bytes.Repeat([]byte("x"), len(data))
				}
				http.ServeContent(w, r, "head", time.Time{}, bytes.NewReader(body))
			}))
			defer srv.Close()
			cl := NewClient(ClientOptions{Coordinator: srv.URL, DownloadDir: root})
			dst := filepath.Join(t.TempDir(), "verified")
			err := cl.downloadHead(context.Background(), slot, dst, "")
			mu.Lock()
			got := strings.Join(requests, " ")
			mu.Unlock()
			if got != tc.want {
				t.Fatalf("requests %q, want %q", got, tc.want)
			}
			if tc.name == "bad server" {
				if !errors.Is(err, errHeadHash) {
					t.Fatalf("hash mismatch: %v", err)
				}
				if _, err := os.Stat(dst); !os.IsNotExist(err) {
					t.Fatal("published corrupt file")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if b, err := os.ReadFile(dst); err != nil || !bytes.Equal(b, data) {
				t.Fatalf("wrong result %q: %v", b, err)
			}
			if tc.name == "busy" || tc.name == "temporary" {
				if b, err := os.ReadFile(part); err != nil || string(b) != tc.prefix {
					t.Fatal("changed existing partial")
				}
			} else if _, err := os.Stat(part); !os.IsNotExist(err) {
				t.Fatal("left a partial")
			}
		})
	}
}
