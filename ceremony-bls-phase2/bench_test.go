package ceremony

import (
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/consensys/gnark-crypto/ecc"
	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
	cs "github.com/consensys/gnark/constraint/bls12-381"
	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/frontend/cs/r1cs"
)

// syntheticPhase2 writes a Phase2 file of the domain 2^logN with pkk private-wire keys and no commitment (the wrap circuit's
// shape): distinct points, as a contribution sees them; the work per point does not depend on which point it is.
func syntheticPhase2(t testing.TB, path string, logN int, pkk int) {
	var p mpcsetup.Phase2
	_, _, g1, g2 := curve.Generators()
	p.Parameters.G1.Delta, p.Parameters.G2.Delta = g1, g2
	base := make([]curve.G1Affine, 1024)
	for i := range base {
		base[i].ScalarMultiplication(&g1, big.NewInt(int64(i+2)))
	}
	fill := func(n int) []curve.G1Affine {
		s := make([]curve.G1Affine, n)
		for i := range s {
			s[i] = base[i%len(base)]
		}
		return s
	}
	p.Parameters.G1.Z = fill(1<<logN - 1)
	p.Parameters.G1.PKK = fill(pkk)
	p.Parameters.G1.SigmaCKK = [][]curve.G1Affine{}
	p.Parameters.G2.Sigma = []curve.G2Affine{}
	p.Sigmas = []cmpc.UpdateProof{}
	if _, err := Write(&p, path); err != nil {
		t.Fatal(err)
	}
}

func cpuTime() time.Duration {
	var ru syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &ru)
	return time.Duration(ru.Utime.Nano() + ru.Stime.Nano())
}

func maxRSS() int64 {
	var ru syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &ru)
	if runtime.GOOS == "darwin" {
		return ru.Maxrss // bytes
	}
	return ru.Maxrss << 10 // kB on Linux
}

// P2_BENCH=<mode>,<logN>,<pkk>[,<dir>] measures one operation in this process (run each mode in its own process: the peak
// memory is the process's). mode: stream (ContributeStream), gnark (Read + Contribute + Write, in memory), vstream (VerifyStream),
// gverify (gnark's Read + Read + Verify); gen first, with a dir, makes the inputs. It prints the time and the process's peak resident memory.
func TestBench(t *testing.T) {
	spec := os.Getenv("P2_BENCH")
	if spec == "" {
		t.Skip("set P2_BENCH=<mode>,<logN>,<pkk>")
	}
	f := strings.Split(spec, ",")
	mode := f[0]
	logN, _ := strconv.Atoi(f[1])
	pkk, _ := strconv.Atoi(f[2])
	dir := t.TempDir()
	if len(f) > 3 {
		dir = f[3]
	}
	in := filepath.Join(dir, fmt.Sprintf("syn-%d-%d", logN, pkk))
	if _, err := os.Stat(in); err != nil {
		syntheticPhase2(t, in, logN, pkk)
	}
	next := in + ".next"
	if mode == "gen" { // the inputs, made in a process of their own so that the measured ones start clean
		if _, err := ContributeStream(in, next, 0); err != nil {
			t.Fatal(err)
		}
		return
	}
	runtime.GC()
	before := maxRSS()
	cpu0 := cpuTime()
	start := time.Now()
	var err error
	switch mode {
	case "stream":
		_, err = ContributeStream(in, filepath.Join(dir, "out"), 0)
	case "gnark":
		_, err = ContributeInMemory(in, filepath.Join(dir, "out"))
	case "vstream":
		err = VerifyStream(in, next, 0)
	case "gverify":
		var p, n *mpcsetup.Phase2
		if p, err = Read(in); err == nil {
			if n, err = Read(next); err == nil {
				err = Verify(p, n)
			}
		}
	default:
		t.Fatalf("mode %q", mode)
	}
	el := time.Since(start)
	cpu := cpuTime() - cpu0
	if err != nil {
		t.Fatal(err)
	}
	sh, size, _ := ReadShape(in)
	pts := sh.Z + sh.PKK
	fmt.Printf("BENCH %s 2^%d pkk=%d points=%d size=%d cores=%d time=%s cpu=%s cpu-per-point=%s peakRSS=%.0fMB (before the run %.0fMB)\n",
		mode, logN, pkk, pts, size, runtime.NumCPU(), el.Round(time.Millisecond), cpu.Round(time.Millisecond), (cpu / time.Duration(pts)).Round(time.Nanosecond),
		float64(maxRSS())/1e6, float64(before)/1e6)
}

// a Poseidon-like circuit (the wrap circuit is mostly Poseidon2): width 3, x⁵ S-boxes, and a mixing layer with constant
// coefficients, so the constraints carry arbitrary coefficients the way the real ones do
type mixCircuit struct {
	In     [3]frontend.Variable
	Out    frontend.Variable `gnark:",public"`
	rounds int
}

func (c *mixCircuit) Define(api frontend.API) error {
	s := c.In
	for r := 0; r < c.rounds; r++ {
		for i := range s {
			x2 := api.Mul(s[i], s[i])
			x4 := api.Mul(x2, x2)
			s[i] = api.Mul(x4, s[i])
		}
		var t [3]frontend.Variable
		for i := range t {
			t[i] = api.Add(api.Mul(s[0], 1000003+r*7+i), api.Mul(s[1], 2000029+r*11+i), api.Mul(s[2], 3000017+r*13+i), r+i)
		}
		s = t
	}
	api.AssertIsEqual(api.Add(s[0], s[1], s[2]), c.Out)
	return nil
}

// P2_INIT_BENCH=<rounds> [P2_INIT_MODE=gnark] times Initialize (the parallel one, or gnark's) on the Poseidon-like circuit (about 9 constraints a round) and prints the peak
// memory of this process, to scale to the wrap circuit.
func TestInitBench(t *testing.T) {
	r, _ := strconv.Atoi(os.Getenv("P2_INIT_BENCH"))
	if r == 0 {
		t.Skip("set P2_INIT_BENCH=<rounds>")
	}
	ccs, err := frontend.Compile(ecc.BLS12_381.ScalarField(), r1cs.NewBuilder, &mixCircuit{rounds: r})
	if err != nil {
		t.Fatal(err)
	}
	n := ecc.NextPowerOfTwo(uint64(ccs.GetNbConstraints()))
	p1 := mpcsetup.NewPhase1(n)
	p1.Contribute()
	commons := p1.Seal([]byte("b"))
	runtime.GC()
	before := maxRSS()
	cpu0 := cpuTime()
	start := time.Now()
	d := t.TempDir()
	initf := Initialize
	if os.Getenv("P2_INIT_MODE") == "gnark" {
		initf = InitializeGnark
	}
	sum, _, err := initf(&commons, ccs.(*cs.R1CS), filepath.Join(d, "p"), filepath.Join(d, "e"))
	if err != nil {
		t.Fatal(err)
	}
	el, cpu := time.Since(start), cpuTime()-cpu0
	sh, size, _ := ReadShape(filepath.Join(d, "p"))
	nb := ccs.GetNbConstraints()
	_, sec, pub := ccs.GetNbVariables()
	fmt.Printf("INIT %s phase2-0 sha256 %s\n", os.Getenv("P2_INIT_MODE"), sum)
	fmt.Printf("INIT constraints=%d domain=%d wires=%d (secret %d public %d) pkk=%d phase2=%dB time=%s cpu=%s per-constraint=%s cpu-per-constraint=%s peakRSS=%.0fMB (before %.0fMB)\n",
		nb, n, ccs.GetNbInternalVariables()+sec+pub, sec, pub, sh.PKK, size, el.Round(time.Millisecond), cpu.Round(time.Millisecond),
		(el / time.Duration(nb)).Round(time.Nanosecond), (cpu / time.Duration(nb)).Round(time.Nanosecond), float64(maxRSS())/1e6, float64(before)/1e6)
}
