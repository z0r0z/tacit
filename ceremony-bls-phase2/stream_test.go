package ceremony

import (
	"bytes"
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

// referenceContribute is gnark's Phase2.Contribute with the secrets given instead of drawn: the same challenge, the same proofs
// (UpdateValues keeps a non-zero value), and the update of phase2.go's update(), written out here because gnark keeps it private.
func referenceContribute(t *testing.T, in, out string, sec *secrets) {
	t.Helper()
	p, err := Read(in)
	if err != nil {
		t.Fatal(err)
	}
	h, _ := Hash(p)
	chal, _ := hex.DecodeString(h)
	p.Challenge = chal
	delta := sec.delta
	p.Delta = cmpc.UpdateValues(&delta, chal, mpcsetup.DST_DELTA)
	sigma := append([]fr.Element(nil), sec.sigma...)
	for i := range sigma {
		p.Sigmas[i] = cmpc.UpdateValues(&sigma[i], chal, mpcsetup.DST_SIGMA+byte(i))
	}
	var I big.Int
	scale := func(s []curve.G1Affine) {
		for i := range s {
			s[i].ScalarMultiplication(&s[i], &I)
		}
	}
	for i := range sigma {
		sigma[i].BigInt(&I)
		p.Parameters.G2.Sigma[i].ScalarMultiplication(&p.Parameters.G2.Sigma[i], &I)
		scale(p.Parameters.G1.SigmaCKK[i])
	}
	delta.BigInt(&I)
	p.Parameters.G2.Delta.ScalarMultiplication(&p.Parameters.G2.Delta, &I)
	p.Parameters.G1.Delta.ScalarMultiplication(&p.Parameters.G1.Delta, &I)
	delta.Inverse(&delta)
	delta.BigInt(&I)
	scale(p.Parameters.G1.Z)
	scale(p.Parameters.G1.PKK)
	if _, err := Write(p, out); err != nil {
		t.Fatal(err)
	}
}

func fixedSecrets(c int, seed uint64) *secrets {
	s := &secrets{sigma: make([]fr.Element, c)}
	s.delta.SetUint64(seed*7919 + 3)
	for i := range s.sigma {
		s.sigma[i].SetUint64(seed*104729 + uint64(i) + 11)
	}
	return s
}

func gnarkVerify(t *testing.T, prev, next string) error {
	t.Helper()
	p, err := Read(prev)
	if err != nil {
		return err
	}
	n, err := Read(next)
	if err != nil {
		return err
	}
	return Verify(p, n)
}

// The streamed contribution writes exactly the bytes gnark's update writes for the same secrets, for both circuit shapes,
// any number of workers and blocks that split the parts anywhere; gnark's Verify and the streamed check both accept it.
func TestStreamContributionMatchesGnark(t *testing.T) {
	defer func(c int64) { streamChunk = c }(streamChunk)
	for _, commit := range []bool{false, true} {
		f := newFixtureFor(t, commit)
		sh, _, _ := ReadShape(f.base)
		prev := f.base
		for step, chunk := range []int64{1 << 13, 3, 5, 1} {
			streamChunk = chunk
			sec := fixedSecrets(sh.Commitments(), uint64(step+1))
			ref := filepath.Join(f.dir, "ref")
			referenceContribute(t, prev, ref, sec)
			for _, workers := range []int{1, 2, 5} {
				out := filepath.Join(f.dir, "out")
				hash, err := contributeStream(prev, out, workers, fixedSecrets(sh.Commitments(), uint64(step+1)))
				if err != nil {
					t.Fatal(err)
				}
				a, _ := os.ReadFile(ref)
				b, _ := os.ReadFile(out)
				if !bytes.Equal(a, b) {
					t.Fatalf("commit=%v chunk=%d workers=%d: the streamed file differs from gnark's", commit, chunk, workers)
				}
				if got, _ := FileSHA256(out); got != hash {
					t.Fatal("the returned hash is not the file's")
				}
			}
			if err := gnarkVerify(t, prev, ref); err != nil {
				t.Fatalf("gnark's Verify: %v", err)
			}
			if err := VerifyStream(prev, ref, 3); err != nil {
				t.Fatalf("VerifyStream: %v", err)
			}
			next := filepath.Join(f.dir, "link")
			os.Rename(ref, next)
			prev2 := filepath.Join(f.dir, "prev")
			os.Rename(next, prev2)
			prev = prev2
		}
	}
}

// Fresh randomness, both ways round: gnark's in-memory Contribute is accepted by the streamed check, the streamed contribution by
// gnark's Verify; and two fresh contributions differ.
func TestStreamAndGnarkAgree(t *testing.T) {
	for _, commit := range []bool{false, true} {
		f := newFixtureFor(t, commit)
		a, b, c := filepath.Join(f.dir, "a"), filepath.Join(f.dir, "b"), filepath.Join(f.dir, "c")
		if _, err := ContributeInMemory(f.base, a); err != nil {
			t.Fatal(err)
		}
		if err := VerifyStream(f.base, a, 2); err != nil {
			t.Fatalf("commit=%v: gnark's contribution, streamed check: %v", commit, err)
		}
		ha, err := ContributeStream(a, b, 2)
		if err != nil {
			t.Fatal(err)
		}
		if err := gnarkVerify(t, a, b); err != nil {
			t.Fatalf("commit=%v: streamed contribution, gnark's check: %v", commit, err)
		}
		hc, _ := ContributeStream(a, c, 2)
		if ha == hc {
			t.Fatal("two fresh contributions are the same file")
		}
	}
}

// Tampered contributions: each is refused by gnark's Verify and by the streamed check.
func TestTamperedContributionsRefused(t *testing.T) {
	defer func(c int64) { streamChunk = c }(streamChunk)
	streamChunk = 4
	f := newFixture(t)
	good := filepath.Join(f.dir, "good")
	if _, err := ContributeStream(f.base, good, 2); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(f.dir, "other")
	if _, err := ContributeStream(f.base, other, 2); err != nil {
		t.Fatal(err)
	}
	po, _ := Read(other)
	var two big.Int
	two.SetInt64(2)
	cases := map[string]func(p *mpcsetup.Phase2){
		"a Z point doubled":        func(p *mpcsetup.Phase2) { p.Parameters.G1.Z[7].ScalarMultiplication(&p.Parameters.G1.Z[7], &two) },
		"the last Z point doubled": func(p *mpcsetup.Phase2) { z := p.Parameters.G1.Z; z[len(z)-1].ScalarMultiplication(&z[len(z)-1], &two) },
		"a PKK point doubled":      func(p *mpcsetup.Phase2) { p.Parameters.G1.PKK[5].ScalarMultiplication(&p.Parameters.G1.PKK[5], &two) },
		"two PKK points swapped":   func(p *mpcsetup.Phase2) { k := p.Parameters.G1.PKK; k[1], k[2] = k[2], k[1] },
		"Z left as the head's":     func(p *mpcsetup.Phase2) { h, _ := Read(f.base); p.Parameters.G1.Z = h.Parameters.G1.Z },
		"[δ]₁ doubled":             func(p *mpcsetup.Phase2) { p.Parameters.G1.Delta.ScalarMultiplication(&p.Parameters.G1.Delta, &two) },
		"[δ]₂ doubled":             func(p *mpcsetup.Phase2) { p.Parameters.G2.Delta.ScalarMultiplication(&p.Parameters.G2.Delta, &two) },
		"a SigmaCKK point doubled": func(p *mpcsetup.Phase2) { s := p.Parameters.G1.SigmaCKK[0]; s[0].ScalarMultiplication(&s[0], &two) },
		"[σ]₂ doubled": func(p *mpcsetup.Phase2) {
			p.Parameters.G2.Sigma[0].ScalarMultiplication(&p.Parameters.G2.Sigma[0], &two)
		},
		"the δ proof of another file": func(p *mpcsetup.Phase2) { p.Delta = po.Delta },
		"the σ proof of another file": func(p *mpcsetup.Phase2) { p.Sigmas[0] = po.Sigmas[0] },
		"another challenge":           func(p *mpcsetup.Phase2) { p.Challenge = bytes.Repeat([]byte{1}, 32) },
	}
	for name, change := range cases {
		p, err := Read(good)
		if err != nil {
			t.Fatal(err)
		}
		change(p)
		bad := filepath.Join(f.dir, "bad")
		if _, err := Write(p, bad); err != nil {
			t.Fatal(err)
		}
		errG := gnarkVerify(t, f.base, bad)
		errS := VerifyStream(f.base, bad, 2)
		if errG == nil || errS == nil {
			t.Errorf("%s: must be refused by both: gnark %v, stream %v", name, errG, errS)
		}
	}
	// a flipped byte in a point: not a point of the subgroup, or not canonical
	b, _ := os.ReadFile(good)
	sh, _, _ := ReadShape(good)
	for _, off := range []int64{sh.offZ() + 3*g1Compressed + 10, sh.offPKK() + 20, sh.offDelta2() + 50, sh.offProofs() + 5} {
		c := append([]byte(nil), b...)
		c[off] ^= 0x01
		bad := filepath.Join(f.dir, "flip")
		_ = os.WriteFile(bad, c, 0o644)
		if err := VerifyStream(f.base, bad, 2); err == nil {
			t.Errorf("a flipped byte at %d must be refused", off)
		}
		if _, err := ContributeStream(bad, filepath.Join(f.dir, "onflip"), 2); err == nil {
			t.Errorf("a contribution on a file with a flipped byte at %d must be refused", off)
		}
	}
	if err := VerifyStream(f.base, good, 2); err != nil {
		t.Fatalf("the untouched contribution verifies: %v", err)
	}
}
