package ceremony

import (
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"math/big"
	"os"
	"path/filepath"
	"testing"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

func g1m(s fr.Element) []byte {
	_, _, g, _ := curve.Generators()
	var b big.Int
	s.BigInt(&b)
	var p curve.G1Affine
	p.ScalarMultiplication(&g, &b)
	e := p.Bytes()
	return e[:]
}
func g2m(s fr.Element) []byte {
	_, _, _, g := curve.Generators()
	var b big.Int
	s.BigInt(&b)
	var p curve.G2Affine
	p.ScalarMultiplication(&g, &b)
	e := p.Bytes()
	return e[:]
}

// A forgery found in review: vectors that are not powers of τ but satisfy the check when one random scalar serves both groups.
// gnark refuses it; so must the streamed check.
func TestForgeSingleX(t *testing.T) {
	for _, logN := range []int{2, 3, 5} {
		N := 1 << logN
		dir := t.TempDir()
		g := filepath.Join(dir, "g")
		if err := Genesis(logN, g); err != nil {
			t.Fatal(err)
		}
		hs, _ := FileSHA256(g)
		chal, _ := hex.DecodeString(hs)
		var tau, alpha, beta, d fr.Element
		tau.SetRandom()
		alpha.SetRandom()
		beta.SetRandom()
		d.SetRandom()
		ta, al, be := tau, alpha, beta
		pT := cmpc.UpdateValues(&ta, chal, mpcsetup.DST_TAU)
		pA := cmpc.UpdateValues(&al, chal, mpcsetup.DST_ALPHA)
		pB := cmpc.UpdateValues(&be, chal, mpcsetup.DST_BETA)
		c := make([]fr.Element, N)
		c[0].SetOne()
		for k := 1; k < N; k++ {
			c[k].Mul(&c[k-1], &tau)
		}
		c[N-1].Add(&c[N-1], &d) // not a power of tau
		a := make([]fr.Element, 2*N-1)
		copy(a, c)
		for j := 1; j < N; j++ {
			a[N-1+j].Mul(&c[N-1], &c[j])
		}
		out := filepath.Join(dir, "forged")
		f, _ := os.Create(out)
		w := bufio.NewWriter(f)
		for _, p := range []*cmpc.UpdateProof{&pT, &pA, &pB} {
			p.WriteTo(w)
		}
		var nb [8]byte
		binary.BigEndian.PutUint64(nb[:], uint64(N))
		w.Write(nb[:])
		w.Write(g2m(beta))
		for k := 1; k < 2*N-1; k++ {
			w.Write(g1m(a[k]))
		}
		for k := 1; k < N; k++ {
			w.Write(g2m(c[k]))
		}
		for k := 0; k < N; k++ {
			var s fr.Element
			s.Mul(&beta, &c[k])
			w.Write(g1m(s))
		}
		for k := 0; k < N; k++ {
			var s fr.Element
			s.Mul(&alpha, &c[k])
			w.Write(g1m(s))
		}
		w.WriteByte(sha256.Size)
		w.Write(chal)
		w.Flush()
		f.Close()
		errS := VerifyStream(g, out, 2)
		p, _ := Read(g)
		n, err := Read(out)
		if err != nil {
			t.Fatal(err)
		}
		errG := Verify(p, n)
		t.Logf("2^%d: VerifyStream=%v  gnark Verify=%v", logN, errS, errG)
		if errS == nil || errG == nil {
			t.Errorf("2^%d: a forged (non-powers-of-tau) accumulator must be refused by both: stream %v, gnark %v", logN, errS, errG)
		}
	}
}

// The challenge field's length byte must be 32: an upload with any other value and the right 32 bytes after it is refused.
func TestVerifyStreamChecksChallengeLength(t *testing.T) {
	dir := t.TempDir()
	g := filepath.Join(dir, "g")
	if err := Genesis(3, g); err != nil {
		t.Fatal(err)
	}
	a := filepath.Join(dir, "a")
	if _, err := ContributeStream(g, a, 2); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(a)
	for _, v := range []byte{0, 31, 33, 0xff} {
		b[len(b)-33] = v
		bad := filepath.Join(dir, "bad")
		_ = os.WriteFile(bad, b, 0o644)
		if VerifyStream(g, bad, 2) == nil {
			t.Fatalf("a length byte of %d must be refused", v)
		}
	}
}
