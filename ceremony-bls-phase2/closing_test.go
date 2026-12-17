package ceremony

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/backend/groth16"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// The base (Initialize's file, δ = 1) carries no contribution: sealing it alone gives a δ anyone computes from the beacon.
func TestSealRefusesTheBase(t *testing.T) {
	f := newFixture(t)
	if _, _, err := Seal(f.base, f.s.evals, f.s.commons, []byte("beacon"), filepath.Join(f.dir, "pk"), filepath.Join(f.dir, "vk"), false); !errors.Is(err, ErrBaseHead) {
		t.Fatalf("the seal of the base: %v", err)
	}
}

// The chain's seal takes the head fixed at the close, the beacon fixed before it, the evals Initialize wrote and only the pinned
// phase-1 commons the chain was initialized from: another commons (even a well-formed one of the same domain), another pin, or
// changed evals are refused, and the keys are the plain seal's of that head with that beacon, and they prove.
func TestSealChainTakesOnlyThePinnedCommons(t *testing.T) {
	f := newFixture(t)
	c := f.chain(t)
	clk := withClock(c)
	q := quicknetRounds[3]
	clk.t = QuicknetRoundTime(q.round).Add(-48 * time.Hour)
	if _, err := c.SetBeaconPlan(900000, q.round); err != nil {
		t.Fatal(err)
	}
	if err := c.Close(); err == nil {
		t.Fatal("closing the bare base must be refused")
	}
	up := filepath.Join(f.dir, "up")
	if _, err := Contribute(c.path(0), up); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Accept(up, "alice", ""); err != nil {
		t.Fatal(err)
	}
	clk.t = QuicknetRoundTime(q.round).Add(-time.Hour)
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	// the chain directory as init writes it: evals and init.json beside phase2-0
	evals := filepath.Join(c.Dir, "evals")
	if err := copyFile(f.s.evals, evals); err != nil {
		t.Fatal(err)
	}
	pin, _ := FileSHA256(f.s.commons)
	es, _ := FileSHA256(evals)
	rs, _ := FileSHA256(f.s.r1cs)
	rec := InitRecord{CommonsSHA256: pin, CircuitSHA256: rs, Phase20SHA256: c.State().BaseSHA256, EvalsSHA256: es}
	b, _ := json.Marshal(rec)
	_ = os.WriteFile(filepath.Join(c.Dir, "init.json"), b, 0o644)

	bh, _ := hex.DecodeString("00000000000000000001" + strings.Repeat("cd", 22))
	pk, vk := filepath.Join(f.dir, "pk"), filepath.Join(f.dir, "vk")
	r, err := SealChain(c.Dir, f.s.commons, pin, bh, q.sig, pk, vk, false)
	if err != nil {
		t.Fatal(err)
	}
	rnd, _ := hex.DecodeString(q.randomness)
	wpk, wvk, err := Seal(c.path(1), evals, f.s.commons, Beacon(bh, rnd), filepath.Join(f.dir, "wpk"), filepath.Join(f.dir, "wvk"), false)
	if err != nil || r.PKSHA256 != wpk || r.VKSHA256 != wvk || r.HeadIndex != 1 || r.CommonsSHA256 != pin {
		t.Fatalf("the chain's seal is the head's with the planned beacon: %+v %s %s %v", r, wpk, wvk, err)
	}
	pkb, _ := os.ReadFile(pk)
	vkb, _ := os.ReadFile(vk)
	gpk := groth16.NewProvingKey(ecc.BLS12_381)
	if err := gpk.ReadDump(bytes.NewReader(pkb)); err != nil {
		t.Fatal(err)
	}
	gvk := groth16.NewVerifyingKey(ecc.BLS12_381)
	if _, err := gvk.ReadFrom(bytes.NewReader(vkb)); err != nil {
		t.Fatal(err)
	}
	proveWith(t, f.s, true, gpk, gvk)

	// another phase 1 of the same domain: well formed, but not the pinned output the chain was initialized from
	p1 := mpcsetup.NewPhase1(uint64(f.s.n))
	p1.Contribute()
	oc := p1.Seal([]byte("another phase 1"))
	other := filepath.Join(f.dir, "other-commons")
	osha, _ := writeAtomic(other, func(w io.Writer) error { _, err := oc.WriteTo(w); return err })
	x := filepath.Join(f.dir, "x")
	for name, call := range map[string]func() error{
		"no pin":                         func() error { _, err := SealChain(c.Dir, f.s.commons, "", bh, q.sig, x, x, false); return err },
		"the pin, another file":          func() error { _, err := SealChain(c.Dir, other, pin, bh, q.sig, x, x, false); return err },
		"another file under its own sha": func() error { _, err := SealChain(c.Dir, other, osha, bh, q.sig, x, x, false); return err },
		"another round": func() error {
			_, err := SealChain(c.Dir, f.s.commons, pin, bh, quicknetRounds[2].sig, x, x, false)
			return err
		},
	} {
		if err := call(); err == nil {
			t.Fatalf("%s: must be refused", name)
		}
	}
	if err := CheckCommons(other, pin); err == nil {
		t.Fatal("CheckCommons: another file under the pin")
	}
	// changed evals
	eb, _ := os.ReadFile(evals)
	_ = os.WriteFile(evals, append(append([]byte(nil), eb...), 0), 0o644)
	if _, err := SealChain(c.Dir, f.s.commons, pin, bh, q.sig, x, x, false); err == nil || !strings.Contains(err.Error(), "evals") {
		t.Fatalf("changed evals must be refused: %v", err)
	}
	_ = os.WriteFile(evals, eb, 0o644)
	if _, err := os.Stat(x); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("nothing is written for a refused seal")
	}
	if r2, err := SealChain(c.Dir, f.s.commons, pin, bh, q.sig, filepath.Join(f.dir, "pk2"), filepath.Join(f.dir, "vk2"), false); err != nil || r2.VKSHA256 != r.VKSHA256 || r2.PKSHA256 != r.PKSHA256 {
		t.Fatalf("the same transcript seals to the same keys: %v", err)
	}
}
