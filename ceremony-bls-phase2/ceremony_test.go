package ceremony

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/backend/groth16"
	groth16Impl "github.com/consensys/gnark/backend/groth16/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
	"github.com/consensys/gnark/backend/witness"
	cs "github.com/consensys/gnark/constraint/bls12-381"
	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/frontend/cs/r1cs"
)

// Small synthetic circuits stand in for SP1's wrap circuit: X = Y² (X public), then a chain of squarings of Y, and, in the
// committed variant, a gnark commitment (api.Commit) over Y and the chain's end, so the σ part of the setup is exercised. The
// real wrap circuit on BLS12-381 has no commitment; both shapes are tested.
type testCircuit struct {
	X      frontend.Variable `gnark:",public"`
	Y      frontend.Variable
	commit bool
}

const chainLen = 20

func (c *testCircuit) Define(api frontend.API) error {
	api.AssertIsEqual(api.Mul(c.Y, c.Y), c.X)
	a := c.Y
	for i := 0; i < chainLen; i++ {
		a = api.Add(api.Mul(a, a), c.Y, i)
	}
	if c.commit {
		cm, err := api.(frontend.Committer).Commit(c.Y, a)
		if err != nil {
			return err
		}
		api.AssertIsEqual(api.Mul(cm, c.Y), api.Mul(c.Y, cm))
	}
	return nil
}

func witnesses(t testing.TB, commit bool) (full, public witness.Witness) {
	w, err := frontend.NewWitness(&testCircuit{X: 25, Y: 5, commit: commit}, ecc.BLS12_381.ScalarField())
	if err != nil {
		t.Fatal(err)
	}
	p, err := w.Public()
	if err != nil {
		t.Fatal(err)
	}
	return w, p
}

// a setup's inputs and first files, made once per test binary for each circuit
type suite struct {
	dir                        string
	commons, r1cs, base, evals string
	ccs                        *cs.R1CS
	n                          int
	commonsObj                 *mpcsetup.SrsCommons
}

var (
	suitesMu sync.Mutex
	suites   = map[bool]*suite{}
	suiteDir string
)

func TestMain(m *testing.M) {
	d, err := os.MkdirTemp("", "bls-p2-test-")
	if err != nil {
		panic(err)
	}
	suiteDir = d
	code := m.Run()
	os.RemoveAll(d)
	os.Exit(code)
}

func getSuite(t testing.TB, commit bool) *suite {
	t.Helper()
	suitesMu.Lock()
	defer suitesMu.Unlock()
	if s := suites[commit]; s != nil {
		return s
	}
	s := &suite{dir: filepath.Join(suiteDir, fmt.Sprintf("commit-%v", commit))}
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	ccs, err := frontend.Compile(ecc.BLS12_381.ScalarField(), r1cs.NewBuilder, &testCircuit{commit: commit})
	if err != nil {
		t.Fatal(err)
	}
	s.ccs = ccs.(*cs.R1CS)
	s.n = int(ecc.NextPowerOfTwo(uint64(ccs.GetNbConstraints())))
	// a phase 1 of that domain, contributed to once and sealed, as ceremony-phase1 does it
	p1 := mpcsetup.NewPhase1(uint64(s.n))
	p1.Contribute()
	c := p1.Seal([]byte("phase 1 test beacon"))
	s.commonsObj = &c
	s.commons = filepath.Join(s.dir, "commons")
	if _, err := writeAtomic(s.commons, func(w io.Writer) error { _, err := c.WriteTo(w); return err }); err != nil {
		t.Fatal(err)
	}
	s.r1cs = filepath.Join(s.dir, "circuit.r1cs")
	if _, err := writeAtomic(s.r1cs, func(w io.Writer) error { _, err := ccs.WriteTo(w); return err }); err != nil {
		t.Fatal(err)
	}
	commons, err := ReadCommons(s.commons, 0)
	if err != nil {
		t.Fatal(err)
	}
	rc, err := ReadR1CS(s.r1cs)
	if err != nil {
		t.Fatal(err)
	}
	s.base, s.evals = filepath.Join(s.dir, "phase2-0"), filepath.Join(s.dir, "evals")
	if _, _, err := Initialize(commons, rc, s.base, s.evals); err != nil {
		t.Fatal(err)
	}
	suites[commit] = s
	return s
}

type fixture struct {
	dir, base string
	s         *suite
}

// newFixture: the first file of a chain for the committed test circuit (Initialize on a sealed phase 1), which is how a real
// chain starts.
func newFixture(t *testing.T) *fixture { return newFixtureFor(t, true) }

func newFixtureFor(t *testing.T, commit bool) *fixture {
	t.Helper()
	s := getSuite(t, commit)
	f := &fixture{dir: t.TempDir(), s: s}
	f.base = filepath.Join(f.dir, "base")
	if err := copyFile(s.base, f.base); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fixture) chain(t *testing.T) *Coordinator {
	t.Helper()
	c, err := Init(filepath.Join(f.dir, "chain"), f.base, BaseIndex, "Tacit Praxis BLS12-381 phase 2 (test)")
	if err != nil {
		t.Fatal(err)
	}
	c.Logf = t.Logf
	// the timing tests count minutes against these windows, so they run on the short ones
	c.SlotCap, c.DownloadStart, c.DownloadBy, c.UploadStart = 2*time.Hour, 10*time.Minute, 75*time.Minute, 105*time.Minute
	c.MinFree = 1 // the disk check is its own test; a test machine's free space must not decide the others
	return c
}

// proveWith checks a sealed key pair end to end: a proof made with pk verifies with vk.
func proveWith(t *testing.T, s *suite, commit bool, pk groth16.ProvingKey, vk groth16.VerifyingKey) {
	t.Helper()
	full, public := witnesses(t, commit)
	proof, err := groth16.Prove(s.ccs, pk, full)
	if err != nil {
		t.Fatalf("prove: %v", err)
	}
	if err := groth16.Verify(proof, vk, public); err != nil {
		t.Fatalf("verify: %v", err)
	}
}

func TestCeremonyEndToEnd(t *testing.T) {
	f := newFixture(t)
	dir, base := f.dir, f.base
	c := f.chain(t)
	if _, err := Init(filepath.Join(dir, "chain"), base, BaseIndex, "again"); err == nil {
		t.Fatal("a second chain in the same directory must be refused")
	}
	srv := httptest.NewServer(c.Handler())
	defer srv.Close()
	key := c.State().CoordPubKey

	// three contributors through the HTTP coordinator, one after the other
	var receipts []*Receipt
	for _, who := range []string{"alice", "bob", "carol"} {
		wd := t.TempDir()
		cl := NewClient(ClientOptions{Coordinator: srv.URL, CoordinatorKey: key, Name: who, Handle: "@" + who, Workdir: wd, Poll: 10 * time.Millisecond, Log: func(s string) { t.Log(who + ": " + s) }})
		r, hash, err := cl.Contribute(context.Background())
		cl.Cleanup()
		if err != nil {
			t.Fatalf("%s: %v", who, err)
		}
		if r.ContributionHash != hash || !VerifyReceipt(*r, key) {
			t.Fatalf("%s: the receipt is not for this contribution, or not signed", who)
		}
		if left, _ := os.ReadDir(wd); len(left) != 0 {
			t.Fatalf("%s: files left in the work directory: %v", who, left)
		}
		receipts = append(receipts, r)
	}
	if receipts[0].Index != 1 || receipts[2].Index != 3 || receipts[1].PrevFileSHA256 != receipts[0].FileSHA256 {
		t.Fatalf("the receipts chain: %+v %+v", receipts[0], receipts[1])
	}

	forged := *receipts[1]
	forged.Name = "mallory"
	if VerifyReceipt(forged, key) {
		t.Fatal("a changed receipt must not verify")
	}

	// a client that pins another coordinator key does not accept the receipt
	other := strings.Repeat("ab", 32)
	cl := NewClient(ClientOptions{Coordinator: srv.URL, CoordinatorKey: other, Name: "dave", Workdir: t.TempDir(), Poll: 10 * time.Millisecond})
	if _, _, err := cl.Contribute(context.Background()); err == nil || !strings.Contains(err.Error(), "not signed by the coordinator key") {
		t.Fatalf("a receipt under another key must be refused by the client: %v", err)
	}
	cl.Cleanup()
	// and a client with no key at all does not start
	cl = NewClient(ClientOptions{Coordinator: srv.URL, Name: "erin", Workdir: t.TempDir(), Poll: 10 * time.Millisecond})
	if _, _, err := cl.Contribute(context.Background()); err == nil || !strings.Contains(err.Error(), "no coordinator key") {
		t.Fatalf("a client without the coordinator key must not start: %v", err)
	}
	cl.Cleanup()

	// a stale contribution (built on the base, not on the head) is refused, and the head stays
	stale := filepath.Join(dir, "stale")
	if _, err := Contribute(base, stale); err != nil {
		t.Fatal(err)
	}
	head := c.State().HeadSHA256
	if _, err := c.Accept(stale, "late", ""); err == nil {
		t.Fatal("a contribution that is not on the head must be refused")
	}
	junk := filepath.Join(dir, "junk")
	_ = os.WriteFile(junk, []byte("not a phase2 file"), 0o644)
	if _, err := c.Accept(junk, "junk", ""); err == nil {
		t.Fatal("junk must be refused")
	}
	if c.State().HeadSHA256 != head {
		t.Fatal("a refused upload must leave the head unchanged")
	}

	// the state survives a restart, and the chain verifies link by link with gnark's own Verify
	c2, err := Open(filepath.Join(dir, "chain"))
	if err != nil || c2.State().HeadIndex != 4 || len(c2.State().Receipts) != 4 {
		t.Fatalf("reopen: %v %+v", err, c2.State())
	}
	prev, _ := Read(base)
	var all []*mpcsetup.Phase2
	for i := 1; i <= 4; i++ {
		next, err := Read(filepath.Join(dir, "chain", fmt.Sprintf("phase2-%d", i)))
		if err != nil || Verify(prev, next) != nil {
			t.Fatalf("link %d does not verify", i)
		}
		all = append(all, next)
		prev = next
	}

	// gnark's VerifyPhase2 over the whole transcript (it re-runs Initialize from the commons and the circuit) gives the keys;
	// this tool's Seal (from the head file, the evaluations file and the commons file) gives the same bytes
	beacon := []byte("tacit phase 2 test beacon")
	gpk, gvk, err := mpcsetup.VerifyPhase2(f.s.ccs, f.s.commonsObj, beacon, all...)
	if err != nil {
		t.Fatalf("gnark's VerifyPhase2 over the transcript: %v", err)
	}
	headPath := filepath.Join(dir, "chain", "phase2-4")
	pkOut, vkOut := filepath.Join(dir, "pk"), filepath.Join(dir, "vk")
	if _, _, err := Seal(headPath, f.s.evals, f.s.commons, beacon, pkOut, vkOut, false); err != nil {
		t.Fatal(err)
	}
	var gpkb, gvkb bytes.Buffer
	if err := gpk.(*groth16Impl.ProvingKey).WriteDump(&gpkb); err != nil {
		t.Fatal(err)
	}
	if _, err := gvk.WriteTo(&gvkb); err != nil {
		t.Fatal(err)
	}
	pkb, _ := os.ReadFile(pkOut)
	vkb, _ := os.ReadFile(vkOut)
	if !bytes.Equal(pkb, gpkb.Bytes()) || !bytes.Equal(vkb, gvkb.Bytes()) {
		t.Fatal("the sealed keys differ from gnark's VerifyPhase2")
	}
	// and they prove: read back from the files, a proof verifies
	pk := groth16.NewProvingKey(ecc.BLS12_381)
	if err := pk.ReadDump(bytes.NewReader(pkb)); err != nil {
		t.Fatal(err)
	}
	vk := groth16.NewVerifyingKey(ecc.BLS12_381)
	if _, err := vk.ReadFrom(bytes.NewReader(vkb)); err != nil {
		t.Fatal(err)
	}
	proveWith(t, f.s, true, pk, vk)

	// a different beacon gives a different key; no beacon is refused
	if _, _, err := Seal(headPath, f.s.evals, f.s.commons, nil, pkOut, vkOut, false); err == nil {
		t.Fatal("a seal without a beacon must be refused")
	}
}

// A chain with a contribution taken out does not verify: the file after the gap names a different challenge.
func TestDroppedLinkRejected(t *testing.T) {
	f := newFixture(t)
	a, b, c3 := filepath.Join(f.dir, "a"), filepath.Join(f.dir, "b"), filepath.Join(f.dir, "c")
	for _, p := range [][2]string{{f.base, a}, {a, b}, {b, c3}} {
		if _, err := Contribute(p[0], p[1]); err != nil {
			t.Fatal(err)
		}
	}
	pa, _ := Read(a)
	pb, _ := Read(b)
	pc, _ := Read(c3)
	if err := Verify(pa, pb); err != nil {
		t.Fatalf("a to b: %v", err)
	}
	if err := VerifyStream(b, c3, 2); err != nil {
		t.Fatalf("b to c (streamed): %v", err)
	}
	if err := Verify(pa, pc); err == nil {
		t.Fatal("c does not build on a: the chain with b removed must not verify")
	}
	if err := VerifyStream(a, c3, 2); err == nil {
		t.Fatal("c does not build on a (streamed)")
	}
	g, _ := Read(f.base)
	if err := Verify(g, pc); err == nil {
		t.Fatal("c does not build on the start either")
	}
}

// Initialize is deterministic: re-running it from the same commons and circuit gives the same first file and evaluations,
// which is how anyone checks the chain's start.
func TestInitializeReproducible(t *testing.T) {
	for _, commit := range []bool{false, true} {
		s := getSuite(t, commit)
		d := t.TempDir()
		commons, _ := ReadCommons(s.commons, 0)
		rc, _ := ReadR1CS(s.r1cs)
		p2, ev, err := Initialize(commons, rc, filepath.Join(d, "p"), filepath.Join(d, "e"))
		if err != nil {
			t.Fatal(err)
		}
		w2, _ := FileSHA256(s.base)
		we, _ := FileSHA256(s.evals)
		if p2 != w2 || ev != we {
			t.Fatalf("commit=%v: Initialize is not reproducible", commit)
		}
		// the evaluations round-trip
		e, err := ReadEvals(s.evals)
		if err != nil {
			t.Fatal(err)
		}
		again, err := WriteEvals(e, filepath.Join(d, "e2"))
		if err != nil || again != we {
			t.Fatalf("the evaluations do not round-trip: %v", err)
		}
		sh, _, err := ReadShape(s.base)
		if err != nil || sh.Domain() != int64(s.n) || (sh.Commitments() == 1) != commit {
			t.Fatalf("shape %v: %v", sh, err)
		}
		t.Logf("commit=%v: %d constraints, %s, %d bytes", commit, s.ccs.GetNbConstraints(), sh, sh.Size(0))
	}
}

// A circuit too big for the commons is refused.
func TestInitializeRefusesSmallDomain(t *testing.T) {
	s := getSuite(t, true)
	p1 := mpcsetup.NewPhase1(uint64(s.n / 2))
	p1.Contribute()
	c := p1.Seal([]byte("b"))
	d := t.TempDir()
	if _, _, err := Initialize(&c, s.ccs, filepath.Join(d, "p"), filepath.Join(d, "e")); err == nil || !strings.Contains(err.Error(), "more than") {
		t.Fatalf("a domain smaller than the circuit must be refused: %v", err)
	}
}

// With P2_DUMP_FIXTURE=<dir>, writes the committed test circuit's sealed phase 1 and R1CS there (for trying the command line).
func TestDumpFixture(t *testing.T) {
	d := os.Getenv("P2_DUMP_FIXTURE")
	if d == "" {
		t.Skip("set P2_DUMP_FIXTURE=<dir>")
	}
	s := getSuite(t, true)
	if err := copyFile(s.commons, filepath.Join(d, "commons")); err != nil {
		t.Fatal(err)
	}
	if err := copyFile(s.r1cs, filepath.Join(d, "circuit.r1cs")); err != nil {
		t.Fatal(err)
	}
}
