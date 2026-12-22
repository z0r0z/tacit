package ceremony

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fp"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// sealedCommons: a chain of two contributions on the domain 2^logN, sealed (streamed), as a file and as gnark reads it.
func sealedCommons(t *testing.T, logN int) (string, *mpcsetup.SrsCommons) {
	t.Helper()
	dir := t.TempDir()
	g, a, b := filepath.Join(dir, "g"), filepath.Join(dir, "a"), filepath.Join(dir, "b")
	if err := Genesis(logN, g); err != nil {
		t.Fatal(err)
	}
	if _, err := ContributeStream(g, a, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := ContributeStream(a, b, 0); err != nil {
		t.Fatal(err)
	}
	srs := filepath.Join(dir, "srs")
	if _, err := SealStream(b, []byte("tacit trim test beacon"), srs, 0); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(srs)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var c mpcsetup.SrsCommons
	if _, err := c.ReadFrom(f); err != nil {
		t.Fatal(err)
	}
	return srs, &c
}

// gnarkPrefix: gnark's own serialization of the commons cut to the domain m (the vectors' prefixes).
func gnarkPrefix(t *testing.T, c *mpcsetup.SrsCommons, m int) []byte {
	t.Helper()
	var s mpcsetup.SrsCommons
	s.G1.Tau = c.G1.Tau[:2*m-1]
	s.G1.AlphaTau = c.G1.AlphaTau[:m]
	s.G1.BetaTau = c.G1.BetaTau[:m]
	s.G2.Tau = c.G2.Tau[:m]
	s.G2.Beta = c.G2.Beta
	var b bytes.Buffer
	if _, err := s.WriteTo(&b); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// Trimming writes gnark's serialization of the prefixes, for every smaller domain and the file's own; the result passes the
// check; a larger domain is refused; a tampered point inside the kept prefix is refused, one outside it is not read.
func TestTrimCommonsMatchesGnarkPrefix(t *testing.T) {
	const logN = 6
	srs, c := sealedCommons(t, logN)
	dir := t.TempDir()
	for logM := 1; logM <= logN; logM++ {
		out := filepath.Join(dir, "t")
		sum, err := TrimCommons(srs, logM, out, 3)
		if err != nil {
			t.Fatalf("2^%d: %v", logM, err)
		}
		got, _ := os.ReadFile(out)
		if want := gnarkPrefix(t, c, 1<<logM); !bytes.Equal(got, want) {
			t.Fatalf("2^%d: the trimmed file is not gnark's serialization of the prefixes", logM)
		}
		if h, _ := FileSHA256(out); h != sum {
			t.Fatalf("2^%d: returned %s, file %s", logM, sum, h)
		}
		if logM == logN {
			whole, _ := os.ReadFile(srs)
			if !bytes.Equal(got, whole) {
				t.Fatal("trimming to the file's own domain changed it")
			}
		}
	}
	if _, err := TrimCommons(srs, logN+1, filepath.Join(dir, "x"), 0); err == nil {
		t.Fatal("a domain larger than the file's was trimmed")
	}
	// tamper: a point of [ατⁱ]₁ inside the 2^3 prefix (swapped for another valid point), then one past it
	whole, _ := os.ReadFile(srs)
	f, _ := os.Open(srs)
	l, err := readLayout(f)
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		idx  int64
		want bool // refused
	}{{5, true}, {9, false}} {
		bad := append([]byte(nil), whole...)
		at := l.alphaT + tc.idx*g1Compressed
		other := bad[l.alphaT+2*g1Compressed : l.alphaT+3*g1Compressed]
		copy(bad[at:at+g1Compressed], other)
		p := filepath.Join(dir, "bad")
		if err := os.WriteFile(p, bad, 0o644); err != nil {
			t.Fatal(err)
		}
		_, err := TrimCommons(p, 3, filepath.Join(dir, "bad-out"), 0)
		if (err != nil) != tc.want {
			t.Fatalf("[ατ^%d]₁ swapped: refused %v, want %v (%v)", tc.idx, err != nil, tc.want, err)
		}
	}
}

func fromLEM(b []byte) fp.Element {
	var e fp.Element
	for i := range e {
		e[i] = binary.LittleEndian.Uint64(b[8*i:])
	}
	return e
}

// The .ptau carries the same points as gnark's commons, in snarkjs's layout and encoding (read back here limb by limb; snarkjs
// itself is run on it in the box check, see the README).
func TestExportPtauLayout(t *testing.T) {
	const logN, logM = 5, 3
	srs, c := sealedCommons(t, logN)
	out := filepath.Join(t.TempDir(), "p.ptau")
	sum, err := ExportPtau(srs, logM, out, 2)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(out)
	if int64(len(b)) != PtauSize(logM) {
		t.Fatalf("size %d, want %d", len(b), PtauSize(logM))
	}
	if h, _ := FileSHA256(out); h != sum {
		t.Fatal("returned hash is not the file's")
	}
	if string(b[:4]) != "ptau" || binary.LittleEndian.Uint32(b[4:]) != 1 || binary.LittleEndian.Uint32(b[8:]) != 7 {
		t.Fatal("bad magic, version or section count")
	}
	m := 1 << logM
	pos := 12
	sec := func(want uint32) []byte {
		typ, size := binary.LittleEndian.Uint32(b[pos:]), binary.LittleEndian.Uint64(b[pos+4:])
		if typ != want {
			t.Fatalf("section %d where %d was expected", typ, want)
		}
		d := b[pos+12 : pos+12+int(size)]
		pos += 12 + int(size)
		return d
	}
	h := sec(1)
	if binary.LittleEndian.Uint32(h) != 48 || binary.LittleEndian.Uint32(h[52:]) != logM || binary.LittleEndian.Uint32(h[56:]) != logM {
		t.Fatal("bad header")
	}
	q := fp.Modulus().Bytes()
	for i := range q {
		if h[4+i] != q[len(q)-1-i] {
			t.Fatal("the header's q is not BLS12-381's base field, little-endian")
		}
	}
	g1s := func(d []byte, want []curve.G1Affine) {
		if len(d) != len(want)*ptauSG1 {
			t.Fatalf("G1 section of %d bytes, want %d points", len(d), len(want))
		}
		for i := range want {
			x, y := fromLEM(d[i*ptauSG1:]), fromLEM(d[i*ptauSG1+48:])
			if !x.Equal(&want[i].X) || !y.Equal(&want[i].Y) {
				t.Fatalf("G1 point %d differs", i)
			}
		}
	}
	g2s := func(d []byte, want []curve.G2Affine) {
		if len(d) != len(want)*ptauSG2 {
			t.Fatalf("G2 section of %d bytes, want %d points", len(d), len(want))
		}
		for i := range want {
			o := d[i*ptauSG2:]
			x0, x1, y0, y1 := fromLEM(o), fromLEM(o[48:]), fromLEM(o[96:]), fromLEM(o[144:])
			if !x0.Equal(&want[i].X.A0) || !x1.Equal(&want[i].X.A1) || !y0.Equal(&want[i].Y.A0) || !y1.Equal(&want[i].Y.A1) {
				t.Fatalf("G2 point %d differs", i)
			}
		}
	}
	g1s(sec(2), c.G1.Tau[:2*m-1])
	g2s(sec(3), c.G2.Tau[:m])
	g1s(sec(4), c.G1.AlphaTau[:m])
	g1s(sec(5), c.G1.BetaTau[:m])
	g2s(sec(6), []curve.G2Affine{c.G2.Beta})
	if d := sec(7); len(d) != 4 || binary.LittleEndian.Uint32(d) != 0 {
		t.Fatal("contributions section is not empty")
	}
	if pos != len(b) {
		t.Fatal("bytes after the last section")
	}
	// a point the decoder refuses (not on the curve) stops the export
	whole, _ := os.ReadFile(srs)
	whole[8+96+g1Compressed+5] ^= 1
	bad := filepath.Join(t.TempDir(), "bad")
	os.WriteFile(bad, whole, 0o644)
	if _, err := ExportPtau(bad, logM, filepath.Join(t.TempDir(), "x.ptau"), 0); err == nil {
		t.Fatal("a broken point was exported")
	}
}
