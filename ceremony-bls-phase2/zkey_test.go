package ceremony

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The zkey chain's tests. They need node and snarkjs (the repository's own node_modules, or ZKEY_SNARKJS_DIR with snarkjs 0.7.6)
// and circom (CIRCOM, or circom on the PATH) to build a small BLS12-381 circuit, its powers of tau and its first zkey with
// snarkjs; without them they are skipped. The checks made: snarkjs's hashToG2 and ours agree; a snarkjs contribution passes our
// link check; ours passes snarkjs's verifyFromInit and verifyFromR1cs; snarkjs contributes on ours and we accept it; a tampered
// link is refused by our check.

func snarkjsScript(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("no node")
	}
	_, here, _, _ := runtime.Caller(0)
	s := filepath.Join(filepath.Dir(here), "zkey", "snarkjs.mjs")
	if out, err := exec.Command("node", s, "hash2g2", strings.Repeat("00", 64)).CombinedOutput(); err != nil {
		t.Skipf("snarkjs is not installed where zkey/snarkjs.mjs finds it: %v %s", err, out)
	}
	return s
}

func node(t *testing.T, script string, args ...string) string {
	t.Helper()
	out, err := exec.Command("node", append([]string{script}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("node %s %v: %v\n%s", filepath.Base(script), args, err, out)
	}
	return string(out)
}

func TestHashToG2MatchesSnarkjs(t *testing.T) {
	s := snarkjsScript(t)
	var hs []string
	for i := 0; i < 24; i++ {
		b := make([]byte, 64)
		rand.Read(b)
		hs = append(hs, hex.EncodeToString(b))
	}
	hs = append(hs, strings.Repeat("00", 64), strings.Repeat("ff", 64))
	want := strings.Fields(node(t, s, append([]string{"hash2g2"}, hs...)...))
	if len(want) != len(hs) {
		t.Fatalf("snarkjs gave %d points for %d hashes", len(want), len(hs))
	}
	for i, h := range hs {
		b, _ := hex.DecodeString(h)
		p := hashToG2(b)
		if !p.IsInSubGroup() {
			t.Fatalf("%s: not in G2", h)
		}
		got := p.RawBytes()
		if hex.EncodeToString(got[:]) != want[i] {
			t.Fatalf("hashToG2(%s…):\n ours    %x\n snarkjs %s", h[:16], got, want[i])
		}
	}
}

// fixture: a small circuit over BLS12-381 Fr, a powers of tau for it and the first zkey, made with circom and snarkjs.
type zfix struct{ dir, script, r1cs, ptau, z0 string }

func zkeyFixture(t *testing.T) zfix {
	t.Helper()
	s := snarkjsScript(t)
	circom := os.Getenv("CIRCOM")
	if circom == "" {
		if p, err := exec.LookPath("circom"); err == nil {
			circom = p
		} else if home, _ := os.UserHomeDir(); home != "" {
			circom = filepath.Join(home, ".cargo", "bin", "circom")
		}
	}
	if _, err := os.Stat(circom); err != nil {
		t.Skip("no circom")
	}
	d := t.TempDir()
	src := `pragma circom 2.1.6;
template T(n) {
    signal input a[n];
    signal input b;
    signal output c;
    signal acc[n+1];
    acc[0] <== b;
    for (var i = 0; i < n; i++) { acc[i+1] <== acc[i] * a[i]; }
    c <== acc[n] + b;
}
component main {public [b]} = T(9);
`
	if err := os.WriteFile(filepath.Join(d, "c.circom"), []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(circom, filepath.Join(d, "c.circom"), "--prime", "bls12381", "--r1cs", "-o", d).CombinedOutput(); err != nil {
		t.Fatalf("circom: %v\n%s", err, out)
	}
	sj := filepath.Join(filepath.Dir(s), "..", "..", "node_modules", ".bin", "snarkjs")
	if _, err := os.Stat(sj); err != nil {
		t.Skip("no snarkjs command")
	}
	run := func(args ...string) {
		if out, err := exec.Command(sj, args...).CombinedOutput(); err != nil {
			t.Fatalf("snarkjs %v: %v\n%s", args, err, out)
		}
	}
	p0, p1, pt := filepath.Join(d, "p0.ptau"), filepath.Join(d, "p1.ptau"), filepath.Join(d, "pot.ptau")
	run("powersoftau", "new", "bls12381", "6", p0)
	run("powersoftau", "contribute", p0, p1, "--name=t", "-e=test entropy")
	run("powersoftau", "prepare", "phase2", p1, pt)
	z0 := filepath.Join(d, "z0.zkey")
	node(t, s, "new", filepath.Join(d, "c.r1cs"), pt, z0)
	return zfix{d, s, filepath.Join(d, "c.r1cs"), pt, z0}
}

func TestZkeyChain(t *testing.T) {
	f := zkeyFixture(t)
	z, err := ReadZkey(f.z0)
	if err != nil {
		t.Fatal(err)
	}
	if z.Contributions != 0 || z.NPublic != 2 {
		t.Fatalf("first file: %d records, %d public", z.Contributions, z.NPublic)
	}
	// snarkjs contributes; our check accepts it
	z1 := filepath.Join(f.dir, "z1.zkey")
	node(t, f.script, "contribute", f.z0, z1)
	if err := VerifyZkeyLink(f.z0, z1); err != nil {
		t.Fatalf("a snarkjs contribution refused: %v", err)
	}
	// we contribute; snarkjs's checks accept it, and ours
	z2 := filepath.Join(f.dir, "z2.zkey")
	h, err := ContributeZkey(z1, z2)
	if err != nil {
		t.Fatal(err)
	}
	if sum, _ := FileSHA256(z2); sum != h {
		t.Fatalf("contribution hash %s, file %s", h, sum)
	}
	if st1, _ := os.Stat(z1); true {
		if st2, _ := os.Stat(z2); st2.Size() != st1.Size()+ZkeyContributionSize {
			t.Fatalf("a contribution adds %d bytes, not %d", st2.Size()-st1.Size(), ZkeyContributionSize)
		}
	}
	if err := VerifyZkeyLink(z1, z2); err != nil {
		t.Fatalf("our own contribution refused by our check: %v", err)
	}
	node(t, f.script, "verify-init", f.z0, f.ptau, z2)
	node(t, f.script, "verify", f.r1cs, f.ptau, z2)
	// a second one of ours, then snarkjs on top again, then the beacon: the whole chain from the circuit
	z3, z4, zf := filepath.Join(f.dir, "z3.zkey"), filepath.Join(f.dir, "z4.zkey"), filepath.Join(f.dir, "final.zkey")
	if _, err := ContributeZkey(z2, z3); err != nil {
		t.Fatal(err)
	}
	node(t, f.script, "contribute", z3, z4)
	if err := VerifyZkeyLink(z3, z4); err != nil {
		t.Fatalf("snarkjs on ours refused: %v", err)
	}
	node(t, f.script, "beacon", z4, zf, strings.Repeat("ab", 32), "10")
	node(t, f.script, "verify", f.r1cs, f.ptau, zf)
	// a beacon record is not a contribution: the link check refuses it
	if err := VerifyZkeyLink(z4, zf); err == nil {
		t.Fatal("a beacon record passed as a contribution")
	}

	// tampering, each refused
	b2, _ := os.ReadFile(z2)
	z1i, _ := ReadZkey(z1)
	z2i, _ := ReadZkey(z2)
	bad := filepath.Join(f.dir, "bad.zkey")
	refuse := func(name string, mut func(b []byte) []byte) {
		t.Helper()
		b := mut(bytes.Clone(b2))
		os.WriteFile(bad, b, 0o644)
		if err := VerifyZkeyLink(z1, bad); err == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
	// replace a point of section s, index i, by another valid point of the same section (still on the curve, in the subgroup)
	swap := func(s uint32, i, j int64) func(b []byte) []byte {
		return func(b []byte) []byte {
			o := z2i.sec[s].off
			x := bytes.Clone(b[o+i*zG1 : o+(i+1)*zG1])
			copy(b[o+i*zG1:], b[o+j*zG1:o+(j+1)*zG1])
			copy(b[o+j*zG1:], x)
			return b
		}
	}
	refuse("two H points swapped", swap(9, 0, 1))
	refuse("two private-wire keys swapped", swap(8, 0, 1))
	refuse("an A point changed", swap(5, 1, 2))
	refuse("a byte of H flipped", func(b []byte) []byte { b[z2i.sec[9].off+7] ^= 1; return b })
	refuse("the transcript changed", func(b []byte) []byte { b[z2i.contribAt[1]+3*zG1+zG2] ^= 1; return b })
	refuse("[δ]₂ replaced by [β]₂", func(b []byte) []byte {
		h := z2i.sec[2].off
		copy(b[h+zDelta1At+zG1:], b[h+zHeaderFixed+2*zG1:h+zHeaderFixed+2*zG1+zG2])
		return b
	})
	refuse("[δ]₁ replaced by [α]₁", func(b []byte) []byte {
		h := z2i.sec[2].off
		copy(b[h+zDelta1At:], b[h+zHeaderFixed:h+zHeaderFixed+zG1])
		return b
	})
	refuse("the record's type set to beacon", func(b []byte) []byte {
		binary.LittleEndian.PutUint32(b[z2i.contribAt[1]+3*zG1+zG2+64:], 1)
		return b
	})
	refuse("the earlier record changed", func(b []byte) []byte { b[z2i.contribAt[0]+3*zG1+zG2+5] ^= 1; return b })
	refuse("a byte cut off the end", func(b []byte) []byte { return b[:len(b)-1] })
	refuse("the file before itself", func(b []byte) []byte { b1, _ := os.ReadFile(z1); return b1 })
	refuse("an off-curve point in H", func(b []byte) []byte {
		o := z2i.sec[9].off
		b[o+zn8q] ^= 0x10 // y changed: off the curve
		return b
	})
	_ = z1i
	// our check of the first link the other way round, and of unrelated files
	if err := VerifyZkeyLink(z2, z1); err == nil {
		t.Fatal("a link backwards accepted")
	}
	if _, err := ReadZkey(f.ptau); !errors.Is(err, ErrNotZkey) {
		t.Fatalf("a ptau read as a zkey: %v", err)
	}
}

// A zkey chain on the coordinator: the head says its format, a client contributes in Go through the API, a snarkjs contribution
// comes in by the offline upload, each passes zkey.go's check and snarkjs's second check (ZkeyCheck), and an upload that is the
// right size but does not follow the head is refused; the chain then verifies with snarkjs from the circuit.
func TestZkeyCoordinator(t *testing.T) {
	f := zkeyFixture(t)
	dir := filepath.Join(f.dir, "chain")
	c, err := InitFormat(dir, f.z0, BaseIndex, "zkey test", FormatZkey)
	if err != nil {
		t.Fatal(err)
	}
	if err := copyFile(f.ptau, filepath.Join(dir, "ptau")); err != nil {
		t.Fatal(err)
	}
	c.MinFree = 1 // as in the other coordinator tests: the test machine's free space is not under test
	var checks int
	c.ZkeyCheck = func(first, ptau, upload string) error {
		checks++
		out, err := exec.Command("node", f.script, "verify-init", first, ptau, upload).CombinedOutput()
		if err != nil {
			return errors.New(string(out))
		}
		return nil
	}
	srv := httptest.NewServer(c.Handler())
	defer srv.Close()
	key := c.State().CoordPubKey
	if r := call(t, srv, "GET", "/api/head", "", nil, -1); r.Body["format"] != FormatZkey {
		t.Fatalf("head: %v", r.Body)
	}

	cl := NewClient(ClientOptions{Coordinator: srv.URL, CoordinatorKey: key, Name: "alice", Workdir: t.TempDir(), Poll: 10 * time.Millisecond})
	rec, hash, err := cl.Contribute(context.Background())
	cl.Cleanup()
	if err != nil || rec.Index != 1 || rec.ContributionHash != hash {
		t.Fatalf("contribute: %v %+v", err, rec)
	}
	if err := VerifyZkeyLink(c.path(0), c.path(1)); err != nil {
		t.Fatal(err)
	}

	// offline: snarkjs contributes on the head, the client uploads it
	in, out := filepath.Join(f.dir, "in.zkey"), filepath.Join(f.dir, "out.zkey")
	if err := copyFile(c.path(1), in); err != nil {
		t.Fatal(err)
	}
	node(t, f.script, "contribute", in, out)
	cl = NewClient(ClientOptions{Coordinator: srv.URL, CoordinatorKey: key, Name: "bob", Poll: 10 * time.Millisecond})
	rec, err = cl.UploadFile(context.Background(), in, out)
	cl.Cleanup()
	if err != nil || rec.Index != 2 {
		t.Fatalf("offline upload: %v %+v", err, rec)
	}
	if checks != 2 {
		t.Fatalf("snarkjs checked %d uploads, not 2", checks)
	}

	// right size, not a contribution on the head: refused by the coordinator (a contribution on phase2-1 replayed)
	tok := joinHTTP(t, srv, "mallory")
	call(t, srv, "POST", "/api/claim", tok, nil, -1)
	stale, _ := os.ReadFile(out)
	if r := call(t, srv, "PUT", "/api/upload", tok, bytes.NewReader(stale), int64(len(stale))); r.Code != 400 {
		t.Fatalf("a replayed contribution: %d %v", r.Code, r.Body)
	}
	if c.State().HeadIndex != 2 {
		t.Fatal("the head moved")
	}
	// the chain, from the circuit, by snarkjs
	node(t, f.script, "verify", f.r1cs, f.ptau, c.path(2))
	// a gnark Phase2 file is not a zkey chain's base
	if _, err := InitFormat(filepath.Join(f.dir, "chain2"), f.ptau, BaseIndex, "x", FormatZkey); err == nil {
		t.Fatal("a ptau started a zkey chain")
	}
}

// A zkey chain's disk floor is 1 GiB unless the operator sets one; a gnark chain's stays 12 GiB.
func TestZkeyDiskFloor(t *testing.T) {
	c := &Coordinator{}
	c.state.Format = FormatZkey
	if c.diskFloor() != 1<<30 {
		t.Fatal(c.diskFloor())
	}
	c.MinFree = 5
	if c.diskFloor() != 5 {
		t.Fatal("the operator's floor")
	}
	g := &Coordinator{}
	if g.diskFloor() != 12<<30 {
		t.Fatal(g.diskFloor())
	}
}
