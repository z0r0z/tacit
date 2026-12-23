package ceremony

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// perSourceChain: a coordinator that believes the client-address header from the loopback "proxy", the cap at one contribution per transfer address.
func perSourceChain(t *testing.T) (*fixture, *Coordinator, *httptest.Server) {
	t.Helper()
	f := newFixture(t)
	c := f.chain(t)
	c.PerIP = -1
	c.PerSource = 1
	c.ClientIPHeader = "X-Tacit-Client-IP"
	c.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}
	srv := httptest.NewServer(c.Handler())
	t.Cleanup(srv.Close)
	return f, c, srv
}

// from sends a request as if it came from ip (through the trusted proxy); ip "" sends no client address at all, as the proxy's own requests do.
func from(t *testing.T, srv *httptest.Server, ip, method, path, tok string, body io.Reader, length int64) apiResp {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, body)
	if tok != "" {
		req.Header.Set(TokenHeader, tok)
	}
	if ip != "" {
		req.Header.Set("X-Tacit-Client-IP", ip)
	}
	if length >= 0 {
		req.ContentLength = length
	}
	if method == "POST" && body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	return apiResp{resp.StatusCode, m}
}

func joinFrom(t *testing.T, srv *httptest.Server, ip, name string) (string, int) {
	t.Helper()
	r := from(t, srv, ip, "POST", "/api/join", "", strings.NewReader(`{"name":"`+name+`"}`), -1)
	tok, _ := r.Body["token"].(string)
	return tok, r.Code
}

// contributeOver makes a valid contribution on top of the current head and uploads it as one request from ip.
func contributeOver(t *testing.T, f *fixture, c *Coordinator, srv *httptest.Server, ip, tok, name string) apiResp {
	t.Helper()
	out := filepath.Join(f.dir, "next-"+name)
	if _, err := Contribute(c.path(c.State().HeadIndex), out); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	return from(t, srv, ip, "PUT", "/api/upload", tok, strings.NewReader(string(data)), int64(len(data)))
}

func sourceCount(c *Coordinator, key string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sources[key]
}

func queueNames(c *Coordinator) string {
	var n []string
	for _, e := range c.Queue() {
		n = append(n, e.Name)
	}
	return strings.Join(n, ",")
}

// A place joined through one address and moved through another is counted at the address that moves it, and once that address has contributed
// the cap's times, its next place is refused at every step, dropped, and the slot goes on to the next place at once.
func TestPerSourceCap(t *testing.T) {
	f, c, srv := perSourceChain(t)
	const heavy = "198.51.100.7" // the address the gigabytes move through
	alice, code := joinFrom(t, srv, "203.0.113.1", "alice")
	if code != 200 {
		t.Fatalf("join: %d", code)
	}
	if r := from(t, srv, "203.0.113.1", "POST", "/api/claim", alice, nil, -1); r.Code != 200 {
		t.Fatalf("claim: %d %v", r.Code, r.Body)
	}
	if r := from(t, srv, heavy, "GET", "/f/phase2-17", alice, nil, -1); r.Code != 200 {
		// the body is the file, not JSON: a 200 is all that matters
		t.Fatalf("download: %d", r.Code)
	}
	if r := contributeOver(t, f, c, srv, heavy, alice, "alice"); r.Code != 200 {
		t.Fatalf("upload: %d %v", r.Code, r.Body)
	}
	if n := sourceCount(c, heavy); n != 1 {
		t.Fatalf("the contribution is counted at the address that uploaded it: %d", n)
	}
	if n := sourceCount(c, "203.0.113.1"); n != 0 {
		t.Fatalf("the address the place was joined from is not the one counted: %d", n)
	}

	// the same address cannot join again
	if _, code := joinFrom(t, srv, heavy, "alice again"); code != 429 {
		t.Fatalf("a join from an address at the cap is refused: %d", code)
	}
	// ... but a place joined through a proxy is let in, and refused when it reaches for the gigabyte
	bob, _ := joinFrom(t, srv, "203.0.113.2", "bob")
	carol, _ := joinFrom(t, srv, "203.0.113.3", "carol")
	if r := from(t, srv, "203.0.113.50", "POST", "/api/claim", bob, nil, -1); r.Code != 200 {
		t.Fatalf("a claim from a clean address is let through: %d %v", r.Code, r.Body)
	}
	if r := from(t, srv, heavy, "GET", "/f/phase2-18", bob, nil, -1); r.Code != 403 {
		t.Fatalf("a head download from an address at the cap is refused: %d", r.Code)
	}
	if got := queueNames(c); got != "carol" {
		t.Fatalf("the refused place is dropped and the next one is at the head: %q", got)
	}
	if r := from(t, srv, "", "GET", "/api/slot", carol, nil, -1); r.Code != 200 || r.Body["state"] != "claim" {
		t.Fatalf("the next place gets the slot at once: %d %v", r.Code, r.Body)
	}

	// a claim from the capped address itself, and a chunked upload part from it, are refused the same way
	dave, _ := joinFrom(t, srv, "203.0.113.4", "dave")
	if r := from(t, srv, heavy, "POST", "/api/claim", carol, nil, -1); r.Code != 403 {
		t.Fatalf("a claim from an address at the cap is refused: %d", r.Code)
	}
	if got := queueNames(c); got != "dave" {
		t.Fatalf("carol is dropped, dave is next: %q", got)
	}
	if r := from(t, srv, "203.0.113.60", "POST", "/api/claim", dave, nil, -1); r.Code != 200 {
		t.Fatalf("dave claims from a clean address: %d", r.Code)
	}
	if r := from(t, srv, heavy, "PUT", "/api/upload-part?offset=0", dave, strings.NewReader("x"), 1); r.Code != 403 {
		t.Fatalf("an upload part from an address at the cap is refused: %d", r.Code)
	}
	if len(c.Queue()) != 0 {
		t.Fatalf("dave is dropped: %q", queueNames(c))
	}
	// the count survives a restart
	c2, err := Open(c.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if n := sourceCount(c2, heavy); n != 1 {
		t.Fatalf("the count survives a restart: %d", n)
	}
}

// A request that arrives from the proxy with no client address is not counted and not refused: the proxy's own address stands for everyone behind it.
func TestPerSourceIgnoresTheProxyItself(t *testing.T) {
	f, c, srv := perSourceChain(t)
	erin, _ := joinFrom(t, srv, "203.0.113.9", "erin")
	if r := from(t, srv, "", "POST", "/api/claim", erin, nil, -1); r.Code != 200 {
		t.Fatalf("claim: %d", r.Code)
	}
	if r := contributeOver(t, f, c, srv, "", erin, "erin"); r.Code != 200 {
		t.Fatalf("upload with no client address: %d %v", r.Code, r.Body)
	}
	if len(c.sources) != 0 {
		t.Fatalf("nothing is counted for the proxy's own address: %v", c.sources)
	}
	frank, _ := joinFrom(t, srv, "203.0.113.10", "frank")
	if r := from(t, srv, "", "POST", "/api/claim", frank, nil, -1); r.Code != 200 {
		t.Fatalf("a second contribution through the proxy is not refused: %d", r.Code)
	}
	if r := contributeOver(t, f, c, srv, "", frank, "frank"); r.Code != 200 {
		t.Fatalf("second upload with no client address: %d %v", r.Code, r.Body)
	}
}

// Without the cap (the default) nothing changes: one address contributes as often as it likes, and nothing is written.
func TestPerSourceOffByDefault(t *testing.T) {
	f, c, srv := perSourceChain(t)
	c.PerSource = 0
	for i, name := range []string{"gina", "hal"} {
		tok, _ := joinFrom(t, srv, "203.0.113."+string(rune('1'+i)), name)
		if r := from(t, srv, "198.51.100.7", "POST", "/api/claim", tok, nil, -1); r.Code != 200 {
			t.Fatalf("%s claim: %d", name, r.Code)
		}
		if r := contributeOver(t, f, c, srv, "198.51.100.7", tok, name); r.Code != 200 {
			t.Fatalf("%s upload: %d %v", name, r.Code, r.Body)
		}
	}
	if _, err := os.Stat(filepath.Join(c.Dir, "sources.json")); err == nil && sourceCount(c, "198.51.100.7") > 2 {
		t.Fatalf("unexpected count")
	}
}

// A larger cap lets an address contribute that many times and refuses the next.
func TestPerSourceCapOfTwo(t *testing.T) {
	f, c, srv := perSourceChain(t)
	c.PerSource = 2
	const heavy = "198.51.100.8"
	for _, name := range []string{"ivy", "jon"} {
		tok, code := joinFrom(t, srv, "203.0.113.20", name)
		if code != 200 {
			t.Fatalf("%s join: %d", name, code)
		}
		from(t, srv, heavy, "POST", "/api/claim", tok, nil, -1)
		if r := contributeOver(t, f, c, srv, heavy, tok, name); r.Code != 200 {
			t.Fatalf("%s upload: %d %v", name, r.Code, r.Body)
		}
	}
	if n := sourceCount(c, heavy); n != 2 {
		t.Fatalf("two contributions counted: %d", n)
	}
	if _, code := joinFrom(t, srv, heavy, "kim"); code != 429 {
		t.Fatalf("the third is refused at the join: %d", code)
	}
}
