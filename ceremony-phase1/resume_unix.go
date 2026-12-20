//go:build !windows

package ceremony

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

func lockDownload(f *os.File) error {
	return unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
}

func openDownloadLock(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
}

func lockBusy(err error) bool { return errors.Is(err, unix.EWOULDBLOCK) }
