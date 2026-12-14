package ceremony

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func smallSegments(t *testing.T) {
	pm, sg, st := dlParallelMin, dlSegment, dlStreams
	dlParallelMin, dlSegment, dlStreams = 1, 1024, 4
	t.Cleanup(func() { dlParallelMin, dlSegment, dlStreams = pm, sg, st })
}

func blob(t *testing.T, n int) ([]byte, string) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	s := sha256.Sum256(b)
	return b, hex.EncodeToString(s[:])
}

// a range-serving file server that counts what it is asked
type fileSrv struct {
	data              []byte
	ranged            atomic.Int32
	inflight, maxSeen atomic.Int32
	noRange           bool
	dropOnce          sync.Map // segment start -> dropped already
	starts            sync.Map // segment start -> times asked
}

func (f *fileSrv) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	n := f.inflight.Add(1)
	defer f.inflight.Add(-1)
	for {
		m := f.maxSeen.Load()
		if n <= m || f.maxSeen.CompareAndSwap(m, n) {
			break
		}
	}
	time.Sleep(5 * time.Millisecond) // so that concurrent requests overlap
	if rg := r.Header.Get("Range"); rg != "" {
		f.ranged.Add(1)
		if f.noRange {
			w.Header().Set("Content-Length", itoa(len(f.data)))
			w.WriteHeader(200)
			w.Write(f.data)
			return
		}
		start := strings.SplitN(strings.TrimPrefix(rg, "bytes="), "-", 2)[0]
		c, _ := f.starts.LoadOrStore(start, new(atomic.Int32))
		c.(*atomic.Int32).Add(1)
		if _, dropped := f.dropOnce.LoadOrStore(start, true); !dropped && start == "2048" { // the segment at 2048 drops halfway once
			w.Header().Set("Content-Length", "1024")
			w.Header().Set("Content-Range", "bytes 2048-3071/"+itoa(len(f.data)))
			w.WriteHeader(206)
			w.Write(f.data[2048 : 2048+300])
			w.(http.Flusher).Flush()
			panic(http.ErrAbortHandler)
		}
	}
	http.ServeContent(w, r, "f", time.Time{}, bytes.NewReader(f.data))
}

func itoa(n int) string { return strconv.Itoa(n) }

func newDl(t *testing.T, fs *fileSrv) (*Client, *httptest.Server) {
	srv := httptest.NewServer(fs)
	t.Cleanup(srv.Close)
	return NewClient(ClientOptions{Coordinator: srv.URL, Workdir: t.TempDir()}), srv
}

func TestParallelDownloadFetchesInSegmentsOverSeveralConnections(t *testing.T) {
	smallSegments(t)
	data, sha := blob(t, 64*1024+37) // not a whole number of segments
	fs := &fileSrv{data: data}
	cl, srv := newDl(t, fs)
	dst := filepath.Join(t.TempDir(), "head")
	if err := cl.download(context.Background(), srv.URL+"/f/x", dst, int64(len(data)), sha, "head"); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(dst)
	if !bytes.Equal(got, data) {
		t.Fatal("the downloaded bytes differ")
	}
	if fs.maxSeen.Load() < 2 {
		t.Fatalf("only %d connection at a time", fs.maxSeen.Load())
	}
	if _, err := os.Stat(dst + ".part.done"); !os.IsNotExist(err) {
		t.Fatal("the side file is left behind")
	}
}

func TestParallelDownloadRetriesADroppedSegment(t *testing.T) {
	smallSegments(t)
	data, sha := blob(t, 16*1024)
	fs := &fileSrv{data: data}
	cl, srv := newDl(t, fs)
	dst := filepath.Join(t.TempDir(), "head")
	if err := cl.download(context.Background(), srv.URL+"/f/x", dst, int64(len(data)), sha, "head"); err != nil {
		t.Fatal(err)
	}
	c, _ := fs.starts.Load("2048")
	if c.(*atomic.Int32).Load() != 2 {
		t.Fatalf("the dropped segment was asked for %d times, want 2", c.(*atomic.Int32).Load())
	}
}

func TestParallelDownloadResumesFromTheSideFile(t *testing.T) {
	smallSegments(t)
	data, sha := blob(t, 8*1024) // 8 segments
	fs := &fileSrv{data: data}
	cl, srv := newDl(t, fs)
	dst := filepath.Join(t.TempDir(), "head")
	part := dst + ".part"
	// segments 0, 1, 2 and 5 arrived before; the others are zeros
	pre := make([]byte, len(data))
	for _, i := range []int{0, 1, 2, 5} {
		copy(pre[i*1024:(i+1)*1024], data[i*1024:(i+1)*1024])
	}
	os.WriteFile(part, pre, 0o644)
	os.WriteFile(part+".done", []byte("0\n1\n2\n5\n"), 0o644)
	if err := cl.download(context.Background(), srv.URL+"/f/x", dst, int64(len(data)), sha, "head"); err != nil {
		t.Fatal(err)
	}
	if fs.ranged.Load() != 4 {
		t.Fatalf("%d ranged requests, want only the 4 missing segments", fs.ranged.Load())
	}
}

func TestParallelDownloadTakesOverAnOlderSequentialPartFile(t *testing.T) {
	smallSegments(t)
	data, sha := blob(t, 8*1024)
	fs := &fileSrv{data: data}
	cl, srv := newDl(t, fs)
	dst := filepath.Join(t.TempDir(), "head")
	os.WriteFile(dst+".part", data[:3*1024+500], 0o644) // an older run filled the start: 3 whole segments
	if err := cl.download(context.Background(), srv.URL+"/f/x", dst, int64(len(data)), sha, "head"); err != nil {
		t.Fatal(err)
	}
	if fs.ranged.Load() != 5 {
		t.Fatalf("%d ranged requests, want 5 (the 3 whole segments are kept)", fs.ranged.Load())
	}
}

func TestParallelDownloadFallsBackWhenRangesAreNotServed(t *testing.T) {
	smallSegments(t)
	data, sha := blob(t, 8*1024)
	fs := &fileSrv{data: data, noRange: true}
	cl, srv := newDl(t, fs)
	dst := filepath.Join(t.TempDir(), "head")
	if err := cl.download(context.Background(), srv.URL+"/f/x", dst, int64(len(data)), sha, "head"); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(dst); !bytes.Equal(got, data) {
		t.Fatal("the fallback bytes differ")
	}
}

func TestParallelDownloadWrongHashRemovesTheFiles(t *testing.T) {
	smallSegments(t)
	data, _ := blob(t, 4*1024)
	fs := &fileSrv{data: data}
	cl, srv := newDl(t, fs)
	dst := filepath.Join(t.TempDir(), "head")
	err := cl.download(context.Background(), srv.URL+"/f/x", dst, int64(len(data)), strings.Repeat("00", 32), "head")
	if err == nil || !strings.Contains(err.Error(), "hashes to") {
		t.Fatalf("want a hash error, got %v", err)
	}
	for _, p := range []string{dst, dst + ".part", dst + ".part.done"} {
		if _, e := os.Stat(p); !os.IsNotExist(e) {
			t.Fatalf("%s is left behind", p)
		}
	}
}

func TestStreamCountEnv(t *testing.T) {
	t.Setenv("TACIT_P1_STREAMS", "3")
	if streamCount() != 3 {
		t.Fatal("env not read")
	}
	t.Setenv("TACIT_P1_STREAMS", "99")
	if streamCount() != dlStreams {
		t.Fatal("an out of range value must fall back to the default")
	}
}

// Against the real coordinator: the slot holder's parallel segments are all served (it is never limited), together they
// count as its download progress, and the file is the head byte for byte.
func TestParallelDownloadByTheSlotHolderAgainstTheCoordinator(t *testing.T) {
	pm, sg, st := dlParallelMin, dlSegment, dlStreams
	dlParallelMin, dlSegment, dlStreams = 1, 256, 8
	defer func() { dlParallelMin, dlSegment, dlStreams = pm, sg, st }()
	f := newFixture(t)
	c := f.chain(t)
	c.PerIP = -1
	srv := httptest.NewServer(c.Handler())
	defer srv.Close()
	s := c.State()
	cl := NewClient(ClientOptions{Coordinator: srv.URL, CoordinatorKey: s.CoordPubKey, Name: "alice", Poll: 10 * time.Millisecond, Workdir: t.TempDir()})
	defer cl.Cleanup()
	ctx := context.Background()
	if err := cl.join(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := cl.claim(ctx); err != nil {
		t.Fatal(err)
	}
	if segCount(c.headSize) < 8 {
		t.Fatalf("the head (%d bytes) is too small to test eight segments", c.headSize)
	}
	dst := filepath.Join(t.TempDir(), "head")
	if err := cl.download(ctx, srv.URL+"/f/phase1-0", dst, c.headSize, s.HeadSHA256, "head"); err != nil {
		t.Fatal(err)
	}
	if sum, _ := FileSHA256(dst); sum != s.HeadSHA256 {
		t.Fatal("the head differs")
	}
	c.mu.Lock()
	served := c.queue[0].served
	c.mu.Unlock()
	if served < c.headSize {
		t.Fatalf("the slot's progress is %d of %d", served, c.headSize)
	}
}
