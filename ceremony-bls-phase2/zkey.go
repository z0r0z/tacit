// zkey.go: the second kind of chain this tool runs. Next to the wrap circuit's gnark Phase2 files, a chain may hold snarkjs zkey
// files (Groth16, BLS12-381): phase 2 of a circom circuit's key, pool v2's transact circuit, so its browser prover (snarkjs) loads
// the ceremony's key as it is. The queue, the coordinator, the receipts, the beacon plan and the close are the same; only the file,
// the contribution and the check of a link differ (this file), and the seal (zkeyseal.go) is snarkjs's own beacon step.
//
// A contribution is snarkjs's (zkey_contribute.js, snarkjs 0.7.6): a fresh δ, [δ]₁ and [δ]₂ in the header multiplied by δ, the
// private-wire keys (section 8) and H (section 9) by δ⁻¹, and a record appended to section 10 with the proof of knowledge of δ
// over the transcript of every record before it (BLAKE2b-512), its G2 base hashed from that transcript exactly as snarkjs does
// (hashToG2: ChaCha20 seeded by the transcript, ffjavascript's G2.fromRng). The record carries no name (the receipt does), so every
// contribution adds exactly ZkeyContributionSize bytes and the coordinator knows the size of an upload before it arrives.
//
// The check of a link (VerifyZkeyLink) is the one snarkjs's verifyFromInit makes for the last record, against the file before it
// instead of against the circuit's first file: the transcript, the proof of knowledge, [δ]₁ following it, [δ]₂ matching [δ]₁, the
// private-wire keys and H scaled by δ⁻¹ (one random linear combination of both, both files side by side), and everything else
// byte for byte unchanged. Every point of the new file that a contribution writes is decoded with gnark-crypto's checks (canonical,
// on the curve, in the subgroup). The coordinator can also run snarkjs's own verifyFromInit on each upload (--zkey-check).
package ceremony

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"runtime"
	"sync"

	"github.com/consensys/gnark-crypto/ecc"
	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fp"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"golang.org/x/crypto/blake2b"
)

// ErrNotZkey: the file is not a groth16 zkey on BLS12-381 laid out as snarkjs writes it.
var ErrNotZkey = errors.New("the file is not a BLS12-381 groth16 zkey")

// IsZkey: the file starts with a zkey's magic (a quick sniff; ReadZkey checks the layout).
func IsZkey(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var m [4]byte
	_, err = io.ReadFull(f, m[:])
	return err == nil && string(m[:]) == "zkey"
}

const (
	zn8q, zn8r = 48, 32
	zG1, zG2   = 2 * zn8q, 4 * zn8q // affine, little-endian Montgomery
	// the groth16 header (section 2): n8q, q, n8r, r, nVars, nPublic, domainSize, then [α]₁ [β]₁ [β]₂ [γ]₂ [δ]₁ [δ]₂
	zHeaderFixed = 4 + zn8q + 4 + zn8r + 4 + 4 + 4
	zHeaderSize  = zHeaderFixed + zG1 + zG1 + zG2 + zG2 + zG1 + zG2
	zDelta1At    = zHeaderFixed + zG1 + zG1 + zG2 + zG2 // offset of [δ]₁ in section 2
	// ZkeyContributionSize is what one contribution adds to a zkey: its record, with no parameters (no name).
	ZkeyContributionSize = 3*zG1 + zG2 + 64 + 4 + 4
	zMaxContributions    = 1 << 16
	zMaxLogDomain        = 28
)

// zsec is one section of a zkey: where its data starts in the file and its size.
type zsec struct{ off, size int64 }

// Zkey is the layout of a zkey file, read from its section table and its header (nothing is allocated from the counts).
type Zkey struct {
	Size          int64
	NVars         int64
	NPublic       int64
	Domain        int64
	Contributions int
	sec           [11]zsec // by section id, 1..10
	order         []uint32 // the ids in file order
	contribAt     []int64  // offset of each record in the file
}

var zq, zr = fp.Modulus(), fr.Modulus()

func leBig(b []byte) *big.Int {
	r := make([]byte, len(b))
	for i := range b {
		r[len(b)-1-i] = b[i]
	}
	return new(big.Int).SetBytes(r)
}

// ReadZkey reads and checks the layout of the zkey at path: the binfile header, every section exactly once and nothing else, the
// curve, the protocol, every section's size against the counts, and the contribution records.
func ReadZkey(path string) (*Zkey, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	z := &Zkey{Size: st.Size()}
	bad := func(format string, a ...any) error {
		return fmt.Errorf("%w: %s", ErrNotZkey, fmt.Sprintf(format, a...))
	}
	var hdr [12]byte
	if _, err := f.ReadAt(hdr[:], 0); err != nil {
		return nil, bad("too short")
	}
	if string(hdr[:4]) != "zkey" || binary.LittleEndian.Uint32(hdr[4:]) != 1 || binary.LittleEndian.Uint32(hdr[8:]) != 10 {
		return nil, bad("not a version-1 zkey with 10 sections")
	}
	pos := int64(12)
	for i := 0; i < 10; i++ {
		var sh [12]byte
		if _, err := f.ReadAt(sh[:], pos); err != nil {
			return nil, bad("section table cut short")
		}
		id, size := binary.LittleEndian.Uint32(sh[:4]), int64(binary.LittleEndian.Uint64(sh[4:]))
		if id < 1 || id > 10 || z.sec[id].off != 0 {
			return nil, bad("section %d missing, repeated or unknown", id)
		}
		if size < 0 || size > z.Size-pos-12 {
			return nil, bad("section %d runs past the end of the file", id)
		}
		z.sec[id] = zsec{pos + 12, size}
		z.order = append(z.order, id)
		pos += 12 + size
	}
	if pos != z.Size {
		return nil, bad("%d bytes after the last section", z.Size-pos)
	}
	read := func(id uint32, off, n int64) ([]byte, error) {
		if off+n > z.sec[id].size {
			return nil, bad("section %d is too short", id)
		}
		b := make([]byte, n)
		_, err := f.ReadAt(b, z.sec[id].off+off)
		return b, err
	}
	b, err := read(1, 0, 4)
	if err != nil {
		return nil, err
	}
	if z.sec[1].size != 4 || binary.LittleEndian.Uint32(b) != 1 {
		return nil, bad("not a groth16 key")
	}
	if z.sec[2].size != zHeaderSize {
		return nil, bad("the groth16 header is %d bytes, not %d", z.sec[2].size, zHeaderSize)
	}
	h, err := read(2, 0, zHeaderFixed)
	if err != nil {
		return nil, err
	}
	if binary.LittleEndian.Uint32(h[0:]) != zn8q || leBig(h[4:4+zn8q]).Cmp(zq) != 0 ||
		binary.LittleEndian.Uint32(h[4+zn8q:]) != zn8r || leBig(h[8+zn8q:8+zn8q+zn8r]).Cmp(zr) != 0 {
		return nil, bad("not on BLS12-381")
	}
	o := 8 + zn8q + zn8r
	z.NVars = int64(binary.LittleEndian.Uint32(h[o:]))
	z.NPublic = int64(binary.LittleEndian.Uint32(h[o+4:]))
	z.Domain = int64(binary.LittleEndian.Uint32(h[o+8:]))
	if z.Domain < 2 || z.Domain&(z.Domain-1) != 0 || z.Domain > 1<<zMaxLogDomain || z.NVars < z.NPublic+1 {
		return nil, bad("odd counts: %d wires, %d public, domain %d", z.NVars, z.NPublic, z.Domain)
	}
	want := map[uint32]int64{3: (z.NPublic + 1) * zG1, 5: z.NVars * zG1, 6: z.NVars * zG1, 7: z.NVars * zG2,
		8: (z.NVars - z.NPublic - 1) * zG1, 9: z.Domain * zG1}
	for id, n := range want {
		if z.sec[id].size != n {
			return nil, bad("section %d is %d bytes, %d expected", id, z.sec[id].size, n)
		}
	}
	c, err := read(4, 0, 4)
	if err != nil {
		return nil, err
	}
	if n := int64(binary.LittleEndian.Uint32(c)); z.sec[4].size != 4+n*(12+zn8r) {
		return nil, bad("the coefficients section is %d bytes for %d coefficients", z.sec[4].size, n)
	}
	// section 10: csHash, count, the records
	m, err := read(10, 0, 68)
	if err != nil {
		return nil, err
	}
	n := int(binary.LittleEndian.Uint32(m[64:]))
	if n > zMaxContributions {
		return nil, bad("%d contributions", n)
	}
	at := int64(68)
	for i := 0; i < n; i++ {
		r, err := read(10, at, 3*zG1+zG2+64+8)
		if err != nil {
			return nil, err
		}
		typ := binary.LittleEndian.Uint32(r[3*zG1+zG2+64:])
		pl := int64(binary.LittleEndian.Uint32(r[3*zG1+zG2+68:]))
		if typ > 1 {
			return nil, bad("contribution %d has type %d", i, typ)
		}
		p, err := read(10, at+ZkeyContributionSize, pl)
		if err != nil {
			return nil, err
		}
		if err := checkParams(p); err != nil {
			return nil, bad("contribution %d: %v", i, err)
		}
		z.contribAt = append(z.contribAt, z.sec[10].off+at)
		at += ZkeyContributionSize + pl
	}
	if at != z.sec[10].size {
		return nil, bad("%d bytes after the last contribution", z.sec[10].size-at)
	}
	z.Contributions = n
	return z, nil
}

// checkParams: a record's parameters as snarkjs reads them (types 1 name, 2 iterations, 3 beacon hash, in that order, at most once).
func checkParams(p []byte) error {
	last := byte(0)
	for i := 0; i < len(p); {
		t := p[i]
		if t <= last || t > 3 {
			return errors.New("parameters out of order or unknown")
		}
		last = t
		if i+2 > len(p) {
			return errors.New("parameters cut short")
		}
		if t == 2 {
			i += 2
			continue
		}
		l := int(p[i+1])
		if i+2+l > len(p) {
			return errors.New("parameters cut short")
		}
		i += 2 + l
	}
	return nil
}

// --- points in the zkey's form

var qLimbs = func() [6]uint64 {
	var l [6]uint64
	for i, w := range zq.Bits() { // 64-bit words, least significant first
		l[i] = uint64(w)
	}
	return l
}()

// belowQ: the limbs are below q
func belowQ(l [6]uint64) bool {
	for i := 5; i >= 0; i-- {
		if l[i] != qLimbs[i] {
			return l[i] < qLimbs[i]
		}
	}
	return false
}

// fpLEM: 48 bytes, the little-endian Montgomery form, which is gnark-crypto's own internal form of fp.Element.
func fpLEM(b []byte) (fp.Element, bool) {
	var l [6]uint64
	for i := range l {
		l[i] = binary.LittleEndian.Uint64(b[8*i:])
	}
	return fp.Element(l), belowQ(l)
}

func putFpLEM(b []byte, e *fp.Element) {
	for i, w := range e {
		binary.LittleEndian.PutUint64(b[8*i:], w)
	}
}

var errPoint = errors.New("a point is not canonical, not on the curve or not in the subgroup")

// g1LEM decodes a G1 point (all zeros: the point at infinity) with every check.
func g1LEM(b []byte) (curve.G1Affine, error) {
	var p curve.G1Affine
	x, okx := fpLEM(b[:zn8q])
	y, oky := fpLEM(b[zn8q:zG1])
	if !okx || !oky {
		return p, errPoint
	}
	p.X, p.Y = x, y
	if p.IsInfinity() {
		return p, nil
	}
	if !p.IsOnCurve() || !p.IsInSubGroup() {
		return p, errPoint
	}
	return p, nil
}

func putG1LEM(b []byte, p *curve.G1Affine) {
	if p.IsInfinity() {
		clear(b[:zG1])
		return
	}
	putFpLEM(b, &p.X)
	putFpLEM(b[zn8q:], &p.Y)
}

func g2LEM(b []byte) (curve.G2Affine, error) {
	var p curve.G2Affine
	var ok [4]bool
	p.X.A0, ok[0] = fpLEM(b[0:])
	p.X.A1, ok[1] = fpLEM(b[zn8q:])
	p.Y.A0, ok[2] = fpLEM(b[2*zn8q:])
	p.Y.A1, ok[3] = fpLEM(b[3*zn8q:])
	if !ok[0] || !ok[1] || !ok[2] || !ok[3] {
		return p, errPoint
	}
	if p.IsInfinity() {
		return p, nil
	}
	if !p.IsOnCurve() || !p.IsInSubGroup() {
		return p, errPoint
	}
	return p, nil
}

func putG2LEM(b []byte, p *curve.G2Affine) {
	if p.IsInfinity() {
		clear(b[:zG2])
		return
	}
	putFpLEM(b, &p.X.A0)
	putFpLEM(b[zn8q:], &p.X.A1)
	putFpLEM(b[2*zn8q:], &p.Y.A0)
	putFpLEM(b[3*zn8q:], &p.Y.A1)
}

// --- the transcript, as snarkjs hashes it: every point uncompressed, big-endian, which is gnark-crypto's RawBytes for a point
// that is not at infinity (the four points of a record never are)

type zrecord struct {
	raw               []byte // the record as it is in the file, parameters included
	deltaAfter, s, sx curve.G1Affine
	spx               curve.G2Affine
	transcript        []byte
	typ               uint32
}

func parseRecord(raw []byte) (zrecord, error) {
	r := zrecord{raw: raw}
	var err error
	if r.deltaAfter, err = g1LEM(raw[0:]); err != nil {
		return r, err
	}
	if r.s, err = g1LEM(raw[zG1:]); err != nil {
		return r, err
	}
	if r.sx, err = g1LEM(raw[2*zG1:]); err != nil {
		return r, err
	}
	if r.spx, err = g2LEM(raw[3*zG1:]); err != nil {
		return r, err
	}
	r.transcript = raw[3*zG1+zG2 : 3*zG1+zG2+64]
	r.typ = binary.LittleEndian.Uint32(raw[3*zG1+zG2+64:])
	return r, nil
}

func hashPubKey(h io.Writer, r *zrecord) {
	a, b, c, d := r.deltaAfter.RawBytes(), r.s.RawBytes(), r.sx.RawBytes(), r.spx.RawBytes()
	h.Write(a[:])
	h.Write(b[:])
	h.Write(c[:])
	h.Write(d[:])
	h.Write(r.transcript)
}

// transcriptFor is the transcript a new record (s, sx) after the given records carries.
func transcriptFor(csHash []byte, recs []zrecord, s, sx *curve.G1Affine) []byte {
	h, _ := blake2b.New512(nil)
	h.Write(csHash)
	for i := range recs {
		hashPubKey(h, &recs[i])
	}
	a, b := s.RawBytes(), sx.RawBytes()
	h.Write(a[:])
	h.Write(b[:])
	return h.Sum(nil)
}

// --- hashToG2: snarkjs's keypair.js hashToG2, ffjavascript 0.3's ChaCha and wasm_curve fromRng, on BLS12-381's G2

type chacha struct {
	state, buf [16]uint32
	idx        int
}

func newChaCha(seed [8]uint32) *chacha {
	c := &chacha{idx: 16}
	c.state = [16]uint32{0x61707865, 0x3320646E, 0x79622D32, 0x6B206574}
	copy(c.state[4:12], seed[:])
	return c
}

func qr(s *[16]uint32, a, b, c, d int) {
	s[a] += s[b]
	s[d] ^= s[a]
	s[d] = s[d]<<16 | s[d]>>16
	s[c] += s[d]
	s[b] ^= s[c]
	s[b] = s[b]<<12 | s[b]>>20
	s[a] += s[b]
	s[d] ^= s[a]
	s[d] = s[d]<<8 | s[d]>>24
	s[c] += s[d]
	s[b] ^= s[c]
	s[b] = s[b]<<7 | s[b]>>25
}

func (c *chacha) update() {
	c.buf = c.state
	for i := 0; i < 10; i++ {
		qr(&c.buf, 0, 4, 8, 12)
		qr(&c.buf, 1, 5, 9, 13)
		qr(&c.buf, 2, 6, 10, 14)
		qr(&c.buf, 3, 7, 11, 15)
		qr(&c.buf, 0, 5, 10, 15)
		qr(&c.buf, 1, 6, 11, 12)
		qr(&c.buf, 2, 7, 8, 13)
		qr(&c.buf, 3, 4, 9, 14)
	}
	for i := range c.buf {
		c.buf[i] += c.state[i]
	}
	c.idx = 0
	for i := 12; i < 16; i++ { // the counter, carried across the four words
		c.state[i]++
		if c.state[i] != 0 {
			break
		}
	}
}

func (c *chacha) u32() uint32 {
	if c.idx == 16 {
		c.update()
	}
	c.idx++
	return c.buf[c.idx-1]
}

func (c *chacha) u64() uint64 { hi := uint64(c.u32()); return hi<<32 | uint64(c.u32()) }

// fpFromRng: ffjavascript's F1.fromRng: six 64-bit draws, least significant first, masked to 381 bits, drawn again until below q.
// The number is used as the field's internal (Montgomery) form as it is, so it is gnark-crypto's fp.Element with those limbs.
func fpFromRng(c *chacha) fp.Element {
	for {
		var l [6]uint64
		for i := range l {
			l[i] = c.u64()
		}
		l[5] &= 1<<61 - 1
		if belowQ(l) {
			return fp.Element(l)
		}
	}
}

// negative: wasmcurves' isNegative, above (q-1)/2 (an F2 element by its c1, or its c0 when c1 is zero)
func negative2(e *curve.E2) bool {
	if e.A1.IsZero() {
		return e.A0.LexicographicallyLargest()
	}
	return e.A1.LexicographicallyLargest()
}

var g2Cofactor, _ = new(big.Int).SetString("5d543a95414e7f1091d50792876a202cd91de4547085abaa68a205b2e5a7ddfa628f1cb4d9e82ef21537e293a6691ae1616ec6e786f0c70cf1c38e31c7238e5", 16)

// hashToG2 is the G2 point snarkjs derives from a transcript: x drawn until x³ + b is a square, the root whose sign is the drawn bit,
// times G2's full cofactor (double and add: the point is not in the subgroup yet, so no endomorphism shortcut).
func hashToG2(hash []byte) curve.G2Affine {
	var seed [8]uint32
	for i := range seed {
		seed[i] = binary.BigEndian.Uint32(hash[4*i:])
	}
	c := newChaCha(seed)
	var b curve.E2
	b.A0.SetUint64(4)
	b.A1.SetUint64(4)
	var x, rhs curve.E2
	var greatest bool
	for {
		x.A0 = fpFromRng(c)
		x.A1 = fpFromRng(c)
		greatest = c.u32()&1 == 1
		rhs.Square(&x).Mul(&rhs, &x).Add(&rhs, &b)
		if rhs.Legendre() != -1 {
			break
		}
	}
	var y curve.E2
	y.Sqrt(&rhs)
	if greatest != negative2(&y) {
		y.Neg(&y)
	}
	var p, acc curve.G2Jac
	p.X, p.Y = x, y
	p.Z.SetOne()
	acc.Set(&p)
	for i := g2Cofactor.BitLen() - 2; i >= 0; i-- {
		acc.DoubleAssign()
		if g2Cofactor.Bit(i) == 1 {
			acc.AddAssign(&p)
		}
	}
	var out curve.G2Affine
	out.FromJacobian(&acc)
	return out
}

// --- reading the parts a contribution changes

func zreadAt(f *os.File, off, n int64) ([]byte, error) {
	b := make([]byte, n)
	_, err := f.ReadAt(b, off)
	return b, err
}

// zmpc: section 10 of a zkey, parsed
type zmpc struct {
	csHash []byte
	recs   []zrecord
}

func readMPC(f *os.File, z *Zkey) (zmpc, error) {
	b, err := zreadAt(f, z.sec[10].off, z.sec[10].size)
	if err != nil {
		return zmpc{}, err
	}
	m := zmpc{csHash: b[:64]}
	for i, at := range z.contribAt {
		lo := at - z.sec[10].off
		hi := z.sec[10].size
		if i+1 < len(z.contribAt) {
			hi = z.contribAt[i+1] - z.sec[10].off
		}
		r, err := parseRecord(b[lo:hi])
		if err != nil {
			return m, fmt.Errorf("contribution %d: %w", i, err)
		}
		m.recs = append(m.recs, r)
	}
	return m, nil
}

// scalePoints reads n G1 points from r, multiplies each by k and writes them to w, a block at a time on every core.
func scalePoints(r io.Reader, w io.Writer, n int64, k *big.Int) error {
	const block = 1 << 14
	workers := runtime.GOMAXPROCS(0)
	buf := make([]byte, block*zG1)
	for done := int64(0); done < n; {
		m := min(int64(block), n-done)
		b := buf[:m*zG1]
		if _, err := io.ReadFull(r, b); err != nil {
			return err
		}
		var wg sync.WaitGroup
		errs := make([]error, workers)
		for t := 0; t < workers; t++ {
			wg.Add(1)
			go func(t int) {
				defer wg.Done()
				for i := int64(t); i < m; i += int64(workers) {
					p, err := g1LEM(b[i*zG1:])
					if err != nil {
						errs[t] = err
						return
					}
					p.ScalarMultiplication(&p, k)
					putG1LEM(b[i*zG1:], &p)
				}
			}(t)
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				return err
			}
		}
		if _, err := w.Write(b); err != nil {
			return err
		}
		done += m
	}
	return nil
}

func randNonzero() (fr.Element, error) {
	var e fr.Element
	for e.IsZero() {
		if _, err := e.SetRandom(); err != nil {
			return e, err
		}
	}
	return e, nil
}

// ContributeZkey adds this machine's contribution to the zkey in, writing out (atomically): fresh randomness from the system's
// generator, dropped when this returns. It returns the SHA-256 of out (the contribution hash, as for every file of a chain).
func ContributeZkey(in, out string) (string, error) {
	z, err := ReadZkey(in)
	if err != nil {
		return "", err
	}
	f, err := os.Open(in)
	if err != nil {
		return "", err
	}
	defer f.Close()
	mpc, err := readMPC(f, z)
	if err != nil {
		return "", err
	}
	head, err := zreadAt(f, z.sec[2].off, zHeaderSize)
	if err != nil {
		return "", err
	}
	d1, err := g1LEM(head[zDelta1At:])
	if err != nil {
		return "", fmt.Errorf("[δ]₁: %w", err)
	}
	d2, err := g2LEM(head[zDelta1At+zG1:])
	if err != nil {
		return "", fmt.Errorf("[δ]₂: %w", err)
	}

	// δ, and the proof of knowledge of it: s random in G1, sx = δ·s, spx = δ·hashToG2(transcript)
	delta, err := randNonzero()
	if err != nil {
		return "", err
	}
	k, err := randNonzero()
	if err != nil {
		return "", err
	}
	var db, kb, dinv big.Int
	delta.BigInt(&db)
	k.BigInt(&kb)
	var di fr.Element
	di.Inverse(&delta)
	di.BigInt(&dinv)
	_, _, g1, _ := curve.Generators()
	var rec zrecord
	rec.s.ScalarMultiplication(&g1, &kb)
	rec.sx.ScalarMultiplication(&rec.s, &db)
	rec.transcript = transcriptFor(mpc.csHash, mpc.recs, &rec.s, &rec.sx)
	sp := hashToG2(rec.transcript)
	rec.spx.ScalarMultiplication(&sp, &db)
	d1.ScalarMultiplication(&d1, &db)
	d2.ScalarMultiplication(&d2, &db)
	rec.deltaAfter = d1
	putG1LEM(head[zDelta1At:], &d1)
	putG2LEM(head[zDelta1At+zG1:], &d2)
	defer func() {
		delta.SetZero()
		di.SetZero()
		db.SetInt64(0)
		dinv.SetInt64(0)
		k.SetZero()
		kb.SetInt64(0)
	}()

	raw := make([]byte, ZkeyContributionSize) // type 0, no parameters
	putG1LEM(raw[0:], &rec.deltaAfter)
	putG1LEM(raw[zG1:], &rec.s)
	putG1LEM(raw[2*zG1:], &rec.sx)
	putG2LEM(raw[3*zG1:], &rec.spx)
	copy(raw[3*zG1+zG2:], rec.transcript)

	return writeAtomic(out, func(w io.Writer) error {
		var hdr [12]byte
		copy(hdr[:], "zkey")
		binary.LittleEndian.PutUint32(hdr[4:], 1)
		binary.LittleEndian.PutUint32(hdr[8:], 10)
		if _, err := w.Write(hdr[:]); err != nil {
			return err
		}
		for id := uint32(1); id <= 10; id++ { // snarkjs writes its contributions in this order too
			s := z.sec[id]
			size := s.size
			if id == 10 {
				size += ZkeyContributionSize
			}
			var sh [12]byte
			binary.LittleEndian.PutUint32(sh[:], id)
			binary.LittleEndian.PutUint64(sh[4:], uint64(size))
			if _, err := w.Write(sh[:]); err != nil {
				return err
			}
			r := bufio.NewReaderSize(io.NewSectionReader(f, s.off, s.size), 1<<20)
			switch id {
			case 2:
				if _, err := w.Write(head); err != nil {
					return err
				}
			case 8, 9:
				if err := scalePoints(r, w, s.size/zG1, &dinv); err != nil {
					return err
				}
			case 10:
				b, err := zreadAt(f, s.off, s.size)
				if err != nil {
					return err
				}
				binary.LittleEndian.PutUint32(b[64:], uint32(z.Contributions+1))
				if _, err := w.Write(b); err != nil {
					return err
				}
				if _, err := w.Write(raw); err != nil {
					return err
				}
			default:
				if _, err := io.Copy(w, r); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// sameSection: section id of a and b hold the same bytes (from byte skip on)
func sameSection(fa, fb *os.File, a, b *Zkey, id uint32, skip, n int64) error {
	ra := bufio.NewReaderSize(io.NewSectionReader(fa, a.sec[id].off+skip, n), 1<<20)
	rb := bufio.NewReaderSize(io.NewSectionReader(fb, b.sec[id].off+skip, n), 1<<20)
	x, y := make([]byte, 1<<16), make([]byte, 1<<16)
	for left := n; left > 0; {
		m := min(left, int64(len(x)))
		if _, err := io.ReadFull(ra, x[:m]); err != nil {
			return err
		}
		if _, err := io.ReadFull(rb, y[:m]); err != nil {
			return err
		}
		if !bytes.Equal(x[:m], y[:m]) {
			return fmt.Errorf("section %d changed, which a contribution does not touch", id)
		}
		left -= m
	}
	return nil
}

// combine reads n G1 points of section id from both files and returns Σ rᵢ·prevᵢ and Σ rᵢ·nextᵢ for fresh random rᵢ (independent
// of each file), checking every point of next. Points are read a block at a time.
func combine(fp_, fn *os.File, p, n *Zkey, id uint32, accP, accN *curve.G1Jac) error {
	count := p.sec[id].size / zG1
	const block = 1 << 14
	rp := bufio.NewReaderSize(io.NewSectionReader(fp_, p.sec[id].off, p.sec[id].size), 1<<20)
	rn := bufio.NewReaderSize(io.NewSectionReader(fn, n.sec[id].off, n.sec[id].size), 1<<20)
	bp, bn := make([]byte, block*zG1), make([]byte, block*zG1)
	pp, pn := make([]curve.G1Affine, block), make([]curve.G1Affine, block)
	sc := make([]fr.Element, block)
	for done := int64(0); done < count; {
		m := min(int64(block), count-done)
		if _, err := io.ReadFull(rp, bp[:m*zG1]); err != nil {
			return err
		}
		if _, err := io.ReadFull(rn, bn[:m*zG1]); err != nil {
			return err
		}
		workers := runtime.GOMAXPROCS(0)
		var wg sync.WaitGroup
		errs := make([]error, workers)
		for t := 0; t < workers; t++ {
			wg.Add(1)
			go func(t int) {
				defer wg.Done()
				for i := int64(t); i < m; i += int64(workers) {
					var err error
					if pn[i], err = g1LEM(bn[i*zG1:]); err != nil {
						errs[t] = fmt.Errorf("section %d point %d: %w", id, done+i, err)
						return
					}
					// the file before was checked when it came in; decode it without the subgroup check
					x, _ := fpLEM(bp[i*zG1:])
					y, _ := fpLEM(bp[i*zG1+zn8q:])
					pp[i].X, pp[i].Y = x, y
				}
			}(t)
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				return err
			}
		}
		for i := int64(0); i < m; i++ {
			// 128-bit random scalars
			var b [16]byte
			if _, err := rand.Read(b[:]); err != nil {
				return err
			}
			sc[i].SetBytes(b[:])
		}
		var sP, sN curve.G1Jac
		if _, err := sP.MultiExp(pp[:m], sc[:m], ecc.MultiExpConfig{}); err != nil {
			return err
		}
		if _, err := sN.MultiExp(pn[:m], sc[:m], ecc.MultiExpConfig{}); err != nil {
			return err
		}
		accP.AddAssign(&sP)
		accN.AddAssign(&sN)
		done += m
	}
	return nil
}

// VerifyZkeyLink checks that next is prev with one more contribution on it: see the file comment.
func VerifyZkeyLink(prev, next string) error {
	p, err := ReadZkey(prev)
	if err != nil {
		return fmt.Errorf("the file before: %w", err)
	}
	n, err := ReadZkey(next)
	if err != nil {
		return err
	}
	if n.Contributions != p.Contributions+1 || n.Size != p.Size+ZkeyContributionSize {
		return fmt.Errorf("not one contribution on the file before: %d records (%d before), %d bytes (%d before)", n.Contributions, p.Contributions, n.Size, p.Size)
	}
	fp_, err := os.Open(prev)
	if err != nil {
		return err
	}
	defer fp_.Close()
	fn, err := os.Open(next)
	if err != nil {
		return err
	}
	defer fn.Close()
	for _, id := range []uint32{1, 3, 4, 5, 6, 7} {
		if err := sameSection(fp_, fn, p, n, id, 0, p.sec[id].size); err != nil {
			return err
		}
	}
	if err := sameSection(fp_, fn, p, n, 2, 0, zDelta1At); err != nil {
		return err
	}
	if err := sameSection(fp_, fn, p, n, 10, 0, 64); err != nil {
		return err
	}
	if err := sameSection(fp_, fn, p, n, 10, 68, p.sec[10].size-68); err != nil {
		return errors.New("the records before the new one changed")
	}
	mp, err := readMPC(fp_, p)
	if err != nil {
		return fmt.Errorf("the file before: %w", err)
	}
	mn, err := readMPC(fn, n)
	if err != nil {
		return err
	}
	rec := mn.recs[len(mn.recs)-1]
	if rec.typ != 0 || len(rec.raw) != ZkeyContributionSize {
		return errors.New("the new record is not a plain contribution (a type-0 record with no parameters)")
	}
	if rec.deltaAfter.IsInfinity() || rec.s.IsInfinity() || rec.sx.IsInfinity() || rec.spx.IsInfinity() {
		return errors.New("the new record holds the point at infinity")
	}
	hp, err := zreadAt(fp_, p.sec[2].off+zDelta1At, zG1+zG2)
	if err != nil {
		return err
	}
	hn, err := zreadAt(fn, n.sec[2].off+zDelta1At, zG1+zG2)
	if err != nil {
		return err
	}
	pd1, err := g1LEM(hp)
	if err != nil {
		return err
	}
	pd2, err := g2LEM(hp[zG1:])
	if err != nil {
		return err
	}
	nd1, err := g1LEM(hn)
	if err != nil {
		return fmt.Errorf("[δ]₁: %w", err)
	}
	nd2, err := g2LEM(hn[zG1:])
	if err != nil {
		return fmt.Errorf("[δ]₂: %w", err)
	}
	if !nd1.Equal(&rec.deltaAfter) {
		return errors.New("[δ]₁ is not the new record's")
	}
	if !bytes.Equal(rec.transcript, transcriptFor(mp.csHash, mp.recs, &rec.s, &rec.sx)) {
		return errors.New("the new record's transcript is not the hash of the records before it and its key")
	}
	sp := hashToG2(rec.transcript)
	_, _, g1, g2 := curve.Generators()
	pair := func(what string, a curve.G1Affine, b curve.G2Affine, c curve.G1Affine, d curve.G2Affine) error {
		// e(a, b) = e(c, d)
		var na curve.G1Affine
		na.Neg(&a)
		ok, err := curve.PairingCheck([]curve.G1Affine{na, c}, []curve.G2Affine{b, d})
		if err != nil {
			return err
		}
		if !ok {
			return errors.New(what)
		}
		return nil
	}
	if err := pair("the proof of knowledge of δ does not hold", rec.s, rec.spx, rec.sx, sp); err != nil {
		return err
	}
	if err := pair("[δ]₁ does not follow the proof of knowledge", pd1, rec.spx, nd1, sp); err != nil {
		return err
	}
	if err := pair("[δ]₂ does not match [δ]₁", g1, nd2, nd1, g2); err != nil {
		return err
	}
	// the private-wire keys and H: next·δ'₂ = prev·δ₂, one random combination over both sections
	var accP, accN curve.G1Jac
	for _, id := range []uint32{8, 9} {
		if err := combine(fp_, fn, p, n, id, &accP, &accN); err != nil {
			return err
		}
	}
	var aP, aN curve.G1Affine
	aP.FromJacobian(&accP)
	aN.FromJacobian(&accN)
	return pair("the private-wire keys and H are not the ones before scaled by 1/δ", aN, nd2, aP, pd2)
}
