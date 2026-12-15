package ceremony

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testSecret  = "test-priority-secret"
	testAddress = "0x1111111111111111111111111111111111111111"
)

// testSignature is what the fake proxy accepts for a message: the real proxy recovers the signer through an Ethereum node, which a unit test
// has no use for; the client's part (the message check, the retry, the upgrade) is what is under test.
func testSignature(message string) string {
	a := sha256.Sum256([]byte(message))
	b := sha256.Sum256([]byte(message + "#"))
	return "0x" + hex.EncodeToString(a[:]) + hex.EncodeToString(b[:]) + "1b"
}

// fakeProxy answers the two community routes as the real proxy does (the message format, a one-shot challenge per place, the place has to
// exist), and upgrades the place through the coordinator's private route.
type fakeProxy struct {
	t          *testing.T
	coord      string
	holds      []string // the signals the wallet "holds"
	mu         sync.Mutex
	challenges map[string]string // sha256(token) -> message
	issued     int
	badMessage bool // answer with a text that is not the community proof
}

func (p *fakeProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	send := func(code int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(v)
	}
	token := r.Header.Get(TokenHeader)
	sum := sha256.Sum256([]byte(token))
	key := hex.EncodeToString(sum[:])
	p.mu.Lock()
	defer p.mu.Unlock()
	switch r.URL.Path {
	case "/api/community/challenge":
		req, _ := http.NewRequest("GET", p.coord+"/api/slot", nil)
		req.Header.Set(TokenHeader, token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil || resp.StatusCode != 200 {
			send(404, map[string]string{"error": "that queue place no longer exists"})
			return
		}
		resp.Body.Close()
		p.issued++
		msg := strings.Join([]string{"Tacit Praxis community lane", "This signature proves community participation only. It cannot move funds.",
			"Queue: " + key, fmt.Sprintf("Nonce: %032x", p.issued), "Expires: " + time.Now().Add(10*time.Minute).UTC().Format(time.RFC3339)}, "\n")
		if p.badMessage {
			msg = "Transfer everything to the proxy"
		}
		p.challenges[key] = msg
		send(200, map[string]string{"message": msg})
	case "/api/community/verify":
		var in struct{ Address, Signature string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		msg, ok := p.challenges[key]
		delete(p.challenges, key)
		switch {
		case !ok:
			send(409, map[string]string{"error": "the proof expired; sign a fresh message"})
		case in.Signature != testSignature(msg):
			send(403, map[string]string{"error": "the wallet signature does not match that address"})
		case len(p.holds) == 0:
			send(403, map[string]string{"error": "this wallet does not currently hold TAC, a .wei name, or zOrgz"})
		default:
			level := 1
			if len(p.holds) >= 2 {
				level = 2
			}
			body, _ := json.Marshal(map[string]any{"supporter": in.Address, "level": level, "signals": p.holds})
			req, _ := http.NewRequest("POST", p.coord+"/api/community", strings.NewReader(string(body)))
			req.Header.Set(TokenHeader, token)
			req.Header.Set("X-Ceremony-Priority-Key", testSecret)
			req.Header.Set("Content-Type", "application/json")
			resp, err := http.DefaultClient.Do(req)
			if err != nil || resp.StatusCode != 200 {
				send(502, map[string]string{"error": "the coordinator could not upgrade this place"})
				return
			}
			resp.Body.Close()
			send(200, map[string]any{"address": in.Address, "level": level, "signals": p.holds})
		}
	default:
		send(404, map[string]string{"error": "not found"})
	}
}

// community runs a coordinator and a fake proxy in front of it, with a client waiting behind another place.
func community(t *testing.T, holds ...string) (*Coordinator, *fakeProxy, *httptest.Server, *Client) {
	t.Helper()
	c := newFixture(t).chain(t)
	c.PrioritySecret = testSecret
	c.PerIP = -1
	coord := httptest.NewServer(c.Handler())
	t.Cleanup(coord.Close)
	fp := &fakeProxy{t: t, coord: coord.URL, holds: holds, challenges: map[string]string{}}
	proxy := httptest.NewServer(fp)
	t.Cleanup(proxy.Close)
	if _, _, err := c.Join("first", "", "192.0.2.1"); err != nil {
		t.Fatal(err)
	}
	cl := NewClient(ClientOptions{Coordinator: coord.URL, Name: "dave", Poll: 10 * time.Millisecond, Log: func(s string) { t.Log(s) }})
	cl.o.Community = &CommunityOptions{Proxy: proxy.URL, Address: testAddress}
	if err := cl.join(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cl.Cleanup)
	return c, fp, proxy, cl
}

func (c *Client) placeLevel(co *Coordinator) int {
	c.mu.Lock()
	tok := c.token
	c.mu.Unlock()
	st, _ := co.Poll(tok)
	return st.Community
}

func TestProveCommunityUpgradesThePlace(t *testing.T) {
	co, _, _, cl := community(t, "tac", "wei")
	var seen string
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) {
		seen = message
		return testSignature(message), nil
	}
	proof, err := cl.ProveCommunity(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if proof.Level != 2 || strings.Join(proof.Signals, ",") != "tac,wei" || proof.Address != testAddress {
		t.Fatalf("the proof: %+v", proof)
	}
	if !strings.HasPrefix(seen, "Tacit Praxis community lane\n") {
		t.Fatalf("the signer was shown: %q", seen)
	}
	if got := cl.placeLevel(co); got != 2 {
		t.Fatalf("the coordinator upgraded the place to tier %d, want 2", got)
	}
}

// A signature is one-shot, so a mistyped paste gets a fresh message; a signature that is not a signature at all is not even sent.
func TestProveCommunityRetriesAMistypedSignature(t *testing.T) {
	co, fp, _, cl := community(t, "zorgz")
	calls := 0
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) {
		calls++
		switch calls {
		case 1:
			return "not a signature", nil
		case 2:
			return "0x" + strings.Repeat("ab", 65), nil // well formed, wrong
		}
		return "  " + strings.TrimPrefix(testSignature(message), "0x") + "\n", nil // pasted without 0x, with spaces
	}
	proof, err := cl.ProveCommunity(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if calls != 3 || fp.issued != 3 || proof.Level != 1 {
		t.Fatalf("signer calls %d, messages issued %d, proof %+v", calls, fp.issued, proof)
	}
	if cl.placeLevel(co) != 1 {
		t.Fatal("the place was upgraded")
	}
}

func TestProveCommunityGivesUpAfterAFewMistakes(t *testing.T) {
	co, fp, _, cl := community(t, "tac")
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) { return "0x" + strings.Repeat("cd", 65), nil }
	if _, err := cl.ProveCommunity(context.Background()); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("a wrong signature is refused: %v", err)
	}
	if fp.issued != communityAttempts || cl.placeLevel(co) != 0 {
		t.Fatalf("messages issued %d, tier %d", fp.issued, cl.placeLevel(co))
	}
}

// A wallet with nothing to prove is told so once; the ordinary place is unchanged and nothing is asked again.
func TestProveCommunityWalletHoldsNothing(t *testing.T) {
	co, fp, _, cl := community(t)
	signed := 0
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) {
		signed++
		return testSignature(message), nil
	}
	_, err := cl.ProveCommunity(context.Background())
	if err == nil || !strings.Contains(err.Error(), "does not currently hold") {
		t.Fatalf("an empty wallet is refused with the reason: %v", err)
	}
	if signed != 1 || fp.issued != 1 || cl.placeLevel(co) != 0 {
		t.Fatalf("signed %d, issued %d, tier %d", signed, fp.issued, cl.placeLevel(co))
	}
}

// Only the community proof is ever put in front of a wallet: any other text from the proxy is refused unsigned and unshown.
func TestProveCommunityRefusesAnotherMessage(t *testing.T) {
	_, fp, _, cl := community(t, "tac")
	fp.badMessage = true
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) {
		t.Fatalf("the signer must not be asked to sign %q", message)
		return "", nil
	}
	if _, err := cl.ProveCommunity(context.Background()); err == nil || !strings.Contains(err.Error(), "not the community proof") {
		t.Fatalf("another text is refused: %v", err)
	}
	cl.mu.Lock()
	tok := cl.token
	cl.mu.Unlock()
	good := strings.Join([]string{"Tacit Praxis community lane", "This signature proves community participation only. It cannot move funds.",
		"Queue: " + fmt.Sprintf("%x", sha256.Sum256([]byte(tok))), "Nonce: " + strings.Repeat("a", 32), "Expires: " + time.Now().Add(time.Minute).UTC().Format(time.RFC3339)}, "\n")
	if err := checkCommunityMessage(tok, good); err != nil {
		t.Fatalf("the real shape passes: %v", err)
	}
	for name, bad := range map[string]string{
		"another place":  strings.Replace(good, "Queue: ", "Queue: 00", 1),
		"extra line":     good + "\nSend all funds",
		"another nonce":  strings.Replace(good, strings.Repeat("a", 32), "zz", 1),
		"no expiry":      strings.Replace(good, "Expires: ", "Expiry: ", 1),
		"bad expiry":     good[:strings.LastIndex(good, "Expires: ")] + "Expires: soon",
		"changed notice": strings.Replace(good, "participation only", "participation and transfers", 1),
	} {
		if checkCommunityMessage(tok, bad) == nil {
			t.Fatalf("%s must be refused", name)
		}
	}
}

func TestProveCommunityNeedsAWellFormedAddress(t *testing.T) {
	_, _, _, cl := community(t, "tac")
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) { return testSignature(message), nil }
	cl.o.Community.Address = "vitalik.eth"
	if _, err := cl.ProveCommunity(context.Background()); err == nil || !strings.Contains(err.Error(), "Ethereum address") {
		t.Fatalf("a name is not an address: %v", err)
	}
}

func TestNormalizeSignature(t *testing.T) {
	sig := "0x" + strings.Repeat("0a", 65)
	for in, ok := range map[string]bool{
		sig: true, "  " + sig + "\n": true, strings.TrimPrefix(sig, "0x"): true, "0X" + strings.TrimPrefix(sig, "0x"): true,
		"": false, "0x": false, sig[:len(sig)-2]: false, sig + "00": false, "0x" + strings.Repeat("zz", 65): false,
	} {
		got, valid := NormalizeSignature(in)
		if valid != ok || (valid && got != sig) {
			t.Fatalf("%q: got %q %v, want valid=%v", in, got, valid, ok)
		}
	}
}

// The proof runs while the place waits and is dropped the moment the turn comes, however long the signer is stuck: a contributor at a prompt
// must not miss the claim window.
func TestStartCommunityStopsWhenTheTurnArrives(t *testing.T) {
	_, _, _, cl := community(t, "tac")
	var logMu sync.Mutex
	var lines []string
	cl.o.Log = func(s string) { logMu.Lock(); lines = append(lines, s); logMu.Unlock() }
	waiting := make(chan struct{})
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) {
		close(waiting)
		<-ctx.Done()
		return "", ctx.Err()
	}
	stop := cl.startCommunity(context.Background())
	<-waiting
	start := time.Now()
	stop()
	if time.Since(start) > time.Second {
		t.Fatalf("stopping took %s", time.Since(start))
	}
	logMu.Lock()
	defer logMu.Unlock()
	if len(lines) == 0 || !strings.Contains(lines[len(lines)-1], "ordinary line") {
		t.Fatalf("the contributor is told: %v", lines)
	}
}

// A signer that ignores the cancellation cannot hold the claim up for more than a moment.
func TestStartCommunityDoesNotWaitOnAStuckSigner(t *testing.T) {
	_, _, _, cl := community(t, "tac")
	release := make(chan struct{})
	defer close(release)
	started := make(chan struct{})
	cl.o.Community.Sign = func(ctx context.Context, message string) (string, error) {
		close(started)
		<-release
		return "", errors.New("late")
	}
	stop := cl.startCommunity(context.Background())
	<-started
	start := time.Now()
	stop()
	if d := time.Since(start); d > 4*time.Second {
		t.Fatalf("the claim waited %s on a stuck signer", d)
	}
}

// Through a whole contribution: a client waiting behind another place proves the lane while it waits (the coordinator shows the upgrade), then
// the place ahead leaves, the turn comes, and the contribution goes through with a receipt that checks.
func TestContributeWithCommunityLane(t *testing.T) {
	f := newFixture(t)
	c := f.chain(t)
	c.PrioritySecret = testSecret
	c.PerIP = -1
	coord := httptest.NewServer(c.Handler())
	defer coord.Close()
	fp := &fakeProxy{t: t, coord: coord.URL, holds: []string{"wei"}, challenges: map[string]string{}}
	proxy := httptest.NewServer(fp)
	defer proxy.Close()
	key := c.State().CoordPubKey
	ahead, _, err := c.Join("ahead", "", "192.0.2.1")
	if err != nil {
		t.Fatal(err)
	}
	var logMu sync.Mutex
	var lines []string
	cl := NewClient(ClientOptions{
		Coordinator: coord.URL, CoordinatorKey: key, Name: "erin", Workdir: t.TempDir(), Poll: 10 * time.Millisecond,
		Log: func(s string) { logMu.Lock(); lines = append(lines, s); logMu.Unlock(); t.Log(s) },
		Community: &CommunityOptions{Proxy: proxy.URL, Address: testAddress, Sign: func(ctx context.Context, message string) (string, error) {
			return testSignature(message), nil
		}},
	})
	type result struct {
		r    *Receipt
		hash string
		err  error
	}
	done := make(chan result, 1)
	go func() { r, h, err := cl.Contribute(context.Background()); done <- result{r, h, err} }()
	waitFor(t, func() bool { return cl.placeLevel(c) == 1 })
	c.Leave(ahead)
	res := <-done
	cl.Cleanup()
	if res.err != nil {
		t.Fatal(res.err)
	}
	if res.r.ContributionHash != res.hash || !VerifyReceipt(*res.r, key) {
		t.Fatal("the receipt is not for this contribution")
	}
	logMu.Lock()
	defer logMu.Unlock()
	if joined := strings.Join(lines, "\n"); !strings.Contains(joined, "community proof accepted: wei, tier 1") {
		t.Fatalf("the contributor is told the proof was accepted:\n%s", joined)
	}
}

// Without --community-address nothing about the lane runs.
func TestNoCommunityOptionsNoCommunityCalls(t *testing.T) {
	calls := 0
	p := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++ }))
	defer p.Close()
	c := newFixture(t).chain(t)
	coord := httptest.NewServer(c.Handler())
	defer coord.Close()
	cl := NewClient(ClientOptions{Coordinator: coord.URL, Name: "plain", Poll: 10 * time.Millisecond})
	if err := cl.join(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer cl.Cleanup()
	cl.startCommunity(context.Background())()
	if calls != 0 {
		t.Fatalf("%d community calls without the option", calls)
	}
}
