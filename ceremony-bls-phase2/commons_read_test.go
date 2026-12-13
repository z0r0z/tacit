package ceremony

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// The parallel commons reader gives what gnark's own SrsCommons.ReadFrom gives, for the whole commons and for a prefix of it, and
// refuses a point that is not a group element and a point not marked compressed (RC_COMMONS=<file> also compares a real commons).
func TestReadCommonsFastMatchesGnark(t *testing.T) {
	s := getSuite(t, true)
	paths := []string{s.commons}
	if p := os.Getenv("RC_COMMONS"); p != "" {
		paths = append(paths, p)
	}
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			t.Fatal(err)
		}
		n, err := commonsDomain(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range []int64{n, n / 2, 2} {
			want, err := readCommonsGnark(p, m)
			if err != nil {
				t.Fatal(err)
			}
			got, err := ReadCommons(p, m)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("%s at %d: the parallel reader differs from gnark's", filepath.Base(p), m)
			}
		}
	}
	b, _ := os.ReadFile(s.commons)
	bad := filepath.Join(t.TempDir(), "bad")
	at := int64(8 + g2Compressed + 5*g1Compressed) // [τ⁶]₁
	for name, mut := range map[string]func([]byte){
		"x off the curve":       func(b []byte) { b[at+20] ^= 0x40 },
		"marked uncompressed":   func(b []byte) { b[at] &^= 0x80 },
		"another [β]₂ byte":     func(b []byte) { b[8+40] ^= 1 },
		"the last [ατⁱ]₁ point": func(b []byte) { b[len(b)-10] ^= 1 },
	} {
		c := append([]byte(nil), b...)
		mut(c)
		os.WriteFile(bad, c, 0o644)
		if _, err := ReadCommons(bad, 0); err == nil {
			t.Fatalf("%s: read", name)
		}
		if _, err := readCommonsGnark(bad, 0); err == nil {
			t.Fatalf("%s: gnark's reader read it", name)
		}
	}
}
