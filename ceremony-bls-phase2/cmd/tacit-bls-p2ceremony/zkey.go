package main

// Chains of snarkjs zkey files: the phase 2 of a circom circuit (pool v2's transact circuit), on the same queue, receipts, beacon
// plan and close as the wrap circuit's chain. Contributions are made and checked in Go (zkey.go in the library); snarkjs itself
// (zkey/snarkjs.mjs, run with node) makes the chain's first file, checks each upload a second time on the coordinator (serve
// --snarkjs), checks the whole chain from the circuit, and seals it with its beacon step, so the keys are the ones snarkjs, the
// pool's prover, reads and checks.
//
//	init-zkey --snarkjs <snarkjs.mjs> --ptau-sha256 <hex> <dir> <ptau> <circuit.r1cs> <label>
//	    the ptau: tacit-p1ceremony export-ptau of the sealed commons, then snarkjs powersoftau prepare phase2 (both re-run by
//	    anyone to the same bytes); the dir keeps copies of it and the circuit (ptau, circuit.r1cs) for the checks and the seal
//	verify-chain --snarkjs <s> --ptau <f> --circuit <f> [--ptau-sha256 <hex>] <dir> [<from> <to>]
//	seal --snarkjs <s> --ptau-sha256 <hex> <chain-dir> <ptau> <bitcoin-block-hash> <zkey-out> <vk-out.json>
//	rehearse-seal --snarkjs <s> <head.zkey> <circuit.r1cs> <ptau> <beacon-hex> <zkey-out> <vk-out.json>

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	ceremony "tacit.finance/ceremonybls2"
)

// ZkeyBeaconExp is the seal's snarkjs beacon iterations exponent (2^10 rounds of hashing; snarkjs takes 10..63). The beacon itself
// is the planned Bitcoin block and quicknet round, as for the wrap circuit's seal: the iterations add no unpredictability.
const ZkeyBeaconExp = "10"

// ZkeyInitRecord is init-zkey.json: what a zkey chain was started from.
type ZkeyInitRecord struct {
	Format        string `json:"format"`
	PtauSHA256    string `json:"ptau_sha256"`
	CircuitSHA256 string `json:"circuit_sha256"`
	Phase20SHA256 string `json:"phase2_0_sha256"`
}

// ZkeySealRecord: what a zkey seal took and wrote; anyone with the transcript re-runs it and compares the SHA-256s.
type ZkeySealRecord struct {
	Format             string `json:"format"`
	HeadIndex          int    `json:"head_index"`
	HeadSHA256         string `json:"head_sha256"`
	PtauSHA256         string `json:"ptau_sha256"`
	CircuitSHA256      string `json:"circuit_sha256"`
	BitcoinHeight      int64  `json:"bitcoin_height"`
	BitcoinBlockHash   string `json:"bitcoin_block_hash"`
	QuicknetRound      uint64 `json:"quicknet_round"`
	QuicknetSignature  string `json:"quicknet_signature"`
	QuicknetRandomness string `json:"quicknet_randomness"`
	Beacon             string `json:"beacon"`
	BeaconExp          string `json:"beacon_iterations_exp"`
	ZkeySHA256         string `json:"zkey_sha256"`
	VKSHA256           string `json:"vk_sha256"`
}

// snarkjsDefault: --snarkjs's default, from TACIT_SNARKJS.
func snarkjsDefault() string { return os.Getenv("TACIT_SNARKJS") }

// runSnarkjs runs one step of zkey/snarkjs.mjs with node; its stderr goes through.
func runSnarkjs(script string, args ...string) error {
	if script == "" {
		return errors.New("this step runs snarkjs: give --snarkjs <path to zkey/snarkjs.mjs> (or set TACIT_SNARKJS), with snarkjs installed beside it (npm ci)")
	}
	cmd := exec.Command("node", append([]string{script}, args...)...)
	cmd.Stdout = io.Discard
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("snarkjs %s: %s", args[0], msg)
	}
	return nil
}

// zkeyCheck is serve --snarkjs's second check of every upload: snarkjs's verifyFromInit against the chain's first file.
func zkeyCheck(script string) func(first, ptau, upload string) error {
	return func(first, ptau, upload string) error { return runSnarkjs(script, "verify-init", first, ptau, upload) }
}

func copyFile(src, dst string) (string, error) {
	in, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return "", err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return "", err
	}
	if err := os.Rename(tmp, dst); err != nil {
		return "", err
	}
	return ceremony.FileSHA256(dst)
}

func checkSHA(path, want, what string) (string, error) {
	got, err := ceremony.FileSHA256(path)
	if err != nil {
		return "", err
	}
	if want != "" && got != want {
		return "", fmt.Errorf("%s %s is %s, not %s", what, path, got, want)
	}
	return got, nil
}

// initZkey starts a zkey chain: snarkjs's zkey new from the prepared ptau and the circuit (no randomness: anyone re-runs it).
func initZkey(args []string) error {
	fs := flag.NewFlagSet("init-zkey", flag.ContinueOnError)
	script := fs.String("snarkjs", snarkjsDefault(), "zkey/snarkjs.mjs, with snarkjs installed beside it")
	pin := fs.String("ptau-sha256", "", "the prepared ptau's SHA-256 (export-ptau of the sealed phase-1 commons, then snarkjs powersoftau prepare phase2)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 4 || *pin == "" {
		return usageErr("init-zkey --snarkjs <snarkjs.mjs> --ptau-sha256 <hex> <dir> <ptau> <circuit.r1cs> <label>")
	}
	dir, ptau, circuit, label := fs.Arg(0), fs.Arg(1), fs.Arg(2), fs.Arg(3)
	if _, err := os.Stat(filepath.Join(dir, "state.json")); err == nil {
		return errors.New("a chain already lives in this directory")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if _, err := checkSHA(ptau, *pin, "the ptau"); err != nil {
		return err
	}
	ps, err := copyFile(ptau, filepath.Join(dir, "ptau"))
	if err != nil {
		return err
	}
	cs, err := copyFile(circuit, filepath.Join(dir, "circuit.r1cs"))
	if err != nil {
		return err
	}
	start := time.Now()
	tmp := filepath.Join(dir, "zkey-new.tmp")
	defer os.Remove(tmp)
	if err := runSnarkjs(*script, "new", filepath.Join(dir, "circuit.r1cs"), filepath.Join(dir, "ptau"), tmp); err != nil {
		return err
	}
	z, err := ceremony.ReadZkey(tmp)
	if err != nil {
		return fmt.Errorf("snarkjs's zkey new wrote a file this tool does not read: %w", err)
	}
	if z.Contributions != 0 {
		return errors.New("snarkjs's zkey new wrote contributions")
	}
	c, err := ceremony.InitFormat(dir, tmp, ceremony.BaseIndex, label, ceremony.FormatZkey)
	if err != nil {
		return err
	}
	s := c.State()
	b, _ := json.MarshalIndent(ZkeyInitRecord{Format: ceremony.FormatZkey, PtauSHA256: ps, CircuitSHA256: cs, Phase20SHA256: s.BaseSHA256}, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "init-zkey.json"), append(b, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Printf("zkey chain started at phase2-%d (sha256 %s, %d bytes, domain %d, in %s); ptau %s; circuit %s; coordinator key %s\n",
		s.BaseIndex, s.BaseSHA256, z.Size, z.Domain, time.Since(start).Round(time.Second), ps, cs, s.CoordPubKey)
	return nil
}

func readZkeyInit(dir string) (ZkeyInitRecord, error) {
	var in ZkeyInitRecord
	b, err := os.ReadFile(filepath.Join(dir, "init-zkey.json"))
	if err != nil {
		return in, err
	}
	if err := json.Unmarshal(b, &in); err != nil {
		return in, fmt.Errorf("init-zkey.json: %w", err)
	}
	if in.Format != ceremony.FormatZkey {
		return in, errors.New("init-zkey.json is not a zkey chain's")
	}
	return in, nil
}

// verifyZkeyStart re-runs zkey new from the ptau and the circuit and compares it with the chain's first file.
func verifyZkeyStart(script, ptau, circuit, first string) error {
	d, err := os.MkdirTemp(filepath.Dir(first), "check-init-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(d)
	re := filepath.Join(d, "phase2-0")
	if err := runSnarkjs(script, "new", circuit, ptau, re); err != nil {
		return err
	}
	a, err := ceremony.FileSHA256(re)
	if err != nil {
		return err
	}
	b, err := ceremony.FileSHA256(first)
	if err != nil {
		return err
	}
	if a != b {
		return fmt.Errorf("zkey new from the ptau and the circuit gives %s; the chain starts at %s", a, b)
	}
	fmt.Printf("ok %s %s (zkey new re-run here and compared)\n", first, b)
	return nil
}

// verifyChainZkey: each link in Go, the start re-derived, and snarkjs's verifyFromR1cs of the last file (every record from the
// circuit and the ptau).
func verifyChainZkey(dir string, from, to int, closed *ceremony.State, script, ptau, circuit, pin string) error {
	start := filepath.Join(dir, fmt.Sprintf("phase2-%d", from))
	full := from == ceremony.BaseIndex && ptau != "" && circuit != ""
	if full {
		if _, err := checkSHA(ptau, pin, "the ptau"); err != nil {
			return err
		}
		if err := verifyZkeyStart(script, ptau, circuit, start); err != nil {
			return err
		}
		if closed != nil {
			if h, _ := ceremony.FileSHA256(start); h != closed.BaseSHA256 {
				return fmt.Errorf("phase2-%d is %s, not the base the state names (%s)", from, h, closed.BaseSHA256)
			}
		}
	} else {
		fmt.Printf("phase2-%d is not checked to be the start (give --snarkjs, --ptau and --circuit from 0); only the links from it are\n", from)
	}
	prev := start
	for i := from + 1; i <= to; i++ {
		next := filepath.Join(dir, fmt.Sprintf("phase2-%d", i))
		if err := ceremony.VerifyZkeyLink(prev, next); err != nil {
			return fmt.Errorf("phase2-%d does not verify: %w", i, err)
		}
		h, _ := ceremony.FileSHA256(next)
		if closed != nil && (i-1 >= len(closed.Receipts) || closed.Receipts[i-1].Index != i || closed.Receipts[i-1].FileSHA256 != h) {
			return fmt.Errorf("phase2-%d is %s, not the file its receipt names", i, h)
		}
		fmt.Printf("ok phase2-%d %s\n", i, h)
		prev = next
	}
	if full {
		if err := runSnarkjs(script, "verify", circuit, ptau, prev); err != nil {
			return fmt.Errorf("snarkjs's check of the chain from the circuit: %w", err)
		}
		fmt.Printf("ok snarkjs zkey verify %s (every contribution, from the circuit and the ptau)\n", prev)
	}
	switch {
	case closed != nil && full:
		k := closed.Closing
		fmt.Printf("the closed chain verifies, from the start re-derived from the ptau and the circuit to phase2-%d %s (%d contributions, each with its signed receipt); "+
			"the seal takes Bitcoin block %d and quicknet round %d\n", k.HeadIndex, k.HeadSHA256, len(closed.Receipts), k.BitcoinHeight, k.QuicknetRound)
	case full:
		fmt.Println("the chain verifies, from the start re-derived from the ptau and the circuit")
	default:
		fmt.Println("the links verify")
	}
	return nil
}

// sealZkeyFile: snarkjs's beacon step on the head, snarkjs's check of the result from the circuit, and the verifying key.
func sealZkeyFile(script, head, circuit, ptau string, beacon []byte, zkeyOut, vkOut string) (string, string, error) {
	if err := runSnarkjs(script, "beacon", head, zkeyOut, hex.EncodeToString(beacon), ZkeyBeaconExp); err != nil {
		return "", "", err
	}
	if err := runSnarkjs(script, "verify", circuit, ptau, zkeyOut); err != nil {
		return "", "", fmt.Errorf("the sealed zkey does not verify from the circuit: %w", err)
	}
	if err := runSnarkjs(script, "vk", zkeyOut, vkOut); err != nil {
		return "", "", err
	}
	zs, err := ceremony.FileSHA256(zkeyOut)
	if err != nil {
		return "", "", err
	}
	vs, err := ceremony.FileSHA256(vkOut)
	return zs, vs, err
}

// sealZkey seals a closed zkey chain with its planned beacon (the same plan, close and beacon as the wrap circuit's seal).
func sealZkey(dir, ptau, pin, script string, blockHash []byte, quicknetSig, zkeyOut, vkOut string) (*ZkeySealRecord, error) {
	s, head, err := ceremony.ClosedChain(dir)
	if err != nil {
		return nil, err
	}
	if s.Format != ceremony.FormatZkey {
		return nil, errors.New("not a zkey chain")
	}
	k := s.Closing
	in, err := readZkeyInit(dir)
	if err != nil {
		return nil, err
	}
	if pin == "" {
		return nil, errors.New("--ptau-sha256 is needed: the prepared ptau's SHA-256, re-derived from the sealed phase-1 commons")
	}
	if in.PtauSHA256 != pin {
		return nil, fmt.Errorf("the chain was started from the ptau %s, not %s", in.PtauSHA256, pin)
	}
	if in.Phase20SHA256 != s.BaseSHA256 {
		return nil, errors.New("init-zkey.json and state.json name different start files")
	}
	if _, err := checkSHA(ptau, pin, "the ptau"); err != nil {
		return nil, err
	}
	circuit := filepath.Join(dir, "circuit.r1cs")
	if _, err := checkSHA(circuit, in.CircuitSHA256, "the circuit"); err != nil {
		return nil, err
	}
	if _, err := checkSHA(head, k.HeadSHA256, fmt.Sprintf("phase2-%d", k.HeadIndex)); err != nil {
		return nil, err
	}
	rnd, err := ceremony.VerifyQuicknet(k.QuicknetRound, quicknetSig)
	if err != nil {
		return nil, err
	}
	beacon := ceremony.Beacon(blockHash, rnd)
	zs, vs, err := sealZkeyFile(script, head, circuit, ptau, beacon, zkeyOut, vkOut)
	if err != nil {
		return nil, err
	}
	return &ZkeySealRecord{Format: ceremony.FormatZkey, HeadIndex: k.HeadIndex, HeadSHA256: k.HeadSHA256, PtauSHA256: pin, CircuitSHA256: in.CircuitSHA256,
		BitcoinHeight: k.BitcoinHeight, BitcoinBlockHash: hex.EncodeToString(blockHash), QuicknetRound: k.QuicknetRound,
		QuicknetSignature: strings.TrimPrefix(quicknetSig, "0x"), QuicknetRandomness: hex.EncodeToString(rnd), Beacon: hex.EncodeToString(beacon),
		BeaconExp: ZkeyBeaconExp, ZkeySHA256: zs, VKSHA256: vs}, nil
}
