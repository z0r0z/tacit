package ceremony

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
)

// ErrNotPhase2: the file is not laid out as a Phase2 file of this chain.
var ErrNotPhase2 = errors.New("the file is not a Phase2 file")

// The layout gnark's Phase2.WriteTo produces on BLS12-381 (backend/groth16/bls12-381/mpcsetup, gnark v0.16.5), every point
// compressed (G1 48 bytes, G2 96), counts big-endian:
//
//	u16 C, the number of commitments
//	G1 [δ]₁
//	u32 P, then P G1 points: PKK (the private wires' keys, over δ)
//	u32 Z, then Z G1 points: Z (xⁱt(x)/δ), Z = N-1 for the domain N
//	G2 [δ]₂
//	for each commitment i: u32 Kᵢ, then Kᵢ G1 points: SigmaCKK[i]
//	C G2 points: Sigma[i]
//	the δ update proof (G1 and G2), then C σ update proofs
//	u8 challenge length (0 in the file Initialize writes, 32 in every contribution), the challenge
//
// The size follows from the counts, so ReadShape reads the counts (never allocating from them), requires Z+1 to be a power of
// two, and the file's size to be exactly that layout with an empty or a 32-byte challenge. The files of a chain have one
// canonical form, so the hash of the file on disk is the hash gnark computes of the Phase2 it holds.
const (
	g1Compressed, g2Compressed = 48, 96
	proofLen                   = g1Compressed + g2Compressed
	maxLogN                    = 27
	maxCommitments             = 255 // gnark's DST for σᵢ is one byte
)

// Shape is the counts of a Phase2 file: they fix its size and are the same across a chain.
type Shape struct {
	PKK int64   // private-wire keys
	Z   int64   // N-1
	CKK []int64 // committed elements, per commitment
}

func (s Shape) Commitments() int { return len(s.CKK) }

// Domain is the N of the evaluation domain.
func (s Shape) Domain() int64 { return s.Z + 1 }

// Size is the exact size of a file of this shape whose challenge is chal bytes long (0 or 32).
func (s Shape) Size(chal int) int64 {
	c := int64(len(s.CKK))
	n := int64(2) + g1Compressed + 4 + s.PKK*g1Compressed + 4 + s.Z*g1Compressed + g2Compressed
	for _, k := range s.CKK {
		n += 4 + k*g1Compressed
	}
	return n + c*g2Compressed + proofLen + c*proofLen + 1 + int64(chal)
}

func (s Shape) Equal(o Shape) bool {
	if s.PKK != o.PKK || s.Z != o.Z || len(s.CKK) != len(o.CKK) {
		return false
	}
	for i := range s.CKK {
		if s.CKK[i] != o.CKK[i] {
			return false
		}
	}
	return true
}

func (s Shape) String() string {
	return fmt.Sprintf("domain %d, %d private-wire keys, %d commitment(s) %v", s.Domain(), s.PKK, len(s.CKK), s.CKK)
}

// offsets of the parts of a file of this shape
func (s Shape) offPKK() int64 { return 2 + g1Compressed + 4 }                // first PKK point
func (s Shape) offZ() int64   { return s.offPKK() + s.PKK*g1Compressed + 4 } // first Z point
func (s Shape) offDelta2() int64 {
	return s.offZ() + s.Z*g1Compressed
}
func (s Shape) offCKK(i int) int64 { // first point of SigmaCKK[i]
	o := s.offDelta2() + g2Compressed
	for j := 0; j < i; j++ {
		o += 4 + s.CKK[j]*g1Compressed
	}
	return o + 4
}
func (s Shape) offSigma() int64 { // Sigma[0]
	return s.offCKK(len(s.CKK)) - 4
}
func (s Shape) offProofs() int64 { return s.offSigma() + int64(len(s.CKK))*g2Compressed }

// ReadShape reads the counts of the file at path and checks its size against them; it returns the shape and the size.
func ReadShape(path string) (Shape, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return Shape{}, 0, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return Shape{}, 0, err
	}
	return readShape(f, st.Size())
}

func readShape(f io.ReaderAt, size int64) (Shape, int64, error) {
	var s Shape
	short := fmt.Errorf("%w: too short", ErrNotPhase2)
	u := func(off int64, n int) (uint64, error) {
		var b [4]byte
		if off+int64(n) > size {
			return 0, short
		}
		if _, err := f.ReadAt(b[:n], off); err != nil {
			return 0, short
		}
		if n == 2 {
			return uint64(binary.BigEndian.Uint16(b[:2])), nil
		}
		return uint64(binary.BigEndian.Uint32(b[:4])), nil
	}
	c, err := u(0, 2)
	if err != nil {
		return s, 0, err
	}
	if c > maxCommitments {
		return s, 0, fmt.Errorf("%w: %d commitments (at most %d)", ErrNotPhase2, c, maxCommitments)
	}
	// every count is bounded by what is left of the file before the next is read, so nothing absurd is ever multiplied out
	off := int64(2 + g1Compressed)
	count := func() (int64, error) {
		k, err := u(off, 4)
		if err != nil {
			return 0, err
		}
		off += 4
		if int64(k)*g1Compressed > size-off {
			return 0, short
		}
		off += int64(k) * g1Compressed
		return int64(k), nil
	}
	if s.PKK, err = count(); err != nil {
		return s, 0, err
	}
	if s.Z, err = count(); err != nil {
		return s, 0, err
	}
	n := s.Z + 1
	if n < 2 || n&(n-1) != 0 || n > 1<<maxLogN {
		return s, 0, fmt.Errorf("%w: %d Z points, not one less than a power of two from 2 to 2^%d", ErrNotPhase2, s.Z, maxLogN)
	}
	off += g2Compressed
	s.CKK = make([]int64, 0, c)
	for i := 0; i < int(c); i++ {
		k, err := count()
		if err != nil {
			return s, 0, err
		}
		s.CKK = append(s.CKK, k)
	}
	if size != s.Size(0) && size != s.Size(32) {
		return s, 0, fmt.Errorf("%w: %d bytes for %s, want %d (no challenge) or %d (with one)", ErrNotPhase2, size, s, s.Size(0), s.Size(32))
	}
	var l [1]byte
	if _, err := f.ReadAt(l[:], s.Size(0)-1); err != nil {
		return s, 0, err
	}
	if int64(l[0]) != size-s.Size(0) {
		return s, 0, fmt.Errorf("%w: the challenge field", ErrNotPhase2)
	}
	return s, size, nil
}

// CheckShape returns the file's size when it is laid out as above, and an error otherwise.
func CheckShape(path string) (int64, error) {
	_, n, err := ReadShape(path)
	return n, err
}
