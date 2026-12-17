package ceremony

// The coordinator's check of an upload, streamed. gnark's Phase2.Verify loads both files and then checks:
//   - the upload carries the hash of the head as its challenge;
//   - for each commitment i, the σᵢ proof of knowledge, with the update SigmaCKK[i] → SigmaCKK'[i] in G1 and [σᵢ]₂ → [σᵢ']₂ in G2;
//   - the δ proof of knowledge, with the update in G1 of the list ([δ]₁, Z', PKK') → ([δ']₁, Z, PKK) (Z and PKK are over δ, so the
//     ratio runs backwards) and of [δ]₂ → [δ']₂ in G2.
//
// Each G1 update is checked by gnark-crypto's UpdateProof.Verify on one random linear combination of each side (Σ rᵏ·previousₖ and
// Σ rᵏ·nextₖ) against the proof's G2 pair. Here the same linear combinations are summed a block of points at a time on every core,
// both files read side by side, and then handed to the same UpdateProof.Verify as single points (with one point, its own
// combination is that point), so the pairing checks and the proof-of-knowledge check are gnark-crypto's own. Every point is
// decoded with gnark's checks (on the curve, in the subgroup) and must re-encode to its bytes, as in stream.go; the counts are
// those of the head (ReadShape). gnark's own Verify (Read + Verify) stays available as an independent check (verify-chain --gnark).

import (
	"bufio"
	"bytes"
	"crypto/sha256"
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

func readAt(f io.ReaderAt, off int64, n int) ([]byte, error) {
	b := make([]byte, n)
	if _, err := f.ReadAt(b, off); err != nil {
		return nil, err
	}
	return b, nil
}

func pointAt(f io.ReaderAt, off int64, p any) error {
	sz := g1Compressed
	if _, ok := p.(*curve.G2Affine); ok {
		sz = g2Compressed
	}
	b, err := readAt(f, off, sz)
	if err != nil {
		return err
	}
	if err := decodeExact(b, p); err != nil {
		return fmt.Errorf("%w: %v", ErrNotPhase2, err)
	}
	return nil
}

// the few points of a file the proofs are checked against
type anchors struct {
	delta1 curve.G1Affine
	delta2 curve.G2Affine
	sigma  []curve.G2Affine
}

func readAnchors(f io.ReaderAt, s Shape) (anchors, error) {
	a := anchors{sigma: make([]curve.G2Affine, s.Commitments())}
	if err := pointAt(f, 2, &a.delta1); err != nil {
		return a, err
	}
	if err := pointAt(f, s.offDelta2(), &a.delta2); err != nil {
		return a, err
	}
	for i := range a.sigma {
		if err := pointAt(f, s.offSigma()+int64(i)*g2Compressed, &a.sigma[i]); err != nil {
			return a, err
		}
	}
	return a, nil
}

// VerifyStream checks that the file next is a valid contribution on top of the file prev, with the checks of gnark's
// Phase2.Verify. workers <= 0 uses every core.
func VerifyStream(prev, next string, workers int) error {
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	ps, _, err := ReadShape(prev)
	if err != nil {
		return err
	}
	ns, size, err := ReadShape(next)
	if err != nil {
		return err
	}
	if !ps.Equal(ns) {
		return errors.New("contribution size mismatch")
	}
	if size != ns.Size(sha256.Size) {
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
	pf, err := os.Open(prev)
	if err != nil {
		return err
	}
	defer pf.Close()
	got, err := readAt(nf, size-sha256.Size-1, sha256.Size+1)
	if err != nil {
		return err
	}
	if got[0] != sha256.Size {
		return fmt.Errorf("%w: the challenge field's length is %d, not %d", ErrNotPhase2, got[0], sha256.Size)
	}
	if !bytes.Equal(got[1:], challenge) {
		return errors.New("the challenge does not match the previous contribution's hash")
	}

	// the proofs, canonical
	C := ns.Commitments()
	proofs := make([]cmpc.UpdateProof, 1+C) // δ, then σ₀ ... σ_{C-1}
	pr := bufio.NewReader(io.NewSectionReader(nf, ns.offProofs(), int64(len(proofs))*proofLen))
	for i := range proofs {
		if err := canonical(pr, &proofs[i]); err != nil {
			return fmt.Errorf("%w: proof %d: %v", ErrNotPhase2, i, err)
		}
	}
	pa, err := readAnchors(pf, ps)
	if err != nil {
		return err
	}
	na, err := readAnchors(nf, ns)
	if err != nil {
		return err
	}

	// one random combination per update group: group 0 is δ (flat index 0 is [δ]₁, then PKK, then Z), group 1+i is σᵢ
	groups := make([]*pairAccum, 1+C)
	for g := range groups {
		groups[g] = &pairAccum{}
		if _, err := groups[g].x.SetRandom(); err != nil {
			return err
		}
	}
	// [δ]₁ with coefficient 1: previous side [δ]₁ of prev, next side [δ']₁
	groups[0].addPoint(&pa.delta1, &na.delta1)
	secs := []vsection{
		// δ: the previous side is the upload's PKK and Z, the next side the head's (they are over δ: the ratio runs backwards)
		{group: 0, off: ns.offPKK(), count: ns.PKK, flat: 1, backwards: true},
		{group: 0, off: ns.offZ(), count: ns.Z, flat: 1 + ns.PKK, backwards: true},
	}
	for i, k := range ns.CKK {
		secs = append(secs, vsection{group: 1 + i, off: ns.offCKK(i), count: k})
	}
	if err := sumSections(pf, nf, secs, groups, workers); err != nil {
		return err
	}

	for i := 0; i < C; i++ {
		g2 := cmpc.ValueUpdate{Previous: &pa.sigma[i], Next: &na.sigma[i]}
		var err error
		if ns.CKK[i] == 0 {
			err = proofs[1+i].Verify(challenge, mpcsetup.DST_SIGMA+byte(i), g2)
		} else {
			prevSum, nextSum := groups[1+i].result()
			err = proofs[1+i].Verify(challenge, mpcsetup.DST_SIGMA+byte(i), cmpc.ValueUpdate{Previous: &prevSum, Next: &nextSum}, g2)
		}
		if err != nil {
			return fmt.Errorf("failed to verify contribution to σ[%d]: %w", i, err)
		}
	}
	prevSum, nextSum := groups[0].result()
	if err := proofs[0].Verify(challenge, mpcsetup.DST_DELTA,
		cmpc.ValueUpdate{Previous: &prevSum, Next: &nextSum},
		cmpc.ValueUpdate{Previous: &pa.delta2, Next: &na.delta2}); err != nil {
		return fmt.Errorf("failed to verify contribution to δ: %w", err)
	}
	return nil
}

// a run of G1 points at the same offset in both files, summed into group with coefficients x^(flat), x^(flat+1), ...
type vsection struct {
	group     int
	off       int64
	count     int64
	flat      int64
	backwards bool // the head's points are the "next" side and the upload's the "previous" one
}

// pairAccum: Σ cₖ·previousₖ and Σ cₖ·nextₖ for one update, with cₖ = xᵏ
type pairAccum struct {
	x          fr.Element
	mu         sync.Mutex
	prev, next curve.G1Jac
}

func (a *pairAccum) addPoint(prev, next *curve.G1Affine) {
	var p, n curve.G1Jac
	p.FromAffine(prev)
	n.FromAffine(next)
	a.mu.Lock()
	a.prev.AddAssign(&p)
	a.next.AddAssign(&n)
	a.mu.Unlock()
}

func (a *pairAccum) result() (prev, next curve.G1Affine) {
	prev.FromJacobian(&a.prev)
	next.FromJacobian(&a.next)
	return
}

type vblock struct {
	sec        vsection
	start      int64
	head, upld []byte
}

// sumSections reads each section from both files a block at a time and adds the blocks to their groups on workers goroutines.
func sumSections(head, upload io.ReaderAt, secs []vsection, groups []*pairAccum, workers int) error {
	jobs := make(chan *vblock, workers)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var first error
	var stop atomic.Bool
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
				if err := b.run(groups[b.sec.group]); err != nil {
					fail(err)
				}
			}
		}()
	}
	var readErr error
read:
	for _, s := range secs {
		hr := bufio.NewReaderSize(io.NewSectionReader(head, s.off, s.count*g1Compressed), 1<<22)
		ur := bufio.NewReaderSize(io.NewSectionReader(upload, s.off, s.count*g1Compressed), 1<<22)
		for start := int64(0); start < s.count; start += streamChunk {
			if stop.Load() {
				break read
			}
			k := min(int64(streamChunk), s.count-start)
			b := &vblock{sec: s, start: start, head: make([]byte, k*g1Compressed), upld: make([]byte, k*g1Compressed)}
			if _, err := io.ReadFull(hr, b.head); err != nil {
				readErr = fmt.Errorf("%w: the file ends early", ErrNotPhase2)
				break read
			}
			if _, err := io.ReadFull(ur, b.upld); err != nil {
				readErr = fmt.Errorf("%w: the file ends early", ErrNotPhase2)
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
	return readErr
}

func decodeG1s(data []byte) ([]curve.G1Affine, error) {
	pts := make([]curve.G1Affine, len(data)/g1Compressed)
	for i := range pts {
		if err := decodeExact(data[i*g1Compressed:(i+1)*g1Compressed], &pts[i]); err != nil {
			return nil, fmt.Errorf("%w: a G1 point: %v", ErrNotPhase2, err)
		}
	}
	return pts, nil
}

func (b *vblock) run(a *pairAccum) error {
	hp, err := decodeG1s(b.head)
	if err != nil {
		return err
	}
	up, err := decodeG1s(b.upld)
	if err != nil {
		return err
	}
	c := make([]fr.Element, len(hp))
	var e big.Int
	e.SetInt64(b.sec.flat + b.start)
	c[0].Exp(a.x, &e)
	for i := 1; i < len(c); i++ {
		c[i].Mul(&c[i-1], &a.x)
	}
	cfg := ecc.MultiExpConfig{NbTasks: 1}
	var hs, us curve.G1Jac
	if _, err := hs.MultiExp(hp, c, cfg); err != nil {
		return err
	}
	if _, err := us.MultiExp(up, c, cfg); err != nil {
		return err
	}
	a.mu.Lock()
	if b.sec.backwards {
		a.prev.AddAssign(&us)
		a.next.AddAssign(&hs)
	} else {
		a.prev.AddAssign(&hs)
		a.next.AddAssign(&us)
	}
	a.mu.Unlock()
	return nil
}
