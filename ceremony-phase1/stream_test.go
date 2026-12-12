package ceremony

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// Streamed contributions, mixed with gnark's own, form a chain gnark verifies link by link and as a whole, and seals.
func TestStreamContributionVerifiesWithGnark(t *testing.T) {
	for _, logN := range []int{1, 4, 10} {
		dir := t.TempDir()
		g := filepath.Join(dir, "0")
		if err := Genesis(logN, g); err != nil {
			t.Fatal(err)
		}
		// stream, gnark, stream, stream (one worker, then many: the blocks must come out in order either way)
		steps := []func(in, out string) (string, error){
			func(in, out string) (string, error) { return ContributeStream(in, out, 1) },
			ContributeInMemory,
			func(in, out string) (string, error) { return ContributeStream(in, out, 7) },
			func(in, out string) (string, error) { return ContributeStream(in, out, 0) },
		}
		prevPath := g
		var chain []*mpcsetup.Phase1
		for i, step := range steps {
			out := filepath.Join(dir, string(rune('1'+i)))
			h, err := step(prevPath, out)
			if err != nil {
				t.Fatalf("2^%d step %d: %v", logN, i, err)
			}
			if sum, _ := FileSHA256(out); sum != h {
				t.Fatalf("2^%d step %d: the returned hash is not the file's", logN, i)
			}
			if _, err := CheckShape(out); err != nil {
				t.Fatalf("2^%d step %d: shape: %v", logN, i, err)
			}
			prev, _ := Read(prevPath)
			next, err := Read(out)
			if err != nil {
				t.Fatalf("2^%d step %d: gnark cannot read it: %v", logN, i, err)
			}
			if err := Verify(prev, next); err != nil {
				t.Fatalf("2^%d step %d: gnark does not verify it: %v", logN, i, err)
			}
			if wh, _ := Hash(next); wh != h {
				t.Fatalf("2^%d step %d: gnark's hash of it differs", logN, i)
			}
			chain = append(chain, next)
			prevPath = out
		}
		if _, err := mpcsetup.VerifyPhase1(uint64(1)<<logN, []byte("b"), chain...); err != nil {
			t.Fatalf("2^%d: VerifyPhase1: %v", logN, err)
		}
		last, _ := Read(prevPath)
		sum, err := SealStream(prevPath, []byte("b"), filepath.Join(dir, "srs"), 0)
		if err != nil {
			t.Fatalf("2^%d: seal: %v", logN, err)
		}
		if gsum, err := SealInMemory(last, []byte("b"), filepath.Join(dir, "srs-gnark")); err != nil || gsum != sum {
			t.Fatalf("2^%d: gnark's seal: %v, %s against %s", logN, err, gsum, sum)
		}
	}
}

// A file with a changed point, a trailing byte or a cut end is refused, and nothing is left at out.
func TestStreamRefusesBadInput(t *testing.T) {
	f := newFixture(t)
	a := filepath.Join(f.dir, "a")
	if _, err := Contribute(f.base, a); err != nil {
		t.Fatal(err)
	}
	good, _ := os.ReadFile(a)
	flip := append([]byte{}, good...)
	flip[proofsLen+8+g2Compressed+5] ^= 0x40 // inside the first [τ]₁ point
	for name, data := range map[string][]byte{"flipped point": flip, "trailing byte": append(append([]byte{}, good...), 0), "cut": good[:len(good)-40]} {
		in, out := filepath.Join(f.dir, "in-"+name), filepath.Join(f.dir, "out-"+name)
		_ = os.WriteFile(in, data, 0o644)
		if _, err := ContributeStream(in, out, 3); err == nil {
			t.Fatalf("%s: must be refused", name)
		}
		if _, err := os.Stat(out); err == nil {
			t.Fatalf("%s: nothing is written", name)
		}
		if _, err := os.Stat(out + ".tmp"); err == nil {
			t.Fatalf("%s: no temporary file is left", name)
		}
	}
}

// Two contributions to the same file differ (fresh secrets each time).
func TestStreamSecretsAreFresh(t *testing.T) {
	f := newFixture(t)
	a, b := filepath.Join(f.dir, "a"), filepath.Join(f.dir, "b")
	ha, _ := ContributeStream(f.base, a, 2)
	hb, _ := ContributeStream(f.base, b, 2)
	if ha == hb || ha == "" {
		t.Fatal("two contributions must differ")
	}
}

// The streamed genesis is byte for byte gnark's NewPhase1(N).WriteTo.
func TestGenesisIsGnarks(t *testing.T) {
	for _, logN := range []int{1, 3, 9} {
		p := filepath.Join(t.TempDir(), "g")
		if err := Genesis(logN, p); err != nil {
			t.Fatal(err)
		}
		got, _ := os.ReadFile(p)
		var want bytes.Buffer
		if _, err := mpcsetup.NewPhase1(uint64(1) << logN).WriteTo(&want); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want.Bytes()) {
			t.Fatalf("2^%d: the streamed genesis differs from gnark's", logN)
		}
	}
}
