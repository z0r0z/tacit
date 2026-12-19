package ceremony

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
)

var headPart = regexp.MustCompile(`^head-[0-9]+-[0-9]+-[a-f0-9]{64}\.part$`)

var errCacheBusy = errors.New("download cache busy")
var errBadPartial = errors.New("resumed head failed SHA-256 verification")

// The slot, not the pre-queue head, determines which bytes can be reused.
// Only a verified input moves to the fresh session. No session state is cached.
func (c *Client) downloadHead(ctx context.Context, slot Slot, dst, format string) error {
	label := fmt.Sprintf("downloading phase2-%d", slot.Index)
	url := c.base + slot.URL
	if c.o.DownloadDir == "" {
		return c.download(ctx, url, dst, slot.Size, slot.SHA256, label)
	}
	if slot.Index < 0 || slot.Size <= 0 || !hexKeyRE.MatchString(slot.SHA256) {
		return fmt.Errorf("invalid download head")
	}
	cache := ".tacit-p2-gnark-download"
	if format == FormatZkey {
		cache = ".tacit-p2-zkey-download"
	}
	err := c.cachedHead(ctx, slot, dst, url, label, filepath.Join(c.o.DownloadDir, cache))
	if !errors.Is(err, errCacheBusy) && !errors.Is(err, errBadPartial) {
		return err
	}
	// Release the lock first. A fresh download still has to pass the same hash check.
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if lost := c.lostErr(); lost != nil {
		return lost
	}
	c.o.Log(fmt.Sprintf("%v; downloading from scratch in this session", err))
	return c.download(ctx, url, dst, slot.Size, slot.SHA256, label)
}

func (c *Client) cachedHead(ctx context.Context, slot Slot, dst, url, label, dir string) error {
	if err := os.Mkdir(dir, 0700); err != nil && !os.IsExist(err) {
		return err
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return fmt.Errorf("expected private download directory at %s", dir)
	}
	// Keep a stable lock file. Closing it or exiting the process releases the lock.
	lock, err := openDownloadLock(filepath.Join(dir, "lock"))
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := lockDownload(lock); err != nil {
		if lockBusy(err) {
			return errCacheBusy
		}
		return fmt.Errorf("cannot lock download directory %s: %w", dir, err)
	}
	name := fmt.Sprintf("head-%d-%d-%s.part", slot.Index, slot.Size, slot.SHA256)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !headPart.MatchString(e.Name()) {
			continue
		}
		if !e.Type().IsRegular() {
			return fmt.Errorf("unexpected download entry %s", e.Name())
		}
		if e.Name() != name {
			if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
				return err
			}
		}
	}
	part := filepath.Join(dir, name)
	// slotOverL counts only bytes served on this ticket. Always fetch at
	// least a quarter, even after a crash just before verification. Apply
	// this once per claim, never on reconnects within the same download.
	resumed := false
	if st, err := os.Lstat(part); err == nil {
		if !st.Mode().IsRegular() {
			return fmt.Errorf("unexpected download entry %s", name)
		}
		have := st.Size()
		if have > slot.Size {
			have = 0
		}
		maxPrefix := slot.Size - (1 + (slot.Size-1)/4)
		if have > maxPrefix {
			have = maxPrefix
		}
		if have != st.Size() {
			if err := os.Truncate(part, have); err != nil {
				return err
			}
		}
		resumed = have > 0
	} else if !os.IsNotExist(err) {
		return err
	}
	err = c.downloadPart(ctx, url, part, dst, slot.Size, slot.SHA256, label)
	if resumed && errors.Is(err, errHeadHash) {
		return errBadPartial
	}
	return err
}
