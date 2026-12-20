package ceremony

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A long file is fetched in segments over several connections at once: one connection is what a long, lossy route throttles,
// several are not throttled together. The segments that arrived are listed in a side file, so a dropped transfer can resume.
// Across CLI launches this requires the same explicit --workdir and identical head. The whole file is still checked against the coordinator's SHA-256 by the caller.
var (
	dlParallelMin int64 = 256 << 20 // smaller files stay on one connection
	dlSegment     int64 = 32 << 20
	dlStreams           = 8
)

var errNoRange = errors.New("the coordinator did not answer a range request with a partial content")

// streamCount is the number of connections to open: TACIT_P1_STREAMS (1 to 16) or the default.
func streamCount() int {
	if v := os.Getenv("TACIT_P1_STREAMS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 16 {
			return n
		}
	}
	return dlStreams
}

func segCount(size int64) int { return int((size + dlSegment - 1) / dlSegment) }

func segBounds(i int, size int64) (from, to int64) { // to is inclusive
	from = int64(i) * dlSegment
	to = from + dlSegment - 1
	if to >= size {
		to = size - 1
	}
	return
}

// loadDone reads the side file: one finished segment number per line. A part file that an older run filled from the start
// (no side file) counts every whole segment it already holds as finished.
func loadDone(side string, have, size int64) ([]bool, int, error) {
	n := segCount(size)
	done := make([]bool, n)
	cnt := 0
	if b, err := os.ReadFile(side); err == nil {
		sc := bufio.NewScanner(strings.NewReader(string(b)))
		for sc.Scan() {
			i, err := strconv.Atoi(strings.TrimSpace(sc.Text()))
			if err == nil && i >= 0 && i < n && !done[i] {
				done[i] = true
				cnt++
			}
		}
		return done, cnt, nil
	} else if !os.IsNotExist(err) {
		return nil, 0, err
	}
	for i := 0; i < n; i++ {
		_, to := segBounds(i, size)
		if to < have {
			done[i] = true
			cnt++
		}
	}
	return done, cnt, nil
}

func (c *Client) downloadParallel(ctx context.Context, url, part string, size int64, label string) error {
	side := part + ".done"
	f, err := os.OpenFile(part, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	have := st.Size()
	if have > size {
		have = 0
		os.Remove(side)
	}
	if _, serr := os.Stat(side); os.IsNotExist(serr) && have == size {
		return nil // a finished download: the caller checks its hash
	}
	done, cnt, err := loadDone(side, have, size)
	if err != nil {
		return err
	}
	if have != size {
		if err := f.Truncate(size); err != nil {
			return err
		}
	}
	sf, err := os.OpenFile(side, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer sf.Close()
	n := len(done)
	var base int64
	pending := make(chan int, n)
	for i := 0; i < n; i++ {
		if done[i] {
			from, to := segBounds(i, size)
			base += to - from + 1
		} else {
			pending <- i
		}
	}
	close(pending)
	if cnt == n {
		os.Remove(side)
		return nil
	}
	p := c.progress(label, size, base)
	workers := streamCount()
	if left := n - cnt; workers > left {
		workers = left
	}
	rctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var (
		mu       sync.Mutex
		firstErr error
		wg       sync.WaitGroup
	)
	fail := func(err error) {
		mu.Lock()
		if firstErr == nil {
			firstErr = err
		}
		mu.Unlock()
		cancel()
	}
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range pending {
				if rctx.Err() != nil {
					return
				}
				var err error
				for attempt := 0; attempt < 4; attempt++ {
					if err = c.fetchSegment(rctx, url, f, i, size, p); err == nil || errors.Is(err, errNoRange) || rctx.Err() != nil {
						break
					}
					select {
					case <-rctx.Done():
					case <-time.After(time.Duration(1<<attempt) * time.Second):
					}
				}
				if err != nil {
					fail(err)
					return
				}
				mu.Lock()
				_, werr := fmt.Fprintf(sf, "%d\n", i)
				done[i] = true
				cnt++
				mu.Unlock()
				if werr != nil {
					fail(werr)
					return
				}
			}
		}()
	}
	wg.Wait()
	p.finish()
	if firstErr != nil {
		return firstErr
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if cnt != n {
		return errors.New("the connection closed early")
	}
	if err := f.Sync(); err != nil {
		return err
	}
	sf.Close()
	os.Remove(side)
	return nil
}

// fetchSegment gets one segment into the file at its own offset. Bytes counted for a failed try are taken back.
func (c *Client) fetchSegment(ctx context.Context, url string, f *os.File, i int, size int64, p *progress) error {
	from, to := segBounds(i, size)
	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	req, err := http.NewRequestWithContext(sctx, "GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", from, to))
	c.mu.Lock()
	if c.token != "" {
		req.Header.Set(TokenHeader, c.token) // the slot's download: never limited, and counted as its progress
	}
	c.mu.Unlock()
	resp, err := c.big.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusPartialContent:
	case http.StatusOK:
		return errNoRange
	default:
		return &httpError{resp.StatusCode, ""}
	}
	if resp.ContentLength != to-from+1 {
		return fmt.Errorf("segment %d: got %d bytes, wanted %d", i, resp.ContentLength, to-from+1)
	}
	body := newStallReader(resp.Body, 60*time.Second, cancel)
	defer body.stop()
	var got int64
	cr := &countReader{r: &progressReader{io.LimitReader(body, to-from+1), p}, n: &got}
	w, err := io.Copy(io.NewOffsetWriter(f, from), cr)
	if err == nil && w != to-from+1 {
		err = errors.New("the connection closed early")
	}
	if err != nil {
		p.add(-int(got)) // taken back: the segment is fetched again
		return err
	}
	return nil
}

type countReader struct {
	r io.Reader
	n *int64
}

func (r *countReader) Read(b []byte) (int, error) {
	n, err := r.r.Read(b)
	*r.n += int64(n)
	return n, err
}
