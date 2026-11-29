package main

import (
	"bufio"
	"context"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"

	ceremony "tacit.finance/ceremony"
)

const addr = "0x1111111111111111111111111111111111111111"

func TestCommunityFlagsValidate(t *testing.T) {
	for name, tc := range map[string]struct {
		cf   communityFlags
		lane string
		want string // a fragment of the error; empty: accepted
	}{
		"off":                {communityFlags{}, "", ""},
		"address":            {communityFlags{address: addr}, "", ""},
		"command alone":      {communityFlags{signCmd: "true"}, "", "needs --community-address"},
		"pool machine":       {communityFlags{address: addr}, "pool", "for people"},
		"a name":             {communityFlags{address: "vitalik.eth"}, "", "Ethereum address"},
		"short":              {communityFlags{address: "0x1234"}, "", "Ethereum address"},
		"not hex":            {communityFlags{address: "0x" + strings.Repeat("zz", 20)}, "", "Ethereum address"},
		"mixed case address": {communityFlags{address: "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"}, "", ""},
	} {
		o := &ceremony.ClientOptions{Lane: tc.lane}
		err := tc.cf.apply(o)
		switch {
		case tc.want == "" && err != nil:
			t.Fatalf("%s: %v", name, err)
		case tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)):
			t.Fatalf("%s: got %v, want %q", name, err, tc.want)
		case tc.want == "" && (o.Community != nil) != (tc.cf.address != ""):
			t.Fatalf("%s: the community option is set only with an address", name)
		}
	}
}

// The signing command gets the message on stdin and in the environment, and the last thing it prints is the signature.
func TestCommunitySignCommand(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell syntax")
	}
	msg := "line one\nline two"
	cf := communityFlags{address: addr, signCmd: `echo "warming up"; test "$CEREMONY_COMMUNITY_MESSAGE" = "$(cat)" && printf '0xsig-%s\n' "$(printf %s "$CEREMONY_COMMUNITY_MESSAGE" | wc -l | tr -d ' ')"`}
	got, err := cf.sign(context.Background(), msg)
	if err != nil || got != "0xsig-1" {
		t.Fatalf("got %q, %v", got, err)
	}
	if _, err := (&communityFlags{address: addr, signCmd: "exit 3"}).sign(context.Background(), msg); err == nil || !strings.Contains(err.Error(), "signing command failed") {
		t.Fatalf("a failing command is an error: %v", err)
	}
	if _, err := (&communityFlags{address: addr, signCmd: "true"}).sign(context.Background(), msg); err == nil || !strings.Contains(err.Error(), "printed nothing") {
		t.Fatalf("a silent command is an error: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := (&communityFlags{address: addr, signCmd: "sleep 30"}).sign(ctx, msg); err == nil || time.Since(start) > 5*time.Second {
		t.Fatalf("a command is stopped when the turn arrives: %v after %s", err, time.Since(start))
	}
}

func withStdin(t *testing.T, input string) {
	t.Helper()
	old := stdin
	stdin = bufio.NewReader(strings.NewReader(input))
	t.Cleanup(func() { stdin = old })
}

func TestCommunityPastedSignature(t *testing.T) {
	devnull, _ := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	oldOut := os.Stdout
	os.Stdout = devnull
	t.Cleanup(func() { os.Stdout = oldOut; devnull.Close() })
	cf := communityFlags{address: addr}
	withStdin(t, "0xabc\n")
	if got, err := cf.sign(context.Background(), "m"); err != nil || strings.TrimSpace(got) != "0xabc" {
		t.Fatalf("a pasted line is the signature: %q %v", got, err)
	}
	withStdin(t, "")
	if _, err := cf.sign(context.Background(), "m"); err == nil || !strings.Contains(err.Error(), "no signature") {
		t.Fatalf("a closed stdin is not a signature: %v", err)
	}
	// a prompt nobody answers is abandoned when the turn arrives
	r, w, _ := os.Pipe()
	old := stdin
	stdin = bufio.NewReader(r)
	t.Cleanup(func() { stdin = old; w.Close(); r.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := cf.sign(ctx, "m"); err == nil || time.Since(start) > 5*time.Second {
		t.Fatalf("the prompt is dropped when the context ends: %v after %s", err, time.Since(start))
	}
}
