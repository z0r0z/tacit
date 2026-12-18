package ceremony

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	bls "github.com/consensys/gnark-crypto/ecc/bls12-381"
)

// The ceremony's beacon.
//
// The seal: SHA-256("tacit-praxis-bls12-381-phase2-beacon-v1" || Bitcoin block hash || quicknet randomness),
// where the block hash is the 32 bytes of the hash as block explorers and `bitcoin-cli getblockhash` print it
// (display order, leading zeros first; not the reversed internal order), and the quicknet randomness is that of a
// round of drand's quicknet chain, whose BLS signature is checked against the pinned public key below before use.
const (

	// drand quicknet (bls-unchained-g1-rfc9380, 3 s rounds from 1692803367), as https://api.drand.sh/<hash>/info gives it
	QuicknetChainHash = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"
	QuicknetPublicKey = "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a"
	QuicknetGenesis   = 1692803367
	QuicknetPeriod    = 3

	BeaconDomain = "tacit-praxis-bls12-381-phase2-beacon-v1"
	DrandAPIURL  = "https://api.drand.sh"
)

var (
	dstG1 = []byte("BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_") // quicknet: signatures on G1, RFC 9380 hash to curve
)

func roundBytes(round uint64) []byte {
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], round)
	return b[:]
}

// VerifyQuicknet checks a quicknet round's signature against the pinned public key and returns the round's randomness
// (SHA-256 of the signature).
func VerifyQuicknet(round uint64, sigHex string) ([]byte, error) {
	return verifyQuicknetWith(QuicknetPublicKey, round, sigHex)
}

func verifyQuicknetWith(pubHex string, round uint64, sigHex string) ([]byte, error) {
	if round == 0 {
		return nil, errors.New("drand round must be > 0")
	}
	sigB, err := hex.DecodeString(strings.TrimPrefix(sigHex, "0x"))
	if err != nil || len(sigB) != bls.SizeOfG1AffineCompressed {
		return nil, errors.New("a quicknet signature is 48 bytes of hex")
	}
	pkB, _ := hex.DecodeString(pubHex)
	var sig bls.G1Affine
	if _, err := sig.SetBytes(sigB); err != nil {
		return nil, fmt.Errorf("the signature is not a point: %w", err)
	}
	var pk bls.G2Affine
	if _, err := pk.SetBytes(pkB); err != nil {
		return nil, fmt.Errorf("the public key is not a point: %w", err)
	}
	m := sha256.Sum256(roundBytes(round))
	h, err := bls.HashToG1(m[:], dstG1)
	if err != nil {
		return nil, err
	}
	_, _, _, g2 := bls.Generators()
	var negH bls.G1Affine
	negH.Neg(&h)
	ok, err := bls.PairingCheck([]bls.G1Affine{sig, negH}, []bls.G2Affine{g2, pk}) // e(sig, g2) = e(H(m), pk)
	if err != nil || !ok {
		return nil, fmt.Errorf("the signature of quicknet round %d does not verify", round)
	}
	r := sha256.Sum256(sigB)
	return r[:], nil
}

// QuicknetRoundAt is the first quicknet round published at or after t.
func QuicknetRoundAt(t time.Time) uint64 {
	s := t.Unix() - QuicknetGenesis
	if s <= 0 {
		return 1
	}
	return uint64((s+QuicknetPeriod-1)/QuicknetPeriod) + 1
}

// FetchQuicknet fetches a quicknet round from the drand HTTP API (DRAND_API_URL overrides the host) and returns its
// signature; the caller checks it with VerifyQuicknet. The URL names the pinned chain hash.
func FetchQuicknet(round uint64) (string, error) {
	base := strings.TrimRight(os.Getenv("DRAND_API_URL"), "/")
	if base == "" {
		base = DrandAPIURL
	}
	c := &http.Client{Timeout: 15 * time.Second}
	resp, err := c.Get(fmt.Sprintf("%s/%s/public/%d", base, QuicknetChainHash, round))
	if err != nil {
		return "", fmt.Errorf("fetch quicknet round %d: %w", round, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("drand answered %d: %s", resp.StatusCode, bytes.TrimSpace(body))
	}
	var p struct {
		Round      uint64 `json:"round"`
		Randomness string `json:"randomness"`
		Signature  string `json:"signature"`
	}
	if err := json.Unmarshal(body, &p); err != nil {
		return "", fmt.Errorf("decode drand response: %w", err)
	}
	if p.Round != round {
		return "", fmt.Errorf("drand round mismatch: asked for %d, got %d", round, p.Round)
	}
	return p.Signature, nil
}

// ParseBitcoinBlockHash reads a block hash in display order (as explorers and `bitcoin-cli getblockhash` print it).
// Every mainnet block hash begins with at least 4 zero bytes in that order; a hash that does not is probably reversed.
func ParseBitcoinBlockHash(s string) ([]byte, error) {
	b, err := hex.DecodeString(strings.TrimPrefix(strings.TrimSpace(s), "0x"))
	if err != nil || len(b) != 32 {
		return nil, errors.New("a Bitcoin block hash is 32 bytes of hex")
	}
	if !bytes.Equal(b[:4], []byte{0, 0, 0, 0}) {
		return nil, errors.New("the block hash does not begin with zeros: give it in display order, as explorers and getblockhash print it")
	}
	return b, nil
}

// Beacon is the seal: SHA-256("tacit-praxis-bls12-381-phase2-beacon-v1" || block hash (display order) || quicknet randomness).
func Beacon(blockHash, quicknetRandomness []byte) []byte {
	h := sha256.New()
	h.Write([]byte(BeaconDomain))
	h.Write(blockHash)
	h.Write(quicknetRandomness)
	return h.Sum(nil)
}
