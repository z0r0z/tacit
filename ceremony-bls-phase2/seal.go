package ceremony

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	groth16Impl "github.com/consensys/gnark/backend/groth16/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// CommonsSize is the exact size of gnark's SrsCommons serialization of the domain n (as ceremony-phase1's seal writes it):
// u64 N, [β]₂, [τⁱ]₁ for 1 ≤ i ≤ 2N-2, [τⁱ]₂ for 1 ≤ i ≤ N-1, [βτⁱ]₁ and [ατⁱ]₁ for 0 ≤ i ≤ N-1.
func CommonsSize(n int64) int64 {
	return 8 + g2Compressed + (2*n-2)*g1Compressed + (n-1)*g2Compressed + 2*n*g1Compressed
}

// SealCommons reads, from the sealed phase-1 file, only what gnark's Phase2.Seal uses of the commons of the domain m (the
// chain's: the file's own or a smaller one, see ReadCommons): the domain (the length of AlphaTau), [α]₁ = AlphaTau[0], [β]₁ =
// BetaTau[0] and [β]₂, which are the same for every domain. The rest of AlphaTau is left zero and BetaTau is one point long, so
// the seal does not hold the gigabytes of commons it never reads.
func SealCommons(path string, m int64) (*mpcsetup.SrsCommons, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	n, err := commonsDomain(f)
	if err != nil {
		return nil, err
	}
	if m < 2 || m&(m-1) != 0 || m > n {
		return nil, fmt.Errorf("the commons are of the domain %d; the chain's domain %d is not a power of two up to it", n, m)
	}
	c := &mpcsetup.SrsCommons{}
	c.G1.AlphaTau = make([]curve.G1Affine, m)
	c.G1.BetaTau = make([]curve.G1Affine, 1)
	betaAt := int64(8+g2Compressed) + (2*n-2)*g1Compressed + (n-1)*g2Compressed
	if err := pointAt(f, 8, &c.G2.Beta); err != nil {
		return nil, err
	}
	if err := pointAt(f, betaAt, &c.G1.BetaTau[0]); err != nil {
		return nil, err
	}
	if err := pointAt(f, betaAt+n*g1Compressed, &c.G1.AlphaTau[0]); err != nil {
		return nil, err
	}
	return c, nil
}

// ErrBaseHead: the file to seal is the chain's base (the file Initialize writes), with no contribution on it: sealing it gives a
// δ anyone computes from the beacon.
var ErrBaseHead = errors.New("the file is the chain's base, with no contribution: there is nothing to seal")

// Seal turns the head into the ceremony's output: gnark's Phase2.Seal (one last contribution derived from the hash of the head
// and the beacon, public randomness announced after the chain closed, so no contributor could have chosen it) with the
// evaluations written by Initialize. It writes the proving key (gnark's WriteDump, the raw form SP1's gnark-ffi loads, or
// WriteTo when compressed) and the verifying key (WriteTo), and returns their SHA-256s.
func Seal(headPath, evalsPath, commonsPath string, beacon []byte, pkOut, vkOut string, compressedPK bool) (pkSHA, vkSHA string, err error) {
	if len(beacon) == 0 {
		return "", "", errors.New("a beacon is needed to seal")
	}
	head, err := Read(headPath)
	if err != nil {
		return "", "", err
	}
	if len(head.Challenge) == 0 {
		return "", "", ErrBaseHead
	}
	// the chain's domain is the head's (Z holds m-1 points); the commons give it, or a larger one that is cut to it
	commons, err := SealCommons(commonsPath, int64(len(head.Parameters.G1.Z))+1)
	if err != nil {
		return "", "", err
	}
	evals, err := ReadEvals(evalsPath)
	if err != nil {
		return "", "", err
	}
	if len(evals.G1.CKK) != len(head.Parameters.G1.SigmaCKK) {
		return "", "", errors.New("the evaluations and the head have different commitments")
	}
	for i := range evals.G1.CKK {
		if len(evals.G1.CKK[i]) != len(head.Parameters.G1.SigmaCKK[i]) {
			return "", "", errors.New("the evaluations and the head have different commitments")
		}
	}
	pk, vk := head.Seal(commons, evals, beacon)
	return writeKeys(pk.(*groth16Impl.ProvingKey), vk.(*groth16Impl.VerifyingKey), pkOut, vkOut, compressedPK)
}

func writeKeys(pk *groth16Impl.ProvingKey, vk *groth16Impl.VerifyingKey, pkOut, vkOut string, compressedPK bool) (pkSHA, vkSHA string, err error) {
	pkSHA, err = writeAtomic(pkOut, func(w io.Writer) error {
		if compressedPK {
			_, err := pk.WriteTo(w)
			return err
		}
		return pk.WriteDump(w)
	})
	if err != nil {
		return "", "", err
	}
	vkSHA, err = writeAtomic(vkOut, func(w io.Writer) error { _, err := vk.WriteTo(w); return err })
	return pkSHA, vkSHA, err
}

// PinnedCommonsSHA256 is the SHA-256 of the sealed phase-1 commons this ceremony starts from: the file tacit-p1ceremony seal
// writes from the closed phase-1 chain, which anyone re-derives from the published phase-1 transcript. Empty until phase 1 is
// sealed: until then init, verify-chain and seal need --commons-sha256. Once set, they refuse any other commons.
const PinnedCommonsSHA256 = "179c2f49c6a24d036f7036af271f944bc3fe58d4c43c6b47b90ebd1d609ef438"

// InitRecord is init.json: what the chain was initialized from and what Initialize wrote.
type InitRecord struct {
	CommonsSHA256 string `json:"commons_sha256"`
	CircuitSHA256 string `json:"circuit_sha256"`
	Phase20SHA256 string `json:"phase2_0_sha256"`
	EvalsSHA256   string `json:"evals_sha256"`
}

// CheckCommons refuses a commons file whose SHA-256 is not want (the pinned phase-1 output).
func CheckCommons(path, want string) error {
	if want == "" {
		return errors.New("the phase-1 commons' SHA-256 is needed (--commons-sha256: the sealed phase-1 output's, re-derived from the phase-1 transcript)")
	}
	got, err := FileSHA256(path)
	if err != nil {
		return err
	}
	if got != want {
		return fmt.Errorf("the commons %s is %s, not the phase-1 output %s", path, got, want)
	}
	return nil
}

// SealRecord: what a seal took and wrote. Anyone with the transcript re-runs the seal and compares the keys' SHA-256s.
type SealRecord struct {
	HeadIndex          int    `json:"head_index"`
	HeadSHA256         string `json:"head_sha256"`
	CommonsSHA256      string `json:"commons_sha256"`
	EvalsSHA256        string `json:"evals_sha256"`
	BitcoinHeight      int64  `json:"bitcoin_height"`
	BitcoinBlockHash   string `json:"bitcoin_block_hash"`
	QuicknetRound      uint64 `json:"quicknet_round"`
	QuicknetSignature  string `json:"quicknet_signature"`
	QuicknetRandomness string `json:"quicknet_randomness"`
	Beacon             string `json:"beacon"`
	PKSHA256           string `json:"pk_sha256"`
	VKSHA256           string `json:"vk_sha256"`
}

// SealChain seals a closed chain's head (ClosedChain) with the planned beacon: the hash of the planned Bitcoin block, which the
// caller gives and checks against a node (CheckBitcoinBlock), and the planned quicknet round's signature, checked here against
// the pinned key. The commons must be the phase-1 output (commonsSHA, the pin) and the one the chain was initialized from
// (init.json), and the chain's evals and start file the ones Initialize wrote.
func SealChain(dir, commonsPath, commonsSHA string, blockHash []byte, quicknetSig, pkOut, vkOut string, compressedPK bool) (*SealRecord, error) {
	s, head, err := ClosedChain(dir)
	if err != nil {
		return nil, err
	}
	k := s.Closing
	b, err := os.ReadFile(filepath.Join(dir, "init.json"))
	if err != nil {
		return nil, err
	}
	var in InitRecord
	if err := json.Unmarshal(b, &in); err != nil {
		return nil, fmt.Errorf("init.json: %w", err)
	}
	if in.CommonsSHA256 != commonsSHA {
		return nil, fmt.Errorf("the chain was initialized from the commons %s, not the phase-1 output %s", in.CommonsSHA256, commonsSHA)
	}
	if in.Phase20SHA256 != s.BaseSHA256 {
		return nil, errors.New("init.json and state.json name different start files")
	}
	if err := CheckCommons(commonsPath, commonsSHA); err != nil {
		return nil, err
	}
	evals := filepath.Join(dir, "evals")
	if es, err := FileSHA256(evals); err != nil {
		return nil, err
	} else if es != in.EvalsSHA256 {
		return nil, fmt.Errorf("the evals are %s, not the ones Initialize wrote (%s)", es, in.EvalsSHA256)
	}
	if hs, err := FileSHA256(head); err != nil {
		return nil, err
	} else if hs != k.HeadSHA256 {
		return nil, fmt.Errorf("phase2-%d is %s, not the closed head %s", k.HeadIndex, hs, k.HeadSHA256)
	}
	rnd, err := VerifyQuicknet(k.QuicknetRound, quicknetSig)
	if err != nil {
		return nil, err
	}
	beacon := Beacon(blockHash, rnd)
	pk, vk, err := Seal(head, evals, commonsPath, beacon, pkOut, vkOut, compressedPK)
	if err != nil {
		return nil, err
	}
	return &SealRecord{HeadIndex: k.HeadIndex, HeadSHA256: k.HeadSHA256, CommonsSHA256: commonsSHA, EvalsSHA256: in.EvalsSHA256,
		BitcoinHeight: k.BitcoinHeight, BitcoinBlockHash: hex.EncodeToString(blockHash), QuicknetRound: k.QuicknetRound,
		QuicknetSignature: strings.TrimPrefix(quicknetSig, "0x"), QuicknetRandomness: hex.EncodeToString(rnd), Beacon: hex.EncodeToString(beacon),
		PKSHA256: pk, VKSHA256: vk}, nil
}
