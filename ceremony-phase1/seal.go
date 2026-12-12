package ceremony

import (
	"bufio"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// CheckSRS: the generators at index 0, nothing degenerate, one tau across the four vectors (gnark's randomized
// SameRatioMany), and [beta]_1 consistent with [beta]_2.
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
	var ng1 curve.G1Affine
	ng1.Neg(&g1)
	ok, err := curve.PairingCheck([]curve.G1Affine{c.G1.BetaTau[0], ng1}, []curve.G2Affine{g2, c.G2.Beta})
	if err != nil || !ok {
		return errors.New("[beta]_1 and [beta]_2 disagree")
	}
	return nil
}

// Seal turns the head into the ceremony's output: the commons of its domain after one last contribution derived from the
// beacon (public randomness announced after the chain closed, so no contributor could have chosen it). It checks the result
// and writes it (gnark's SrsCommons serialization) to out, returning its SHA-256.
func Seal(head *mpcsetup.Phase1, beacon []byte, out string) (string, error) {
	if len(beacon) == 0 {
		return "", errors.New("a beacon is needed to seal")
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
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}
