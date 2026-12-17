package ceremony

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
)

// ErrNotAccumulator: the file is not laid out as a Phase1 accumulator.
var ErrNotAccumulator = errors.New("the file is not a Phase1 accumulator")

// The layout gnark's Phase1.WriteTo produces on BLS12-381, every point compressed (G1 48 bytes, G2 96):
//
//	3 update proofs, each a G1 and a G2                                   3 x 144
//	SrsCommons: u64 N (the domain), G2 beta, (2N-2) G1 tau, (N-1) G2 tau, N G1 beta-tau, N G1 alpha-tau
//	u8 challenge length (0 or 32), the challenge
//
// The size is fixed by N, so CheckShape reads N, requires a power of two inside the supported range and the file's size to
// be exactly that layout with an empty or a 32-byte challenge. Nothing is allocated from a count in the file, and a file
// with an uncompressed point, an extra byte or a short tail is refused: the files of a chain have one canonical form, so
// the hash of the file on disk is the hash of the accumulator it holds.
const (
	g1Compressed, g2Compressed = 48, 96
	proofsLen                  = 3 * (g1Compressed + g2Compressed)
	maxLogN                    = 27
)

// ShapeSize is the exact size of a file of the domain n whose challenge is chal bytes long (0 or 32).
func ShapeSize(n uint64, chal int) int64 {
	N := int64(n)
	return proofsLen + 8 + g2Compressed + (2*N-2)*g1Compressed + (N-1)*g2Compressed + 2*N*g1Compressed + 1 + int64(chal)
}

// Domain reads the domain size N a file declares, without reading the rest.
func Domain(path string) (uint64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	var b [8]byte
	if _, err := f.ReadAt(b[:], proofsLen); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, fmt.Errorf("%w: too short", ErrNotAccumulator)
		}
		return 0, err
	}
	n := binary.BigEndian.Uint64(b[:])
	if n < 2 || n&(n-1) != 0 || n > 1<<maxLogN {
		return 0, fmt.Errorf("%w: the domain %d is not a power of two from 2 to 2^%d", ErrNotAccumulator, n, maxLogN)
	}
	return n, nil
}

// CheckShape returns the file's size when it is laid out as above, and an error otherwise.
func CheckShape(path string) (int64, error) {
	n, err := Domain(path)
	if err != nil {
		return 0, err
	}
	st, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	if st.Size() != ShapeSize(n, 0) && st.Size() != ShapeSize(n, 32) {
		return 0, fmt.Errorf("%w: %d bytes for a domain of %d, want %d (no challenge) or %d (with one)", ErrNotAccumulator, st.Size(), n, ShapeSize(n, 0), ShapeSize(n, 32))
	}
	return st.Size(), nil
}
