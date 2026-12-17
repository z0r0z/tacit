package ceremony

// The coordinator's check of an upload, streamed. gnark's Phase1.Verify loads both accumulators (two 10 GB files at 2^25, decoded on
// one core) and then checks:
//   - the upload carries the hash of the head as its challenge;
//   - the three proofs of knowledge, against [τ]₁ (index 1), [α]₁ (ατ⁰) and [β]₁, [β]₂ of the head and of the upload;
//   - gnark-crypto's SameRatioMany over the upload's vectors (τ in G1 and G2, ατⁱ, βτⁱ): one random linear combination of every
//     point, "truncated" (Σ rᵏ·Aₖ over k that is not the last of its vector) and "shifted" (Σ rᵏ·Aₖ₊₁ over the same k), and one
//     pairing: e(truncated₁, shifted₂) = e(shifted₁, truncated₂).
// The same checks are made here, but the linear combinations are summed a block of points at a time on every core, so the check
// needs a few MB and every core instead of two files in memory and one core. Every point is decoded with gnark's checks (on the
// curve, in the subgroup) and must re-encode to its bytes, as in stream.go. gnark's own Verify (Read + Verify) stays available as an
// independent check of the whole chain (verify-chain --gnark).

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

	"github.com/consensys/gnark-crypto/ecc"
	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// the few points of an accumulator the proofs of knowledge are checked against
type anchors struct {
	tau1, alpha0, beta0 curve.G1Affine
	beta2               curve.G2Affine
}

func readAt(f *os.File, off int64, n int) ([]byte, error) {
	b := make([]byte, n)
	if _, err := f.ReadAt(b, off); err != nil {
		return nil, err
	}
	return b, nil
}

// readAnchors reads [τ¹]₁, [α]₁ = [ατ⁰]₁, [β]₁ = [βτ⁰]₁ and [β]₂ of the accumulator of domain n in f.
func readAnchors(f *os.File, n uint64) (anchors, error) {
	var a anchors
	N := int64(n)
	g2At := int64(proofsLen + 8)
	tauAt := g2At + g2Compressed
	betaAt := tauAt + (2*N-2)*g1Compressed + (N-1)*g2Compressed
	alphaAt := betaAt + N*g1Compressed
	for _, x := range []struct {
		off int64
		sz  int
		p   any
	}{{g2At, g2Compressed, &a.beta2}, {tauAt, g1Compressed, &a.tau1}, {betaAt, g1Compressed, &a.beta0}, {alphaAt, g1Compressed, &a.alpha0}} {
		b, err := readAt(f, x.off, x.sz)
		if err != nil {
			return a, err
		}
		if err := decodeExact(b, x.p); err != nil {
			return a, fmt.Errorf("%w: %v", ErrNotAccumulator, err)
		}
	}
	return a, nil
}

// VerifyStream checks that the file next is a valid contribution on top of the file prev (both already of the right shape),
// with the checks of gnark's Phase1.Verify. workers <= 0 uses every core.
func VerifyStream(prev, next string, workers int) error {
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	if _, err := CheckShape(prev); err != nil {
		return err
	}
	size, err := CheckShape(next)
	if err != nil {
		return err
	}
	n, err := Domain(prev)
	if err != nil {
		return err
	}
	if m, err := Domain(next); err != nil || m != n {
		return errors.New("domain size mismatch")
	}
	if size != ShapeSize(n, sha256.Size) {
		return errors.New("the contribution does not carry the hash of the file it builds on")
	}
	want, err := FileSHA256(prev)
	if err != nil {
		return err
	}
	challenge, _ := hex.DecodeString(want)

	nf, err := os.Open(next)
	if err != nil {
		return err
	}
	defer nf.Close()
	got, err := readAt(nf, size-sha256.Size-1, sha256.Size+1)
	if err != nil {
		return err
	}
	if got[0] != sha256.Size {
		return fmt.Errorf("%w: the challenge field's length is %d, not %d", ErrNotAccumulator, got[0], sha256.Size)
	}
	if !bytes.Equal(got[1:], challenge) {
		return errors.New("the challenge does not match the previous contribution's hash")
	}

	// the proofs of knowledge, against the head's anchors and the upload's
	pf, err := os.Open(prev)
	if err != nil {
		return err
	}
	pa, err := readAnchors(pf, n)
	pf.Close()
	if err != nil {
		return err
	}
	na, err := readAnchors(nf, n)
	if err != nil {
		return err
	}
	var proofs [3]cmpc.UpdateProof
	r := bufio.NewReaderSize(io.NewSectionReader(nf, 0, size), 1<<22)
	for i := range proofs {
		if err := canonical(r, &proofs[i]); err != nil {
			return fmt.Errorf("%w: proof %d: %v", ErrNotAccumulator, i, err)
		}
	}
	if err := proofs[0].Verify(challenge, mpcsetup.DST_TAU, cmpc.ValueUpdate{Previous: &pa.tau1, Next: &na.tau1}); err != nil {
		return fmt.Errorf("failed to verify contribution to τ: %w", err)
	}
	if err := proofs[1].Verify(challenge, mpcsetup.DST_ALPHA, cmpc.ValueUpdate{Previous: pa.alpha0, Next: na.alpha0}); err != nil {
		return fmt.Errorf("failed to verify contribution to α: %w", err)
	}
	if err := proofs[2].Verify(challenge, mpcsetup.DST_BETA, []cmpc.ValueUpdate{
		{Previous: &pa.beta0, Next: &na.beta0},
		{Previous: &pa.beta2, Next: &na.beta2},
	}...); err != nil {
		return fmt.Errorf("failed to verify contribution to β: %w", err)
	}

	// SameRatioMany over the upload, summed in blocks
	var nb [8]byte
	if _, err := io.ReadFull(r, nb[:]); err != nil || binary.BigEndian.Uint64(nb[:]) != n {
		return fmt.Errorf("%w: the domain", ErrNotAccumulator)
	}
	if _, err := r.Discard(g2Compressed); err != nil { // [β]₂: read with the anchors, not part of the vectors
		return err
	}
	return sameRatioStream(r, n, workers)
}

// The vectors gnark's Verify passes to SameRatioMany, in its order: G1 is τ (2N-1), ατ (N), βτ (N) one after another; G2 is τ (N).
// A vector's first element of τ is the generator, which the file leaves out. global is the index of a vector's first element in
// its group's flat sequence; the powers of the random r run over that flat sequence.
type rvec struct {
	g2     bool
	global int64 // flat index of element 0 of the vector
	length int64 // elements, the generator included
	skip   int64 // elements at the start the file leaves out (1 for τ: the generator)
}

func sameRatioStream(r io.Reader, n uint64, workers int) error {
	N := int64(n)
	tau1 := rvec{g2: false, global: 0, length: 2*N - 1, skip: 1}
	alpha := rvec{g2: false, global: 2*N - 1, length: N}
	beta := rvec{g2: false, global: 3*N - 1, length: N}
	tau2 := rvec{g2: true, global: 0, length: N, skip: 1}
	// one random scalar per group, drawn independently, as gnark-crypto's SameRatioMany draws its r1 and r2: with a single
	// scalar for both, the check collapses to a one-variable identity that vectors which are not powers of τ can satisfy
	var x [2]fr.Element // [0] G1, [1] G2
	for i := range x {
		if _, err := x[i].SetRandom(); err != nil {
			return err
		}
	}
	acc := newAccum()
	// the generators the file leaves out (element 0 of τ in each group)
	_, _, g1, g2 := curve.Generators()
	acc.add(false, []curve.G1Affine{g1}, nil, tau1, 0, &x[0])
	acc.add(true, nil, []curve.G2Affine{g2}, tau2, 0, &x[1])

	// the file's order: [τⁱ]₁ (i ≥ 1), [τⁱ]₂ (i ≥ 1), [βτⁱ]₁, [ατⁱ]₁
	order := []rvec{tau1, tau2, beta, alpha}
	jobs := make(chan *vblock, workers)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var first error
	var stop atomic.Bool // set at the first bad block: the reader stops reading and the workers stop summing
	fail := func(err error) {
		mu.Lock()
		if first == nil {
			first = err
		}
		mu.Unlock()
		stop.Store(true)
	}
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for b := range jobs {
				if stop.Load() {
					continue
				}
				if err := b.run(acc, &x); err != nil {
					fail(err)
				}
			}
		}()
	}
	var readErr error
read:
	for _, v := range order {
		in := v.length - v.skip
		sz := int64(pointSize(v.g2))
		for start := int64(0); start < in; start += streamChunk {
			if stop.Load() {
				break read
			}
			k := min(int64(streamChunk), in-start)
			b := &vblock{v: v, start: v.skip + start, data: make([]byte, k*sz)}
			if _, err := io.ReadFull(r, b.data); err != nil {
				readErr = fmt.Errorf("%w: the file ends early", ErrNotAccumulator)
				break read
			}
			jobs <- b
		}
	}
	close(jobs)
	wg.Wait()
	if first != nil {
		return first
	}
	if readErr != nil {
		return readErr
	}
	t1, s1, t2, s2 := acc.result()
	if t1.IsInfinity() && s1.IsInfinity() {
		return errors.New("degenerate G1 vectors")
	}
	var ns1 curve.G1Affine
	ns1.Neg(&s1)
	ok, err := curve.PairingCheck([]curve.G1Affine{t1, ns1}, []curve.G2Affine{s2, t2})
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("pairing mismatch")
	}
	return nil
}

type vblock struct {
	v     rvec
	start int64 // index in the vector of the block's first element
	data  []byte
}

func (b *vblock) run(acc *accum, x *[2]fr.Element) error {
	sz := pointSize(b.v.g2)
	cnt := len(b.data) / sz
	if b.v.g2 {
		pts := make([]curve.G2Affine, cnt)
		for i := range pts {
			if err := decodeExact(b.data[i*sz:(i+1)*sz], &pts[i]); err != nil {
				return fmt.Errorf("%w: a G2 point: %v", ErrNotAccumulator, err)
			}
		}
		acc.add(true, nil, pts, b.v, b.start, &x[1])
		return nil
	}
	pts := make([]curve.G1Affine, cnt)
	for i := range pts {
		if err := decodeExact(b.data[i*sz:(i+1)*sz], &pts[i]); err != nil {
			return fmt.Errorf("%w: a G1 point: %v", ErrNotAccumulator, err)
		}
	}
	acc.add(false, pts, nil, b.v, b.start, &x[0])
	return nil
}

// accum: the running truncated and shifted sums of each group
type accum struct {
	mu     sync.Mutex
	t1, s1 curve.G1Jac
	t2, s2 curve.G2Jac
}

func newAccum() *accum { return &accum{} }

// add the points of vector v at indices start, start+1, ... to the sums: element j of v (flat index k = v.global + j) adds
// x^k to truncated when it is not the vector's last, and x^(k-1) to shifted when it is not the vector's first.
func (a *accum) add(g2 bool, p1 []curve.G1Affine, p2 []curve.G2Affine, v rvec, start int64, x *fr.Element) {
	cnt := len(p1)
	if g2 {
		cnt = len(p2)
	}
	tc := make([]fr.Element, cnt)
	sc := make([]fr.Element, cnt)
	var pw fr.Element
	var e big.Int
	e.SetInt64(v.global + start)
	pw.Exp(*x, &e) // x^k for the first point
	var xinv fr.Element
	xinv.Inverse(x)
	for i := 0; i < cnt; i++ {
		j := start + int64(i)
		if j < v.length-1 {
			tc[i] = pw
		}
		if j > 0 {
			sc[i].Mul(&pw, &xinv)
		}
		pw.Mul(&pw, x)
	}
	cfg := ecc.MultiExpConfig{NbTasks: 1}
	if g2 {
		var t, s curve.G2Jac
		if _, err := t.MultiExp(p2, tc, cfg); err != nil {
			panic(err)
		}
		if _, err := s.MultiExp(p2, sc, cfg); err != nil {
			panic(err)
		}
		a.mu.Lock()
		a.t2.AddAssign(&t)
		a.s2.AddAssign(&s)
		a.mu.Unlock()
		return
	}
	var t, s curve.G1Jac
	if _, err := t.MultiExp(p1, tc, cfg); err != nil {
		panic(err)
	}
	if _, err := s.MultiExp(p1, sc, cfg); err != nil {
		panic(err)
	}
	a.mu.Lock()
	a.t1.AddAssign(&t)
	a.s1.AddAssign(&s)
	a.mu.Unlock()
}

func (a *accum) result() (t1, s1 curve.G1Affine, t2, s2 curve.G2Affine) {
	t1.FromJacobian(&a.t1)
	s1.FromJacobian(&a.s1)
	t2.FromJacobian(&a.t2)
	s2.FromJacobian(&a.s2)
	return
}
