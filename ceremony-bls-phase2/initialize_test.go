package ceremony

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
	cs "github.com/consensys/gnark/constraint/bls12-381"
	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/frontend/cs/r1cs"
)

// The parallel Initialize writes exactly the files gnark's own Initialize writes: for the test circuits with and without a
// commitment and for the Poseidon-like one (whose constant wire is in most constraints, so it is split by constraint), with
// one worker, a few, and more workers than constraints of some kinds.
func TestInitializeParallelMatchesGnark(t *testing.T) {
	type circ struct {
		name    string
		ccs     *cs.R1CS
		commons *mpcsetup.SrsCommons
	}
	var cases []circ
	for _, commit := range []bool{false, true} {
		s := getSuite(t, commit)
		cases = append(cases, circ{map[bool]string{false: "plain", true: "committed"}[commit], s.ccs, s.commonsObj})
	}
	mix, err := frontend.Compile(ecc.BLS12_381.ScalarField(), r1cs.NewBuilder, &mixCircuit{rounds: 60})
	if err != nil {
		t.Fatal(err)
	}
	p1 := mpcsetup.NewPhase1(ecc.NextPowerOfTwo(uint64(mix.GetNbConstraints())))
	p1.Contribute()
	mc := p1.Seal([]byte("b"))
	cases = append(cases, circ{"poseidon-like", mix.(*cs.R1CS), &mc})

	for _, c := range cases {
		d := t.TempDir()
		wp, we := filepath.Join(d, "gp"), filepath.Join(d, "ge")
		if _, _, err := InitializeGnark(c.commons, c.ccs, wp, we); err != nil {
			t.Fatal(err)
		}
		wantP, _ := os.ReadFile(wp)
		wantE, _ := os.ReadFile(we)
		for _, workers := range []int{1, 2, 3, 8, 64} {
			p, e, err := initializeParallel(c.ccs, c.commons, workers)
			if err != nil {
				t.Fatal(err)
			}
			if c.name == "poseidon-like" && workers > 1 && lastHotWires == 0 {
				t.Fatalf("%s: the constant wire should have been split by constraint", c.name)
			}
			gp, ge := filepath.Join(d, "p"), filepath.Join(d, "e")
			if _, err := Write(p, gp); err != nil {
				t.Fatal(err)
			}
			if _, err := WriteEvals(e, ge); err != nil {
				t.Fatal(err)
			}
			gotP, _ := os.ReadFile(gp)
			gotE, _ := os.ReadFile(ge)
			if !bytes.Equal(gotP, wantP) || !bytes.Equal(gotE, wantE) {
				t.Fatalf("%s, %d workers: the parallel Initialize differs from gnark's (phase2 %v, evals %v)", c.name, workers, bytes.Equal(gotP, wantP), bytes.Equal(gotE, wantE))
			}
		}
		t.Logf("%s: %d constraints, hot wires split: %d", c.name, c.ccs.GetNbConstraints(), lastHotWires)
	}
}
