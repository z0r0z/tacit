//go:build darwin

package ceremony

import "golang.org/x/sys/unix"

// MemoryInfo: the machine's memory in bytes (what is free is not asked of macOS: it caches into all of it).
func MemoryInfo() (total, available uint64, err error) {
	total, err = unix.SysctlUint64("hw.memsize")
	return total, 0, err
}
