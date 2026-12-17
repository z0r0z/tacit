package ceremony

// gnark's Phase2.Initialize (phase2.go, gnark v0.16.5) with its work spread over every core. gnark's runs its main loop (every
// term of every constraint added, scaled by its coefficient, into six per-wire sums) on one goroutine, and the Z vector and the
// per-wire keys after it too: about 12 hours for the wrap circuit's 16 million constraints at the rate measured on a laptop core.
// The values are the same: each sum is the same group element whichever core adds it and in whatever order (gnark-crypto's
// affine addition is the group law in every case: doubling, opposite points, infinity), and every other step is gnark's, in
// gnark's order. initialize_test.go compares the files with gnark's own Initialize, byte for byte.
//
// The main loop: every worker reads every constraint (reading is cheap next to the scalar multiplications) and takes the terms
// of the wires it owns (wire mod workers), so each per-wire sum is made by one worker, in gnark's order. A wire with many terms
// (the constant wire 1 is in most of the constraints of a hash-heavy circuit) would leave its owner working long after the
// others, so such hot wires are split by constraint instead: each worker sums their terms over its own range of constraints
// into small sums of its own, which are added together at the end.

import (
	"errors"
	"fmt"
	"math/big"
	"runtime"
	"slices"
	"sync"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	cmpc "github.com/consensys/gnark-crypto/ecc/bls12-381/mpcsetup"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
	"github.com/consensys/gnark/constraint"
	cs "github.com/consensys/gnark/constraint/bls12-381"
)

// lastHotWires: how many wires the last run split by constraint (for the tests)
var lastHotWires int

// the six sums of one wire
type wireSums struct {
	a, b, bA, aB, c curve.G1Affine
	b2              curve.G2Affine
}

// initializeParallel returns what gnark's Phase2.Initialize leaves in its receiver and returns, computed on workers goroutines
// (workers <= 0: every core).
func initializeParallel(r1cs *cs.R1CS, commons *mpcsetup.SrsCommons, workers int) (*mpcsetup.Phase2, *mpcsetup.Phase2Evaluations, error) {
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	n := len(commons.G1.AlphaTau)
	if n < r1cs.GetNbConstraints() {
		return nil, nil, errors.New("number of constraints is larger than expected")
	}

	accumulateG1 := func(res *curve.G1Affine, t constraint.Term, value *curve.G1Affine) {
		cID := t.CoeffID()
		switch cID {
		case constraint.CoeffIdZero:
			return
		case constraint.CoeffIdOne:
			res.Add(res, value)
		case constraint.CoeffIdMinusOne:
			res.Sub(res, value)
		case constraint.CoeffIdTwo:
			res.Add(res, value).Add(res, value)
		default:
			var tmp curve.G1Affine
			var vBi big.Int
			r1cs.Coefficients[cID].BigInt(&vBi)
			tmp.ScalarMultiplication(value, &vBi)
			res.Add(res, &tmp)
		}
	}
	accumulateG2 := func(res *curve.G2Affine, t constraint.Term, value *curve.G2Affine) {
		cID := t.CoeffID()
		switch cID {
		case constraint.CoeffIdZero:
			return
		case constraint.CoeffIdOne:
			res.Add(res, value)
		case constraint.CoeffIdMinusOne:
			res.Sub(res, value)
		case constraint.CoeffIdTwo:
			res.Add(res, value).Add(res, value)
		default:
			var tmp curve.G2Affine
			var vBi big.Int
			r1cs.Coefficients[cID].BigInt(&vBi)
			tmp.ScalarMultiplication(value, &vBi)
			res.Add(res, &tmp)
		}
	}

	// Lagrange coefficients of [τ...]₁, [τ...]₂, [ατ...]₁, [βτ...]₁
	coeffTau1 := lagrangeCoeffsG1(commons.G1.Tau, n)
	coeffTau2 := lagrangeCoeffsG2(commons.G2.Tau, n)
	coeffAlphaTau1 := lagrangeCoeffsG1(commons.G1.AlphaTau, n)
	coeffBetaTau1 := lagrangeCoeffsG1(commons.G1.BetaTau, n)

	nbInternal, nbSecret, nbPublic := r1cs.GetNbVariables()
	nWires := nbInternal + nbSecret + nbPublic
	var evals mpcsetup.Phase2Evaluations
	commitmentInfo := r1cs.CommitmentInfo.(constraint.Groth16Commitments)
	evals.PublicAndCommitmentCommitted = commitmentInfo.GetPublicAndCommitmentCommitted(commitmentInfo.CommitmentIndexes(), nbPublic)
	evals.G1.A = make([]curve.G1Affine, nWires)
	evals.G1.B = make([]curve.G1Affine, nWires)
	evals.G2.B = make([]curve.G2Affine, nWires)
	bA := make([]curve.G1Affine, nWires)
	aB := make([]curve.G1Affine, nWires)
	C := make([]curve.G1Affine, nWires)

	// hot wires: more terms than a worker's fair share of a wire's worth of work would allow
	count := make([]int, nWires)
	total, nbC := 0, 0
	it := r1cs.GetR1CIterator()
	for c := it.Next(); c != nil; c = it.Next() {
		for _, l := range [][]constraint.Term{c.L, c.R, c.O} {
			for _, t := range l {
				count[t.WireID()]++
				total++
			}
		}
		nbC++
	}
	hotIdx := make([]int32, nWires) // 0: not hot; k+1: hot wire number k
	var hot []int
	if workers > 1 {
		limit := max(64, total/(workers*16))
		for w, k := range count {
			if k > limit {
				hot = append(hot, w)
				hotIdx[w] = int32(len(hot))
			}
		}
	}
	count = nil
	lastHotWires = len(hot)

	var wg sync.WaitGroup
	partial := make([][]wireSums, workers) // per worker, per hot wire
	per := (nbC + workers - 1) / workers
	for w := 0; w < workers; w++ {
		partial[w] = make([]wireSums, len(hot))
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			lo, hi := w*per, min((w+1)*per, nbC)
			mine := partial[w]
			it := r1cs.GetR1CIterator()
			i := 0
			for c := it.Next(); c != nil; c = it.Next() {
				inRange := i >= lo && i < hi
				for _, t := range c.L {
					id := t.WireID()
					if h := hotIdx[id]; h != 0 {
						if inRange {
							accumulateG1(&mine[h-1].a, t, &coeffTau1[i])
							accumulateG1(&mine[h-1].bA, t, &coeffBetaTau1[i])
						}
					} else if id%workers == w {
						accumulateG1(&evals.G1.A[id], t, &coeffTau1[i])
						accumulateG1(&bA[id], t, &coeffBetaTau1[i])
					}
				}
				for _, t := range c.R {
					id := t.WireID()
					if h := hotIdx[id]; h != 0 {
						if inRange {
							accumulateG1(&mine[h-1].b, t, &coeffTau1[i])
							accumulateG2(&mine[h-1].b2, t, &coeffTau2[i])
							accumulateG1(&mine[h-1].aB, t, &coeffAlphaTau1[i])
						}
					} else if id%workers == w {
						accumulateG1(&evals.G1.B[id], t, &coeffTau1[i])
						accumulateG2(&evals.G2.B[id], t, &coeffTau2[i])
						accumulateG1(&aB[id], t, &coeffAlphaTau1[i])
					}
				}
				for _, t := range c.O {
					id := t.WireID()
					if h := hotIdx[id]; h != 0 {
						if inRange {
							accumulateG1(&mine[h-1].c, t, &coeffTau1[i])
						}
					} else if id%workers == w {
						accumulateG1(&C[id], t, &coeffTau1[i])
					}
				}
				i++
			}
		}(w)
	}
	wg.Wait()
	for k, id := range hot {
		for w := 0; w < workers; w++ {
			s := &partial[w][k]
			evals.G1.A[id].Add(&evals.G1.A[id], &s.a)
			bA[id].Add(&bA[id], &s.bA)
			evals.G1.B[id].Add(&evals.G1.B[id], &s.b)
			evals.G2.B[id].Add(&evals.G2.B[id], &s.b2)
			aB[id].Add(&aB[id], &s.aB)
			C[id].Add(&C[id], &s.c)
		}
	}
	partial = nil
	coeffTau1, coeffTau2, coeffAlphaTau1, coeffBetaTau1 = nil, nil, nil, nil

	p := new(mpcsetup.Phase2)
	_, _, g1, g2 := curve.Generators()
	p.Parameters.G1.Delta = g1
	p.Parameters.G2.Delta = g2

	// Z: τⁱ(τⁿ - 1) = τ⁽ⁱ⁺ⁿ⁾ - τⁱ for i ∈ [0, n-2]
	p.Parameters.G1.Z = make([]curve.G1Affine, n)
	parallelFor(n-1, workers, func(start, end int) {
		for i := start; i < end; i++ {
			p.Parameters.G1.Z[i].Sub(&commons.G1.Tau[i+n], &commons.G1.Tau[i])
		}
	})
	bitReverse(p.Parameters.G1.Z)
	p.Parameters.G1.Z = p.Parameters.G1.Z[:n-1]

	commitments := r1cs.CommitmentInfo.(constraint.Groth16Commitments)
	if len(commitments) > maxCommitments {
		return nil, nil, fmt.Errorf("%d commitments: too many", len(commitments))
	}
	evals.G1.CKK = make([][]curve.G1Affine, len(commitments))
	p.Sigmas = make([]cmpc.UpdateProof, len(commitments))
	p.Parameters.G1.SigmaCKK = make([][]curve.G1Affine, len(commitments))
	p.Parameters.G2.Sigma = make([]curve.G2Affine, len(commitments))
	for j := range commitments {
		evals.G1.CKK[j] = make([]curve.G1Affine, 0, len(commitments[j].PrivateCommitted))
		p.Parameters.G2.Sigma[j] = g2
	}
	nbCommitted := 0
	for _, s := range commitments.GetPrivateCommitted() {
		nbCommitted += len(s)
	}

	// βA + αB + C of every wire (δ, γ are still 1), in parallel into bA; then sorted into PKK, VKK and the CKK in gnark's order
	parallelFor(nWires, workers, func(start, end int) {
		for j := start; j < end; j++ {
			var tmp curve.G1Affine
			tmp.Add(&bA[j], &aB[j])
			tmp.Add(&tmp, &C[j])
			bA[j] = tmp
		}
	})
	p.Parameters.G1.PKK = make([]curve.G1Affine, 0, nbInternal+nbSecret-nbCommitted-len(commitments))
	evals.G1.VKK = make([]curve.G1Affine, 0, nbPublic+len(commitments))
	committed := newMergeIterator(commitments.GetPrivateCommitted())
	nbCommitmentsSeen := 0
	for j := 0; j < nWires; j++ {
		tmp := bA[j]
		commitmentIndex := committed.indexIfNext(j)
		isCommitment := nbCommitmentsSeen < len(commitments) && commitments[nbCommitmentsSeen].CommitmentIndex == j
		if commitmentIndex != -1 {
			evals.G1.CKK[commitmentIndex] = append(evals.G1.CKK[commitmentIndex], tmp)
		} else if j < nbPublic || isCommitment {
			evals.G1.VKK = append(evals.G1.VKK, tmp)
		} else {
			p.Parameters.G1.PKK = append(p.Parameters.G1.PKK, tmp)
		}
		if isCommitment {
			nbCommitmentsSeen++
		}
	}
	for j := range commitments {
		p.Parameters.G1.SigmaCKK[j] = slices.Clone(evals.G1.CKK[j])
	}
	p.Challenge = nil
	return p, &evals, nil
}

// mergeIterator: gnark's internal MergeIterator (backend/groth16/internal), which a package outside gnark cannot import:
// it walks the merge of sorted slices.
type mergeIterator struct {
	slices     [][]int
	leastIndex int
}

func newMergeIterator(s [][]int) *mergeIterator {
	res := &mergeIterator{slices: slices.Clone(s)}
	res.findLeast()
	return res
}

func (i *mergeIterator) findLeast() {
	value := int(^uint(0) >> 1)
	i.leastIndex = -1
	for j := range i.slices {
		if len(i.slices[j]) == 0 {
			continue
		}
		if v := i.slices[j][0]; v < value {
			value = v
			i.leastIndex = j
		}
	}
}

// indexIfNext returns the index of the slice and advances when the next value is value; -1 otherwise.
func (i *mergeIterator) indexIfNext(value int) int {
	if i.leastIndex == -1 || i.slices[i.leastIndex][0] != value {
		return -1
	}
	index := i.leastIndex
	i.slices[index] = i.slices[index][1:]
	i.findLeast()
	return index
}
