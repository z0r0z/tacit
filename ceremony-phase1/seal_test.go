package ceremony

import (
	"bytes"
	"math/big"
	"os"
	"path/filepath"
	"testing"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// gnarkSeal: gnark's own Phase1.Seal on the head read into memory, serialized with SrsCommons.WriteTo.
func gnarkSeal(t *testing.T, head string, beacon []byte) []byte {
	t.Helper()
	p, err := Read(head)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Seal(beacon)
	var b bytes.Buffer
	if _, err := c.WriteTo(&b); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// The streamed seal writes exactly gnark's Seal + WriteTo, on a head with one contribution and on one with two, for any number
// of workers and blocks that split the vectors anywhere; the result reads back in gnark and passes both checks. (The start file,
// with no contribution, is refused: TestSealRefusesTheBase.)
func TestSealStreamMatchesGnark(t *testing.T) {
	defer func(c int64) { streamChunk = c }(streamChunk)
	beacon := []byte("tacit phase 1 seal test beacon")
	for _, logN := range []int{1, 4, 10} {
		dir := t.TempDir()
		g := filepath.Join(dir, "g")
		if err := Genesis(logN, g); err != nil {
			t.Fatal(err)
		}
		a := filepath.Join(dir, "a")
		if _, err := ContributeStream(g, a, 3); err != nil {
			t.Fatal(err)
		}
		b := filepath.Join(dir, "b")
		if _, err := ContributeInMemory(a, b); err != nil {
			t.Fatal(err)
		}
		for _, head := range []string{a, b} {
			want := gnarkSeal(t, head, beacon)
			if int64(len(want)) != CommonsSize(uint64(1)<<logN) {
				t.Fatalf("2^%d: CommonsSize %d, gnark wrote %d", logN, CommonsSize(uint64(1)<<logN), len(want))
			}
			for _, chunk := range []int64{1 << 14, 7, 1} {
				if chunk == 1 && logN > 4 {
					continue // one point a block: slow, and the small domains already split everywhere
				}
				streamChunk = chunk
				for _, workers := range []int{1, 3, 0} {
					out := filepath.Join(dir, "srs")
					sum, err := SealStream(head, beacon, out, workers)
					if err != nil {
						t.Fatalf("2^%d %s chunk %d workers %d: %v", logN, filepath.Base(head), chunk, workers, err)
					}
					got, _ := os.ReadFile(out)
					if !bytes.Equal(got, want) {
						t.Fatalf("2^%d %s chunk %d workers %d: the streamed seal differs from gnark's", logN, filepath.Base(head), chunk, workers)
					}
					if fs, _ := FileSHA256(out); fs != sum {
						t.Fatal("the returned hash is not the file's")
					}
				}
			}
			streamChunk = 1 << 14
			out := filepath.Join(dir, "srs")
			var c mpcsetup.SrsCommons
			if _, err := c.ReadFrom(bytes.NewReader(want)); err != nil {
				t.Fatalf("gnark reads the commons back: %v", err)
			}
			if err := CheckSRS(&c); err != nil {
				t.Fatalf("CheckSRS (in memory): %v", err)
			}
			if err := CheckSRSFile(out, 2); err != nil {
				t.Fatalf("CheckSRSFile: %v", err)
			}
		}
		// another beacon gives other commons
		x := filepath.Join(dir, "x")
		s1, _ := SealStream(b, beacon, x, 0)
		s2, _ := SealStream(b, []byte("another beacon"), x, 0)
		if s1 == s2 {
			t.Fatal("two beacons give the same commons")
		}
	}
}

// Heads that are not a well-formed accumulator are refused by the seal, and it leaves nothing behind.
func TestSealRefusesTamperedHeads(t *testing.T) {
	const logN = 4
	N := int64(1) << logN
	dir := t.TempDir()
	g := filepath.Join(dir, "g")
	if err := Genesis(logN, g); err != nil {
		t.Fatal(err)
	}
	head := filepath.Join(dir, "head")
	if _, err := ContributeStream(g, head, 2); err != nil {
		t.Fatal(err)
	}
	good, _ := os.ReadFile(head)
	beta2At := int64(proofsLen + 8)
	tauAt := beta2At + g2Compressed
	tau2At := tauAt + (2*N-2)*g1Compressed
	betaAt := tau2At + (N-1)*g2Compressed
	alphaAt := betaAt + N*g1Compressed
	edit := func(f func(b []byte)) []byte {
		b := append([]byte(nil), good...)
		f(b)
		return b
	}
	swap := func(b []byte, i, j int64, sz int64) {
		x := append([]byte(nil), b[i:i+sz]...)
		copy(b[i:i+sz], b[j:j+sz])
		copy(b[j:j+sz], x)
	}
	var inf curve.G1Affine
	infB := inf.Bytes()
	var beta2 curve.G2Affine
	if _, err := beta2.SetBytes(good[beta2At : beta2At+g2Compressed]); err != nil {
		t.Fatal(err)
	}
	beta2.ScalarMultiplication(&beta2, big.NewInt(2))
	beta2B := beta2.Bytes()
	cases := map[string][]byte{
		"flipped byte in a point":   edit(func(b []byte) { b[tauAt+3*g1Compressed+9] ^= 0x01 }),
		"two [τⁱ]₁ swapped":         edit(func(b []byte) { swap(b, tauAt+g1Compressed, tauAt+2*g1Compressed, g1Compressed) }),
		"the last [τⁱ]₁ swapped":    edit(func(b []byte) { swap(b, tau2At-g1Compressed, tau2At-2*g1Compressed, g1Compressed) }),
		"two [τⁱ]₂ swapped":         edit(func(b []byte) { swap(b, tau2At, tau2At+g2Compressed, g2Compressed) }),
		"two [ατⁱ]₁ swapped":        edit(func(b []byte) { swap(b, alphaAt+g1Compressed, alphaAt+3*g1Compressed, g1Compressed) }),
		"[βτ⁰]₁ and [ατ⁰]₁ swapped": edit(func(b []byte) { swap(b, betaAt, alphaAt, g1Compressed) }),
		"[α]₁ at infinity":          edit(func(b []byte) { copy(b[alphaAt:], infB[:]) }),
		"[β]₂ doubled":              edit(func(b []byte) { copy(b[beta2At:], beta2B[:]) }),
		"a byte after the end":      append(append([]byte(nil), good...), 0),
		"cut short":                 good[:len(good)-1],
	}
	for name, data := range cases {
		in, out := filepath.Join(dir, "in"), filepath.Join(dir, "out")
		os.Remove(out)
		_ = os.WriteFile(in, data, 0o644)
		if _, err := SealStream(in, []byte("b"), out, 3); err == nil {
			t.Errorf("%s: the seal must refuse it", name)
		}
		if _, err := os.Stat(out); err == nil {
			t.Errorf("%s: nothing is written", name)
		}
		if _, err := os.Stat(out + ".tmp"); err == nil {
			t.Errorf("%s: no temporary file is left", name)
		}
	}
	if _, err := SealStream(head, []byte("b"), filepath.Join(dir, "ok"), 3); err != nil {
		t.Fatalf("the untouched head seals: %v", err)
	}
}

// CheckSRSFile refuses a commons file that is not one tau across the vectors, or not laid out exactly, as CheckSRS does.
func TestCheckSRSFileRefusesTamperedCommons(t *testing.T) {
	const logN = 5
	N := int64(1) << logN
	p := mpcsetup.NewPhase1(uint64(N))
	p.Contribute()
	c := p.Seal([]byte("b"))
	var buf bytes.Buffer
	if _, err := c.WriteTo(&buf); err != nil {
		t.Fatal(err)
	}
	good := buf.Bytes()
	dir := t.TempDir()
	path := filepath.Join(dir, "srs")
	_ = os.WriteFile(path, good, 0o644)
	if err := CheckSRSFile(path, 2); err != nil {
		t.Fatalf("gnark's sealed commons check: %v", err)
	}
	tauAt := int64(8 + g2Compressed)
	tau2At := tauAt + (2*N-2)*g1Compressed
	betaAt := tau2At + (N-1)*g2Compressed
	edit := func(f func(b []byte)) []byte {
		b := append([]byte(nil), good...)
		f(b)
		return b
	}
	swap := func(b []byte, i, j, sz int64) {
		x := append([]byte(nil), b[i:i+sz]...)
		copy(b[i:i+sz], b[j:j+sz])
		copy(b[j:j+sz], x)
	}
	cases := map[string][]byte{
		"two [τⁱ]₁ swapped":  edit(func(b []byte) { swap(b, tauAt+5*g1Compressed, tauAt+6*g1Compressed, g1Compressed) }),
		"two [τⁱ]₂ swapped":  edit(func(b []byte) { swap(b, tau2At+2*g2Compressed, tau2At+3*g2Compressed, g2Compressed) }),
		"two [βτⁱ]₁ swapped": edit(func(b []byte) { swap(b, betaAt+g1Compressed, betaAt+2*g1Compressed, g1Compressed) }),
		"flipped byte":       edit(func(b []byte) { b[betaAt+10] ^= 0x01 }),
		"another domain":     edit(func(b []byte) { b[7] = byte(N / 2) }),
		"a byte after":       append(append([]byte(nil), good...), 0),
		"cut short":          good[:len(good)-1],
	}
	for name, data := range cases {
		bad := filepath.Join(dir, "bad")
		_ = os.WriteFile(bad, data, 0o644)
		if err := CheckSRSFile(bad, 2); err == nil {
			t.Errorf("%s: CheckSRSFile must refuse it", name)
		}
		var cc mpcsetup.SrsCommons
		if _, err := cc.ReadFrom(bytes.NewReader(data)); err == nil && len(data) == len(good) {
			if CheckSRS(&cc) == nil {
				t.Errorf("%s: gnark's reader and CheckSRS accept it (the two checks disagree)", name)
			}
		}
	}
}
