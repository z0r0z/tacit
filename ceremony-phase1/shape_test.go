package ceremony

import (
	"os"
	"path/filepath"
	"testing"
)

// The layout accounts for the whole file, before and after a contribution (which adds the 32-byte challenge).
func TestShapeMatchesRealFiles(t *testing.T) {
	f := newFixture(t)
	st, _ := os.Stat(f.base)
	if n, err := CheckShape(f.base); err != nil || n != st.Size() || n != ShapeSize(1<<testLogN, 0) {
		t.Fatalf("the genesis: %d of %d, %v", n, st.Size(), err)
	}
	a := filepath.Join(f.dir, "a")
	if _, err := Contribute(f.base, a); err != nil {
		t.Fatal(err)
	}
	st, _ = os.Stat(a)
	if n, err := CheckShape(a); err != nil || n != st.Size() || n != ShapeSize(1<<testLogN, 32) {
		t.Fatalf("a contribution: %d of %d, %v", n, st.Size(), err)
	}
	// one byte short or over is refused
	good, _ := os.ReadFile(a)
	for name, data := range map[string][]byte{"short": good[:len(good)-1], "long": append(append([]byte{}, good...), 0)} {
		p := filepath.Join(f.dir, name)
		_ = os.WriteFile(p, data, 0o644)
		if _, err := CheckShape(p); err == nil {
			t.Fatalf("%s must be refused", name)
		}
	}
}
