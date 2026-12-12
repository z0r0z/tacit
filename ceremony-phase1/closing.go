package ceremony

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// The seal's randomness is fixed before the chain closes, and the head it seals is fixed when it closes.
//
// While contributions are open the operator sets the beacon plan: a Bitcoin block height and a drand quicknet round, both
// still in the future, and announces it. Close refuses without a plan, with no contribution accepted, or once the plan's
// round is near enough that its randomness could be known, and it records the closed head. Both records are signed with the
// coordinator key and kept in state.json, which the transcript publishes. SealChain then seals only the closed head with
// only the planned beacon, so whoever seals cannot try other blocks, rounds or heads and keep the output they like.

// BeaconPlan: the Bitcoin block and the quicknet round whose randomness the seal takes.
type BeaconPlan struct {
	Chain         string `json:"chain"`          // the chain's base_sha256: the plan belongs to this chain only
	BitcoinHeight int64  `json:"bitcoin_height"` // the block whose hash (display order) goes into the beacon
	QuicknetRound uint64 `json:"quicknet_round"` // the drand quicknet round whose randomness goes into the beacon
	At            string `json:"at"`
	Signature     string `json:"signature,omitempty"`
}

// Closing: the head the seal takes, with the plan it was closed under.
type Closing struct {
	Chain         string `json:"chain"`
	HeadIndex     int    `json:"head_index"`
	HeadSHA256    string `json:"head_sha256"`
	BitcoinHeight int64  `json:"bitcoin_height"`
	QuicknetRound uint64 `json:"quicknet_round"`
	At            string `json:"at"`
	Signature     string `json:"signature,omitempty"`
}

const (
	planDomain    = "tacit-ceremony-beacon-plan-v1\n"
	closingDomain = "tacit-ceremony-closing-v1\n"
	// CloseLead: at the close, the plan's quicknet round is at least this far ahead, so its randomness is not out yet.
	CloseLead = 10 * time.Minute
)

func (p BeaconPlan) signedBytes() []byte {
	c := p
	c.Signature = ""
	b, _ := json.Marshal(c)
	return append([]byte(planDomain), b...)
}

func (k Closing) signedBytes() []byte {
	c := k
	c.Signature = ""
	b, _ := json.Marshal(c)
	return append([]byte(closingDomain), b...)
}

// QuicknetRoundTime is when a quicknet round is published.
func QuicknetRoundTime(round uint64) time.Time {
	return time.Unix(QuicknetGenesis+int64(round-1)*QuicknetPeriod, 0).UTC()
}

// SetBeaconPlan sets the seal's Bitcoin height and quicknet round, signed, while the chain is open. Setting the same plan
// again changes nothing; a different plan replaces it, and the one it replaces stays in the state (replaced_plans), so a
// change after the announcement is visible in the transcript.
func (c *Coordinator) SetBeaconPlan(height int64, round uint64) (BeaconPlan, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.state.Closed {
		return BeaconPlan{}, errors.New("the ceremony is closed: its beacon plan no longer changes")
	}
	if height <= 0 || round == 0 {
		return BeaconPlan{}, errors.New("the plan needs a Bitcoin block height and a quicknet round")
	}
	now := c.clock()
	if at := QuicknetRoundTime(round); !at.After(now.Add(CloseLead)) {
		return BeaconPlan{}, fmt.Errorf("quicknet round %d is published at %s: the plan's round must be after the close", round, at.Format(time.RFC3339))
	}
	if p := c.state.Beacon; p != nil && p.BitcoinHeight == height && p.QuicknetRound == round {
		return *p, nil
	}
	p := BeaconPlan{Chain: c.state.BaseSHA256, BitcoinHeight: height, QuicknetRound: round, At: now.UTC().Format(time.RFC3339)}
	p.Signature = hex.EncodeToString(ed25519.Sign(c.key, p.signedBytes()))
	ns := c.state
	if old := c.state.Beacon; old != nil {
		ns.ReplacedPlans = append(append([]BeaconPlan(nil), c.state.ReplacedPlans...), *old)
	}
	ns.Beacon = &p
	if err := c.saveState(ns); err != nil {
		return BeaconPlan{}, err
	}
	c.state = ns
	c.logf("beacon plan: Bitcoin block %d, quicknet round %d (published %s)", height, round, QuicknetRoundTime(round).Format(time.RFC3339))
	return p, nil
}

// Close the chain: no more contributions; the head is the one the seal takes. The queue is emptied.
func (c *Coordinator) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.state.Closed && c.state.Closing != nil {
		return nil
	}
	p := c.state.Beacon
	if p == nil {
		return errors.New("no beacon plan: set it (beacon-plan) and announce it before the close")
	}
	if c.state.HeadIndex == c.state.BaseIndex {
		return errors.New("no contribution has been accepted: there is nothing to seal")
	}
	now := c.clock()
	if at := QuicknetRoundTime(p.QuicknetRound); !at.After(now.Add(CloseLead)) {
		return fmt.Errorf("the plan's quicknet round %d is published at %s, too soon: its randomness must be unknown at the close (set a later plan and announce it)", p.QuicknetRound, at.Format(time.RFC3339))
	}
	k := Closing{Chain: c.state.BaseSHA256, HeadIndex: c.state.HeadIndex, HeadSHA256: c.state.HeadSHA256,
		BitcoinHeight: p.BitcoinHeight, QuicknetRound: p.QuicknetRound, At: now.UTC().Format(time.RFC3339)}
	k.Signature = hex.EncodeToString(ed25519.Sign(c.key, k.signedBytes()))
	ns := c.state
	ns.Closed = true
	ns.Closing = &k
	if err := c.saveState(ns); err != nil {
		return err
	}
	c.state = ns
	c.queue = nil
	c.saveQueueL()
	c.logf("closed at phase1-%d %s; the seal takes Bitcoin block %d and quicknet round %d", k.HeadIndex, k.HeadSHA256, k.BitcoinHeight, k.QuicknetRound)
	return nil
}

func verifySigned(pubHex string, msg []byte, sigHex string) bool {
	pub, err := hex.DecodeString(pubHex)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return false
	}
	sig, err := hex.DecodeString(sigHex)
	return err == nil && ed25519.Verify(ed25519.PublicKey(pub), msg, sig)
}

// ClosedChain reads a closed chain's state.json (no key needed: anyone with the published transcript runs it) and checks
// that the coordinator signed its beacon plan and its closing, that they agree with each other and with the state, that
// the closed head is the state's head, at least one contribution past the base, and the last receipt's file. It returns the
// state and the head's path. The head file itself is checked against head_sha256 when it is sealed.
func ClosedChain(dir string) (State, string, error) {
	var s State
	b, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		return s, "", err
	}
	if err := json.Unmarshal(b, &s); err != nil {
		return s, "", fmt.Errorf("state.json: %w", err)
	}
	p, k := s.Beacon, s.Closing
	switch {
	case !s.Closed || k == nil:
		return s, "", errors.New("the chain is not closed: close it under an announced beacon plan first")
	case p == nil:
		return s, "", errors.New("the chain has no beacon plan")
	case !verifySigned(s.CoordPubKey, p.signedBytes(), p.Signature):
		return s, "", errors.New("the beacon plan is not signed by the coordinator key")
	case !verifySigned(s.CoordPubKey, k.signedBytes(), k.Signature):
		return s, "", errors.New("the closing is not signed by the coordinator key")
	case p.Chain != s.BaseSHA256 || k.Chain != s.BaseSHA256:
		return s, "", errors.New("the beacon plan or the closing names another chain")
	case k.BitcoinHeight != p.BitcoinHeight || k.QuicknetRound != p.QuicknetRound:
		return s, "", errors.New("the closing and the beacon plan disagree")
	case k.HeadIndex != s.HeadIndex || k.HeadSHA256 != s.HeadSHA256:
		return s, "", errors.New("the closing does not name the chain's head")
	case k.HeadIndex <= s.BaseIndex || len(s.Receipts) == 0:
		return s, "", errors.New("the closed head is the chain's base: no contribution to seal")
	}
	last := s.Receipts[len(s.Receipts)-1]
	if last.Index != k.HeadIndex || last.FileSHA256 != k.HeadSHA256 {
		return s, "", errors.New("the last receipt is not for the closed head")
	}
	if at, err := time.Parse(time.RFC3339, k.At); err != nil || !QuicknetRoundTime(k.QuicknetRound).After(at.Add(CloseLead)) {
		return s, "", errors.New("the chain was closed after (or too near) the plan's quicknet round")
	}
	return s, filepath.Join(dir, fmt.Sprintf("phase1-%d", k.HeadIndex)), nil
}

// SealRecord: what a seal took and wrote. Anyone with the transcript re-runs the seal and compares commons_sha256.
type SealRecord struct {
	HeadIndex          int    `json:"head_index"`
	HeadSHA256         string `json:"head_sha256"`
	BitcoinHeight      int64  `json:"bitcoin_height"`
	BitcoinBlockHash   string `json:"bitcoin_block_hash"`
	QuicknetRound      uint64 `json:"quicknet_round"`
	QuicknetSignature  string `json:"quicknet_signature"`
	QuicknetRandomness string `json:"quicknet_randomness"`
	Beacon             string `json:"beacon"`
	CommonsSHA256      string `json:"commons_sha256"`
}

// SealChain seals a closed chain's head (ClosedChain) with the planned beacon: the hash of the planned Bitcoin block, which
// the caller gives and checks against a node (CheckBitcoinBlock), and the planned quicknet round's signature, checked here
// against the pinned key. gnark: gnark's own Seal with the head in memory (SealInMemory) instead of the streamed one.
func SealChain(dir string, blockHash []byte, quicknetSig, out string, workers int, gnark bool) (*SealRecord, error) {
	s, head, err := ClosedChain(dir)
	if err != nil {
		return nil, err
	}
	k := s.Closing
	rnd, err := VerifyQuicknet(k.QuicknetRound, quicknetSig)
	if err != nil {
		return nil, err
	}
	beacon := Beacon(blockHash, rnd)
	var sum string
	if gnark {
		if hh, err := FileSHA256(head); err != nil {
			return nil, err
		} else if hh != k.HeadSHA256 {
			return nil, fmt.Errorf("phase1-%d is %s, not the closed head %s", k.HeadIndex, hh, k.HeadSHA256)
		}
		p, err := Read(head)
		if err != nil {
			return nil, err
		}
		sum, err = SealInMemory(p, beacon, out)
		if err != nil {
			return nil, err
		}
	} else if sum, err = sealStream(head, k.HeadSHA256, beacon, out, workers); err != nil {
		return nil, err
	}
	return &SealRecord{HeadIndex: k.HeadIndex, HeadSHA256: k.HeadSHA256, BitcoinHeight: k.BitcoinHeight, BitcoinBlockHash: hex.EncodeToString(blockHash),
		QuicknetRound: k.QuicknetRound, QuicknetSignature: strings.TrimPrefix(quicknetSig, "0x"), QuicknetRandomness: hex.EncodeToString(rnd),
		Beacon: hex.EncodeToString(beacon), CommonsSHA256: sum}, nil
}

// BitcoinAPIURL: an Esplora API (mempool.space's), asked for the hash at a height and the tip. A verifier checks the same
// against their own node: bitcoin-cli getblockhash <height>.
const BitcoinAPIURL = "https://mempool.space/api"

// BitcoinTip asks an Esplora API for the tip's height.
func BitcoinTip(api string) (int64, error) {
	t, err := esplora(api, "/blocks/tip/height")
	if err != nil {
		return 0, err
	}
	return strconv.ParseInt(t, 10, 64)
}

// CheckBitcoinBlock asks an Esplora API for the hash at height and the tip, and refuses a different hash or fewer than
// confirmations blocks on it.
func CheckBitcoinBlock(api string, height int64, blockHash []byte, confirmations int64) error {
	h, err := esplora(api, fmt.Sprintf("/block-height/%d", height))
	if err != nil {
		return err
	}
	if !strings.EqualFold(h, hex.EncodeToString(blockHash)) {
		return fmt.Errorf("the block at height %d is %s, not %x", height, h, blockHash)
	}
	tip, err := BitcoinTip(api)
	if err != nil {
		return err
	}
	if tip-height+1 < confirmations {
		return fmt.Errorf("block %d has %d confirmations; wait for %d", height, tip-height+1, confirmations)
	}
	return nil
}

func esplora(api, path string) (string, error) {
	resp, err := (&http.Client{Timeout: 20 * time.Second}).Get(strings.TrimRight(api, "/") + path)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s%s: HTTP %d", api, path, resp.StatusCode)
	}
	return strings.TrimSpace(string(b)), nil
}
