package ceremony

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// A contribution streams the file (about 10 GB at 2^25) in blocks on every core, under 1 GB of memory, and is limited by the machine's cores. A
// machine that cannot do it does not fail quickly: it swaps, or computes for an hour, while the client keeps polling, and the line behind it waits for a turn
// that never finishes. So the tool checks the machine before it takes a place in the line.
//
// MinRAM is the least memory the tool will start with, RecommendedRAM what it asks for; both in bytes. MinCores is the fewest logical cores.
var (
	MinRAM         uint64 = 2 << 30
	RecommendedRAM uint64 = 4 << 30
	MinCores              = 4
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
		return "", fmt.Errorf("this machine has %s of memory; a contribution streams the file (about 10 GB at 2^25) a block at a time and stays under 1 GB, but the system around it wants about %s and at least %s. "+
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

// CheckCores judges the number of logical cores. A streamed contribution at 2^25 measured 833 s on 46 cores of an AMD EPYC 7K62 server
// (10.6 core-hours, 712 MB), and it scales with the cores (at 2^22: 525 s on 8, 261 s on 16): about 70 minutes on 8 such cores, two
// and a half hours on 4. The upload must start within 10 hours of the claim, after a 10 GB download, so two cores (often one physical
// core) are too few and four will do.
func CheckCores(n int) (warning string, err error) {
	switch {
	case n < 1:
		return "", nil // unknown
	case n < MinCores:
		return "", fmt.Errorf("this machine has %d processor cores; a contribution is about 10 core-hours and the turn is bounded, so it is too little. "+
			"Use a machine with %d or more cores (a cloud server with 8 costs well under a dollar for the turn), or pass --skip-machine-check if you know it will fit", n, MinCores)
	case n < 8:
		return fmt.Sprintf("note: this machine has %d cores; a contribution runs for hours on it: keep it plugged in and awake and close other programs", n), nil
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
