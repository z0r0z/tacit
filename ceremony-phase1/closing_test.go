package ceremony

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The seal takes the head fixed at the close and the beacon fixed before it, and nothing else: close needs an announced plan
// whose drand round is still ahead and at least one contribution; the plan and the closing are signed into state.json; a
// changed record, another head file or another round is refused; and the seal is the streamed seal of that head with that
// beacon.
func TestCloseFixesTheHeadAndTheBeacon(t *testing.T) {
	f := newFixture(t)
	c := f.chain(t)
	clk := withClock(c)
	q := quicknetRounds[3] // a real round, so its signature checks against the pinned key
	clk.t = QuicknetRoundTime(q.round).Add(-48 * time.Hour)
	const height = 900000

	if err := c.Close(); err == nil || !strings.Contains(err.Error(), "beacon plan") {
		t.Fatalf("close without a plan: %v", err)
	}
	if _, err := c.SetBeaconPlan(height, quicknetRounds[1].round); err == nil {
		t.Fatal("a plan whose round is already out must be refused")
	}
	if _, err := c.SetBeaconPlan(height, q.round-1); err != nil {
		t.Fatal(err)
	}
	if err := c.Close(); err == nil || !strings.Contains(err.Error(), "no contribution") {
		t.Fatalf("closing the bare base must be refused: %v", err)
	}
	head := c.path(c.State().HeadIndex)
	p, _ := Read(head)
	p.Contribute()
	up := filepath.Join(f.dir, "up")
	_ = Write(p, up)
	if _, err := c.Accept(up, "alice", ""); err != nil {
		t.Fatal(err)
	}
	// a plan replaced before the close stays in the transcript
	if _, err := c.SetBeaconPlan(height, q.round); err != nil {
		t.Fatal(err)
	}
	if s := c.State(); len(s.ReplacedPlans) != 1 || s.ReplacedPlans[0].QuicknetRound != q.round-1 {
		t.Fatalf("the replaced plan is kept: %+v", s.ReplacedPlans)
	}
	// too near the round: refused
	clk.t = QuicknetRoundTime(q.round).Add(-CloseLead)
	if err := c.Close(); err == nil {
		t.Fatal("a close once the round's randomness may be out must be refused")
	}
	clk.t = QuicknetRoundTime(q.round).Add(-time.Hour)
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := c.SetBeaconPlan(height+1, q.round); err == nil {
		t.Fatal("the plan does not change after the close")
	}
	if _, _, err := c.Join("late", "", "192.0.2.50"); err == nil {
		t.Fatal("a closed chain takes no one")
	}
	s, headPath, err := ClosedChain(c.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if s.Closing.HeadIndex != 1 || headPath != c.path(1) {
		t.Fatalf("the closed head: %+v %s", s.Closing, headPath)
	}

	bh, _ := hex.DecodeString("00000000000000000001" + strings.Repeat("ab", 22))
	out := filepath.Join(f.dir, "srs")
	r, err := SealChain(c.Dir, bh, q.sig, out, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	rnd, _ := hex.DecodeString(q.randomness)
	want := filepath.Join(f.dir, "want")
	wsum, err := SealStream(headPath, Beacon(bh, rnd), want, 0)
	if err != nil || r.CommonsSHA256 != wsum || r.Beacon != hex.EncodeToString(Beacon(bh, rnd)) || r.HeadIndex != 1 || r.BitcoinHeight != height {
		t.Fatalf("the chain's seal is the head's with the planned beacon: %+v %s %v", r, wsum, err)
	}
	if g, err := SealChain(c.Dir, bh, q.sig, filepath.Join(f.dir, "srs-gnark"), 0, true); err != nil || g.CommonsSHA256 != wsum {
		t.Fatalf("gnark's seal of the closed chain: %+v %v", g, err)
	}
	if _, err := SealChain(c.Dir, bh, quicknetRounds[2].sig, filepath.Join(f.dir, "x"), 0, false); err == nil {
		t.Fatal("another round's signature must be refused")
	}

	// every signed field is bound: change one and the chain no longer seals
	orig, _ := os.ReadFile(filepath.Join(c.Dir, "state.json"))
	for name, edit := range map[string]func(*State){
		"closed head index": func(s *State) { s.Closing.HeadIndex, s.HeadIndex = 0, 0 },
		"closed head sha":   func(s *State) { s.Closing.HeadSHA256 = s.BaseSHA256 },
		"plan round":        func(s *State) { s.Beacon.QuicknetRound++ },
		"closing round":     func(s *State) { s.Closing.QuicknetRound++ },
		"plan height":       func(s *State) { s.Beacon.BitcoinHeight++ },
		"not closed":        func(s *State) { s.Closed = false },
		"no closing":        func(s *State) { s.Closing = nil },
	} {
		var st State
		_ = json.Unmarshal(orig, &st)
		edit(&st)
		b, _ := json.Marshal(st)
		_ = os.WriteFile(filepath.Join(c.Dir, "state.json"), b, 0o644)
		if _, _, err := ClosedChain(c.Dir); err == nil {
			t.Fatalf("%s: a changed state must be refused", name)
		}
	}
	_ = os.WriteFile(filepath.Join(c.Dir, "state.json"), orig, 0o644)
	// another file in the head's place
	hb, _ := os.ReadFile(headPath)
	o, _ := Read(headPath)
	o.Contribute()
	_ = Write(o, headPath)
	if _, err := SealChain(c.Dir, bh, q.sig, filepath.Join(f.dir, "y"), 0, false); err == nil || !strings.Contains(err.Error(), "not the closed head") {
		t.Fatalf("another head file must be refused: %v", err)
	}
	if _, err := SealChain(c.Dir, bh, q.sig, filepath.Join(f.dir, "y"), 0, true); err == nil {
		t.Fatal("another head file must be refused (gnark)")
	}
	_ = os.WriteFile(headPath, hb, 0o644)
	if _, err := os.Stat(filepath.Join(f.dir, "y")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("nothing is written for a refused seal")
	}
	if r2, err := SealChain(c.Dir, bh, q.sig, filepath.Join(f.dir, "srs2"), 0, false); err != nil || r2.CommonsSHA256 != r.CommonsSHA256 {
		t.Fatal("the same transcript seals to the same commons")
	}
	a, _ := os.ReadFile(out)
	b2, _ := os.ReadFile(filepath.Join(f.dir, "srs2"))
	if !bytes.Equal(a, b2) {
		t.Fatal("byte for byte")
	}
}

// A chain's base carries no contribution; sealing it would give a τ, α and β anyone computes from the beacon.
func TestSealRefusesTheBase(t *testing.T) {
	f := newFixture(t)
	if _, err := SealStream(f.base, []byte("beacon"), filepath.Join(f.dir, "s"), 0); !errors.Is(err, ErrBaseHead) {
		t.Fatalf("the streamed seal of the base: %v", err)
	}
	g, _ := Read(f.base)
	if _, err := SealInMemory(g, []byte("beacon"), filepath.Join(f.dir, "s")); !errors.Is(err, ErrBaseHead) {
		t.Fatalf("gnark's seal of the base: %v", err)
	}
}
