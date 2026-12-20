// tacit-bls-p2ceremony: the Tacit Praxis BLS12-381 phase-2 (circuit-specific Groth16) ceremony's tool, for SP1's wrap circuit on BLS12-381.
//
// Contributors:
//
//	tacit-bls-p2ceremony contribute --coordinator <url> --name <name> [--handle @x] [--community-address 0x..]   join, contribute, check and save your receipt
//	tacit-bls-p2ceremony contribute-file <in> <out>                                    contribute offline (prints the contribution hash)
//	tacit-bls-p2ceremony upload --coordinator <url> --name <name> [--handle @x] <in> <out>   upload an offline contribution
//	tacit-bls-p2ceremony verify [--gnark] <prev> <next>                                        check one contribution
//	tacit-bls-p2ceremony verify-chain [--gnark] [--commons <f> --circuit <f>] <dir> <from> <to>   check phase2-<from> .. phase2-<to> link by link
//	                                                                               (from 0 with --commons/--circuit: Initialize re-run and compared)
//	tacit-bls-p2ceremony version                                                       the tool's commit and Go version
//
// Coordinator:
//
//	tacit-bls-p2ceremony init [--gnark] <dir> <commons> <circuit.r1cs> <label>        Initialize from the sealed phase 1 and the circuit: phase2-0 and evals
//	tacit-bls-p2ceremony serve [flags] <dir> <addr>                                    run the queue and API
//	tacit-bls-p2ceremony queue|kick|close --admin <url> ...                            the operator's view, drop a place, close
//	tacit-bls-p2ceremony ban <prefix | address>                                        refuse new places from a prefix
//	tacit-bls-p2ceremony close --dir <dir>                                             close a chain whose coordinator is stopped
//	tacit-bls-p2ceremony beacon [--signature <hex>] <bitcoin-block-hash> <quicknet-round>   the sealing beacon
//	tacit-bls-p2ceremony seal [--compressed-pk] <head> <evals> <commons> <beacon-hex> <pk-out> <vk-out>   seal with the beacon, write the keys
//
// A chain of snarkjs zkeys (a circom circuit's phase 2, e.g. pool v2) runs on the same queue: init-zkey starts it, contribute,
// contribute-file, upload and verify take its files as they come, and verify-chain, seal and rehearse-seal take --snarkjs (zkey.go).
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"

	ceremony "tacit.finance/ceremonybls2"
)

type usageErr string

func (u usageErr) Error() string { return "usage: tacit-bls-p2ceremony " + string(u) }

func main() {
	err := run(os.Args[1:])
	if err == nil {
		return
	}
	fmt.Fprintln(os.Stderr, err)
	if errors.Is(err, context.Canceled) {
		os.Exit(130)
	}
	os.Exit(1)
}

func run(args []string) error {
	if len(args) < 1 {
		return usageErr("contribute|contribute-file|upload|verify|verify-chain|version|init|init-zkey|serve|queue|kick|ban|beacon-plan|close|beacon|seal|rehearse-seal ...")
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "contribute":
		return contribute(rest)
	case "upload":
		return upload(rest)
	case "contribute-file":
		if len(rest) != 2 {
			return usageErr("contribute-file <in> <out>")
		}
		contributef := ceremony.Contribute
		if ceremony.IsZkey(rest[0]) {
			contributef = ceremony.ContributeZkey
		}
		h, err := contributef(rest[0], rest[1])
		if err != nil {
			os.Remove(rest[1] + ".tmp")
			return err
		}
		fmt.Println("contribution hash:", h)
		fmt.Println("next: tacit-bls-p2ceremony upload --coordinator <url> --name \"<your name>\"", rest[0], rest[1])
		return nil
	case "verify":
		gn := len(rest) == 3 && rest[0] == "--gnark"
		if gn {
			rest = rest[1:]
		}
		if len(rest) != 2 {
			return usageErr("verify [--gnark] <prev> <next>   (--gnark: gnark's own check, both files in memory, as an independent second check)")
		}
		if err := verifyLink(rest[0], rest[1], gn); err != nil {
			return fmt.Errorf("does not verify: %w", err)
		}
		h, _ := ceremony.FileSHA256(rest[1])
		fmt.Println("ok, contribution hash", h)
		return nil
	case "verify-chain":
		return verifyChain(rest)
	case "version":
		fmt.Println(version())
		return nil
	case "init":
		return initChain(rest)
	case "init-zkey":
		return initZkey(rest)
	case "serve":
		return serve(rest)
	case "queue", "kick", "close", "ban":
		return admin(cmd, rest)
	case "beacon-plan":
		return beaconPlan(rest)
	case "beacon":
		return beacon(rest)
	case "seal":
		return seal(rest)
	case "rehearse-seal":
		return rehearseSeal(rest)
	}
	return fmt.Errorf("unknown command %q", cmd)
}

func version() string {
	v := "tacit-bls-p2ceremony"
	bi, ok := debug.ReadBuildInfo()
	if !ok {
		return v
	}
	v += " " + bi.GoVersion
	for _, s := range bi.Settings {
		switch s.Key {
		case "vcs.revision", "vcs.modified", "GOOS", "GOARCH":
			v += fmt.Sprintf(" %s=%s", s.Key, s.Value)
		}
	}
	return v
}

func contributorFlags(name string) (*flag.FlagSet, *ceremony.ClientOptions, *string) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	o := &ceremony.ClientOptions{}
	fs.StringVar(&o.Coordinator, "coordinator", "", "the coordinator's URL")
	fs.StringVar(&o.Name, "name", "", "your name, as it will appear in the transcript")
	fs.StringVar(&o.Handle, "handle", "", "an optional handle (e.g. @you, or your 0x address for the ceremony's points)")
	fs.StringVar(&o.Lane, "lane", "", `"pool" for a prover-pool machine contributing when idle: it waits behind every person`)
	fs.StringVar(&o.CoordinatorKey, "coordinator-key", ceremony.PinnedCoordinatorKey, "the coordinator's ed25519 public key (hex); the receipt must be signed with it")
	out := fs.String("receipt-dir", ".", "where to save receipt-<index>.json")
	return fs, o, out
}

// communityFlags: the optional community lane. A wallet that holds TAC, a .wei name or zOrgz signs one message bound to the queue place; the
// signature cannot move funds, and no private key is ever given to this tool.
type communityFlags struct{ address, proxy, signCmd string }

func (cf *communityFlags) register(fs *flag.FlagSet) {
	fs.StringVar(&cf.address, "community-address", "", "the Ethereum address of a wallet holding TAC, a .wei name or zOrgz: asks for a place in the community lane (people only)")
	fs.StringVar(&cf.proxy, "community-proxy", ceremony.DefaultCommunityProxy, "the proxy that checks the community proof")
	fs.StringVar(&cf.signCmd, "community-sign-cmd", "", "a command that signs the message (it gets it on stdin and as $CEREMONY_COMMUNITY_MESSAGE and prints the signature); default: ask for a pasted signature")
}

func (cf *communityFlags) apply(o *ceremony.ClientOptions) error {
	if cf.address == "" {
		if cf.signCmd != "" {
			return usageErr("--community-sign-cmd needs --community-address")
		}
		return nil
	}
	if o.Lane != "" {
		return errors.New("the community lane is for people: leave out --lane")
	}
	if len(cf.address) != 42 || !strings.HasPrefix(cf.address, "0x") {
		return errors.New("--community-address must be an Ethereum address (0x and 40 hex digits)")
	}
	if _, err := hex.DecodeString(cf.address[2:]); err != nil {
		return errors.New("--community-address must be an Ethereum address (0x and 40 hex digits)")
	}
	o.Community = &ceremony.CommunityOptions{Proxy: cf.proxy, Address: cf.address, Sign: cf.sign}
	return nil
}

// stdin is read by line from one reader for the whole run, so a signature pasted after a mistake is not lost to an earlier buffer.
var stdin = bufio.NewReader(os.Stdin)

func (cf *communityFlags) sign(ctx context.Context, message string) (string, error) {
	if cf.signCmd != "" {
		var cmd *exec.Cmd
		if runtime.GOOS == "windows" {
			cmd = exec.CommandContext(ctx, "cmd", "/C", cf.signCmd)
		} else {
			cmd = exec.CommandContext(ctx, "sh", "-c", cf.signCmd)
		}
		cmd.Env = append(os.Environ(), "CEREMONY_COMMUNITY_MESSAGE="+message)
		cmd.Stdin = strings.NewReader(message)
		cmd.Stderr = os.Stderr
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("the signing command failed: %w", err)
		}
		lines := strings.Fields(string(out))
		if len(lines) == 0 {
			return "", errors.New("the signing command printed nothing")
		}
		return lines[len(lines)-1], nil
	}
	fmt.Printf(`
Community lane: sign this message with %s (an EIP-191 personal_sign), then paste the signature.
It proves you hold TAC, a .wei name or zOrgz. It cannot move funds, and it is only good for this queue place.

----------------------------------------------------------------
%s
----------------------------------------------------------------
For example, with Foundry (a keystore or a hardware wallet; never paste a private key into a command line):

  cast wallet sign --account <keystore name> '%s'

or sign the same text in your wallet's sign-message tool. Signature (0x...): `, cf.address, message, message)
	type line struct {
		s   string
		err error
	}
	ch := make(chan line, 1)
	rd := stdin
	go func() {
		s, err := rd.ReadString('\n')
		ch <- line{s, err}
	}()
	select {
	case <-ctx.Done():
		fmt.Println()
		return "", ctx.Err()
	case l := <-ch:
		if strings.TrimSpace(l.s) == "" && l.err != nil {
			return "", errors.New("no signature was given")
		}
		return l.s, nil
	}
}

// session runs fn with a client whose files and queue place are given up on every way out: a return, an error, or
// Ctrl-C / SIGTERM (which may arrive while the contribution is computing, so the handler cleans up and exits itself).
func session(o *ceremony.ClientOptions, fn func(ctx context.Context, c *ceremony.Client) error) error {
	o.Log = func(s string) { fmt.Println(s) }
	o.Progress = os.Stdout
	c := ceremony.NewClient(*o)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sig)
	go func() {
		if _, ok := <-sig; !ok {
			return
		}
		fmt.Fprintln(os.Stderr, "\nstopping: giving up the place in the queue and removing the files")
		cancel()
		c.Cleanup()
		if o.Workdir != "" {
			os.RemoveAll(o.Workdir)
		}
		os.Exit(130)
	}()
	defer c.Cleanup()
	return fn(ctx, c)
}

func saveReceipt(dir string, r *ceremony.Receipt) (string, error) {
	b, _ := json.MarshalIndent(r, "", "  ")
	p := filepath.Join(dir, fmt.Sprintf("receipt-%d.json", r.Index))
	return p, os.WriteFile(p, append(b, '\n'), 0o644)
}

func printReceipt(r *ceremony.Receipt, path, key string) {
	b, _ := json.MarshalIndent(r, "", "  ")
	fmt.Printf("\nYour contribution is in the Tacit Praxis BLS12-381 phase-2 ceremony as phase2-%d. The receipt is signed by the coordinator key %s\nand was checked against your own contribution hash and the head you built on. Saved to %s:\n%s\n", r.Index, key, path, b)
	fmt.Printf(`
next: post your attestation somewhere public, e.g. as a gist or a post:

  Tacit Praxis BLS12-381 phase-2 ceremony, contribution #%d
  contribution hash: %s
  built on: %s
  tool: %s
  machine: <hardware, OS>
  randomness: the tool's own (crypto/rand), discarded when it exited; <anything else you did, e.g. machine wiped>
  signed: <your PGP/SSH/wallet signature of the lines above, or the post's link>
`, r.Index, r.ContributionHash, r.PrevFileSHA256, version())
}

// checkMachine: before a place in the line is taken, is this machine able to make a turn? Its memory (a streamed contribution stays near 100 MB) and its
// cores (see the README for the time at 2^24). A check that cannot be made lets the contribution go on.
func checkMachine() error {
	if total, avail, err := ceremony.MemoryInfo(); err != nil {
		fmt.Println("could not read this machine's memory size; going on")
	} else if warn, err := ceremony.CheckMemory(total, avail); err != nil {
		return err
	} else if warn != "" {
		fmt.Println(warn)
	}
	if warn, err := ceremony.CheckCores(runtime.NumCPU()); err != nil {
		return err
	} else if warn != "" {
		fmt.Println(warn)
	}
	return nil
}

func contribute(args []string) error {
	fs, o, out := contributorFlags("contribute")
	work := fs.String("workdir", "", "private parent directory for session files and resumable head downloads (default: temporary, no cross-run resume)")
	skip := fs.Bool("skip-machine-check", false, "start even if this machine looks too small or too slow for a turn (its memory and its cores)")
	var cf communityFlags
	cf.register(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if o.Coordinator == "" || o.Name == "" || fs.NArg() != 0 {
		return usageErr("contribute --coordinator <url> --name <name> [--handle @you] [--coordinator-key <hex>] [--workdir <dir>] [--receipt-dir <dir>] [--skip-machine-check] [--community-address 0x.. [--community-sign-cmd <cmd>]]")
	}
	if !*skip {
		if err := checkMachine(); err != nil {
			return err
		}
	}
	if err := cf.apply(o); err != nil {
		return err
	}
	wd, err := os.MkdirTemp(*work, "tacit-bls-p2ceremony-")
	if err != nil {
		return err
	}
	o.Workdir = wd
	o.DownloadDir = *work
	defer os.RemoveAll(wd)
	return session(o, func(ctx context.Context, c *ceremony.Client) error {
		r, hash, err := c.Contribute(ctx)
		if hash != "" && err != nil {
			fmt.Fprintln(os.Stderr, "your contribution hash was", hash)
		}
		if err != nil {
			return err
		}
		p, werr := saveReceipt(*out, r)
		if werr != nil {
			fmt.Fprintln(os.Stderr, "could not save the receipt:", werr)
		}
		printReceipt(r, p, o.CoordinatorKey)
		return nil
	})
}

func upload(args []string) error {
	fs, o, out := contributorFlags("upload")
	var cf communityFlags
	cf.register(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if o.Coordinator == "" || o.Name == "" || fs.NArg() != 2 {
		return usageErr("upload --coordinator <url> --name <name> [--handle @you] [--coordinator-key <hex>] [--community-address 0x.. [--community-sign-cmd <cmd>]] <head-it-was-built-on> <contribution>")
	}
	if err := cf.apply(o); err != nil {
		return err
	}
	return session(o, func(ctx context.Context, c *ceremony.Client) error {
		r, err := c.UploadFile(ctx, fs.Arg(0), fs.Arg(1))
		if err != nil {
			return err
		}
		p, werr := saveReceipt(*out, r)
		if werr != nil {
			fmt.Fprintln(os.Stderr, "could not save the receipt:", werr)
		}
		printReceipt(r, p, o.CoordinatorKey)
		return nil
	})
}

// verifyLink checks next on prev: streamed (the coordinator's check), or with gnark's own Read and Verify.
func verifyLink(prev, next string, gn bool) error {
	if ceremony.IsZkey(prev) {
		if gn {
			return errors.New("--gnark checks gnark's Phase2 files; a zkey's second check is snarkjs's (verify-chain --snarkjs)")
		}
		return ceremony.VerifyZkeyLink(prev, next)
	}
	if !gn {
		return ceremony.VerifyStream(prev, next, 0)
	}
	p, err := ceremony.Read(prev)
	if err != nil {
		return err
	}
	n, err := ceremony.Read(next)
	if err != nil {
		return err
	}
	return ceremony.Verify(p, n)
}

func verifyChain(args []string) error {
	fs := flag.NewFlagSet("verify-chain", flag.ContinueOnError)
	gn := fs.Bool("gnark", false, "gnark's own check, both files of each link in memory, as an independent second check")
	commons := fs.String("commons", "", "the sealed phase-1 commons (with --circuit: re-run Initialize and compare phase2-0 and evals)")
	circuit := fs.String("circuit", "", "the compiled circuit (R1CS)")
	pin := fs.String("commons-sha256", ceremony.PinnedCommonsSHA256, "with --commons: the sealed phase-1 commons' SHA-256 (pinned once phase 1 is sealed)")
	ptau := fs.String("ptau", "", "a zkey chain: the prepared ptau it was started from (with --circuit and --snarkjs: re-run zkey new, and snarkjs's check of the chain)")
	ptauPin := fs.String("ptau-sha256", "", "with --ptau: its SHA-256 (re-derived from the sealed phase-1 commons)")
	script := fs.String("snarkjs", snarkjsDefault(), "a zkey chain: zkey/snarkjs.mjs, with snarkjs installed beside it")
	if err := fs.Parse(args); err != nil {
		return err
	}
	args = fs.Args()
	var closed *ceremony.State
	if len(args) == 1 { // a closed chain: from its start to the closed head, with the coordinator's signatures
		if (*commons == "" && *ptau == "") || *circuit == "" {
			return usageErr("verify-chain --commons <f> --circuit <f> [--commons-sha256 <hex>] <dir>   (a closed chain, from the start re-derived; a zkey chain: --ptau <f> --circuit <f> --snarkjs <s>)")
		}
		s, _, err := ceremony.ClosedChain(args[0])
		if err != nil {
			return err
		}
		for _, r := range s.Receipts {
			if !ceremony.VerifyReceipt(r, s.CoordPubKey) {
				return fmt.Errorf("the receipt for phase2-%d is not signed by the coordinator key", r.Index)
			}
		}
		closed = &s
		args = []string{args[0], strconv.Itoa(s.BaseIndex), strconv.Itoa(s.Closing.HeadIndex)}
	}
	if len(args) != 3 {
		return usageErr("verify-chain [--gnark] [--commons <f> --circuit <f> [--commons-sha256 <hex>]] <dir> [<from> <to>]   (no range: a closed chain, start to closed head)")
	}
	from, err1 := strconv.Atoi(args[1])
	to, err2 := strconv.Atoi(args[2])
	if err1 != nil || err2 != nil || to < from {
		return usageErr("verify-chain <dir> <from> <to>")
	}
	start := filepath.Join(args[0], fmt.Sprintf("phase2-%d", from))
	if ceremony.IsZkey(start) {
		return verifyChainZkey(args[0], from, to, closed, *script, *ptau, *circuit, *ptauPin)
	}
	checkedStart := false
	if from == ceremony.BaseIndex && *commons != "" && *circuit != "" {
		if err := ceremony.CheckCommons(*commons, *pin); err != nil {
			return err
		}
		if err := checkInit(*commons, *circuit, start, filepath.Join(args[0], "evals")); err != nil {
			return err
		}
		if closed != nil {
			if h, _ := ceremony.FileSHA256(start); h != closed.BaseSHA256 {
				return fmt.Errorf("phase2-%d is %s, not the base the state names (%s)", from, h, closed.BaseSHA256)
			}
		}
		checkedStart = true
	} else {
		fmt.Printf("phase2-%d is not checked to be the start (give --commons and --circuit from 0); only the links from it are\n", from)
	}
	prev := start
	for i := from + 1; i <= to; i++ {
		next := filepath.Join(args[0], fmt.Sprintf("phase2-%d", i))
		if err := verifyLink(prev, next, *gn); err != nil {
			return fmt.Errorf("phase2-%d does not verify: %w", i, err)
		}
		h, _ := ceremony.FileSHA256(next)
		if closed != nil && (i-1 >= len(closed.Receipts) || closed.Receipts[i-1].Index != i || closed.Receipts[i-1].FileSHA256 != h) {
			return fmt.Errorf("phase2-%d is %s, not the file its receipt names", i, h)
		}
		fmt.Printf("ok phase2-%d %s\n", i, h)
		prev = next
	}
	if closed != nil {
		k := closed.Closing
		fmt.Printf("the closed chain verifies, from the start re-derived from the phase-1 output (sha256 %s) and the circuit to phase2-%d %s (%d contributions, each with its signed receipt); "+
			"the seal takes Bitcoin block %d and quicknet round %d\n", *pin, k.HeadIndex, k.HeadSHA256, len(closed.Receipts), k.BitcoinHeight, k.QuicknetRound)
	} else if checkedStart {
		fmt.Println("the chain verifies, from the start re-derived from the phase-1 output (sha256 " + *pin + ") and the circuit")
	} else {
		fmt.Println("the links verify")
	}
	return nil
}

// checkInit re-runs Initialize from the commons and the circuit and compares the result with the chain's first file and its
// evaluations, byte for byte (their SHA-256s).
func checkInit(commonsPath, circuitPath, p2, evals string) error {
	r1cs, err := ceremony.ReadR1CS(circuitPath)
	if err != nil {
		return err
	}
	commons, err := ceremony.ReadCommons(commonsPath, ceremony.CircuitDomain(r1cs))
	if err != nil {
		return err
	}
	d, err := os.MkdirTemp(filepath.Dir(p2), "check-init-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(d)
	gp, ge, err := ceremony.Initialize(commons, r1cs, filepath.Join(d, "phase2-0"), filepath.Join(d, "evals"))
	if err != nil {
		return err
	}
	wp, err := ceremony.FileSHA256(p2)
	if err != nil {
		return err
	}
	we, err := ceremony.FileSHA256(evals)
	if err != nil {
		return err
	}
	if gp != wp || ge != we {
		return fmt.Errorf("Initialize from the commons and the circuit gives phase2-0 %s and evals %s; the chain has %s and %s", gp, ge, wp, we)
	}
	fmt.Printf("ok %s %s and %s %s (Initialize re-run here and compared)\n", p2, wp, evals, we)
	return nil
}

// initChain: Initialize from the sealed phase 1 and the circuit, then start the chain on the file it writes.
func initChain(args []string) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	gnf := fs.Bool("gnark", false, "gnark's own Initialize, mostly on one core, as a second opinion")
	pin := fs.String("commons-sha256", ceremony.PinnedCommonsSHA256, "the sealed phase-1 commons' SHA-256 (pinned once phase 1 is sealed)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	gn, args := *gnf, fs.Args()
	if len(args) != 4 {
		return usageErr("init [--gnark] [--commons-sha256 <hex>] <dir> <commons> <circuit.r1cs> <label>")
	}
	if err := ceremony.CheckCommons(args[1], *pin); err != nil {
		return err
	}
	dir := args[0]
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	g := filepath.Join(dir, fmt.Sprintf("phase2-%d", ceremony.BaseIndex))
	if _, err := os.Stat(g); err == nil {
		return errors.New("a chain already lives in this directory")
	}
	commonsSHA := *pin // CheckCommons hashed the file above
	circuitSHA, err := ceremony.FileSHA256(args[2])
	if err != nil {
		return err
	}
	r1cs, err := ceremony.ReadR1CS(args[2])
	if err != nil {
		return err
	}
	// the circuit's own domain, cut from the ceremony's (larger) commons: the keys are those a commons of that domain gives
	commons, err := ceremony.ReadCommons(args[1], ceremony.CircuitDomain(r1cs))
	if err != nil {
		return err
	}
	fmt.Printf("circuit: %d constraints; domain %d (the commons' prefix)\n", r1cs.GetNbConstraints(), len(commons.G1.AlphaTau))
	start := time.Now()
	initf := ceremony.Initialize
	if gn {
		initf = ceremony.InitializeGnark
	}
	p2, ev, err := initf(commons, r1cs, g, filepath.Join(dir, "evals"))
	if err != nil {
		return err
	}
	commons, r1cs = nil, nil
	fmt.Printf("initialized in %s\n", time.Since(start).Round(time.Second))
	b, _ := json.MarshalIndent(ceremony.InitRecord{CommonsSHA256: commonsSHA, CircuitSHA256: circuitSHA, Phase20SHA256: p2, EvalsSHA256: ev}, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "init.json"), append(b, '\n'), 0o644); err != nil {
		return err
	}
	c, err := ceremony.Init(dir, g, ceremony.BaseIndex, args[3])
	if err != nil {
		return err
	}
	s := c.State()
	sh, _, _ := ceremony.ReadShape(g)
	fmt.Printf("chain started at phase2-%d (sha256 %s; %s); evals sha256 %s; commons %s; circuit %s; coordinator key %s\n", s.BaseIndex, s.BaseSHA256, sh, ev, commonsSHA, circuitSHA, s.CoordPubKey)
	return nil
}

func serve(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	var cfg ceremony.Config
	fs.DurationVar(&cfg.Heartbeat, "heartbeat", 60*time.Second, "drop a place whose client has not polled for this long")
	fs.DurationVar(&cfg.ClaimWindow, "claim-window", 3*time.Minute, "time the head of the queue has to claim its slot")
	fs.DurationVar(&cfg.SlotCap, "slot-cap", 0, "time a claimed slot may last (0: 14h)")
	fs.IntVar(&cfg.QueueCap, "queue-cap", 100, "places in the queue")
	fs.IntVar(&cfg.PerIP, "per-ip", 1, "places one client address (an IPv6 /48) may hold; -1 for no limit")
	fs.IntVar(&cfg.PerNet24, "per-24", 0, "places one network (an IPv4 /24, an IPv6 /40) may hold at once (0: no limit)")
	fs.IntVar(&cfg.PerNet16, "per-16", 0, "places one larger network (an IPv4 /16, an IPv6 /32) may hold at once (0: no limit)")
	fs.BoolVar(&cfg.NoPool, "no-pool", false, "close the prover pool's lane: its machines' joins are refused while people wait")
	fs.IntVar(&cfg.PerName, "per-name", 0, "contributors that may share a numbered name (hd-1, hd-2, ...), queued and accepted (0: no limit)")
	fs.IntVar(&cfg.PerSource, "per-source", 0, "contributions accepted from one transfer address (the one that downloads the head and uploads) over the ceremony, after which its slots are refused (0: no limit)")
	fs.IntVar(&cfg.AcceptedPerIP, "accepted-per-ip", 3, "contributions accepted from one client address over the ceremony (0: no limit)")
	fs.IntVar(&cfg.CommunityEvery, "community-every", 0, "reserve every Nth newly available turn for a verified community ticket (0: disabled)")
	fs.StringVar(&cfg.PrioritySecret, "priority-secret", "", "shared secret for the proxy's private community-verification route")
	prioritySecretFile := fs.String("priority-secret-file", "", "read the proxy's private community-verification secret from this file")
	fs.DurationVar(&cfg.DownloadStart, "download-start", 0, "from the claim, time for the head's download to start (or an offline upload) (0: 20m)")
	fs.DurationVar(&cfg.DownloadBy, "download-by", 0, "from the claim, time for the head's download to complete (0: 3h)")
	fs.DurationVar(&cfg.UploadStart, "upload-start", 0, "from the claim, time for the upload to start (0: 10h)")
	fs.IntVar(&cfg.MaxRefused, "max-refused", 2, "uploads refused as contributions before the slot passes on")
	fs.IntVar(&cfg.FilesPerIP, "files-per-ip", 2, "concurrent file downloads per client address (the slot holder's are not limited)")
	fs.IntVar(&cfg.FilesTotal, "files-total", 24, "concurrent file downloads in all")
	fs.StringVar(&cfg.ClientIPHeader, "client-ip-header", "", "behind a proxy: the header with the client address (e.g. X-Forwarded-For); used only for connections from --trusted-proxies")
	proxies := fs.String("trusted-proxies", "", "comma-separated CIDRs of proxies whose --client-ip-header is believed")
	adminAddr := fs.String("admin", "127.0.0.1:8081", "loopback address for the operator's endpoints (queue, kick, close); empty to turn off")
	script := fs.String("snarkjs", snarkjsDefault(), "a zkey chain: zkey/snarkjs.mjs, to check every upload a second time with snarkjs (verifyFromInit)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 2 {
		return usageErr("serve [--heartbeat 60s] [--claim-window 3m] [--slot-cap 14h] [--queue-cap 100] [--per-ip 1] [--client-ip-header H --trusted-proxies CIDR,...] [--admin 127.0.0.1:8081] <dir> <addr>")
	}
	if *prioritySecretFile != "" {
		b, err := os.ReadFile(*prioritySecretFile)
		if err != nil {
			return fmt.Errorf("--priority-secret-file: %w", err)
		}
		cfg.PrioritySecret = strings.TrimSpace(string(b))
		if cfg.PrioritySecret == "" {
			return errors.New("--priority-secret-file is empty")
		}
	}
	for _, s := range strings.Split(*proxies, ",") {
		if s = strings.TrimSpace(s); s == "" {
			continue
		}
		p, err := netip.ParsePrefix(s)
		if err != nil {
			return fmt.Errorf("--trusted-proxies: %w", err)
		}
		cfg.TrustedProxies = append(cfg.TrustedProxies, p)
	}
	if cfg.ClientIPHeader != "" && len(cfg.TrustedProxies) == 0 {
		return errors.New("--client-ip-header needs --trusted-proxies")
	}
	c, err := ceremony.Open(fs.Arg(0))
	if err != nil {
		return err
	}
	c.Config = cfg
	if c.State().Format == ceremony.FormatZkey {
		if *script == "" {
			return errors.New("a zkey chain is served with --snarkjs (snarkjs checks every upload a second time)")
		}
		// snarkjs runs here, and the head (after a restart, the chain so far) passes its check
		st := c.State()
		at := func(i int) string { return filepath.Join(fs.Arg(0), fmt.Sprintf("phase2-%d", i)) }
		if err := runSnarkjs(*script, "verify-init", at(st.BaseIndex), filepath.Join(fs.Arg(0), "ptau"), at(st.HeadIndex)); err != nil {
			return fmt.Errorf("the head does not pass snarkjs's check, or snarkjs does not run here: %w", err)
		}
		c.ZkeyCheck = zkeyCheck(*script)
	}
	c.TrimNetworks()
	c.TrimNames()
	c.TrimPool()
	s := c.State()
	fmt.Printf("serving %s on %s: head phase2-%d, coordinator key %s, admin on %s\n", s.Label, fs.Arg(1), s.HeadIndex, s.CoordPubKey, *adminAddr)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err = c.Serve(ctx, fs.Arg(1), *adminAddr)
	if errors.Is(err, http.ErrServerClosed) || ctx.Err() != nil {
		return nil
	}
	return err
}

func admin(cmd string, args []string) error {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	url := fs.String("admin", "http://127.0.0.1:8081", "the coordinator's admin address (on its machine)")
	dir := fs.String("dir", "", "close: the chain directory, for a coordinator that is not running")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if cmd == "close" && *dir != "" {
		c, err := ceremony.Open(*dir)
		if err != nil {
			return err
		}
		if err := c.Close(); err != nil {
			return err
		}
		b, _ := json.MarshalIndent(c.State().Closing, "", "  ")
		fmt.Println("closed:", string(b))
		return nil
	}
	var method, path string
	var body any
	switch cmd {
	case "queue":
		method, path = "GET", "/admin/queue"
	case "close":
		method, path = "POST", "/admin/close"
	case "kick":
		if fs.NArg() != 1 {
			return usageErr("kick [--admin <url>] <position | token prefix>")
		}
		method, path = "POST", "/admin/kick"
		if n, err := strconv.Atoi(fs.Arg(0)); err == nil {
			body = map[string]int{"position": n}
		} else {
			body = map[string]string{"token": fs.Arg(0)}
		}
	case "ban":
		if fs.NArg() != 1 {
			return usageErr("ban [--admin <url>] <prefix | address>   (e.g. 203.0.113.0/24, 2001:db8::/32)")
		}
		method, path, body = "POST", "/admin/ban", map[string]string{"prefix": fs.Arg(0)}
	}
	return adminCall(*url, method, path, body)
}

func adminCall(url, method, path string, body any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, strings.TrimRight(url, "/")+path, rd)
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return fmt.Errorf("%w (is serve running with --admin on this machine?)", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	var pretty bytes.Buffer
	if json.Indent(&pretty, b, "", "  ") == nil {
		b = pretty.Bytes()
	}
	fmt.Println(string(b))
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

func beacon(args []string) error {
	fs := flag.NewFlagSet("beacon", flag.ContinueOnError)
	sig := fs.String("signature", "", "the quicknet round's signature (hex), to compute the beacon offline; fetched from drand otherwise")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 2 {
		return usageErr("beacon [--signature <hex>] <bitcoin-block-hash (display order)> <quicknet-round>")
	}
	bh, err := ceremony.ParseBitcoinBlockHash(fs.Arg(0))
	if err != nil {
		return err
	}
	round, err := strconv.ParseUint(fs.Arg(1), 10, 64)
	if err != nil {
		return fmt.Errorf("quicknet round: %w", err)
	}
	if *sig == "" {
		if *sig, err = ceremony.FetchQuicknet(round); err != nil {
			return err
		}
	}
	rnd, err := ceremony.VerifyQuicknet(round, *sig)
	if err != nil {
		return err
	}
	fmt.Printf("bitcoin block hash    %x (display order)\n", bh)
	fmt.Printf("quicknet chain        %s\n", ceremony.QuicknetChainHash)
	fmt.Printf("quicknet round        %d (signature verified against the pinned public key)\n", round)
	fmt.Printf("quicknet signature    %s\n", *sig)
	fmt.Printf("quicknet randomness   %x\n", rnd)
	fmt.Printf("beacon                %x\n", ceremony.Beacon(bh, rnd))
	return nil
}

// beaconPlan sets the seal's Bitcoin height and quicknet round while the chain is open (announce them at once); close refuses
// without one.
func beaconPlan(args []string) error {
	fs := flag.NewFlagSet("beacon-plan", flag.ContinueOnError)
	url := fs.String("admin", "http://127.0.0.1:8081", "the coordinator's admin address (on its machine)")
	dir := fs.String("dir", "", "the chain directory, for a coordinator that is not running")
	api := fs.String("bitcoin-api", ceremony.BitcoinAPIURL, "an Esplora API, to check the height is still ahead of the tip (\"\": skip)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 2 {
		return usageErr("beacon-plan [--admin <url> | --dir <chain>] [--bitcoin-api <url>] <bitcoin-height> <quicknet-round>")
	}
	height, err1 := strconv.ParseInt(fs.Arg(0), 10, 64)
	round, err2 := strconv.ParseUint(fs.Arg(1), 10, 64)
	if err1 != nil || err2 != nil || height <= 0 || round == 0 {
		return usageErr("beacon-plan <bitcoin-height> <quicknet-round>")
	}
	if *api != "" {
		tip, err := ceremony.BitcoinTip(*api)
		if err != nil {
			return fmt.Errorf("the Bitcoin tip (--bitcoin-api \"\" skips this check): %w", err)
		}
		if height <= tip {
			return fmt.Errorf("Bitcoin block %d is already mined (the tip is %d): the planned block must come after the close", height, tip)
		}
		fmt.Printf("Bitcoin tip %d: block %d is %d blocks ahead (about %s)\n", tip, height, height-tip, (time.Duration(height-tip) * 10 * time.Minute).Round(time.Hour))
	}
	fmt.Printf("quicknet round %d is published at %s\n", round, ceremony.QuicknetRoundTime(round).Format(time.RFC3339))
	if *dir != "" {
		c, err := ceremony.Open(*dir)
		if err != nil {
			return err
		}
		p, err := c.SetBeaconPlan(height, round)
		if err != nil {
			return err
		}
		b, _ := json.MarshalIndent(p, "", "  ")
		fmt.Println(string(b))
		return nil
	}
	return adminCall(*url, "POST", "/admin/beacon-plan", map[string]any{"bitcoin_height": height, "quicknet_round": round})
}

// seal takes a closed chain: its head and the beacon plan fixed at the close (state.json, signed by the coordinator), the
// evals Initialize wrote, and the phase-1 commons it was initialized from, which must be the pinned phase-1 output. Anyone with
// the published transcript runs the same command and compares the keys' SHA-256s.
func seal(args []string) error {
	fs := flag.NewFlagSet("seal", flag.ContinueOnError)
	compressed := fs.Bool("compressed-pk", false, "write the proving key with gnark's WriteTo (compressed) instead of WriteDump (raw, what SP1's gnark-ffi loads)")
	pin := fs.String("commons-sha256", ceremony.PinnedCommonsSHA256, "the sealed phase-1 commons' SHA-256 (pinned once phase 1 is sealed)")
	sig := fs.String("signature", "", "the planned quicknet round's signature (hex), to seal offline; fetched from drand otherwise")
	api := fs.String("bitcoin-api", ceremony.BitcoinAPIURL, "an Esplora API, to check the block hash is the planned height's, with 6 confirmations (\"\": skip; then check it against your own node)")
	script := fs.String("snarkjs", snarkjsDefault(), "a zkey chain: zkey/snarkjs.mjs, with snarkjs installed beside it")
	ptauPin := fs.String("ptau-sha256", "", "a zkey chain: the prepared ptau's SHA-256 (then <commons> is that ptau, <pk-out> the final zkey, <vk-out> the verification key JSON)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	args = fs.Args()
	if len(args) != 5 {
		return usageErr("seal [--compressed-pk] [--commons-sha256 <hex>] [--signature <hex>] [--bitcoin-api <url>] <chain-dir> <commons> <bitcoin-block-hash (display order)> <pk-out> <vk-out>   (the chain is closed; the block is the beacon plan's)")
	}
	dir, commons, pkOut, vkOut := args[0], args[1], args[3], args[4]
	bh, err := ceremony.ParseBitcoinBlockHash(args[2])
	if err != nil {
		return err
	}
	s, _, err := ceremony.ClosedChain(dir)
	if err != nil {
		return err
	}
	k := s.Closing
	fmt.Printf("closed head phase2-%d %s (closed %s); beacon plan: Bitcoin block %d, quicknet round %d\n", k.HeadIndex, k.HeadSHA256, k.At, k.BitcoinHeight, k.QuicknetRound)
	if *api != "" {
		if err := ceremony.CheckBitcoinBlock(*api, k.BitcoinHeight, bh, 6); err != nil {
			return err
		}
		fmt.Printf("Bitcoin block %d is %x on %s, with 6+ confirmations\n", k.BitcoinHeight, bh, *api)
	} else {
		fmt.Printf("NOT CHECKED: that %x is Bitcoin block %d. Check it against your own node: bitcoin-cli getblockhash %d\n", bh, k.BitcoinHeight, k.BitcoinHeight)
	}
	if *sig == "" {
		if *sig, err = ceremony.FetchQuicknet(k.QuicknetRound); err != nil {
			return err
		}
	}
	start := time.Now()
	if s.Format == ceremony.FormatZkey {
		r, err := sealZkey(dir, commons, *ptauPin, *script, bh, *sig, pkOut, vkOut)
		if err != nil {
			return err
		}
		b, _ := json.MarshalIndent(r, "", "  ")
		if err := os.WriteFile(vkOut+".seal.json", append(b, '\n'), 0o644); err != nil {
			return err
		}
		fmt.Println(string(b))
		fmt.Printf("sealed in %s\n%s sha256 %s\n%s sha256 %s\nthe record is in %s.seal.json\n", time.Since(start).Round(time.Second), pkOut, r.ZkeySHA256, vkOut, r.VKSHA256, vkOut)
		return nil
	}
	r, err := ceremony.SealChain(dir, commons, *pin, bh, *sig, pkOut, vkOut, *compressed)
	if err != nil {
		return err
	}
	b, _ := json.MarshalIndent(r, "", "  ")
	if err := os.WriteFile(vkOut+".seal.json", append(b, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Println(string(b))
	fmt.Printf("sealed in %s\n%s sha256 %s\n%s sha256 %s\nthe record is in %s.seal.json\n", time.Since(start).Round(time.Second), pkOut, r.PKSHA256, vkOut, r.VKSHA256, vkOut)
	return nil
}

// rehearseSeal seals any head with any beacon and commons, for a rehearsal of the sizes and times: its keys are not the
// ceremony's, which only seal (a closed chain, its planned beacon, the pinned commons) makes. The chain's base is refused here too.
func rehearseSeal(args []string) error {
	fs := flag.NewFlagSet("rehearse-seal", flag.ContinueOnError)
	compressed := fs.Bool("compressed-pk", false, "write the proving key with gnark's WriteTo (compressed) instead of WriteDump")
	script := fs.String("snarkjs", snarkjsDefault(), "a zkey head: zkey/snarkjs.mjs, with snarkjs installed beside it")
	if err := fs.Parse(args); err != nil {
		return err
	}
	args = fs.Args()
	if len(args) != 6 {
		return usageErr("rehearse-seal [--compressed-pk] <head> <evals> <commons> <beacon-hex> <pk-out> <vk-out>   (a zkey head: --snarkjs <s> <head.zkey> <circuit.r1cs> <ptau> <beacon-hex> <zkey-out> <vk-out.json>; a rehearsal: NOT the ceremony's seal, which is seal <chain-dir> ...)")
	}
	b, err := hex.DecodeString(args[3])
	if err != nil || len(b) != 32 {
		return errors.New("the beacon is 32 bytes of hex")
	}
	fmt.Println("REHEARSAL: these keys are not the ceremony's; the ceremony is sealed with seal <chain-dir> under its announced beacon plan")
	start := time.Now()
	if ceremony.IsZkey(args[0]) {
		zs, vs, err := sealZkeyFile(*script, args[0], args[1], args[2], b, args[4], args[5])
		if err != nil {
			return err
		}
		fmt.Printf("sealed in %s\n%s sha256 %s\n%s sha256 %s\n", time.Since(start).Round(time.Second), args[4], zs, args[5], vs)
		return nil
	}
	pk, vk, err := ceremony.Seal(args[0], args[1], args[2], b, args[4], args[5], *compressed)
	if err != nil {
		return err
	}
	fmt.Printf("sealed in %s\n%s sha256 %s\n%s sha256 %s\n", time.Since(start).Round(time.Second), args[4], pk, args[5], vk)
	return nil
}
