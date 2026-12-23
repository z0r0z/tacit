package ceremony

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// A contribution works on the whole 1 GB file in memory (measured: a peak of 3.97 GiB, 6 minutes on 56 cores) and is limited by the machine's cores. A
// machine that cannot do it does not fail quickly: it swaps, or computes for an hour, while the client keeps polling, and the line behind it waits for a turn
// that never finishes. So the tool checks the machine before it takes a place in the line.
//
// MinRAM is the least memory the tool will start with, RecommendedRAM what it asks for; both in bytes. MinCores is the fewest logical cores.
var (
	MinRAM         uint64 = 6 << 30
	RecommendedRAM uint64 = 8 << 30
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
		return "", fmt.Errorf("this machine has %s of memory; a contribution works on the whole 1 GB file in memory (it peaks near 4 GB) and wants about %s, at least %s. "+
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

// CheckCores judges the number of logical cores. Measured on a 2.4 GHz Xeon: 6 minutes on 56 cores, 6.5 on 16, 9.5 on 8, and by the same curve about 15 on 4,
// 27 on 2 and 50 on 1. A turn gives 40 minutes from the claim to the start of the upload, with the download inside it, so one core cannot make it and would
// hold the line for the whole 40 minutes; two can, barely. (A benchmark of the machine's speed was tried and dropped: its reading swung from 24 minutes to
// nearly three hours between two runs on a busy laptop, which is no ground for turning anyone away.)
func CheckCores(n int) (warning string, err error) {
	switch {
	case n < 1:
		return "", nil // unknown
	case n < MinCores:
		return "", fmt.Errorf("this machine has %d processor core; a contribution takes about 50 minutes on one core and a turn gives 40 minutes from the claim to the "+
			"start of the upload, so it would not finish and would hold the line up for everyone. Use a machine with 4 or more cores (a cloud server costs a few cents an "+
			"hour), or pass --skip-machine-check if you know it will fit", n)
	case n < 4:
		return fmt.Sprintf("note: this machine has %d cores; a contribution takes about 25 minutes on 2 or 3 cores (6 to 15 on 4 or more) of a turn of 40 minutes: keep it plugged in and awake and close other programs", n), nil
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
