package ceremony

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func names(c *Coordinator) string {
	var n []string
	for _, e := range c.Queue() {
		n = append(n, e.Name)
	}
	return strings.Join(n, ",")
}

// Nothing reaches the coordinator for minutes (its machine or the network in front of it is down): the places that were waiting are still there when it
// answers again, the first poller included (its own poll is judged before it is recorded); the head's claim window did not run either. Contributors who
// really stop polling are still dropped, and a pause shorter than a heartbeat changes nothing.
func TestOutageDoesNotDropTheQueue(t *testing.T) {
	c := newFixture(t).chain(t)
	c.PerIP = -1
	clk := withClock(c)
	var toks []string
	for i, n := range []string{"head", "second", "third"} {
		tok, _, err := c.Join(n, "", fmt.Sprintf("192.0.2.%d", i+1))
		if err != nil {
			t.Fatal(err)
		}
		toks = append(toks, tok)
	}
	// ordinary life: a place that polls keeps its turn, one that does not goes after a minute
	for i := 0; i < 5; i++ {
		clk.add(20 * time.Second)
		for _, tok := range toks[:2] {
			if _, err := c.Poll(tok); err != nil {
				t.Fatalf("a polling place is kept: %v", err)
			}
		}
	}
	if got := names(c); got != "head,second" {
		t.Fatalf("the place that stopped polling is dropped: %q", got)
	}
	third, _, _ := c.Join("third", "", "192.0.2.3")
	toks[2] = third

	// the outage: five minutes with no request at all, longer than the head's claim window and every place's minute
	clk.add(5 * time.Minute)
	if _, err := c.Poll(toks[1]); err != nil {
		t.Fatalf("the first poll after an outage is answered, not 404: %v", err)
	}
	if got := names(c); got != "head,second,third" {
		t.Fatalf("an outage drops nobody: %q", got)
	}
	st, err := c.Poll(toks[0])
	if err != nil || st.State != "claim" {
		t.Fatalf("the head's claim window did not run during the outage: %v %+v", err, st)
	}

	if _, err := c.Claim(toks[0]); err != nil {
		t.Fatal(err)
	}
	// afterwards the rules are the same: only the head and 'second' poll, 'third' is gone within a couple of minutes
	for i := 0; i < 8; i++ {
		clk.add(20 * time.Second)
		c.Poll(toks[0])
		c.Poll(toks[1])
	}
	if got := names(c); got != "head,second" {
		t.Fatalf("a place that stops polling after the outage is dropped as before: %q", got)
	}
}

// A slot already claimed keeps its progress clocks through an outage (it could not download while nothing got through), up to the grace; a silence
// longer than the grace moves them on by the grace only.
func TestOutageMovesTheClaimedSlotsClocks(t *testing.T) {
	c := newFixture(t).chain(t)
	c.PerIP = -1
	clk := withClock(c)
	tok, _, _ := c.Join("holder", "", "192.0.2.1")
	if _, err := c.Claim(tok); err != nil {
		t.Fatal(err)
	}
	clk.add(2 * time.Minute) // inside the 3 minutes to start the download
	if _, err := c.Poll(tok); err != nil {
		t.Fatal(err)
	}
	clk.add(5 * time.Minute) // an outage: without the move the download-start rule (3 minutes from the claim) would have dropped the holder
	if _, err := c.Poll(tok); err != nil {
		t.Fatalf("the holder survives the outage: %v", err)
	}
	if got := names(c); got != "holder" {
		t.Fatalf("holder is still at the head: %q", got)
	}
	q := c.Queue()
	if len(q) != 1 {
		t.Fatal("queue")
	}

	// an outage of an hour moves the clocks by the grace only, not the hour
	d := newFixture(t).chain(t)
	d.PerIP = -1
	clk2 := withClock(d)
	tk, _, _ := d.Join("late", "", "192.0.2.9")
	if _, err := d.Claim(tk); err != nil {
		t.Fatal(err)
	}
	d.mu.Lock()
	claimed := d.queue[0].Claimed
	d.mu.Unlock()
	clk2.add(time.Hour)
	if _, err := d.Poll(tk); err == nil {
		// the download-start window (3 minutes) ended long before: the grace (15 minutes) does not cover an hour
		t.Fatal("an hour of silence is not forgiven in full: the holder never started its download")
	}
	_ = claimed
}

// A pause shorter than a heartbeat is not an outage: nothing is forgiven and nothing changes.
func TestShortPauseIsNotAnOutage(t *testing.T) {
	c := newFixture(t).chain(t)
	c.PerIP = -1
	clk := withClock(c)
	a, _, _ := c.Join("a", "", "192.0.2.1")
	b, _, _ := c.Join("b", "", "192.0.2.2")
	clk.add(30 * time.Second)
	c.Poll(a)
	clk.add(45 * time.Second) // b has not polled for 75 s, but the coordinator heard a 45 s ago: b really was silent
	c.Poll(a)
	_, err := c.Poll(b)
	if err == nil {
		t.Fatal("b stopped polling for over a minute while the coordinator was being reached: dropped")
	}
}
