package ceremony

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// A contribution streams the file (about 1.6 GB at 2^24 for SP1's wrap circuit) in blocks on every core, near 100 MB of memory, and is limited by the machine's cores. A
// machine that cannot do it does not fail quickly: it swaps, or computes for an hour, while the client keeps polling, and the line behind it waits for a turn
// that never finishes. So the tool checks the machine before it takes a place in the line.
//
// MinRAM is the least memory the tool will start with, RecommendedRAM what it asks for; both in bytes. MinCores is the fewest logical cores.
var (
	MinRAM         uint64 = 2 << 30
	RecommendedRAM uint64 = 4 << 30
	MinCores              = 2
)

const gib = 1 << 30

func gb(n uint64) string { return fmt.Sprintf("%.1f GB", float64(n)/gib) }

// CheckMemory judges the memory a machine has (total, and available now when the system says: 0 if unknown). It returns an error when the machine is below
// MinRAM, and a warning (not an error) when it is below RecommendedRAM or little of it is free.
func CheckMemory(total, available uint64) (warning string, err error) {
	if total == 0 {
		return "", nil // unknown: do not turn anyone away on a guess
	}
	if total < MinRAM {
		return "", fmt.Errorf("this machine has %s of memory; a contribution streams the file (about 1.6 GB at 2^24) a block at a time and stays near 100 MB, but the system around it wants about %s and at least %s. "+
			"With less it swaps, runs out the slot before it finishes and holds the line up for everyone. Use a machine with more memory (a cloud server with %s "+
			"costs a few cents an hour), or pass --skip-machine-check if you know it will fit", gb(total), gb(RecommendedRAM), gb(MinRAM), gb(RecommendedRAM))
	}
	switch {
	case total < RecommendedRAM:
		return fmt.Sprintf("note: this machine has %s of memory and %s is recommended; close other programs, and if it starts to swap, stop and use a larger machine", gb(total), gb(RecommendedRAM)), nil
	case available != 0 && available < MinRAM/2:
		return fmt.Sprintf("note: only %s of this machine's memory is free right now; close other programs before your turn", gb(available)), nil
	}
	return "", nil
}

// CheckCores judges the number of logical cores. A streamed contribution at 2^24 is about 33 million G1 points to decompress, check
// and scale (see the README for the measured rate and the estimate); a turn gives hours, so one core is too few and two will do.
func CheckCores(n int) (warning string, err error) {
	switch {
	case n < 1:
		return "", nil // unknown
	case n < MinCores:
		return "", fmt.Errorf("this machine has %d processor core; a contribution runs a long time and the turn is bounded, so a single core is too little. "+
			"Use a machine with 2 or more cores, or pass --skip-machine-check if you know it will fit", n)
	case n < 4:
		return fmt.Sprintf("note: this machine has %d cores; a contribution runs a long time on it: keep it plugged in and awake and close other programs", n), nil
	}
	return "", nil
}

// parseMeminfo reads MemTotal and MemAvailable (kB) from the text of /proc/meminfo, in bytes.
func parseMeminfo(s string) (total, available uint64, err error) {
	for _, line := range strings.Split(s, "\n") {
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		v, perr := strconv.ParseUint(f[1], 10, 64)
		if perr != nil {
			continue
		}
		switch f[0] {
		case "MemTotal:":
			total = v << 10
		case "MemAvailable:":
			available = v << 10
		}
	}
	if total == 0 {
		return 0, 0, errors.New("no MemTotal in meminfo")
	}
	return total, available, nil
}

// cgroupLimit: the memory limit a container puts on the process (cgroup v2 memory.max, or v1 memory.limit_in_bytes), 0 when there is none ("max" or an
// absurdly large number, which is how an unlimited v1 cgroup reads).
func cgroupLimit(s string) uint64 {
	s = strings.TrimSpace(s)
	if s == "" || s == "max" {
		return 0
	}
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil || v >= 1<<60 {
		return 0
	}
	return v
}
