package ceremony

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// DefaultCommunityProxy serves the community-lane routes (a challenge to sign, and the check of the signature). The coordinator itself
// only takes the upgrade from the proxy, with a private key, so a contributor reaches this lane through the proxy and never the coordinator.
const DefaultCommunityProxy = "" // none yet for this phase 2: the community lane is off until a proxy serves it

var (
	communityAddressRE = regexp.MustCompile(`^0x[0-9a-fA-F]{40}$`)
	communitySigRE     = regexp.MustCompile(`^0x[0-9a-fA-F]{130}$`)
	communityNonceRE   = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

// communityAttempts: a signature is one-shot (a wrong one uses the challenge up), so a mistyped paste gets a fresh challenge, a few times.
const communityAttempts = 3

// CommunityOptions asks for a place in the community lane: a wallet that holds TAC, a .wei name or zOrgz proves it by signing one message.
type CommunityOptions struct {
	Proxy   string // the proxy's URL (empty: DefaultCommunityProxy)
	Address string // the Ethereum address that will sign
	// Sign shows the message to whoever holds the wallet and returns an EIP-191 (personal_sign) signature of it. It must return when ctx is
	// done: the contributor's turn can arrive while it waits.
	Sign func(ctx context.Context, message string) (string, error)
}

// CommunityProof is what the proxy found: the signals the wallet holds and the tier they earn.
type CommunityProof struct {
	Address string   `json:"address"`
	Level   int      `json:"level"`
	Signals []string `json:"signals"`
}

// checkCommunityMessage: the fixed shape of what a contributor is asked to sign. It is checked before anything is shown or signed, so a proxy
// that answers with another text (one that is not this proof, and might mean something else to a wallet) is refused.
func checkCommunityMessage(token, message string) error {
	sum := sha256.Sum256([]byte(token))
	lines := strings.Split(message, "\n")
	if len(lines) != 5 ||
		lines[0] != "Tacit Praxis community lane" ||
		lines[1] != "This signature proves community participation only. It cannot move funds." ||
		lines[2] != "Queue: "+hex.EncodeToString(sum[:]) ||
		!strings.HasPrefix(lines[3], "Nonce: ") || !communityNonceRE.MatchString(strings.TrimPrefix(lines[3], "Nonce: ")) ||
		!strings.HasPrefix(lines[4], "Expires: ") {
		return errors.New("the message the proxy asked to be signed is not the community proof, so it was not shown or signed")
	}
	if _, err := time.Parse(time.RFC3339, strings.TrimPrefix(lines[4], "Expires: ")); err != nil {
		return errors.New("the message the proxy asked to be signed has no valid expiry, so it was not shown or signed")
	}
	return nil
}

// NormalizeSignature trims a pasted signature and adds the 0x prefix; it reports whether the result has the shape of an Ethereum signature.
func NormalizeSignature(s string) (string, bool) {
	s = "0x" + strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(s), "0x"), "0X")
	return s, communitySigRE.MatchString(s)
}

func (c *Client) communityCall(ctx context.Context, proxy, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, "POST", proxy+path, rd)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	c.mu.Lock()
	req.Header.Set(TokenHeader, c.token)
	c.mu.Unlock()
	resp, err := c.api.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != 200 {
		var e struct{ Error string }
		_ = json.Unmarshal(b, &e)
		return &httpError{resp.StatusCode, e.Error}
	}
	return json.Unmarshal(b, out)
}

// ProveCommunity asks the proxy for a message bound to this queue place, has it signed, and sends the signature back; the proxy checks the
// wallet and what it holds and upgrades the place. It needs a place in the queue (Contribute and UploadFile call it once they have one).
// A failure leaves the ordinary place as it was.
func (c *Client) ProveCommunity(ctx context.Context) (*CommunityProof, error) {
	o := c.o.Community
	if o == nil || o.Sign == nil {
		return nil, errors.New("no community wallet was given")
	}
	if !communityAddressRE.MatchString(o.Address) {
		return nil, errors.New("the community address must be an Ethereum address (0x and 40 hex digits)")
	}
	proxy := strings.TrimRight(o.Proxy, "/")
	if proxy == "" {
		proxy = DefaultCommunityProxy
	}
	if proxy == "" {
		return nil, errors.New("this ceremony has no community lane yet: leave out --community-address")
	}
	c.mu.Lock()
	token := c.token
	c.mu.Unlock()
	var last error
	for attempt := 0; attempt < communityAttempts; attempt++ {
		var ch struct {
			Message string `json:"message"`
		}
		if err := c.communityCall(ctx, proxy, "/api/community/challenge", nil, &ch); err != nil {
			return nil, fmt.Errorf("could not get the community message: %w", err)
		}
		if err := checkCommunityMessage(token, ch.Message); err != nil {
			return nil, err
		}
		sig, err := o.Sign(ctx, ch.Message)
		if err != nil {
			return nil, err
		}
		sig, ok := NormalizeSignature(sig)
		if !ok {
			last = errors.New("that is not a signature (0x and 130 hex digits)")
			c.o.Log(last.Error() + "; asking again with a fresh message")
			continue
		}
		var proof CommunityProof
		err = c.communityCall(ctx, proxy, "/api/community/verify", map[string]string{"address": strings.ToLower(o.Address), "signature": sig}, &proof)
		if err == nil {
			return &proof, nil
		}
		last = err
		var he *httpError
		// A signature that did not match the address, or a challenge that ran out, is worth another message; a wallet that holds nothing, a place
		// the coordinator refused, or a proxy that is down is not.
		if errors.As(err, &he) && (he.Code == 409 || (he.Code == 403 && strings.Contains(he.Msg, "does not match"))) {
			c.o.Log(he.Error() + "; asking again with a fresh message")
			continue
		}
		return nil, err
	}
	return nil, last
}

// startCommunity proves the lane while the place waits: the heartbeat keeps the place alive, and the proof gives up the moment the turn
// arrives (the returned stop is called when the wait ends), because a contributor stopped at a prompt must never miss the claim window.
func (c *Client) startCommunity(ctx context.Context) (stop func()) {
	if c.o.Community == nil {
		return func() {}
	}
	pctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		proof, err := c.ProveCommunity(pctx)
		switch {
		case err == nil:
			c.o.Log(fmt.Sprintf("community proof accepted: %s, tier %d; your place is eligible for a reserved turn", strings.Join(proof.Signals, " + "), proof.Level))
		case pctx.Err() != nil:
			c.o.Log("the community proof was not finished before your turn; you went ahead in the ordinary line")
		default:
			c.o.Log(fmt.Sprintf("community proof not accepted: %v. You remain in the ordinary line.", err))
		}
	}()
	return func() {
		cancel()
		select { // Sign is to return once ctx is done; the claim never waits on it for longer than a moment
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}
}
