package ceremony

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/backend/groth16"
	groth16Impl "github.com/consensys/gnark/backend/groth16/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// sliceCommons: gnark's commons cut to the domain m, in memory (the reference the file prefix is checked against).
func sliceCommons(c *mpcsetup.SrsCommons, m int) *mpcsetup.SrsCommons {
	var s mpcsetup.SrsCommons
	s.G1.Tau = append(s.G1.Tau, c.G1.Tau[:2*m-1]...)
	s.G1.AlphaTau = append(s.G1.AlphaTau, c.G1.AlphaTau[:m]...)
	s.G1.BetaTau = append(s.G1.BetaTau, c.G1.BetaTau[:m]...)
	s.G2.Tau = append(s.G2.Tau, c.G2.Tau[:m]...)
	s.G2.Beta = c.G2.Beta
	return &s
}

func commonsBytes(t *testing.T, c *mpcsetup.SrsCommons) []byte {
	t.Helper()
	var b bytes.Buffer
	if _, err := c.WriteTo(&b); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// The ceremony's phase 1 is one domain for every circuit (2^25 at launch), larger than most circuits'. A circuit's phase 2 starts
// from that file cut to its own domain: the cut is gnark's serialization of the prefixes; Initialize from it gives byte for byte
// what gnark's own Initialize gives on gnark's commons sliced in memory; a chain built on it seals from the large file to the keys
// gnark's VerifyPhase2 gives over the transcript with the sliced commons, the same keys as from a file of the circuit's own domain,
// with the circuit's domain in the proving key; and a proof made with them verifies.
//
// P2_XTOOL_COMMONS=<file> adds a commons file written by `tacit-p1ceremony seal` (any domain from 2^8 up) to the gnark-made one,
// so the two tools are checked together.
func TestPhase2FromLargerCommons(t *testing.T) {
	beacon := []byte("tacit phase 2 larger commons beacon")
	for _, commit := range []bool{false, true} {
		s := getSuite(t, commit)
		dir := t.TempDir()
		type source struct {
			name, path string
			full       *mpcsetup.SrsCommons
		}
		// a phase 1 of four times the circuit's domain, made with gnark
		p1 := mpcsetup.NewPhase1(uint64(4 * s.n))
		p1.Contribute()
		c := p1.Seal([]byte("larger phase 1 beacon"))
		bigPath := filepath.Join(dir, "commons-big")
		if err := os.WriteFile(bigPath, commonsBytes(t, &c), 0o644); err != nil {
			t.Fatal(err)
		}
		sources := []source{{"gnark 4n", bigPath, &c}}
		if x := os.Getenv("P2_XTOOL_COMMONS"); x != "" && !commit {
			full, err := ReadCommons(x, 0)
			if err != nil {
				t.Fatal(err)
			}
			sources = append(sources, source{"tacit-p1ceremony", x, full})
		}
		for _, src := range sources {
			if len(src.full.G1.AlphaTau) < s.n {
				t.Fatalf("%s: the commons are smaller than the circuit's domain %d", src.name, s.n)
			}
			ref := sliceCommons(src.full, s.n)
			cut, err := ReadCommons(src.path, CircuitDomain(s.ccs))
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(commonsBytes(t, cut), commonsBytes(t, ref)) {
				t.Fatalf("%s: the cut commons are not gnark's prefix", src.name)
			}
			smallPath := filepath.Join(dir, "commons-small")
			if err := os.WriteFile(smallPath, commonsBytes(t, ref), 0o644); err != nil {
				t.Fatal(err)
			}
			base, evals := filepath.Join(dir, "p0"), filepath.Join(dir, "evals")
			pSHA, eSHA, err := Initialize(cut, s.ccs, base, evals)
			if err != nil {
				t.Fatal(err)
			}
			gpSHA, geSHA, err := InitializeGnark(sliceCommons(src.full, s.n), s.ccs, filepath.Join(dir, "g0"), filepath.Join(dir, "gevals"))
			if err != nil {
				t.Fatal(err)
			}
			if pSHA != gpSHA || eSHA != geSHA {
				t.Fatalf("%s: Initialize on the cut commons differs from gnark's on the sliced ones", src.name)
			}
			// two contributions, then the seal from the large file and from the small one
			a1, a2 := filepath.Join(dir, "p1"), filepath.Join(dir, "p2")
			if _, err := Contribute(base, a1); err != nil {
				t.Fatal(err)
			}
			if _, err := Contribute(a1, a2); err != nil {
				t.Fatal(err)
			}
			pk1, vk1, pk2, vk2 := filepath.Join(dir, "pk1"), filepath.Join(dir, "vk1"), filepath.Join(dir, "pk2"), filepath.Join(dir, "vk2")
			s1, v1, err := Seal(a2, evals, src.path, beacon, pk1, vk1, false)
			if err != nil {
				t.Fatal(err)
			}
			s2, v2, err := Seal(a2, evals, smallPath, beacon, pk2, vk2, false)
			if err != nil {
				t.Fatal(err)
			}
			if s1 != s2 || v1 != v2 {
				t.Fatalf("%s: the keys sealed from the large commons differ from those of the circuit's own domain", src.name)
			}
			var chain []*mpcsetup.Phase2 // the contributions: VerifyPhase2 runs Initialize itself
			for _, p := range []string{a1, a2} {
				ph, err := Read(p)
				if err != nil {
					t.Fatal(err)
				}
				chain = append(chain, ph)
			}
			gpk, gvk, err := mpcsetup.VerifyPhase2(s.ccs, sliceCommons(src.full, s.n), beacon, chain...)
			if err != nil {
				t.Fatalf("%s: gnark's VerifyPhase2 with the sliced commons: %v", src.name, err)
			}
			var gpkb, gvkb bytes.Buffer
			if err := gpk.(*groth16Impl.ProvingKey).WriteDump(&gpkb); err != nil {
				t.Fatal(err)
			}
			if _, err := gvk.WriteTo(&gvkb); err != nil {
				t.Fatal(err)
			}
			pkb, _ := os.ReadFile(pk1)
			vkb, _ := os.ReadFile(vk1)
			if !bytes.Equal(pkb, gpkb.Bytes()) || !bytes.Equal(vkb, gvkb.Bytes()) {
				t.Fatalf("%s: the sealed keys differ from gnark's VerifyPhase2", src.name)
			}
			pk := groth16.NewProvingKey(ecc.BLS12_381)
			if err := pk.ReadDump(bytes.NewReader(pkb)); err != nil {
				t.Fatal(err)
			}
			if got := pk.(*groth16Impl.ProvingKey).Domain.Cardinality; got != uint64(s.n) {
				t.Fatalf("%s: the proving key's domain is %d, the circuit's is %d", src.name, got, s.n)
			}
			vk := groth16.NewVerifyingKey(ecc.BLS12_381)
			if _, err := vk.ReadFrom(bytes.NewReader(vkb)); err != nil {
				t.Fatal(err)
			}
			proveWith(t, s, commit, pk, vk)
			t.Logf("%s: domain %d cut to %d; phase2-0 %s; keys %s %s", src.name, len(src.full.G1.AlphaTau), s.n, pSHA, s1, v1)
		}
		// domains the file cannot give
		for _, m := range []int64{int64(3 * s.n), int64(8 * s.n), 1} {
			if _, err := ReadCommons(bigPath, m); err == nil {
				t.Fatalf("the domain %d was cut from a commons of %d", m, 4*s.n)
			}
		}
		if _, err := SealCommons(bigPath, int64(8*s.n)); err == nil {
			t.Fatal("a seal for a domain larger than the commons' was allowed")
		}
	}
}
