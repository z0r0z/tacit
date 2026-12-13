// Package ceremony runs Tacit's Phase-2 (circuit-specific) Groth16 ceremony on BLS12-381 for SP1's wrap circuit ported to
// BLS12-381, on top of the sealed commons of Tacit's BLS12-381 phase 1 (ceremony-phase1). Security needs one honest contributor
// anywhere in this chain (and one in phase 1).
//
// The files are gnark's Phase2 serialization (backend/groth16/bls12-381/mpcsetup, gnark v0.16.5). The contribution hash is the
// SHA-256 of that serialization, which is also the challenge the next contribution must carry. Contributions and the
// coordinator's checks stream the file (stream.go, vstream.go); gnark's own in-memory Contribute and Verify stay available as
// the reference they are tested against.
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

	"github.com/consensys/gnark-crypto/ecc"
	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark/backend/groth16"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
	"github.com/consensys/gnark/constraint"
	cs "github.com/consensys/gnark/constraint/bls12-381"
)

// The chain's first file is the one Initialize writes from the commons and the circuit.
const BaseIndex = 0

// Read a Phase2 file. Its layout is checked against its size first (CheckShape), so a count that claims more points than the
// file holds is refused before anything is allocated for it.
func Read(path string) (*mpcsetup.Phase2, error) {
	if _, err := CheckShape(path); err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	p := &mpcsetup.Phase2{}
	if _, err := p.ReadFrom(bufio.NewReaderSize(f, 1<<22)); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNotPhase2, err)
	}
	return p, nil
}

// writeAtomic writes through path.tmp (synced, renamed into place) and returns the SHA-256 of what was written.
func writeAtomic(path string, write func(io.Writer) error) (string, error) {
	tmp := path + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	w := bufio.NewWriterSize(io.MultiWriter(f, h), 1<<22)
	err = write(w)
	if err == nil {
		err = w.Flush()
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Write a Phase2 file (atomically). It returns the file's SHA-256.
func Write(p *mpcsetup.Phase2, path string) (string, error) {
	return writeAtomic(path, func(w io.Writer) error { _, err := p.WriteTo(w); return err })
}

// Hash is the contribution hash: SHA-256 of the serialized Phase2, which is the challenge the next link carries.
func Hash(p *mpcsetup.Phase2) (string, error) {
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

// Contribute reads the head, adds this machine's contribution (fresh randomness, discarded when the process ends) and writes
// the result, streaming the file on every core (stream.go). It returns the contribution hash.
func Contribute(in, out string) (string, error) { return ContributeStream(in, out, 0) }

// ContributeInMemory is gnark's own Phase2.Contribute on the whole file in memory: the reference the streamed one is tested
// against.
func ContributeInMemory(in, out string) (string, error) {
	p, err := Read(in)
	if err != nil {
		return "", err
	}
	p.Contribute()
	return Write(p, out)
}

// Verify that next is a valid contribution on top of prev, with gnark's Phase2.Verify (both in memory). next must carry its
// challenge (the hash of prev): gnark's Verify accepts a file without one and fills it in, which would leave a file on disk
// that the link after it cannot be checked against.
func Verify(prev, next *mpcsetup.Phase2) error {
	if len(next.Challenge) != sha256.Size {
		return errors.New("the contribution does not carry the hash of the file it builds on")
	}
	return prev.Verify(next)
}

// CircuitDomain is the domain gnark's Groth16 setup gives a circuit: its constraints, rounded up to a power of two.
func CircuitDomain(r1cs *cs.R1CS) int64 {
	return int64(ecc.NextPowerOfTwo(uint64(r1cs.GetNbConstraints())))
}

// commonsDomain reads the domain a commons file declares and checks the file's size against it.
func commonsDomain(f *os.File) (int64, error) {
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	var nb [8]byte
	if _, err := f.ReadAt(nb[:], 0); err != nil {
		return 0, fmt.Errorf("the commons: %w", err)
	}
	n := int64(binary.BigEndian.Uint64(nb[:]))
	if n < 2 || n&(n-1) != 0 || n > 1<<maxLogN {
		return 0, errors.New("the commons: the domain is not a power of two in range")
	}
	if st.Size() != CommonsSize(n) {
		return 0, fmt.Errorf("the commons: %d bytes, want %d for the domain %d", st.Size(), CommonsSize(n), n)
	}
	return n, nil
}

// commonsPrefix: gnark's SrsCommons serialization of the domain m, read out of a file of the domain n >= m. The powers of the
// smaller domain are a prefix of the larger ones (the same τ, α and β): [β]₂, then the first 2m-2 of [τⁱ]₁ (i ≥ 1), the first
// m-1 of [τⁱ]₂, the first m of [βτⁱ]₁ and of [ατⁱ]₁.
func commonsPrefix(f *os.File, n, m int64) io.Reader {
	var hdr [8]byte
	binary.BigEndian.PutUint64(hdr[:], uint64(m))
	tau1 := int64(8 + g2Compressed)
	tau2 := tau1 + (2*n-2)*g1Compressed
	betaT := tau2 + (n-1)*g2Compressed
	alphaT := betaT + n*g1Compressed
	return io.MultiReader(bytes.NewReader(hdr[:]),
		io.NewSectionReader(f, 8, g2Compressed),
		io.NewSectionReader(f, tau1, (2*m-2)*g1Compressed),
		io.NewSectionReader(f, tau2, (m-1)*g2Compressed),
		io.NewSectionReader(f, betaT, m*g1Compressed),
		io.NewSectionReader(f, alphaT, m*g1Compressed))
}

// ReadCommons reads the sealed phase-1 output (gnark's SrsCommons serialization, as ceremony-phase1's seal writes it), cut to
// the domain m (0: the file's own). The ceremony's phase 1 is one domain for every circuit (2^25), and gnark's Phase2.Initialize
// and Seal take the domain from the commons they are given, so a circuit's phase 2 reads the prefix of its own domain
// (CircuitDomain): keys over a larger domain would make every proof pay for it. The prefix is byte for byte what `tacit-p1ceremony
// trim` writes, so either file gives the same chain; it is decoded on every core as gnark's own reader decodes it (commons_read.go).
func ReadCommons(path string, m int64) (*mpcsetup.SrsCommons, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	n, err := commonsDomain(f)
	if err != nil {
		return nil, err
	}
	if m == 0 {
		m = n
	}
	if m < 2 || m&(m-1) != 0 || m > n {
		return nil, fmt.Errorf("the commons are of the domain %d; the domain %d is not a power of two up to it", n, m)
	}
	return readCommonsFast(bufio.NewReaderSize(commonsPrefix(f, n, m), 1<<22), m)
}

// readCommonsGnark: ReadCommons through gnark's own SrsCommons.ReadFrom (one point at a time), for the tests' comparison.
func readCommonsGnark(path string, m int64) (*mpcsetup.SrsCommons, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	n, err := commonsDomain(f)
	if err != nil {
		return nil, err
	}
	if m == 0 {
		m = n
	}
	var c mpcsetup.SrsCommons
	if _, err := c.ReadFrom(bufio.NewReaderSize(commonsPrefix(f, n, m), 1<<22)); err != nil {
		return nil, fmt.Errorf("the commons: %w", err)
	}
	return &c, nil
}

// ReadR1CS reads a compiled BLS12-381 R1CS (gnark's constraint system serialization, ConstraintSystem.WriteTo).
func ReadR1CS(path string) (*cs.R1CS, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	c := groth16.NewCS(ecc.BLS12_381)
	if _, err := c.ReadFrom(bufio.NewReaderSize(f, 1<<22)); err != nil {
		return nil, fmt.Errorf("the circuit: %w", err)
	}
	r, ok := c.(*cs.R1CS)
	if !ok {
		return nil, errors.New("the circuit is not a BLS12-381 R1CS")
	}
	return r, nil
}

// Initialize is gnark's Phase2.Initialize, on every core (initialize.go): from the commons and the circuit, the chain's first
// file (no randomness: anyone can re-run it and compare) and the evaluations (the parts of the keys no contribution touches),
// which the seal needs. It writes both and returns their SHA-256s; the bytes are those gnark's own Initialize gives. It holds
// the commons, the circuit and the evaluations in memory (see the README for the size at 2^24).
func Initialize(commons *mpcsetup.SrsCommons, r1cs *cs.R1CS, phase2Out, evalsOut string) (p2SHA, evalsSHA string, err error) {
	return initialize(commons, r1cs, phase2Out, evalsOut, false)
}

// InitializeGnark is Initialize with gnark's own Phase2.Initialize (one core for most of it): the reference the parallel one
// is tested against, and init --gnark's second opinion.
func InitializeGnark(commons *mpcsetup.SrsCommons, r1cs *cs.R1CS, phase2Out, evalsOut string) (p2SHA, evalsSHA string, err error) {
	return initialize(commons, r1cs, phase2Out, evalsOut, true)
}

func initialize(commons *mpcsetup.SrsCommons, r1cs *cs.R1CS, phase2Out, evalsOut string, gnark bool) (p2SHA, evalsSHA string, err error) {
	if n := len(commons.G1.AlphaTau); n < r1cs.GetNbConstraints() {
		return "", "", fmt.Errorf("the circuit has %d constraints, more than the commons' domain of %d", r1cs.GetNbConstraints(), n)
	}
	if len(r1cs.CommitmentInfo.(constraint.Groth16Commitments)) > maxCommitments {
		return "", "", errors.New("too many commitments")
	}
	var p *mpcsetup.Phase2
	var evals *mpcsetup.Phase2Evaluations
	if gnark {
		p = new(mpcsetup.Phase2)
		e := p.Initialize(r1cs, commons)
		evals = &e
	} else if p, evals, err = initializeParallel(r1cs, commons, 0); err != nil {
		return "", "", err
	}
	if p2SHA, err = Write(p, phase2Out); err != nil {
		return "", "", err
	}
	if evalsSHA, err = WriteEvals(evals, evalsOut); err != nil {
		return "", "", err
	}
	return p2SHA, evalsSHA, nil
}

// The evaluations file: gnark has no serialization for Phase2Evaluations, so this is one, with gnark-crypto's encoder (counts
// are u32, points compressed):
//
//	magic, G1.A, G1.B, G1.VKK, u32 #CKK then each CKK[i], G2.B, PublicAndCommitmentCommitted as [][]uint64
const evalsMagic = "tacit-bls12-381-phase2-evals-v1\n"

func WriteEvals(e *mpcsetup.Phase2Evaluations, path string) (string, error) {
	return writeAtomic(path, func(w io.Writer) error {
		if _, err := io.WriteString(w, evalsMagic); err != nil {
			return err
		}
		enc := curve.NewEncoder(w)
		ckk := uint32(len(e.G1.CKK))
		pacc := make([][]uint64, len(e.PublicAndCommitmentCommitted))
		for i, s := range e.PublicAndCommitmentCommitted {
			pacc[i] = make([]uint64, len(s))
			for j, v := range s {
				pacc[i][j] = uint64(v)
			}
		}
		for _, v := range []any{e.G1.A, e.G1.B, e.G1.VKK, ckk} {
			if err := enc.Encode(v); err != nil {
				return err
			}
		}
		for i := range e.G1.CKK {
			if err := enc.Encode(e.G1.CKK[i]); err != nil {
				return err
			}
		}
		if err := enc.Encode(e.G2.B); err != nil {
			return err
		}
		return enc.Encode(pacc)
	})
}

func ReadEvals(path string) (*mpcsetup.Phase2Evaluations, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 1<<22)
	m := make([]byte, len(evalsMagic))
	if _, err := io.ReadFull(r, m); err != nil || string(m) != evalsMagic {
		return nil, errors.New("not an evaluations file")
	}
	var e mpcsetup.Phase2Evaluations
	dec := curve.NewDecoder(r)
	var ckk uint32
	for _, v := range []any{&e.G1.A, &e.G1.B, &e.G1.VKK, &ckk} {
		if err := dec.Decode(v); err != nil {
			return nil, fmt.Errorf("the evaluations: %w", err)
		}
	}
	if ckk > maxCommitments {
		return nil, errors.New("the evaluations: too many commitments")
	}
	e.G1.CKK = make([][]curve.G1Affine, ckk)
	for i := range e.G1.CKK {
		if err := dec.Decode(&e.G1.CKK[i]); err != nil {
			return nil, fmt.Errorf("the evaluations: %w", err)
		}
	}
	if err := dec.Decode(&e.G2.B); err != nil {
		return nil, fmt.Errorf("the evaluations: %w", err)
	}
	var pacc [][]uint64
	if err := dec.Decode(&pacc); err != nil {
		return nil, fmt.Errorf("the evaluations: %w", err)
	}
	e.PublicAndCommitmentCommitted = make([][]int, len(pacc))
	for i, s := range pacc {
		e.PublicAndCommitmentCommitted[i] = make([]int, len(s))
		for j, v := range s {
			e.PublicAndCommitmentCommitted[i][j] = int(v)
		}
	}
	if _, err := r.ReadByte(); err != io.EOF {
		return nil, errors.New("the evaluations: bytes after the end")
	}
	return &e, nil
}
