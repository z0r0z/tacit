package ceremony

// A contribution file that is still being written, and a reader that follows it. The contribution is written front to back and its
// size is known before it starts (the same as the head's), so the upload can begin as soon as the first blocks exist instead of
// after the last: the turn then takes about as long as the slower of the two steps, not their sum.

import (
	"context"
	"errors"
	"io"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

var errAborted = errors.New("the contribution was stopped")

// Growing follows the bytes ContributeStreamTail has written to the new file so far.
type Growing struct {
	mu      sync.Mutex
	path    string // out.tmp while it is written, out after
	n       int64  // bytes written
	done    bool
	err     error
	aborted atomic.Bool
}

func NewGrowing() *Growing { return &Growing{} }

// Abort stops the writer at its next write (the upload gave up, or the slot was lost).
func (g *Growing) Abort() {
	if g != nil {
		g.aborted.Store(true)
	}
}

// Written is the number of bytes in the file so far.
func (g *Growing) Written() int64 {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.n
}

func (g *Growing) start(tmp string) {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.path = tmp
	g.mu.Unlock()
}

func (g *Growing) add(n int) {
	g.mu.Lock()
	g.n += int64(n)
	g.mu.Unlock()
}

func (g *Growing) finish(out string) {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.path, g.done = out, true
	g.mu.Unlock()
}

func (g *Growing) fail(err error) {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.err, g.done = err, true
	g.mu.Unlock()
}

func (g *Growing) snapshot() (path string, n int64, done bool, err error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.path, g.n, g.done, g.err
}

// WaitFirst waits until the file has its first bytes. It returns the writer's error if the contribution failed before that.
func (g *Growing) WaitFirst(ctx context.Context) error {
	for {
		_, n, done, err := g.snapshot()
		if err != nil {
			return err
		}
		if n > 0 || done {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// growWriter writes to the file and counts what reached it, so a reader can follow. The count includes only bytes the file has taken.
type growWriter struct {
	w io.Writer
	g *Growing
}

func (gw *growWriter) Write(b []byte) (int, error) {
	if gw.g.aborted.Load() {
		return 0, errAborted
	}
	n, err := gw.w.Write(b)
	if n > 0 {
		gw.g.add(n)
	}
	return n, err
}

// Reader returns a reader of the file from its first byte. It waits for bytes the writer has not produced yet (calling keepalive
// while it waits, so a stall watchdog on the connection does not mistake the wait for a dead network), ends at the end of the
// finished file, and returns the writer's error if the contribution failed. Any number of readers can follow the same file, so a
// dropped upload starts again from the beginning on the same file.
func (g *Growing) Reader(keepalive func()) *GrowReader {
	return &GrowReader{g: g, keepalive: keepalive}
}

type GrowReader struct {
	g         *Growing
	keepalive func()
	f         *os.File
	off       int64
}

func (r *GrowReader) Read(b []byte) (int, error) {
	for {
		path, n, done, werr := r.g.snapshot()
		if r.f == nil && path != "" {
			f, err := os.Open(path)
			if err != nil {
				if werr != nil {
					return 0, werr
				}
				return 0, err
			}
			r.f = f
		}
		if r.f != nil && r.off < n {
			want := int64(len(b))
			if n-r.off < want {
				want = n - r.off
			}
			m, err := r.f.ReadAt(b[:want], r.off)
			r.off += int64(m)
			if m > 0 {
				return m, nil
			}
			if err != nil && err != io.EOF {
				return 0, err
			}
		}
		if r.off >= n {
			if werr != nil {
				return 0, werr
			}
			if done {
				return 0, io.EOF
			}
			if r.g.aborted.Load() {
				return 0, errAborted
			}
			if r.keepalive != nil {
				r.keepalive()
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
}

func (r *GrowReader) Close() error {
	if r.f != nil {
		return r.f.Close()
	}
	return nil
}
