package ceremony

// Every circuit is set up from the sealed commons of one domain (2^25 at launch), but a circuit's own phase 2 wants the commons
// of its own domain: gnark's Phase2.Initialize and Seal take the domain from the commons they are given (the length of [ατⁱ]₁), so
// keys made from a larger one are keys over the larger domain, with the proving cost and the proving key that go with it. The
// powers of a smaller domain are a prefix of the larger ones ([τⁱ]₁ for i < 2M-1, [τⁱ]₂, [ατⁱ]₁ and [βτⁱ]₁ for i < M), the
// same τ, α and β, so trimming takes no trust and no randomness: anyone gets the same bytes from the same file.
//
//	TrimCommons: gnark's SrsCommons serialization of the domain M, for gnark's phase 2 (the SP1 wrap).
//	ExportPtau:  snarkjs's .ptau (BLS12-381, no contributions listed), for circom circuits (snarkjs prepares phase 2 from it).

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
	"sync"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fp"
)

// commonsLayout: where each vector of a commons file of the domain n starts, after checking the file's size against the
// domain it declares.
type commonsLayout struct {
	n                                int64
	beta2, tau1, tau2, betaT, alphaT int64 // offsets: [β]₂, [τⁱ]₁ (i ≥ 1), [τⁱ]₂ (i ≥ 1), [βτⁱ]₁, [ατⁱ]₁
}

func readLayout(f *os.File) (commonsLayout, error) {
	st, err := f.Stat()
	if err != nil {
		return commonsLayout{}, err
	}
	var nb [8]byte
	if _, err := f.ReadAt(nb[:], 0); err != nil {
		return commonsLayout{}, errors.New("the commons: too short")
	}
	n := binary.BigEndian.Uint64(nb[:])
	if n < 2 || n&(n-1) != 0 || n > 1<<maxLogN {
		return commonsLayout{}, fmt.Errorf("the commons: the domain %d is not a power of two from 2 to 2^%d", n, maxLogN)
	}
	if st.Size() != CommonsSize(n) {
		return commonsLayout{}, fmt.Errorf("the commons: %d bytes, want %d for the domain %d", st.Size(), CommonsSize(n), n)
	}
	N := int64(n)
	l := commonsLayout{n: N, beta2: 8, tau1: 8 + g2Compressed}
	l.tau2 = l.tau1 + (2*N-2)*g1Compressed
	l.betaT = l.tau2 + (N-1)*g2Compressed
	l.alphaT = l.betaT + N*g1Compressed
	return l, nil
}

// trimTarget: the domain 2^logM, which must be from 2 to the file's own.
func trimTarget(l commonsLayout, logM int) (int64, error) {
	if logM < 1 || logM > maxLogN {
		return 0, fmt.Errorf("the domain 2^%d is out of range (1 to %d)", logM, maxLogN)
	}
	m := int64(1) << logM
	if m > l.n {
		return 0, fmt.Errorf("the commons are of the domain %d, smaller than 2^%d", l.n, logM)
	}
	return m, nil
}

// TrimCommons writes, from a sealed commons file, the commons of the domain 2^logM: the byte prefixes of its vectors, which are
// gnark's SrsCommons serialization of the smaller domain. The output is checked (CheckSRSFile, every point decoded and the same
// ratio across the four vectors) before it takes its name; it returns its SHA-256. workers <= 0 uses every core for the check.
func TrimCommons(in string, logM int, out string, workers int) (string, error) {
	f, err := os.Open(in)
	if err != nil {
		return "", err
	}
	defer f.Close()
	l, err := readLayout(f)
	if err != nil {
		return "", err
	}
	m, err := trimTarget(l, logM)
	if err != nil {
		return "", err
	}
	tmp := out + ".tmp"
	o, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp) // a no-op once renamed
	h := sha256.New()
	w := bufio.NewWriterSize(io.MultiWriter(o, h), 1<<22)
	var hdr [8]byte
	binary.BigEndian.PutUint64(hdr[:], uint64(m))
	_, err = w.Write(hdr[:])
	for _, part := range []struct{ off, n int64 }{
		{l.beta2, g2Compressed},
		{l.tau1, (2*m - 2) * g1Compressed},
		{l.tau2, (m - 1) * g2Compressed},
		{l.betaT, m * g1Compressed},
		{l.alphaT, m * g1Compressed},
	} {
		if err != nil {
			break
		}
		_, err = io.Copy(w, io.NewSectionReader(f, part.off, part.n))
	}
	if err == nil {
		err = w.Flush()
	}
	if err == nil {
		err = o.Sync()
	}
	if cerr := o.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", err
	}
	if err := CheckSRSFile(tmp, workers); err != nil {
		return "", fmt.Errorf("the trimmed commons do not check: %w", err)
	}
	if err := os.Rename(tmp, out); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// snarkjs's .ptau layout (binfileutils, "ptau" version 1): sections of (type u32, size u64, data), every integer little-endian,
// the points uncompressed with each coordinate in Montgomery form, little-endian (ffjavascript's LEM): 48-byte field elements on
// BLS12-381, a G2 coordinate as c0 then c1. gnark-crypto keeps fp.Element in the same Montgomery form (R = 2^384) as six
// little-endian limbs, so a coordinate's LEM bytes are its limbs.
const (
	ptauN8   = fp.Bytes // 48
	ptauSG1  = 2 * ptauN8
	ptauSG2  = 4 * ptauN8
	ptauVer  = 1
	ptauSecs = 7
)

func lemFp(b []byte, e *fp.Element) {
	for i, limb := range e {
		binary.LittleEndian.PutUint64(b[8*i:], limb)
	}
}

func lemG1(b []byte, p *curve.G1Affine) {
	lemFp(b[0:], &p.X)
	lemFp(b[ptauN8:], &p.Y)
}

func lemG2(b []byte, p *curve.G2Affine) {
	lemFp(b[0:], &p.X.A0)
	lemFp(b[ptauN8:], &p.X.A1)
	lemFp(b[2*ptauN8:], &p.Y.A0)
	lemFp(b[3*ptauN8:], &p.Y.A1)
}

// convertPoints reads count compressed points from f at off and writes them in LEM to w, decoding (on the curve, in the subgroup,
// canonical) a block at a time on every core.
func convertPoints(w io.Writer, f *os.File, off, count int64, g2 bool, workers int) error {
	in, outSz := int64(g1Compressed), int64(ptauSG1)
	if g2 {
		in, outSz = g2Compressed, ptauSG2
	}
	const blk = 1 << 14
	r := bufio.NewReaderSize(io.NewSectionReader(f, off, count*in), 1<<22)
	src := make([]byte, blk*in)
	dst := make([]byte, blk*outSz)
	for done := int64(0); done < count; {
		k := min(int64(blk), count-done)
		if _, err := io.ReadFull(r, src[:k*in]); err != nil {
			return err
		}
		var wg sync.WaitGroup
		errs := make([]error, workers)
		per := (k + int64(workers) - 1) / int64(workers)
		for wk := 0; wk < workers; wk++ {
			lo, hi := int64(wk)*per, min(int64(wk+1)*per, k)
			if lo >= hi {
				break
			}
			wg.Add(1)
			go func(wk int, lo, hi int64) {
				defer wg.Done()
				for i := lo; i < hi; i++ {
					b := src[i*in : (i+1)*in]
					if g2 {
						var p curve.G2Affine
						if err := decodeExact(b, &p); err != nil {
							errs[wk] = fmt.Errorf("point %d: %w", done+i, err)
							return
						}
						lemG2(dst[i*outSz:], &p)
					} else {
						var p curve.G1Affine
						if err := decodeExact(b, &p); err != nil {
							errs[wk] = fmt.Errorf("point %d: %w", done+i, err)
							return
						}
						lemG1(dst[i*outSz:], &p)
					}
				}
			}(wk, lo, hi)
		}
		wg.Wait()
		for _, e := range errs {
			if e != nil {
				return e
			}
		}
		if _, err := w.Write(dst[:k*outSz]); err != nil {
			return err
		}
		done += k
	}
	return nil
}

// ExportPtau writes, from a sealed commons file, snarkjs's .ptau of power logM (BLS12-381): the header (the base field's
// modulus, the power, the ceremony's power taken as the same), [τⁱ]₁ for i < 2·2^logM - 1, [τⁱ]₂, [ατⁱ]₁ and [βτⁱ]₁ for
// i < 2^logM, [β]₂, and an empty contributions section (this ceremony's record is its own transcript, not snarkjs's). The
// generators gnark's file leaves out are put back at index 0. snarkjs's `powersoftau prepare phase2` adds the Lagrange forms a
// circuit's `zkey new` reads, and `powersoftau verify` checks the powers with pairings. Every point is decoded with gnark's
// checks on the way. It returns the file's SHA-256. workers <= 0 uses every core.
func ExportPtau(in string, logM int, out string, workers int) (string, error) {
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	f, err := os.Open(in)
	if err != nil {
		return "", err
	}
	defer f.Close()
	l, err := readLayout(f)
	if err != nil {
		return "", err
	}
	m, err := trimTarget(l, logM)
	if err != nil {
		return "", err
	}
	tmp := out + ".tmp"
	o, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp)
	h := sha256.New()
	w := bufio.NewWriterSize(io.MultiWriter(o, h), 1<<22)
	err = writePtau(w, f, l, m, logM, workers)
	if err == nil {
		err = w.Flush()
	}
	if err == nil {
		err = o.Sync()
	}
	if cerr := o.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", err
	}
	if err := os.Rename(tmp, out); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func writePtau(w io.Writer, f *os.File, l commonsLayout, m int64, logM, workers int) error {
	u32 := func(v uint32) error { return binary.Write(w, binary.LittleEndian, v) }
	u64 := func(v uint64) error { return binary.Write(w, binary.LittleEndian, v) }
	section := func(typ uint32, size int64) error {
		if err := u32(typ); err != nil {
			return err
		}
		return u64(uint64(size))
	}
	if _, err := w.Write([]byte("ptau")); err != nil {
		return err
	}
	if err := u32(ptauVer); err != nil {
		return err
	}
	if err := u32(ptauSecs); err != nil {
		return err
	}
	// 1: the header. n8 (the bytes of a base-field element), q little-endian in n8 bytes, power, ceremony power.
	if err := section(1, 4+ptauN8+4+4); err != nil {
		return err
	}
	if err := u32(ptauN8); err != nil {
		return err
	}
	q := fp.Modulus()
	qb := make([]byte, ptauN8)
	q.FillBytes(qb) // big-endian
	for i, j := 0, len(qb)-1; i < j; i, j = i+1, j-1 {
		qb[i], qb[j] = qb[j], qb[i]
	}
	if _, err := w.Write(qb); err != nil {
		return err
	}
	if err := u32(uint32(logM)); err != nil {
		return err
	}
	if err := u32(uint32(logM)); err != nil {
		return err
	}
	_, _, g1, g2 := curve.Generators()
	var b1 [ptauSG1]byte
	var b2 [ptauSG2]byte
	lemG1(b1[:], &g1)
	lemG2(b2[:], &g2)
	// 2: [τⁱ]₁, i < 2m-1 (the generator, then the file's first 2m-2)
	if err := section(2, (2*m-1)*ptauSG1); err != nil {
		return err
	}
	if _, err := w.Write(b1[:]); err != nil {
		return err
	}
	if err := convertPoints(w, f, l.tau1, 2*m-2, false, workers); err != nil {
		return fmt.Errorf("[τⁱ]₁: %w", err)
	}
	// 3: [τⁱ]₂, i < m
	if err := section(3, m*ptauSG2); err != nil {
		return err
	}
	if _, err := w.Write(b2[:]); err != nil {
		return err
	}
	if err := convertPoints(w, f, l.tau2, m-1, true, workers); err != nil {
		return fmt.Errorf("[τⁱ]₂: %w", err)
	}
	// 4: [ατⁱ]₁, 5: [βτⁱ]₁ (gnark's file holds β's before α's)
	if err := section(4, m*ptauSG1); err != nil {
		return err
	}
	if err := convertPoints(w, f, l.alphaT, m, false, workers); err != nil {
		return fmt.Errorf("[ατⁱ]₁: %w", err)
	}
	if err := section(5, m*ptauSG1); err != nil {
		return err
	}
	if err := convertPoints(w, f, l.betaT, m, false, workers); err != nil {
		return fmt.Errorf("[βτⁱ]₁: %w", err)
	}
	// 6: [β]₂
	if err := section(6, ptauSG2); err != nil {
		return err
	}
	if err := convertPoints(w, f, l.beta2, 1, true, workers); err != nil {
		return fmt.Errorf("[β]₂: %w", err)
	}
	// 7: contributions: none listed
	if err := section(7, 4); err != nil {
		return err
	}
	return u32(0)
}

// PtauSize is the size ExportPtau writes for the power logM.
func PtauSize(logM int) int64 {
	m := int64(1) << logM
	return 4 + 4 + 4 + 7*12 + (4 + ptauN8 + 4 + 4) + (2*m-1)*ptauSG1 + m*ptauSG2 + 2*m*ptauSG1 + ptauSG2 + 4
}
