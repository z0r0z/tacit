package ceremony

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHeadRestart(t *testing.T) {
	smallSegments(t)
	for _, tc := range []string{"match", "index", "size", "sha", "corrupt", "temporary", "locked", "one-stream", "bad-again", "fresh-bad", "empty-bad", "lock-symlink"} {
		t.Run(tc, func(t *testing.T) {
			t.Setenv("TACIT_P1_STREAMS", "2")
			data, sha := blob(t, 8192)
			fs := &fileSrv{data: data}
			fs.dropOnce.Store("2048", true) // count requests without the fixture’s simulated transfer drop
			cl, _ := newDl(t, fs)
			var logs []string
			cl.o.Log = func(msg string) { logs = append(logs, msg) }
			slot := Slot{Index: 6, Size: int64(len(data)), SHA256: sha, URL: "/f/x"}
			root := t.TempDir()
			dir := filepath.Join(root, ".tacit-p1-download")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			prior := slot
			switch tc {
			case "index":
				prior.Index--
			case "size":
				prior.Size++
			case "sha":
				prior.SHA256 = strings.Repeat("0", 64)
			case "one-stream":
				t.Setenv("TACIT_P1_STREAMS", "1")
			}
			part := filepath.Join(dir, fmt.Sprintf("head-%d-%d-%s.part", prior.Index, prior.Size, prior.SHA256))
			b := make([]byte, len(data))
			copy(b, data[:1024])
			if tc == "corrupt" || tc == "bad-again" {
				b[0] ^= 1
			}
			if err := os.WriteFile(part, b, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(part+".done", []byte("0\n"), 0600); err != nil {
				t.Fatal(err)
			}
			if tc == "bad-again" || tc == "fresh-bad" || tc == "empty-bad" {
				// A corrupt response must not be published, even on the clean retry.
				data[len(data)-1] ^= 1
			}
			if tc == "fresh-bad" {
				for _, file := range []string{part, part + ".done"} {
					if err := os.Remove(file); err != nil {
						t.Fatal(err)
					}
				}
			}
			if tc == "empty-bad" {
				if err := os.WriteFile(part+".done", nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			if tc == "lock-symlink" {
				if err := os.Symlink(filepath.Join(root, "target"), filepath.Join(dir, "lock")); err != nil {
					t.Skip(err)
				}
			}
			if tc != "temporary" {
				cl.o.DownloadDir = root
			}
			if tc == "locked" {
				f, err := os.Create(filepath.Join(dir, "lock"))
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if err := lockDownload(f); err != nil {
					t.Fatal(err)
				}
			}
			dst := filepath.Join(cl.o.Workdir, "verified")
			err := cl.downloadHead(context.Background(), slot, dst)
			if tc == "lock-symlink" {
				if err == nil || fs.ranged.Load() != 0 {
					t.Fatal("symlink accepted")
				}
				if _, err := os.Lstat(filepath.Join(root, "target")); !os.IsNotExist(err) {
					t.Fatal("followed symlink")
				}
				return
			}
			wantFallback := tc == "locked" || tc == "corrupt" || tc == "bad-again"
			if strings.Contains(strings.Join(logs, " "), "downloading from scratch") != wantFallback {
				t.Fatalf("unexpected fallback: %v", logs)
			}
			if tc == "bad-again" || tc == "fresh-bad" || tc == "empty-bad" {
				want := int32(8)
				if tc == "bad-again" {
					want = 15
				}
				if !errors.Is(err, errHeadHash) || fs.ranged.Load() != want {
					t.Fatalf("got %v, requests %d, want hash failure after %d", err, fs.ranged.Load(), want)
				}
				if _, err := os.Stat(dst); !os.IsNotExist(err) {
					t.Fatal("published bad input")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if hash, err := FileSHA256(dst); err != nil || hash != sha {
				t.Fatal("wrong input")
			}
			if tc != "one-stream" {
				want := int32(8)
				if tc == "match" {
					want = 7
				} else if tc == "corrupt" {
					want = 15 // 7 missing segments followed by all 8
				}
				if fs.ranged.Load() != want {
					t.Fatalf("got %d requests, want %d", fs.ranged.Load(), want)
				}
			}
			if tc == "locked" {
				got, err := os.ReadFile(part)
				if err != nil || !bytes.Equal(got, b) {
					t.Fatal("changed another client's partial")
				}
				done, err := os.ReadFile(part + ".done")
				if err != nil || string(done) != "0\n" {
					t.Fatal("changed another client's segment list")
				}
				return
			}
			if tc != "temporary" {
				for _, path := range []string{part, part + ".done"} {
					if _, err := os.Stat(path); !os.IsNotExist(err) {
						t.Fatalf("left %s", path)
					}
				}
			}
		})
	}
}
