package ceremony

// A contribution made by streaming the file instead of loading it. gnark's Phase1.Contribute holds the whole accumulator in
// memory (about 66 GB at 2^25) and scales its points one after another on a single core. The update is only a scaling of
// each point by a known scalar (a power of τ', times α' or β' for the α and β vectors), so it can be done a block of points at
// a time, on every core, with a few MB in memory. The file it writes is the one gnark's Contribute would write for the same
// secrets: the same layout, the same proofs of knowledge (made by gnark-crypto's UpdateValues on the hash of the input), and
// gnark's Phase1.Verify checks it.
//
// The input's hash (the challenge) is taken over its bytes as they are; every point is decoded (on the curve and in the
// subgroup, as gnark's decoder checks) and must re-encode to exactly the same bytes, so that hash is the hash gnark would
// compute of the decoded accumulator. The subgroup check matters for the contributor too: a point outside the subgroup,
// scaled by the secret, could leak the secret modulo a small order to whoever sent the file.

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

var streamChunk int64 = 1 << 14 // points per block of work: 768 KB of G1, 1.5 MB of G2 (a variable for the tests)

// a run of points in the file that are all scaled the same way: point k (from 0) by factor·τ'^(first+k)
type section struct {
	g2     bool
	count  int64
	first  int64
	factor *fr.Element // nil: 1
}

func (s section) size() int64 { return int64(pointSize(s.g2)) }

func pointSize(g2 bool) int {
	if g2 {
		return g2Compressed
	}
	return g1Compressed
}

// ContributeStream reads the accumulator at in, adds a contribution with fresh secrets and writes it to out (atomically,
// through out.tmp). workers <= 0 uses every core. It returns the contribution hash (the SHA-256 of out).
func ContributeStream(in, out string, workers int) (string, error) {
	return ContributeStreamTail(in, out, workers, nil)
}

// streamPause is a test knob: how long each block of work waits, so a test can watch the upload run while the file is still being
// written. Zero in production.
var streamPause time.Duration

// ContributeStreamTail is ContributeStream with a Growing that follows the bytes as they reach out.tmp (nil: none), so an upload can
// start before the file is finished. On failure the Growing reports the error to its readers.
func ContributeStreamTail(in, out string, workers int, g *Growing) (hash string, err error) {
	defer func() {
		if err != nil {
			g.fail(err)
		}
	}()
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	if _, err := CheckShape(in); err != nil {
		return "", err
	}
	n, err := Domain(in)
	if err != nil {
		return "", err
	}
	challenge, err := FileSHA256(in)
	if err != nil {
		return "", err
	}
	chal, _ := hex.DecodeString(challenge)

	// the secrets and their proofs of knowledge, exactly as Phase1.Contribute makes them
	var tau, alpha, beta fr.Element
	pTau := cmpc.UpdateValues(&tau, chal, mpcsetup.DST_TAU)
	pAlpha := cmpc.UpdateValues(&alpha, chal, mpcsetup.DST_ALPHA)
	pBeta := cmpc.UpdateValues(&beta, chal, mpcsetup.DST_BETA)
	defer func() { tau.SetZero(); alpha.SetZero(); beta.SetZero() }()

	f, err := os.Open(in)
	if err != nil {
		return "", err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 1<<22)

	tmp := out + ".tmp"
	o, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	g.start(tmp)
	ok := false
	defer func() {
		if !ok {
			o.Close()
			os.Remove(tmp)
		}
	}()
	h := sha256.New()
	var file io.Writer = o
	if g != nil {
		file = &growWriter{w: o, g: g}
	}
	w := bufio.NewWriterSize(io.MultiWriter(file, h), 1<<22)

	// the input's three proofs: checked to decode and re-encode exactly, then replaced by this contribution's
	for i := 0; i < 3; i++ {
		var p cmpc.UpdateProof
		if err := canonical(r, &p); err != nil {
			return "", fmt.Errorf("%w: proof %d: %v", ErrNotAccumulator, i, err)
		}
	}
	for _, p := range []*cmpc.UpdateProof{&pTau, &pAlpha, &pBeta} {
		if _, err := p.WriteTo(w); err != nil {
			return "", err
		}
	}
	if err := scaleParameters(r, w, n, &tau, &alpha, &beta, workers); err != nil {
		return "", err
	}

	if err := readChallengeTail(r); err != nil {
		return "", err
	}
	w.WriteByte(sha256.Size)
	w.Write(chal)
	if err := w.Flush(); err != nil {
		return "", err
	}
	if err := o.Sync(); err != nil {
		return "", err
	}
	if err := o.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, out); err != nil {
		return "", err
	}
	ok = true
	g.finish(out)
	return hex.EncodeToString(h.Sum(nil)), nil
}

// scaleParameters reads, from r at the domain field, the commons part of a Phase1 file (u64 N, [β]₂, then [τⁱ]₁ for
// 1 ≤ i ≤ 2N-2, [τⁱ]₂ for 1 ≤ i ≤ N-1, [βτⁱ]₁ and [ατⁱ]₁ for 0 ≤ i ≤ N-1) and writes it to w updated by τ', α', β': the update
// of gnark's SrsCommons.update, a block of points at a time on workers goroutines. That part of a Phase1 file is laid out
// exactly as gnark's SrsCommons serialization, so the same code serves a contribution and the seal.
func scaleParameters(r io.Reader, w io.Writer, n uint64, tau, alpha, beta *fr.Element, workers int) error {
	var nb [8]byte
	if _, err := io.ReadFull(r, nb[:]); err != nil || binary.BigEndian.Uint64(nb[:]) != n {
		return fmt.Errorf("%w: the domain", ErrNotAccumulator)
	}
	if _, err := w.Write(nb[:]); err != nil {
		return err
	}
	// [β]₂ is scaled by β'
	var b2 [g2Compressed]byte
	if _, err := io.ReadFull(r, b2[:]); err != nil {
		return fmt.Errorf("%w: the file ends early", ErrNotAccumulator)
	}
	var beta2 curve.G2Affine
	if err := decodeExact(b2[:], &beta2); err != nil {
		return fmt.Errorf("%w: [β]₂: %v", ErrNotAccumulator, err)
	}
	var bb big.Int
	beta.BigInt(&bb)
	beta2.ScalarMultiplication(&beta2, &bb)
	bb.SetInt64(0)
	be := beta2.Bytes()
	if _, err := w.Write(be[:]); err != nil {
		return err
	}

	N := int64(n)
	sections := []section{
		{g2: false, count: 2*N - 2, first: 1},          // [τⁱ]₁, 1 ≤ i ≤ 2N-2
		{g2: true, count: N - 1, first: 1},             // [τⁱ]₂, 1 ≤ i ≤ N-1
		{g2: false, count: N, first: 0, factor: beta},  // [βτⁱ]₁, 0 ≤ i ≤ N-1
		{g2: false, count: N, first: 0, factor: alpha}, // [ατⁱ]₁, 0 ≤ i ≤ N-1
	}
	return scaleSections(r, w, sections, tau, workers)
}

// readChallengeTail reads a Phase1 file's challenge field (none, or the 32 bytes it carried) and requires the end of the file.
func readChallengeTail(r *bufio.Reader) error {
	l, err := r.ReadByte()
	if err != nil || (l != 0 && l != sha256.Size) {
		return fmt.Errorf("%w: the challenge field", ErrNotAccumulator)
	}
	if _, err := io.CopyN(io.Discard, r, int64(l)); err != nil {
		return fmt.Errorf("%w: the challenge field", ErrNotAccumulator)
	}
	if _, err := r.ReadByte(); err != io.EOF {
		return fmt.Errorf("%w: bytes after the end", ErrNotAccumulator)
	}
	return nil
}

// canonical decodes an UpdateProof from r and checks it re-encodes to the bytes read.
func canonical(r io.Reader, p *cmpc.UpdateProof) error {
	buf := make([]byte, g1Compressed+g2Compressed)
	if _, err := io.ReadFull(r, buf); err != nil {
		return err
	}
	if _, err := p.ReadFrom(bytes.NewReader(buf)); err != nil {
		return err
	}
	var again bytes.Buffer
	if _, err := p.WriteTo(&again); err != nil {
		return err
	}
	if !bytes.Equal(again.Bytes(), buf) {
		return errors.New("not in canonical form")
	}
	return nil
}

// decodeExact decodes one compressed point (on the curve, in the subgroup) that must re-encode to exactly b.
func decodeExact(b []byte, p any) error {
	switch q := p.(type) {
	case *curve.G1Affine:
		if _, err := q.SetBytes(b); err != nil {
			return err
		}
		e := q.Bytes()
		if !bytes.Equal(e[:], b) {
			return errors.New("not in canonical form")
		}
	case *curve.G2Affine:
		if _, err := q.SetBytes(b); err != nil {
			return err
		}
		e := q.Bytes()
		if !bytes.Equal(e[:], b) {
			return errors.New("not in canonical form")
		}
	}
	return nil
}

type block struct {
	sec   section
	start int64 // index within the section of the block's first point
	data  []byte
	done  chan error
}

// scaleSections reads each section from r a block at a time, scales the blocks on workers goroutines and writes them to w in
// order. About 2·workers blocks are in memory at once.
func scaleSections(r io.Reader, w io.Writer, secs []section, tau *fr.Element, workers int) error {
	jobs := make(chan *block, workers)
	order := make(chan *block, 2*workers)
	var stop atomic.Bool // set at the first bad block: the reader stops reading and the workers stop scaling
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for b := range jobs {
				if stop.Load() {
					b.done <- errStopped
					continue
				}
				b.done <- scaleBlock(b, tau)
			}
		}()
	}
	readErr := make(chan error, 1)
	go func() {
		defer close(order)
		defer close(jobs)
		for _, s := range secs {
			for start := int64(0); start < s.count; start += streamChunk {
				if stop.Load() {
					readErr <- nil
					return
				}
				k := min(int64(streamChunk), s.count-start)
				b := &block{sec: s, start: start, data: make([]byte, k*s.size()), done: make(chan error, 1)}
				if _, err := io.ReadFull(r, b.data); err != nil {
					readErr <- fmt.Errorf("%w: the file ends early", ErrNotAccumulator)
					return
				}
				order <- b
				jobs <- b
			}
		}
		readErr <- nil
	}()
	var first error
	for b := range order {
		if err := <-b.done; err != nil && first == nil {
			first = err
			stop.Store(true)
		}
		if first == nil {
			if _, err := w.Write(b.data); err != nil {
				first = err
				stop.Store(true)
			} else if streamPause > 0 {
				if f, ok := w.(interface{ Flush() error }); ok {
					_ = f.Flush()
				}
				time.Sleep(streamPause)
			}
		}
	}
	wg.Wait()
	if err := <-readErr; err != nil && first == nil {
		return err
	}
	return first
}

var errStopped = errors.New("stopped after an earlier error")

// scaleBlock scales the block's points in place: point k of the section by factor·τ'^(first+k).
func scaleBlock(b *block, tau *fr.Element) error {
	var s fr.Element
	var e big.Int
	e.SetInt64(b.sec.first + b.start)
	s.Exp(*tau, &e)
	if b.sec.factor != nil {
		s.Mul(&s, b.sec.factor)
	}
	sz := pointSize(b.sec.g2)
	var k big.Int
	var p1 curve.G1Affine
	var p2 curve.G2Affine
	for off := 0; off < len(b.data); off += sz {
		pt := b.data[off : off+sz]
		s.BigInt(&k)
		if b.sec.g2 {
			if err := decodeExact(pt, &p2); err != nil {
				return fmt.Errorf("%w: a G2 point: %v", ErrNotAccumulator, err)
			}
			p2.ScalarMultiplication(&p2, &k)
			e := p2.Bytes()
			copy(pt, e[:])
		} else {
			if err := decodeExact(pt, &p1); err != nil {
				return fmt.Errorf("%w: a G1 point: %v", ErrNotAccumulator, err)
			}
			p1.ScalarMultiplication(&p1, &k)
			e := p1.Bytes()
			copy(pt, e[:])
		}
		s.Mul(&s, tau)
	}
	s.SetZero()
	return nil
}
