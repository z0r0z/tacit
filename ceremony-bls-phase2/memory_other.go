//go:build !linux && !darwin && !windows

package ceremony

import "errors"

// MemoryInfo is not known on this system: the check is skipped.
func MemoryInfo() (total, available uint64, err error) {
	return 0, 0, errors.New("memory size is not known on this system")
}
