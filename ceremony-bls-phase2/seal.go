package ceremony

import (
	"errors"
	"fmt"
	"io"
	"os"

	curve "github.com/consensys/gnark-crypto/ecc/bls12-381"
	groth16Impl "github.com/consensys/gnark/backend/groth16/bls12-381"
	mpcsetup "github.com/consensys/gnark/backend/groth16/bls12-381/mpcsetup"
)

// CommonsSize is the exact size of gnark's SrsCommons serialization of the domain n (as ceremony-phase1's seal writes it):
// u64 N, [β]₂, [τⁱ]₁ for 1 ≤ i ≤ 2N-2, [τⁱ]₂ for 1 ≤ i ≤ N-1, [βτⁱ]₁ and [ατⁱ]₁ for 0 ≤ i ≤ N-1.
func CommonsSize(n int64) int64 {
	return 8 + g2Compressed + (2*n-2)*g1Compressed + (n-1)*g2Compressed + 2*n*g1Compressed
}

// SealCommons reads, from the sealed phase-1 file, only what gnark's Phase2.Seal uses of the commons of the domain m (the
// chain's: the file's own or a smaller one, see ReadCommons): the domain (the length of AlphaTau), [α]₁ = AlphaTau[0], [β]₁ =
// BetaTau[0] and [β]₂, which are the same for every domain. The rest of AlphaTau is left zero and BetaTau is one point long, so
// the seal does not hold the gigabytes of commons it never reads.
func SealCommons(path string, m int64) (*mpcsetup.SrsCommons, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	n, err := commonsDomain(f)
	if err != nil {
		return nil, err
	}
	if m < 2 || m&(m-1) != 0 || m > n {
		return nil, fmt.Errorf("the commons are of the domain %d; the chain's domain %d is not a power of two up to it", n, m)
	}
	c := &mpcsetup.SrsCommons{}
	c.G1.AlphaTau = make([]curve.G1Affine, m)
	c.G1.BetaTau = make([]curve.G1Affine, 1)
	betaAt := int64(8+g2Compressed) + (2*n-2)*g1Compressed + (n-1)*g2Compressed
	if err := pointAt(f, 8, &c.G2.Beta); err != nil {
		return nil, err
	}
	if err := pointAt(f, betaAt, &c.G1.BetaTau[0]); err != nil {
		return nil, err
	}
	if err := pointAt(f, betaAt+n*g1Compressed, &c.G1.AlphaTau[0]); err != nil {
		return nil, err
	}
	return c, nil
}

// Seal turns the head into the ceremony's output: gnark's Phase2.Seal (one last contribution derived from the hash of the head
// and the beacon, public randomness announced after the chain closed, so no contributor could have chosen it) with the
// evaluations written by Initialize. It writes the proving key (gnark's WriteDump, the raw form SP1's gnark-ffi loads, or
// WriteTo when compressed) and the verifying key (WriteTo), and returns their SHA-256s.
func Seal(headPath, evalsPath, commonsPath string, beacon []byte, pkOut, vkOut string, compressedPK bool) (pkSHA, vkSHA string, err error) {
	if len(beacon) == 0 {
		return "", "", errors.New("a beacon is needed to seal")
	}
	head, err := Read(headPath)
	if err != nil {
		return "", "", err
	}
	// the chain's domain is the head's (Z holds m-1 points); the commons give it, or a larger one that is cut to it
	commons, err := SealCommons(commonsPath, int64(len(head.Parameters.G1.Z))+1)
	if err != nil {
		return "", "", err
	}
	evals, err := ReadEvals(evalsPath)
	if err != nil {
		return "", "", err
	}
	if len(evals.G1.CKK) != len(head.Parameters.G1.SigmaCKK) {
		return "", "", errors.New("the evaluations and the head have different commitments")
	}
	for i := range evals.G1.CKK {
		if len(evals.G1.CKK[i]) != len(head.Parameters.G1.SigmaCKK[i]) {
			return "", "", errors.New("the evaluations and the head have different commitments")
		}
	}
	pk, vk := head.Seal(commons, evals, beacon)
	return writeKeys(pk.(*groth16Impl.ProvingKey), vk.(*groth16Impl.VerifyingKey), pkOut, vkOut, compressedPK)
}

func writeKeys(pk *groth16Impl.ProvingKey, vk *groth16Impl.VerifyingKey, pkOut, vkOut string, compressedPK bool) (pkSHA, vkSHA string, err error) {
	pkSHA, err = writeAtomic(pkOut, func(w io.Writer) error {
		if compressedPK {
			_, err := pk.WriteTo(w)
			return err
		}
		return pk.WriteDump(w)
	})
	if err != nil {
		return "", "", err
	}
	vkSHA, err = writeAtomic(vkOut, func(w io.Writer) error { _, err := vk.WriteTo(w); return err })
	return pkSHA, vkSHA, err
}
