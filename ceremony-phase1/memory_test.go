package ceremony

import (
	"strings"
	"testing"
)

func TestCheckMemory(t *testing.T) {
	const g = 1 << 30
	for name, tc := range map[string]struct {
		total, avail uint64
		err, warn    bool
	}{
		"unknown size lets it go on":        {0, 0, false, false},
		"4 GB is refused":                   {4 * g, 0, true, false},
		"just under the minimum is refused": {MinRAM - 1, 0, true, false},
		"the minimum goes on with a note":   {MinRAM, 0, false, true},
		"16 GB is refused":                  {16 * g, 12 * g, true, false},
		"48 GB goes on with a note":         {48 * g, 40 * g, false, true},
		"64 GB is enough":                   {64 * g, 50 * g, false, false},
		"64 GB with little free is noted":   {64 * g, 8 * g, false, true},
		"macOS: free memory is not asked":   {64 * g, 0, false, false},
	} {
		warn, err := CheckMemory(tc.total, tc.avail)
		if (err != nil) != tc.err || (warn != "") != tc.warn {
			t.Fatalf("%s: warn %q err %v", name, warn, err)
		}
		if err != nil && !strings.Contains(err.Error(), "--skip-machine-check") {
			t.Fatalf("%s: the refusal names the way past it: %v", name, err)
		}
	}
}

func TestCheckCores(t *testing.T) {
	for name, tc := range map[string]struct {
		n         int
		err, warn bool
	}{
		"unknown goes on":        {0, false, false},
		"one core is refused":    {1, true, false},
		"two cores go on, noted": {2, false, true},
		"three cores are noted":  {3, false, true},
		"four cores are fine":    {4, false, false},
		"sixteen cores are fine": {16, false, false},
	} {
		warn, err := CheckCores(tc.n)
		if (err != nil) != tc.err || (warn != "") != tc.warn {
			t.Fatalf("%s: warn %q err %v", name, warn, err)
		}
		if err != nil && !strings.Contains(err.Error(), "--skip-machine-check") {
			t.Fatalf("%s: the refusal names the way past it: %v", name, err)
		}
	}
}

func TestParseMeminfo(t *testing.T) {
	total, avail, err := parseMeminfo("MemTotal:       16384000 kB\nMemFree:          100000 kB\nMemAvailable:    9000000 kB\nBuffers: 1 kB\n")
	if err != nil || total != 16384000<<10 || avail != 9000000<<10 {
		t.Fatalf("%d %d %v", total, avail, err)
	}
	if _, _, err := parseMeminfo("nonsense\n"); err == nil {
		t.Fatal("no MemTotal is an error")
	}
	if total, avail, err := parseMeminfo("MemTotal: 8000000 kB\n"); err != nil || total == 0 || avail != 0 {
		t.Fatalf("an old kernel has no MemAvailable: %d %d %v", total, avail, err)
	}
}

func TestCgroupLimit(t *testing.T) {
	for in, want := range map[string]uint64{
		"max\n": 0, "": 0, "8589934592\n": 8589934592, "9223372036854771712\n": 0, "junk": 0,
	} {
		if got := cgroupLimit(in); got != want {
			t.Fatalf("%q: %d, want %d", in, got, want)
		}
	}
}

// The machine this runs on can be read, and what it says is believable.
func TestMemoryInfoReadsThisMachine(t *testing.T) {
	total, _, err := MemoryInfo()
	if err != nil {
		t.Skipf("not readable here: %v", err)
	}
	if total < 256<<20 || total > 64<<40 {
		t.Fatalf("an implausible memory size: %d", total)
	}
}
