package ceremony

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"runtime"
	"sync"
	"sync/atomic"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// readCommonsFast decodes a commons stream (commonsPrefix's: the domain m, [β]₂, [τⁱ]₁ for 1 ≤ i ≤ 2m-2, [τⁱ]₂ for 1 ≤ i ≤ m-1,
// [βτⁱ]₁ and [ατⁱ]₁ for 0 ≤ i ≤ m-1) into what gnark's SrsCommons.ReadFrom gives for it, on every core. gnark's reader decodes
// the points one at a time (its refs are single points, so gnark-crypto's parallel slice decoding is never reached): at 2^24 that
// is about 67 million decompressions with subgroup checks on one core, hours. Here every point goes through the same gnark-crypto
// SetBytes gnark's Decoder calls for a compressed point (on the curve, in the subgroup, canonical), a block of points at a time
// on every core, into the same slices with the same generators at index 0 (TestReadCommonsFastMatchesGnark). Every point must be
// compressed, as the phase-1 seal writes them and as commonsDomain's size check implies; a point that is not is refused.
func readCommonsFast(r io.Reader, m int64) (*mpcsetup.SrsCommons, error) {
	var nb [8]byte
	if _, err := io.ReadFull(r, nb[:]); err != nil {
		return nil, err
	}
	if int64(binary.BigEndian.Uint64(nb[:])) != m {
		return nil, errors.New("the commons stream is not of the domain asked for")
	}
	var c mpcsetup.SrsCommons
	c.G1.Tau = make([]curve.G1Affine, 2*m-1)
	c.G2.Tau = make([]curve.G2Affine, m)
	c.G1.AlphaTau = make([]curve.G1Affine, m)
	c.G1.BetaTau = make([]curve.G1Affine, m)
	_, _, c.G1.Tau[0], c.G2.Tau[0] = curve.Generators()
	setG1 := func(p *curve.G1Affine, b []byte) error { _, err := p.SetBytes(b); return err }
	setG2 := func(p *curve.G2Affine, b []byte) error { _, err := p.SetBytes(b); return err }
	beta := make([]curve.G2Affine, 1)
	if err := decodeParallel(r, beta, g2Compressed, setG2, "[β]₂"); err != nil {
		return nil, err
	}
	c.G2.Beta = beta[0]
	if err := decodeParallel(r, c.G1.Tau[1:], g1Compressed, setG1, "[τⁱ]₁"); err != nil {
		return nil, err
	}
	if err := decodeParallel(r, c.G2.Tau[1:], g2Compressed, setG2, "[τⁱ]₂"); err != nil {
		return nil, err
	}
	if err := decodeParallel(r, c.G1.BetaTau, g1Compressed, setG1, "[βτⁱ]₁"); err != nil {
		return nil, err
	}
	if err := decodeParallel(r, c.G1.AlphaTau, g1Compressed, setG1, "[ατⁱ]₁"); err != nil {
		return nil, err
	}
	return &c, nil
}

// compressedMask: the point's first byte says compressed (either sign, or the point at infinity), as gnark-crypto encodes it.
func compressedMask(b byte) bool {
	switch b & (0b111 << 5) {
	case 0b100 << 5, 0b101 << 5, 0b110 << 5:
		return true
	}
	return false
}

// decodeParallel reads len(out) points of size bytes each and decodes them with set, a block at a time on every core.
func decodeParallel[T any](r io.Reader, out []T, size int, set func(*T, []byte) error, what string) error {
	const block = 1 << 16
	workers := runtime.GOMAXPROCS(0)
	buf := make([]byte, min(block, len(out))*size)
	for start := 0; start < len(out); start += block {
		n := min(block, len(out)-start)
		if _, err := io.ReadFull(r, buf[:n*size]); err != nil {
			return fmt.Errorf("the commons, %s: %w", what, err)
		}
		var bad atomic.Int64
		bad.Store(-1)
		var wg sync.WaitGroup
		per := (n + workers - 1) / workers
		for a := 0; a < n; a += per {
			wg.Add(1)
			go func(a, e int) {
				defer wg.Done()
				for i := a; i < e; i++ {
					p := buf[i*size : (i+1)*size]
					if !compressedMask(p[0]) || set(&out[start+i], p) != nil {
						bad.CompareAndSwap(-1, int64(start+i))
						return
					}
				}
			}(a, min(a+per, n))
		}
		wg.Wait()
		if i := bad.Load(); i >= 0 {
			return fmt.Errorf("the commons, %s: point %d is not a compressed point of the group", what, i)
		}
	}
	return nil
}
