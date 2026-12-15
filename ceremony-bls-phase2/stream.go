package ceremony

// A contribution made by streaming the file instead of loading it. gnark's Phase2.Contribute decodes the whole file into memory
// (Z and PKK, about 32 million G1 points at 2^24 for SP1's wrap circuit: about 3 GB as affine points, more while decoding) and
// then scales it. The update is a scaling of every point by one known scalar per part (δ for [δ]₁ and [δ]₂, δ⁻¹ for PKK and Z,
// σᵢ for SigmaCKK[i] and [σᵢ]₂), so it can be done a block of points at a time, on every core, with a few MB in memory. The file
// it writes is the one gnark's Contribute would write for the same secrets: the same layout, the same proofs of knowledge
// (gnark-crypto's UpdateValues on the hash of the input, with gnark's DSTs), and gnark's Phase2.Verify checks it
// (stream_test.go compares the bytes with gnark's update for fixed secrets).
//
// The input's hash (the challenge) is taken over its bytes as they are; every point is decoded (on the curve and in the
// subgroup, as gnark's decoder checks) and must re-encode to exactly the same bytes, so that hash is the hash gnark would compute
// of the decoded Phase2. The subgroup check matters for the contributor too: a point outside the subgroup, scaled by the
// secret, could leak the secret modulo a small order to whoever sent the file.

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

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

var streamChunk int64 = 1 << 13 // points per block of work: 384 KB of G1 (a variable for the tests)

// secrets of one contribution: δ and one σ per commitment. Zero values are drawn at random (UpdateValues does it).
type secrets struct {
	delta fr.Element
	sigma []fr.Element
}

func (s *secrets) wipe() {
	s.delta.SetZero()
	for i := range s.sigma {
		s.sigma[i].SetZero()
	}
}

// ContributeStream reads the Phase2 file at in, adds a contribution with fresh secrets and writes it to out (atomically,
// through out.tmp). workers <= 0 uses every core. It returns the contribution hash (the SHA-256 of out).
func ContributeStream(in, out string, workers int) (string, error) {
	return contributeStream(in, out, workers, nil)
}

// contributeStream with fixed secrets (tests) or fresh ones (sec nil).
func contributeStream(in, out string, workers int, sec *secrets) (string, error) {
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	shape, _, err := ReadShape(in)
	if err != nil {
		return "", err
	}
	challenge, err := FileSHA256(in)
	if err != nil {
		return "", err
	}
	chal, _ := hex.DecodeString(challenge)

	// the secrets and their proofs of knowledge, exactly as Phase2.Contribute makes them
	var s secrets
	s.sigma = make([]fr.Element, shape.Commitments())
	if sec != nil {
		s.delta = sec.delta
		copy(s.sigma, sec.sigma)
	}
	defer s.wipe()
	pDelta := cmpc.UpdateValues(&s.delta, chal, mpcsetup.DST_DELTA)
	pSigma := make([]cmpc.UpdateProof, len(s.sigma))
	for i := range s.sigma {
		pSigma[i] = cmpc.UpdateValues(&s.sigma[i], chal, mpcsetup.DST_SIGMA+byte(i))
	}
	var deltaInv fr.Element
	deltaInv.Inverse(&s.delta)
	defer deltaInv.SetZero()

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
	ok := false
	defer func() {
		if !ok {
			o.Close()
			os.Remove(tmp)
		}
	}()
	h := sha256.New()
	w := bufio.NewWriterSize(io.MultiWriter(o, h), 1<<22)

	// a count field: copied, and it must be what the shape says
	count := func(n int, want int64) error {
		b := make([]byte, n)
		if _, err := io.ReadFull(r, b); err != nil {
			return fmt.Errorf("%w: the file ends early", ErrNotPhase2)
		}
		var got int64
		if n == 2 {
			got = int64(binary.BigEndian.Uint16(b))
		} else {
			got = int64(binary.BigEndian.Uint32(b))
		}
		if got != want {
			return fmt.Errorf("%w: a count changed while reading", ErrNotPhase2)
		}
		_, err := w.Write(b)
		return err
	}
	// one point, scaled
	one := func(g2 bool, k *fr.Element) error {
		return scaleSection(r, w, g2, 1, k, 1)
	}

	if err := count(2, int64(shape.Commitments())); err != nil {
		return "", err
	}
	if err := one(false, &s.delta); err != nil { // [δ]₁
		return "", err
	}
	if err := count(4, shape.PKK); err != nil {
		return "", err
	}
	if err := scaleSection(r, w, false, shape.PKK, &deltaInv, workers); err != nil { // PKK / δ
		return "", err
	}
	if err := count(4, shape.Z); err != nil {
		return "", err
	}
	if err := scaleSection(r, w, false, shape.Z, &deltaInv, workers); err != nil { // Z / δ
		return "", err
	}
	if err := one(true, &s.delta); err != nil { // [δ]₂
		return "", err
	}
	for i, k := range shape.CKK {
		if err := count(4, k); err != nil {
			return "", err
		}
		if err := scaleSection(r, w, false, k, &s.sigma[i], workers); err != nil { // SigmaCKK[i]·σᵢ
			return "", err
		}
	}
	for i := range shape.CKK {
		if err := one(true, &s.sigma[i]); err != nil { // [σᵢ]₂
			return "", err
		}
	}
	// the input's proofs: checked to decode and re-encode exactly, then replaced by this contribution's
	for i := 0; i < 1+shape.Commitments(); i++ {
		var p cmpc.UpdateProof
		if err := canonical(r, &p); err != nil {
			return "", fmt.Errorf("%w: proof %d: %v", ErrNotPhase2, i, err)
		}
	}
	if _, err := pDelta.WriteTo(w); err != nil {
		return "", err
	}
	for i := range pSigma {
		if _, err := pSigma[i].WriteTo(w); err != nil {
			return "", err
		}
	}
	// the input's challenge field (none, or the 32 bytes it carried), then the end of the file
	l, err := r.ReadByte()
	if err != nil || (l != 0 && l != sha256.Size) {
		return "", fmt.Errorf("%w: the challenge field", ErrNotPhase2)
	}
	if _, err := io.CopyN(io.Discard, r, int64(l)); err != nil {
		return "", fmt.Errorf("%w: the challenge field", ErrNotPhase2)
	}
	if _, err := r.ReadByte(); err != io.EOF {
		return "", fmt.Errorf("%w: bytes after the end", ErrNotPhase2)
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
	return hex.EncodeToString(h.Sum(nil)), nil
}

// canonical decodes an UpdateProof from r and checks it re-encodes to the bytes read.
func canonical(r io.Reader, p *cmpc.UpdateProof) error {
	buf := make([]byte, proofLen)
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
	default:
		panic("decodeExact: not a point")
	}
	return nil
}

func pointSize(g2 bool) int {
	if g2 {
		return g2Compressed
	}
	return g1Compressed
}

type block struct {
	data []byte
	done chan error
}

// scaleSection reads count points (G1, or G2 when g2) from r, multiplies each by k on workers goroutines and writes them to w
// in order. About 2·workers blocks are in memory at once.
func scaleSection(r io.Reader, w io.Writer, g2 bool, count int64, k *fr.Element, workers int) error {
	if count == 0 {
		return nil
	}
	var kb big.Int
	k.BigInt(&kb)
	defer kb.SetInt64(0)
	sz := int64(pointSize(g2))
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
				b.done <- scaleBlock(b.data, g2, &kb)
			}
		}()
	}
	readErr := make(chan error, 1)
	go func() {
		defer close(order)
		defer close(jobs)
		for start := int64(0); start < count; start += streamChunk {
			if stop.Load() {
				readErr <- nil
				return
			}
			n := min(int64(streamChunk), count-start)
			b := &block{data: make([]byte, n*sz), done: make(chan error, 1)}
			if _, err := io.ReadFull(r, b.data); err != nil {
				readErr <- fmt.Errorf("%w: the file ends early", ErrNotPhase2)
				return
			}
			order <- b
			jobs <- b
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

// scaleBlock decodes the block's points, multiplies each by k (in Jacobian coordinates, then one batched conversion back to
// affine) and writes them back in place.
func scaleBlock(data []byte, g2 bool, k *big.Int) error {
	sz := pointSize(g2)
	n := len(data) / sz
	if g2 { // only [δ]₂ and the [σᵢ]₂: one point at a time
		var p curve.G2Affine
		for i := 0; i < n; i++ {
			if err := decodeExact(data[i*sz:(i+1)*sz], &p); err != nil {
				return fmt.Errorf("%w: a G2 point: %v", ErrNotPhase2, err)
			}
			p.ScalarMultiplication(&p, k)
			e := p.Bytes()
			copy(data[i*sz:], e[:])
		}
		return nil
	}
	jac := make([]curve.G1Jac, n)
	var p curve.G1Affine
	for i := 0; i < n; i++ {
		if err := decodeExact(data[i*sz:(i+1)*sz], &p); err != nil {
			return fmt.Errorf("%w: a G1 point: %v", ErrNotPhase2, err)
		}
		jac[i].FromAffine(&p)
		jac[i].ScalarMultiplication(&jac[i], k)
	}
	aff := curve.BatchJacobianToAffineG1(jac)
	for i := range aff {
		e := aff[i].Bytes()
		copy(data[i*sz:], e[:])
	}
	return nil
}
