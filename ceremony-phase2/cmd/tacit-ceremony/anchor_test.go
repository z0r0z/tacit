package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bn254/mpcsetup"
	cs "github.com/consensys/gnark/constraint/bn254"
	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/frontend/cs/r1cs"

	ceremony "tacit.finance/ceremony"
)

type cube struct {
	X frontend.Variable
	Y frontend.Variable `gnark:",public"`
}

func (c *cube) Define(api frontend.API) error {
	api.AssertIsEqual(api.Add(api.Mul(c.X, c.X, c.X), c.X, 5), c.Y)
	return nil
}

// a small chain of valid links that does not start from Succinct's phase2-17: phase2-17, 18 and 19 in a directory
func smallChain(t *testing.T) string {
	t.Helper()
	ccsI, err := frontend.Compile(ecc.BN254.ScalarField(), r1cs.NewBuilder, &cube{})
	if err != nil {
		t.Fatal(err)
	}
	var p1 mpcsetup.Phase1
	p1.Initialize(ecc.NextPowerOfTwo(uint64(ccsI.(*cs.R1CS).GetNbConstraints())))
	p1.Contribute()
	commons := p1.Seal([]byte("test"))
	var p2 mpcsetup.Phase2
	p2.Initialize(ccsI.(*cs.R1CS), &commons)
	p2.Contribute()
	dir := t.TempDir()
	if err := ceremony.Write(&p2, filepath.Join(dir, "phase2-17")); err != nil {
		t.Fatal(err)
	}
	for _, i := range []string{"18", "19"} {
		prev := "phase2-" + map[string]string{"18": "17", "19": "18"}[i]
		if _, err := ceremony.Contribute(filepath.Join(dir, prev), filepath.Join(dir, "phase2-"+i)); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// a chain of valid links that starts from some other file is not Succinct's chain: verify-chain must refuse it from 17
func TestVerifyChainRefusesAStartThatIsNotSuccinctsFile(t *testing.T) {
	dir := smallChain(t)
	err := verifyChain([]string{dir, "17", "19"})
	if err == nil || !strings.Contains(err.Error(), "is not Succinct's phase2-17") {
		t.Fatalf("a chain built on another start must be refused: %v", err)
	}
}

// a range that starts elsewhere is allowed, and says it is partial
func TestVerifyChainPartialRangeStillChecksLinks(t *testing.T) {
	dir := smallChain(t)
	if err := verifyChain([]string{dir, "18", "19"}); err != nil {
		t.Fatalf("a partial range of valid links: %v", err)
	}
	// a broken link in it is still found
	if err := os.WriteFile(filepath.Join(dir, "phase2-19"), []byte("not a phase2 file"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := verifyChain([]string{dir, "18", "19"}); err == nil {
		t.Fatal("a broken link must still fail")
	}
}

func TestCheckBase(t *testing.T) {
	f := filepath.Join(t.TempDir(), "f")
	if err := os.WriteFile(f, []byte("abc"), 0o644); err != nil {
		t.Fatal(err)
	}
	const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
	if err := ceremony.CheckBase(f, abc); err != nil {
		t.Fatalf("the right hash: %v", err)
	}
	if err := ceremony.CheckBase(f, ceremony.BaseSHA256); err == nil {
		t.Fatal("another file must not pass as the pinned base")
	}
}
