package ceremony

import (
	"context"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

const testLogN = 4 // 2^4: a file of a few KB, so a chain of several contributions runs in a blink

type fixture struct {
	dir, base string
}

// newFixture: the all-generators accumulator of 2^testLogN, which is how a real chain starts.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{dir: t.TempDir()}
	f.base = filepath.Join(f.dir, "base")
	if err := Genesis(testLogN, f.base); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fixture) chain(t *testing.T) *Coordinator {
	t.Helper()
	c, err := Init(filepath.Join(f.dir, "chain"), f.base, BaseIndex, "Tacit Praxis phase 1 (test)")
	if err != nil {
		t.Fatal(err)
	}
	c.Logf = t.Logf
	// the timing tests count minutes against these windows, so they run on the short ones; the production defaults are hours (2^24)
	c.SlotCap, c.DownloadStart, c.DownloadBy, c.UploadStart = 2*time.Hour, 10*time.Minute, 75*time.Minute, 105*time.Minute
	c.MinFree = 1 // the disk check is its own test; a test machine's free space must not decide the others
	return c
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
	_ = os.WriteFile(junk, []byte("not a phase1 file"), 0o644)
	if _, err := c.Accept(junk, "junk", ""); err == nil {
		t.Fatal("junk must be refused")
	}
	if c.State().HeadSHA256 != head {
		t.Fatal("a refused upload must leave the head unchanged")
	}

	// the state survives a restart, and the whole chain verifies link by link from the all-generators start
	c2, err := Open(filepath.Join(dir, "chain"))
	if err != nil || c2.State().HeadIndex != 4 || len(c2.State().Receipts) != 4 {
		t.Fatalf("reopen: %v %+v", err, c2.State())
	}
	if _, err := CheckGenesis(filepath.Join(dir, "chain", "phase1-0")); err != nil {
		t.Fatalf("the start is the all-generators accumulator: %v", err)
	}
	prev, _ := Read(base)
	for i := 1; i <= 4; i++ {
		next, err := Read(filepath.Join(dir, "chain", fmt.Sprintf("phase1-%d", i)))
		if err != nil || Verify(prev, next) != nil {
			t.Fatalf("link %d does not verify", i)
		}
		prev = next
	}

	// gnark's own chain check, over the whole transcript at once, agrees
	var all []*mpcsetup.Phase1
	for i := 1; i <= 4; i++ {
		p, _ := Read(filepath.Join(dir, "chain", fmt.Sprintf("phase1-%d", i)))
		all = append(all, p)
	}
	if _, err := mpcsetup.VerifyPhase1(1<<testLogN, []byte("tacit beacon"), all...); err != nil {
		t.Fatalf("gnark's VerifyPhase1 over the transcript: %v", err)
	}

	// seal with a beacon: the commons check out, and the file is written once
	out := filepath.Join(dir, "srs")
	headPath := filepath.Join(dir, "chain", "phase1-4")
	sum, err := SealStream(headPath, []byte("tacit beacon"), out, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := FileSHA256(out); got != sum {
		t.Fatalf("the seal's sha256 %s is not the file's %s", sum, got)
	}
	// gnark's own Seal (in memory, seal --gnark) writes the same file
	if gsum, err := SealInMemory(prev, []byte("tacit beacon"), filepath.Join(dir, "srs-gnark")); err != nil || gsum != sum {
		t.Fatalf("gnark's seal: %v, %s against %s", err, gsum, sum)
	}
	if _, err := SealStream(headPath, nil, filepath.Join(dir, "none"), 0); err == nil {
		t.Fatal("a seal without a beacon must be refused")
	}
	if _, err := SealInMemory(prev, nil, filepath.Join(dir, "none")); err == nil {
		t.Fatal("a seal without a beacon must be refused")
	}
}

// A chain with a contribution taken out does not verify: the file after the gap names a different challenge.
func TestDroppedLinkRejected(t *testing.T) {
	f := newFixture(t)
	a, b, c3 := filepath.Join(f.dir, "a"), filepath.Join(f.dir, "b"), filepath.Join(f.dir, "c")
	if _, err := Contribute(f.base, a); err != nil {
		t.Fatal(err)
	}
	if _, err := Contribute(a, b); err != nil {
		t.Fatal(err)
	}
	if _, err := Contribute(b, c3); err != nil {
		t.Fatal(err)
	}
	pa, _ := Read(a)
	pb, _ := Read(b)
	pc, _ := Read(c3)
	if err := Verify(pa, pb); err != nil {
		t.Fatalf("a to b: %v", err)
	}
	if err := Verify(pb, pc); err != nil {
		t.Fatalf("b to c: %v", err)
	}
	if err := Verify(pa, pc); err == nil {
		t.Fatal("c does not build on a: the chain with b removed must not verify")
	}
	g, _ := Read(f.base)
	if err := Verify(g, pc); err == nil {
		t.Fatal("c does not build on the start either")
	}
}

// Only the exact all-generators accumulator passes as the start.
func TestCheckGenesisRefusesAContribution(t *testing.T) {
	f := newFixture(t)
	if _, err := CheckGenesis(f.base); err != nil {
		t.Fatalf("the genesis passes: %v", err)
	}
	a := filepath.Join(f.dir, "a")
	if _, err := Contribute(f.base, a); err != nil {
		t.Fatal(err)
	}
	if _, err := CheckGenesis(a); err == nil {
		t.Fatal("a file with a contribution in it is not the start")
	}
}

// A degenerate commons (not one tau across the vectors) does not pass the seal's checks.
func TestCheckSRSRefusesTamperedCommons(t *testing.T) {
	p := mpcsetup.NewPhase1(1 << testLogN)
	p.Contribute()
	c := p.Seal([]byte("b"))
	if err := CheckSRS(&c); err != nil {
		t.Fatalf("a sealed commons checks: %v", err)
	}
	bad := p.Seal([]byte("b"))
	bad.G1.Tau[3] = bad.G1.Tau[2]
	if err := CheckSRS(&bad); err == nil {
		t.Fatal("a commons with a swapped tau power must not check")
	}
}
