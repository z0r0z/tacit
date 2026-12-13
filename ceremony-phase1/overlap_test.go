package ceremony

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A reader of the growing file gets the bytes while the writer is still writing, then the whole file, and the writer's failure if
// it fails; an abort stops the writer.
func TestGrowingFollowsTheWriter(t *testing.T) {
	dir := t.TempDir()
	tmp, out := filepath.Join(dir, "x.tmp"), filepath.Join(dir, "x")
	g := NewGrowing()
	f, err := os.Create(tmp)
	if err != nil {
		t.Fatal(err)
	}
	g.start(tmp)
	gw := &growWriter{w: f, g: g}
	want := make([]byte, 1<<20)
	if _, err := rand.Read(want); err != nil {
		t.Fatal(err)
	}
	const piece = 64 << 10

	all := make(chan []byte, 1)
	go func() {
		b, _ := io.ReadAll(g.Reader(nil))
		all <- b
	}()

	if _, err := gw.Write(want[:piece]); err != nil {
		t.Fatal(err)
	}
	early := make([]byte, piece)
	r := g.Reader(nil)
	if _, err := io.ReadFull(r, early); err != nil || !bytes.Equal(early, want[:piece]) {
		t.Fatalf("the first bytes must be readable before the file is finished: %v", err)
	}
	for off := piece; off < len(want); off += piece {
		if _, err := gw.Write(want[off : off+piece]); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
	}
	f.Close()
	if err := os.Rename(tmp, out); err != nil {
		t.Fatal(err)
	}
	g.finish(out)
	select {
	case got := <-all:
		if !bytes.Equal(got, want) {
			t.Fatal("a reader that followed the writer must get exactly the file")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the reader did not reach the end")
	}
	// the first reader, opened on the temporary name before the rename, still finishes the file
	rest, err := io.ReadAll(r)
	if err != nil || !bytes.Equal(append(early, rest...), want) {
		t.Fatalf("a reader opened before the rename must still end at the end of the file: %v", err)
	}
	// a reader that starts after the file is done reads it from the start
	again, err := io.ReadAll(g.Reader(nil))
	if err != nil || !bytes.Equal(again, want) {
		t.Fatalf("a reader started after the end: %v", err)
	}

	// a writer that fails: readers see its error after the bytes it wrote
	g2 := NewGrowing()
	tmp2 := filepath.Join(dir, "y.tmp")
	f2, _ := os.Create(tmp2)
	g2.start(tmp2)
	gw2 := &growWriter{w: f2, g: g2}
	gw2.Write(want[:piece])
	boom := errors.New("boom")
	go func() { time.Sleep(50 * time.Millisecond); g2.fail(boom) }()
	got, err := io.ReadAll(g2.Reader(nil))
	if !errors.Is(err, boom) || !bytes.Equal(got, want[:piece]) {
		t.Fatalf("a reader must get the bytes written and then the writer's error: %d bytes, %v", len(got), err)
	}
	f2.Close()

	// abort stops the writer at its next write and wakes a reader that is waiting
	g3 := NewGrowing()
	f3, _ := os.Create(filepath.Join(dir, "z.tmp"))
	g3.start(f3.Name())
	g3.Abort()
	if _, err := (&growWriter{w: f3, g: g3}).Write([]byte("x")); !errors.Is(err, errAborted) {
		t.Fatalf("an aborted file takes no more bytes: %v", err)
	}
	if _, err := io.ReadAll(g3.Reader(nil)); !errors.Is(err, errAborted) {
		t.Fatalf("a reader of an aborted file must stop: %v", err)
	}
	f3.Close()
}

// The upload starts while the contribution is still being made, the coordinator accepts exactly the file the contributor wrote, and
// a dropped first attempt is retried from the first byte.
func TestContributeUploadsWhileMaking(t *testing.T) {
	f := newFixture(t)
	c := f.chain(t)
	oldChunk, oldPause := streamChunk, streamPause
	streamChunk, streamPause = 4, 40*time.Millisecond
	defer func() { streamChunk, streamPause = oldChunk, oldPause }()

	wd := t.TempDir()
	var puts atomic.Int32
	var overlapped atomic.Bool
	h := c.Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" && r.URL.Path == "/api/upload" {
			n := puts.Add(1)
			if n == 1 {
				// the upload begins while the new file is still being written (out.tmp exists, out does not yet)
				ents, _ := os.ReadDir(wd)
				names := map[string]bool{}
				for _, e := range ents {
					names[e.Name()] = true
				}
				for name := range names {
					if strings.HasSuffix(name, ".tmp") && !names[strings.TrimSuffix(name, ".tmp")] {
						overlapped.Store(true)
					}
				}
				// then the connection drops after a few bytes
				buf := make([]byte, 1024)
				io.ReadFull(r.Body, buf)
				hj, ok := w.(http.Hijacker)
				if !ok {
					t.Error("no hijacker")
					return
				}
				conn, _, _ := hj.Hijack()
				conn.Close()
				return
			}
		}
		h.ServeHTTP(w, r)
	}))
	defer srv.Close()
	key := c.State().CoordPubKey

	cl := NewClient(ClientOptions{Coordinator: srv.URL, CoordinatorKey: key, Name: "alice", Handle: "@alice", Workdir: wd, Poll: 10 * time.Millisecond, Log: func(s string) { t.Log(s) }})
	r, hash, err := cl.Contribute(context.Background())
	cl.Cleanup()
	if err != nil {
		t.Fatal(err)
	}
	if !overlapped.Load() {
		t.Fatal("the upload must start while the contribution is still being written")
	}
	if puts.Load() != 2 {
		t.Fatalf("the dropped first attempt must be retried once: %d uploads", puts.Load())
	}
	if r.ContributionHash != hash || !VerifyReceipt(*r, key) || c.State().HeadSHA256 != hash {
		t.Fatalf("the receipt and the head must be the contributor's file: %+v head %s hash %s", r, c.State().HeadSHA256, hash)
	}
	if left, _ := os.ReadDir(wd); len(left) != 0 {
		t.Fatalf("files left in the work directory: %v", left)
	}
	// the file the coordinator holds is a valid update of the one before it
	prev, err := Read(f.base)
	if err != nil {
		t.Fatal(err)
	}
	next, err := Read(filepath.Join(f.dir, "chain", fmt.Sprintf("phase1-%d", r.Index)))
	if err != nil || Verify(prev, next) != nil {
		t.Fatalf("the accepted file does not verify against the head it was made on: %v", err)
	}
}
