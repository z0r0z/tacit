package ceremony

import (
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// The domain separator gnark's Phase1.Seal hands to BeaconContributions (phase1.go, gnark v0.16.5).
const sealDST = "Groth16 MPC Setup - Phase 1"

// CommonsSize is the exact size of gnark's SrsCommons serialization of the domain n: u64 N, [β]₂, [τⁱ]₁ for 1 ≤ i ≤ 2N-2,
// [τⁱ]₂ for 1 ≤ i ≤ N-1, [βτⁱ]₁ and [ατⁱ]₁ for 0 ≤ i ≤ N-1 (the generators [τ⁰] are left out). It is a Phase1 file without its
// three proofs and its challenge field.
func CommonsSize(n uint64) int64 { return ShapeSize(n, 0) - proofsLen - 1 }

// CheckSRS: the generators at index 0, nothing degenerate, one tau across the four vectors (gnark's randomized
// SameRatioMany), and [beta]_1 consistent with [beta]_2. In memory: SealInMemory's check; CheckSRSFile is the streamed one.
func CheckSRS(c *mpcsetup.SrsCommons) error {
	N := len(c.G2.Tau)
	if N < 2 || N&(N-1) != 0 || len(c.G1.Tau) != 2*N-1 || len(c.G1.AlphaTau) != N || len(c.G1.BetaTau) != N {
		return errors.New("bad lengths")
	}
	_, _, g1, g2 := curve.Generators()
	if !c.G1.Tau[0].Equal(&g1) || !c.G2.Tau[0].Equal(&g2) {
		return errors.New("tau^0 is not the standard generator")
	}
	if c.G1.Tau[1].IsInfinity() || c.G1.Tau[1].Equal(&g1) || c.G1.AlphaTau[0].IsInfinity() || c.G1.BetaTau[0].IsInfinity() || c.G2.Beta.IsInfinity() {
		return errors.New("degenerate tau/alpha/beta")
	}
	if err := cmpc.SameRatioMany(c.G1.Tau, c.G2.Tau, c.G1.AlphaTau, c.G1.BetaTau); err != nil {
		return fmt.Errorf("same ratio: %w", err)
	}
	return checkBeta(&c.G1.BetaTau[0], &c.G2.Beta)
}

func checkBeta(beta1 *curve.G1Affine, beta2 *curve.G2Affine) error {
	_, _, g1, g2 := curve.Generators()
	var ng1 curve.G1Affine
	ng1.Neg(&g1)
	ok, err := curve.PairingCheck([]curve.G1Affine{*beta1, ng1}, []curve.G2Affine{g2, *beta2})
	if err != nil || !ok {
		return errors.New("[beta]_1 and [beta]_2 disagree")
	}
	return nil
}

// CheckSRSFile is CheckSRS on a commons file, streamed: the size against the domain it declares, every point decoded with
// gnark's checks (on the curve, in the subgroup) and canonical, the same degeneracy checks, one SameRatio pass over the four
// vectors a block at a time on every core (sameRatioStream, with an independent random scalar per group; the generators the
// file leaves out are put back at index 0, as gnark's reader does), then [β]₁ against [β]₂. workers <= 0 uses every core.
func CheckSRSFile(path string, workers int) error {
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	var nb [8]byte
	if _, err := f.ReadAt(nb[:], 0); err != nil {
		return errors.New("the commons: too short")
	}
	n := binary.BigEndian.Uint64(nb[:])
	if n < 2 || n&(n-1) != 0 || n > 1<<maxLogN {
		return fmt.Errorf("the commons: the domain %d is not a power of two from 2 to 2^%d", n, maxLogN)
	}
	if st.Size() != CommonsSize(n) {
		return fmt.Errorf("the commons: %d bytes, want %d for the domain %d", st.Size(), CommonsSize(n), n)
	}
	N := int64(n)
	var beta2 curve.G2Affine
	var tau1, beta0, alpha0 curve.G1Affine
	betaAt := int64(8+g2Compressed) + (2*N-2)*g1Compressed + (N-1)*g2Compressed
	for _, x := range []struct {
		off int64
		sz  int
		p   any
	}{{8, g2Compressed, &beta2}, {8 + g2Compressed, g1Compressed, &tau1}, {betaAt, g1Compressed, &beta0}, {betaAt + N*g1Compressed, g1Compressed, &alpha0}} {
		b, err := readAt(f, x.off, x.sz)
		if err != nil {
			return err
		}
		if err := decodeExact(b, x.p); err != nil {
			return fmt.Errorf("the commons: %v", err)
		}
	}
	_, _, g1, _ := curve.Generators()
	if tau1.IsInfinity() || tau1.Equal(&g1) || alpha0.IsInfinity() || beta0.IsInfinity() || beta2.IsInfinity() {
		return errors.New("degenerate tau/alpha/beta")
	}
	r := bufio.NewReaderSize(io.NewSectionReader(f, 8+g2Compressed, st.Size()-8-g2Compressed), 1<<22)
	if err := sameRatioStream(r, n, workers); err != nil {
		return fmt.Errorf("same ratio: %w", err)
	}
	return checkBeta(&beta0, &beta2)
}

// SealStream turns the head into the ceremony's output, streamed: the last contribution gnark's Phase1.Seal makes (τ', α', β'
// from BeaconContributions over the hash of the head, gnark's domain separator and the beacon: public randomness announced
// after the chain closed, so no contributor could have chosen it), applied a block of points at a time on every core as a
// contribution is (scaleParameters), written as gnark's SrsCommons serialization, then checked by CheckSRSFile before it is
// renamed to out. The bytes are those of gnark's Seal followed by SrsCommons.WriteTo. It returns their SHA-256.
//
// The head must carry a contribution: the chain's base (the all-generators start, with no challenge) is refused, since
// sealing it alone gives a τ, α and β anyone can compute from the beacon. SealChain seals a closed chain's head.
func SealStream(head string, beacon []byte, out string, workers int) (string, error) {
	return sealStream(head, "", beacon, out, workers)
}

// ErrBaseHead: the file to seal is a chain's base, with no contribution on it.
var ErrBaseHead = errors.New("the file is the chain's base, with no contribution: there is nothing to seal")

// sealStream is SealStream; a non-empty want is the head's SHA-256, checked before anything is written.
func sealStream(head, want string, beacon []byte, out string, workers int) (string, error) {
	if len(beacon) == 0 {
		return "", errors.New("a beacon is needed to seal")
	}
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	size, err := CheckShape(head)
	if err != nil {
		return "", err
	}
	n, err := Domain(head)
	if err != nil {
		return "", err
	}
	if size == ShapeSize(n, 0) {
		return "", ErrBaseHead
	}
	// the hash gnark's Seal takes (p.hash(): its serialization of the head) is the file's: every point is checked to re-encode
	// to its bytes below, so a file that is not in gnark's form is refused rather than sealed under another hash
	hh, err := FileSHA256(head)
	if err != nil {
		return "", err
	}
	if want != "" && hh != want {
		return "", fmt.Errorf("the head is %s, not the closed head %s", hh, want)
	}
	hash, _ := hex.DecodeString(hh)
	c := cmpc.BeaconContributions(hash, []byte(sealDST), beacon, 3)
	tau, alpha, beta := c[0], c[1], c[2]

	f, err := os.Open(head)
	if err != nil {
		return "", err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 1<<22)
	for i := 0; i < 3; i++ { // the proofs: not part of the commons, but they must be well formed
		var p cmpc.UpdateProof
		if err := canonical(r, &p); err != nil {
			return "", fmt.Errorf("%w: proof %d: %v", ErrNotAccumulator, i, err)
		}
	}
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
	if err := scaleParameters(r, w, n, &tau, &alpha, &beta, workers); err != nil {
		return "", err
	}
	if err := readChallengeTail(r); err != nil {
		return "", err
	}
	if err := w.Flush(); err != nil {
		return "", err
	}
	if err := o.Sync(); err != nil {
		return "", err
	}
	if err := o.Close(); err != nil {
		return "", err
	}
	if err := CheckSRSFile(tmp, workers); err != nil {
		return "", fmt.Errorf("the sealed commons do not check: %w", err)
	}
	if err := os.Rename(tmp, out); err != nil {
		return "", err
	}
	ok = true
	return hex.EncodeToString(h.Sum(nil)), nil
}

// SealInMemory is gnark's own Phase1.Seal on the head in memory, checked with CheckSRS (in memory) and written with
// SrsCommons.WriteTo: the reference SealStream is tested against, and seal --gnark's second opinion. It returns the file's
// SHA-256.
func SealInMemory(head *mpcsetup.Phase1, beacon []byte, out string) (string, error) {
	if len(beacon) == 0 {
		return "", errors.New("a beacon is needed to seal")
	}
	if len(head.Challenge) == 0 {
		return "", ErrBaseHead
	}
	c := head.Seal(beacon)
	if err := CheckSRS(&c); err != nil {
		return "", fmt.Errorf("the sealed commons do not check: %w", err)
	}
	f, err := os.Create(out + ".tmp")
	if err != nil {
		return "", err
	}
	h := sha256.New()
	bw := bufio.NewWriterSize(io.MultiWriter(f, h), 1<<24)
	if _, err := c.WriteTo(bw); err != nil {
		f.Close()
		os.Remove(out + ".tmp")
		return "", err
	}
	if err := bw.Flush(); err != nil {
		f.Close()
		os.Remove(out + ".tmp")
		return "", err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(out + ".tmp")
		return "", err
	}
	if err := f.Close(); err != nil {
		os.Remove(out + ".tmp")
		return "", err
	}
	if err := os.Rename(out+".tmp", out); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
