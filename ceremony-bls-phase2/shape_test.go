package ceremony

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// The shape read from the counts matches gnark's files exactly, with and without a challenge, and anything a byte off is refused.
func TestShapeMatchesRealFiles(t *testing.T) {
	for _, commit := range []bool{false, true} {
		f := newFixtureFor(t, commit)
		sh, n, err := ReadShape(f.base)
		st, _ := os.Stat(f.base)
		if err != nil || n != st.Size() || n != sh.Size(0) {
			t.Fatalf("the first file: %v %d %d", err, n, st.Size())
		}
		a := filepath.Join(f.dir, "a")
		if _, err := ContributeInMemory(f.base, a); err != nil { // gnark's own writer
			t.Fatal(err)
		}
		sa, n, err := ReadShape(a)
		st, _ = os.Stat(a)
		if err != nil || n != st.Size() || n != sh.Size(32) || !sa.Equal(sh) {
			t.Fatalf("a contribution: %v %d %d", err, n, st.Size())
		}
		// the offsets land on the parts gnark wrote
		p, _ := Read(a)
		b, _ := os.ReadFile(a)
		for _, c := range []struct {
			off  int64
			want []byte
		}{
			{2, bytesOf(p.Parameters.G1.Delta.Bytes())},
			{sh.offPKK(), bytesOf(p.Parameters.G1.PKK[0].Bytes())},
			{sh.offZ(), bytesOf(p.Parameters.G1.Z[0].Bytes())},
			{sh.offDelta2(), bytesOf96(p.Parameters.G2.Delta.Bytes())},
		} {
			if string(b[c.off:c.off+int64(len(c.want))]) != string(c.want) {
				t.Fatalf("commit=%v: offset %d is not where gnark put the point", commit, c.off)
			}
		}
		if commit {
			if string(b[sh.offCKK(0):sh.offCKK(0)+48]) != string(bytesOf(p.Parameters.G1.SigmaCKK[0][0].Bytes())) ||
				string(b[sh.offSigma():sh.offSigma()+96]) != string(bytesOf96(p.Parameters.G2.Sigma[0].Bytes())) {
				t.Fatal("the commitment offsets are not where gnark put the points")
			}
		}
		for name, data := range map[string][]byte{"short": b[:len(b)-1], "long": append(append([]byte{}, b...), 0), "empty": nil, "two": b[:2]} {
			p := filepath.Join(f.dir, name)
			_ = os.WriteFile(p, data, 0o644)
			if _, err := CheckShape(p); !errors.Is(err, ErrNotPhase2) {
				t.Fatalf("%s: must be refused: %v", name, err)
			}
		}
	}
}

func bytesOf(b [48]byte) []byte   { return b[:] }
func bytesOf96(b [96]byte) []byte { return b[:] }
