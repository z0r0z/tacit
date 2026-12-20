// tacit-p1ceremony: the Tacit Praxis phase-1 (powers of tau, BLS12-381) ceremony's tool.
//
// Contributors:
//
//	tacit-p1ceremony contribute --coordinator <url> --name <name> [--handle @x] [--community-address 0x..]   join, contribute, check and save your receipt
//	tacit-p1ceremony contribute-file <in> <out>                                    contribute offline (prints the contribution hash)
//	tacit-p1ceremony upload --coordinator <url> --name <name> [--handle @x] <in> <out>   upload an offline contribution
//	tacit-p1ceremony verify [--gnark] <prev> <next>                                        check one contribution
//	tacit-p1ceremony verify-chain <dir> <from> <to>                                check phase1-<from> .. phase1-<to> link by link
//	tacit-p1ceremony version                                                       the tool's commit and Go version
//
// Coordinator:
//
//	tacit-p1ceremony init <dir> <logN> <label>                                   start a chain from the all-generators accumulator of 2^logN
//	tacit-p1ceremony serve [flags] <dir> <addr>                                    run the queue and API
//	tacit-p1ceremony queue|kick|close --admin <url> ...                            the operator's view, drop a place, close
//	tacit-p1ceremony ban <prefix | address>                                        refuse new places from a prefix
//	tacit-p1ceremony close --dir <dir>                                             close a chain whose coordinator is stopped
//	tacit-p1ceremony beacon [--signature <hex>] <bitcoin-block-hash> <quicknet-round>   the sealing beacon
//	tacit-p1ceremony seal [--gnark] <head-file> <beacon-hex> <out>                seal the head with the beacon, check it and write the commons (streamed; --gnark: in memory)
//
// Using the sealed commons (every circuit's domain is a prefix of the ceremony's):
//
//	tacit-p1ceremony trim <commons> <logM> <out>                                  the commons of the domain 2^logM (gnark, for a gnark circuit's phase 2), checked
//	tacit-p1ceremony export-ptau <commons> <logM> <out.ptau>                      snarkjs's .ptau of power logM (for a circom circuit; then snarkjs powersoftau prepare phase2)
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

	ceremony "tacit.finance/ceremony1"
)

type usageErr string

func (u usageErr) Error() string { return "usage: tacit-p1ceremony " + string(u) }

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
		return usageErr("contribute|contribute-file|upload|verify|verify-chain|version|init|serve|queue|kick|ban|beacon-plan|close|beacon|seal|rehearse-seal|trim|export-ptau ...")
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
		h, err := ceremony.Contribute(rest[0], rest[1])
		if err != nil {
			os.Remove(rest[1] + ".tmp")
			return err
		}
		fmt.Println("contribution hash:", h)
		fmt.Println("next: tacit-p1ceremony upload --coordinator <url> --name \"<your name>\"", rest[0], rest[1])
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
		if len(rest) != 3 {
			return usageErr("init <dir> <logN> <label>")
		}
		logN, err := strconv.Atoi(rest[1])
		if err != nil {
			return fmt.Errorf("logN: %w", err)
		}
		if err := os.MkdirAll(rest[0], 0o755); err != nil {
			return err
		}
		g := filepath.Join(rest[0], fmt.Sprintf("phase1-%d", ceremony.BaseIndex))
		if _, err := os.Stat(g); err == nil {
			return errors.New("a chain already lives in this directory")
		}
		if err := ceremony.Genesis(logN, g); err != nil {
			return err
		}
		c, err := ceremony.Init(rest[0], g, ceremony.BaseIndex, rest[2])
		if err != nil {
			return err
		}
		s := c.State()
		fmt.Printf("chain started at phase1-%d, the all-generators accumulator of 2^%d (sha256 %s); coordinator key %s\n", s.BaseIndex, logN, s.BaseSHA256, s.CoordPubKey)
		return nil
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
	case "trim", "export-ptau":
		if len(rest) != 3 {
			return usageErr(cmd + " <commons> <logM> <out>   (the sealed commons, from seal; logM: the circuit's domain, 2^logM)")
		}
		logM, err := strconv.Atoi(rest[1])
		if err != nil {
			return fmt.Errorf("logM: %w", err)
		}
		start := time.Now()
		var sum string
		if cmd == "trim" {
			sum, err = ceremony.TrimCommons(rest[0], logM, rest[2], 0)
		} else {
			sum, err = ceremony.ExportPtau(rest[0], logM, rest[2], 0)
		}
		if err != nil {
			return err
		}
		from, _ := ceremony.FileSHA256(rest[0])
		fmt.Printf("%s sha256 %s: the domain 2^%d of the commons %s (%s, in %s)\n", rest[2], sum, logM, from, map[string]string{"trim": "gnark SrsCommons, checked", "export-ptau": "snarkjs .ptau, BLS12-381"}[cmd], time.Since(start).Round(time.Second))
		return nil
	}
	return fmt.Errorf("unknown command %q", cmd)
}

func version() string {
	v := "tacit-p1ceremony"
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
	fmt.Printf("\nYour contribution is in the Tacit Praxis phase-1 ceremony as phase1-%d. The receipt is signed by the coordinator key %s\nand was checked against your own contribution hash and the head you built on. Saved to %s:\n%s\n", r.Index, key, path, b)
	fmt.Printf(`
next: post your attestation somewhere public, e.g. as a gist or a post:

  Tacit Praxis phase-1 ceremony, contribution #%d
  contribution hash: %s
  built on: %s
  tool: %s
  machine: <hardware, OS>
  randomness: the tool's own (crypto/rand), discarded when it exited; <anything else you did, e.g. machine wiped>
  signed: <your PGP/SSH/wallet signature of the lines above, or the post's link>
`, r.Index, r.ContributionHash, r.PrevFileSHA256, version())
}

// checkMachine: before a place in the line is taken, is this machine able to make a turn? Its memory (a streamed contribution stays under 1 GB) and its
// cores (about 10 core-hours at 2^25, inside a turn of many hours). A check that cannot be made lets the contribution go on.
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
	work := fs.String("workdir", "", "private directory for temporary files and resumable head downloads (default: temporary, no restart recovery)")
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
	wd, err := os.MkdirTemp(*work, "tacit-p1ceremony-")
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
	gn := len(args) > 1 && args[0] == "--gnark"
	if gn {
		args = args[1:]
	}
	var closed *ceremony.State
	if len(args) == 1 { // a closed chain: from its start to the closed head, with the coordinator's signatures
		s, _, err := ceremony.ClosedChain(args[0])
		if err != nil {
			return err
		}
		for _, r := range s.Receipts {
			if !ceremony.VerifyReceipt(r, s.CoordPubKey) {
				return fmt.Errorf("the receipt for phase1-%d is not signed by the coordinator key", r.Index)
			}
		}
		closed = &s
		args = []string{args[0], strconv.Itoa(s.BaseIndex), strconv.Itoa(s.Closing.HeadIndex)}
	}
	if len(args) != 3 {
		return usageErr("verify-chain [--gnark] <dir> [<from> <to>]   (no range: a closed chain, from its start to the closed head)")
	}
	from, err1 := strconv.Atoi(args[1])
	to, err2 := strconv.Atoi(args[2])
	if err1 != nil || err2 != nil || to < from {
		return usageErr("verify-chain <dir> <from> <to>")
	}
	start := filepath.Join(args[0], fmt.Sprintf("phase1-%d", from))
	if from == ceremony.BaseIndex {
		h, err := ceremony.CheckGenesis(start)
		if err != nil {
			return err
		}
		if closed != nil && h != closed.BaseSHA256 {
			return fmt.Errorf("phase1-%d is %s, not the base the state names (%s)", from, h, closed.BaseSHA256)
		}
		fmt.Printf("ok phase1-%d %s (the all-generators accumulator, rebuilt here and compared)\n", from, h)
	} else {
		fmt.Printf("partial range: phase1-%d is not checked to be the start; only the links from it are\n", from)
	}
	prev := start
	for i := from + 1; i <= to; i++ {
		next := filepath.Join(args[0], fmt.Sprintf("phase1-%d", i))
		if err := verifyLink(prev, next, gn); err != nil {
			return fmt.Errorf("phase1-%d does not verify: %w", i, err)
		}
		h, _ := ceremony.FileSHA256(next)
		if closed != nil && (i-1 >= len(closed.Receipts) || closed.Receipts[i-1].Index != i || closed.Receipts[i-1].FileSHA256 != h) {
			return fmt.Errorf("phase1-%d is %s, not the file its receipt names", i, h)
		}
		fmt.Printf("ok phase1-%d %s\n", i, h)
		prev = next
	}
	if closed != nil {
		k := closed.Closing
		fmt.Printf("the closed chain verifies, from the all-generators start to phase1-%d %s (%d contributions, each with its signed receipt); "+
			"the seal takes Bitcoin block %d and quicknet round %d\n", k.HeadIndex, k.HeadSHA256, len(closed.Receipts), k.BitcoinHeight, k.QuicknetRound)
	} else if from == ceremony.BaseIndex {
		fmt.Println("the chain verifies, from the all-generators start")
	} else {
		fmt.Println("the links verify (a partial range)")
	}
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
	c.TrimNetworks()
	c.TrimNames()
	c.TrimPool()
	s := c.State()
	fmt.Printf("serving %s on %s: head phase1-%d, coordinator key %s, admin on %s\n", s.Label, fs.Arg(1), s.HeadIndex, s.CoordPubKey, *adminAddr)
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

// seal takes a closed chain: its head and the beacon plan fixed at the close (state.json, signed by the coordinator). Anyone
// with the published transcript runs the same command and compares the commons' SHA-256.
func seal(args []string) error {
	fs := flag.NewFlagSet("seal", flag.ContinueOnError)
	gn := fs.Bool("gnark", false, "gnark's own Seal and check, the head in memory, as a second opinion")
	sig := fs.String("signature", "", "the planned quicknet round's signature (hex), to seal offline; fetched from drand otherwise")
	api := fs.String("bitcoin-api", ceremony.BitcoinAPIURL, "an Esplora API, to check the block hash is the planned height's, with 6 confirmations (\"\": skip; then check it against your own node)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 3 {
		return usageErr("seal [--gnark] [--signature <hex>] [--bitcoin-api <url>] <chain-dir> <bitcoin-block-hash (display order)> <out>   (the chain is closed; the block is the beacon plan's)")
	}
	dir, out := fs.Arg(0), fs.Arg(2)
	bh, err := ceremony.ParseBitcoinBlockHash(fs.Arg(1))
	if err != nil {
		return err
	}
	s, _, err := ceremony.ClosedChain(dir)
	if err != nil {
		return err
	}
	k := s.Closing
	fmt.Printf("closed head phase1-%d %s (closed %s); beacon plan: Bitcoin block %d, quicknet round %d\n", k.HeadIndex, k.HeadSHA256, k.At, k.BitcoinHeight, k.QuicknetRound)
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
	r, err := ceremony.SealChain(dir, bh, *sig, out, 0, *gn)
	if err != nil {
		return err
	}
	b, _ := json.MarshalIndent(r, "", "  ")
	if err := os.WriteFile(out+".json", append(b, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Println(string(b))
	fmt.Printf("%s sha256 %s (sealed and checked in %s); the record is in %s.json\n", out, r.CommonsSHA256, time.Since(start).Round(time.Second), out)
	return nil
}

// rehearseSeal seals any head file with any beacon, for a rehearsal of the sizes and times: its output is not the ceremony's,
// which only seal (a closed chain, its planned beacon) makes. The chain's base is refused here too.
func rehearseSeal(args []string) error {
	gn := len(args) == 4 && args[0] == "--gnark"
	if gn {
		args = args[1:]
	}
	if len(args) != 3 {
		return usageErr("rehearse-seal [--gnark] <head-file> <beacon-hex> <out>   (a rehearsal: NOT the ceremony's seal, which is seal <chain-dir>)")
	}
	b, err := hex.DecodeString(args[1])
	if err != nil || len(b) != 32 {
		return errors.New("the beacon is 32 bytes of hex")
	}
	fmt.Println("REHEARSAL: this output is not the ceremony's; the ceremony is sealed with seal <chain-dir> under its announced beacon plan")
	start := time.Now()
	var sum string
	if gn {
		head, err := ceremony.Read(args[0])
		if err != nil {
			return err
		}
		if sum, err = ceremony.SealInMemory(head, b, args[2]); err != nil {
			return err
		}
	} else if sum, err = ceremony.SealStream(args[0], b, args[2], 0); err != nil {
		return err
	}
	fmt.Printf("%s sha256 %s (sealed and checked in %s)\n", args[2], sum, time.Since(start).Round(time.Second))
	return nil
}
