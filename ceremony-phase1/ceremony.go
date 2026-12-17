// Package ceremony runs Tacit's Phase-1 (powers of tau) ceremony on BLS12-381 for the Groth16 wrapper of the SP1 proofs that
// Praxis locks encrypt to. Filecoin's 2^27 BLS12-381 phase 1 is no longer downloadable anywhere, so this chain starts from the
// all-generators state, at a domain of 2^25 at launch (the wrapper circuit has 15,973,406 constraints, 2^24, with room for it to
// grow; every smaller circuit takes the prefix of its own domain: trim.go), and every contribution is checked
// against the one before it with gnark's Phase1.Verify. Security needs one honest contributor anywhere in the chain.
//
// The files are gnark's Phase1 serialization (bls12-381/mpcsetup). The contribution hash is the SHA-256 of that serialization,
// which is also the challenge the next contribution must carry.
package ceremony

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// The chain's base file is the all-generators accumulator of the domain: its hash depends only on the domain's size.
const BaseIndex = 0

// Read a Phase1 accumulator from a file. The file's layout is checked against its size first (CheckShape), so a length
// prefix that claims more points than the file holds is refused before anything is allocated for them.
func Read(path string) (*mpcsetup.Phase1, error) {
	if _, err := CheckShape(path); err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	p := &mpcsetup.Phase1{}
	if _, err := p.ReadFrom(bufio.NewReaderSize(f, 1<<20)); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNotAccumulator, err)
	}
	return p, nil
}

// Write a Phase1 accumulator to a file (atomically: a temporary file, synced, renamed into place).
func Write(p *mpcsetup.Phase1, path string) error {
	tmp := path + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	w := bufio.NewWriterSize(f, 1<<20)
	if _, err := p.WriteTo(w); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := w.Flush(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

// Genesis writes the all-generators accumulator of the domain 2^logN, the file the first contributor builds on. It is
// written as a stream (writeGenesis): the bytes gnark's NewPhase1(N).WriteTo gives, without holding the accumulator.
func Genesis(logN int, path string) error {
	if logN < 1 || logN > maxLogN {
		return fmt.Errorf("the domain 2^%d is out of range (1 to %d)", logN, maxLogN)
	}
	tmp := path + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	w := bufio.NewWriterSize(f, 1<<22)
	if err := writeGenesis(w, uint64(1)<<logN); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := w.Flush(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

// writeGenesis writes NewPhase1(n)'s serialization: three empty proofs (the point at infinity in G1 and in G2), n, [β]₂ = the G2
// generator, then the G1 generator for every [τⁱ]₁ (i ≥ 1), [βτⁱ]₁ and [ατⁱ]₁ and the G2 generator for every [τⁱ]₂ (i ≥ 1), and no
// challenge.
func writeGenesis(w io.Writer, n uint64) error {
	var inf1 curve.G1Affine
	var inf2 curve.G2Affine
	i1, i2 := inf1.Bytes(), inf2.Bytes()
	_, _, g1, g2 := curve.Generators()
	b1, b2 := g1.Bytes(), g2.Bytes()
	for i := 0; i < 3; i++ {
		if _, err := w.Write(i1[:]); err != nil {
			return err
		}
		if _, err := w.Write(i2[:]); err != nil {
			return err
		}
	}
	var nb [8]byte
	binary.BigEndian.PutUint64(nb[:], n)
	w.Write(nb[:])
	w.Write(b2[:])
	rep := func(b []byte, k uint64) error {
		blk := bytes.Repeat(b, 4096)
		for k > 0 {
			m := min(k, 4096)
			if _, err := w.Write(blk[:int(m)*len(b)]); err != nil {
				return err
			}
			k -= m
		}
		return nil
	}
	if err := rep(b1[:], 2*n-2); err != nil {
		return err
	}
	if err := rep(b2[:], n-1); err != nil {
		return err
	}
	if err := rep(b1[:], 2*n); err != nil {
		return err
	}
	_, err := w.Write([]byte{0})
	return err
}

// CheckGenesis rebuilds the all-generators accumulator of the file's own domain and reports an error unless the file is
// exactly that. It returns the file's SHA-256.
func CheckGenesis(path string) (string, error) {
	n, err := Domain(path)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	if err := writeGenesis(h, n); err != nil {
		return "", err
	}
	want := hex.EncodeToString(h.Sum(nil))
	got, err := FileSHA256(path)
	if err != nil {
		return "", err
	}
	if got != want {
		return "", fmt.Errorf("%s is not the all-generators accumulator of 2^%d: its sha256 is %s, that one's is %s", path, bitsLen(n), got, want)
	}
	return got, nil
}

func bitsLen(n uint64) int {
	k := 0
	for n > 1 {
		n >>= 1
		k++
	}
	return k
}

// Hash is the contribution hash: SHA-256 of the serialized accumulator, which is the challenge the next link carries.
func Hash(p *mpcsetup.Phase1) (string, error) {
	h := sha256.New()
	w := bufio.NewWriterSize(h, 1<<20)
	if _, err := p.WriteTo(w); err != nil {
		return "", err
	}
	if err := w.Flush(); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// FileSHA256 of a file on disk.
func FileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Contribute reads the head, adds this machine's contribution (fresh randomness, discarded when the process ends) and
// writes the result, streaming the file on every core (stream.go). It returns the contribution hash.
func Contribute(in, out string) (string, error) { return ContributeStream(in, out, 0) }

// ContributeInMemory is gnark's own Phase1.Contribute on the whole file in memory: the reference the streamed one is tested
// against.
func ContributeInMemory(in, out string) (string, error) {
	p, err := Read(in)
	if err != nil {
		return "", err
	}
	p.Contribute()
	if err := Write(p, out); err != nil {
		return "", err
	}
	return Hash(p)
}

// Verify that next is a valid contribution on top of prev. next must carry its challenge (the hash of prev): gnark's
// Phase1.Verify accepts a file without one and fills it in, which would leave a file on disk that the link after it
// cannot be checked against.
func Verify(prev, next *mpcsetup.Phase1) error {
	if len(next.Challenge) != sha256.Size {
		return errors.New("the contribution does not carry the hash of the file it builds on")
	}
	return prev.Verify(next)
}
