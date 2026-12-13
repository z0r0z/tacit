package ceremony

import (
	"math/big"
	"os"
	"path/filepath"
	"testing"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
)

// gnark's verdict on next over prev (Read both, Verify)
func gnarkVerdict(t *testing.T, prev, next string) error {
	t.Helper()
	p, err := Read(prev)
	if err != nil {
		return err
	}
	q, err := Read(next)
	if err != nil {
		return err
	}
	return Verify(p, q)
}

// the offset of element i of the file's sections: 0 [τ]₁ (from index 1), 1 [τ]₂ (from index 1), 2 [βτ]₁, 3 [ατ]₁
func pointAt(n int64, sec int, i int64) (int64, int) {
	off := int64(proofsLen + 8 + g2Compressed)
	sizes := []struct {
		count int64
		sz    int
	}{{2*n - 2, g1Compressed}, {n - 1, g2Compressed}, {n, g1Compressed}, {n, g1Compressed}}
	for s := 0; s < sec; s++ {
		off += sizes[s].count * int64(sizes[s].sz)
	}
	return off + i*int64(sizes[sec].sz), sizes[sec].sz
}

// a valid point, doubled: still on the curve and in the subgroup, but no longer the right power
func doubled(t *testing.T, b []byte) []byte {
	t.Helper()
	if len(b) == g1Compressed {
		var p curve.G1Affine
		if _, err := p.SetBytes(b); err != nil {
			t.Fatal(err)
		}
		p.ScalarMultiplication(&p, big.NewInt(2))
		e := p.Bytes()
		return e[:]
	}
	var p curve.G2Affine
	if _, err := p.SetBytes(b); err != nil {
		t.Fatal(err)
	}
	p.ScalarMultiplication(&p, big.NewInt(2))
	e := p.Bytes()
	return e[:]
}

// The streamed check agrees with gnark's: it accepts honest contributions (streamed and gnark's own, first and later links)
// and refuses every tampered one gnark refuses, a point anywhere in any vector changed to another valid point included.
func TestVerifyStreamAgreesWithGnark(t *testing.T) {
	const logN = 5
	n := int64(1) << logN
	dir := t.TempDir()
	g := filepath.Join(dir, "g")
	if err := Genesis(logN, g); err != nil {
		t.Fatal(err)
	}
	a, b, c := filepath.Join(dir, "a"), filepath.Join(dir, "b"), filepath.Join(dir, "c")
	if _, err := ContributeStream(g, a, 3); err != nil {
		t.Fatal(err)
	}
	if _, err := ContributeInMemory(a, b); err != nil {
		t.Fatal(err)
	}
	if _, err := ContributeStream(b, c, 2); err != nil {
		t.Fatal(err)
	}
	for _, l := range [][2]string{{g, a}, {a, b}, {b, c}} {
		if err := VerifyStream(l[0], l[1], 4); err != nil {
			t.Fatalf("an honest link is refused: %v", err)
		}
		if err := gnarkVerdict(t, l[0], l[1]); err != nil {
			t.Fatalf("gnark refuses an honest link: %v", err)
		}
	}
	// links that are not links
	for name, l := range map[string][2]string{"skips one": {a, c}, "onto the start": {g, c}, "backwards": {b, a}, "onto itself": {b, b}} {
		if VerifyStream(l[0], l[1], 4) == nil {
			t.Fatalf("%s: must be refused", name)
		}
	}
	good, _ := os.ReadFile(c)
	tamper := func(name string, mut func([]byte)) {
		t.Helper()
		bad := append([]byte{}, good...)
		mut(bad)
		p := filepath.Join(dir, "bad")
		_ = os.WriteFile(p, bad, 0o644)
		gerr := gnarkVerdict(t, b, p)
		serr := VerifyStream(b, p, 3)
		if gerr == nil {
			t.Logf("%s: gnark accepts it too", name)
		}
		if serr == nil {
			t.Fatalf("%s: the streamed check accepts a tampered contribution (gnark: %v)", name, gerr)
		}
	}
	// every position of every vector: the first, the second, a middle one, the second last and the last
	for sec, count := range []int64{2*n - 2, n - 1, n, n} {
		for _, i := range []int64{0, 1, count / 2, count - 2, count - 1} {
			off, sz := pointAt(n, sec, i)
			tamper("vector "+string(rune('0'+sec))+" point", func(f []byte) { copy(f[off:], doubled(t, f[off:off+int64(sz)])) })
		}
	}
	// two neighbours swapped, in the middle of [τ]₁
	tamper("swap", func(f []byte) {
		o1, _ := pointAt(n, 0, 4)
		o2, _ := pointAt(n, 0, 5)
		x := append([]byte{}, f[o1:o1+g1Compressed]...)
		copy(f[o1:], f[o2:o2+g1Compressed])
		copy(f[o2:], x)
	})
	// [ατ] replaced by [βτ]
	tamper("alpha is beta", func(f []byte) {
		ob, _ := pointAt(n, 2, 0)
		oa, _ := pointAt(n, 3, 0)
		copy(f[oa:oa+n*g1Compressed], f[ob:ob+n*g1Compressed])
	})
	// [β]₂ doubled, and a proof's commitment doubled
	tamper("beta2", func(f []byte) { o := int64(proofsLen + 8); copy(f[o:], doubled(t, f[o:o+g2Compressed])) })
	tamper("proof", func(f []byte) { copy(f[0:], doubled(t, f[0:g1Compressed])) })
	// the challenge changed
	tamper("challenge", func(f []byte) { f[len(f)-1] ^= 1 })
}
