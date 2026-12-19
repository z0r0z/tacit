//go:build linux

package ceremony

import "os"

// MemoryInfo: the memory this process may use, in bytes: the machine's total and what is available now, both capped by a container's limit if there is one.
func MemoryInfo() (total, available uint64, err error) {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0, err
	}
	total, available, err = parseMeminfo(string(b))
	if err != nil {
		return 0, 0, err
	}
	for _, p := range []string{"/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"} {
		if b, err := os.ReadFile(p); err == nil {
			if lim := cgroupLimit(string(b)); lim != 0 && lim < total {
				total = lim
				if available > lim {
					available = lim
				}
			}
		}
	}
	return total, available, nil
}
