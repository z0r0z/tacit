// provecheck: make a real Groth16 proof of SP1 v6.1.0's wrapper circuit with the pk in <dir>, using SP1's own prover code and the sample
// witness Succinct ships, and check it with the vk in <dir>. With a second dir, the same proof must be REFUSED by that dir's vk.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/succinctlabs/sp1-recursion-gnark/sp1"
)

func verify(dir string, p sp1.Proof, w sp1.WitnessInput) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	return sp1.VerifyGroth16(dir, p.RawProof, w.VkeyHash, w.CommittedValuesDigest, w.ExitCode, w.VkRoot, w.ProofNonce)
}

func main() {
	dir := os.Args[1]
	data, err := os.ReadFile(dir + "/groth16_witness.json")
	if err != nil {
		panic(err)
	}
	var w sp1.WitnessInput
	if err := json.Unmarshal(data, &w); err != nil {
		panic(err)
	}
	p := sp1.ProveGroth16(dir, dir+"/groth16_witness.json")
	if err := verify(dir, p, w); err != nil {
		fmt.Println("FAIL: the proof does not verify under this dir's vk:", err)
		os.Exit(1)
	}
	fmt.Println("PASS: proof made with", dir, "verifies under its vk")
	if len(os.Args) > 2 {
		if err := verify(os.Args[2], p, w); err == nil {
			fmt.Println("FAIL: the same proof also verifies under the other vk")
			os.Exit(1)
		}
		fmt.Println("PASS: the other vk refuses it")
	}
	out, _ := json.Marshal(p)
	if err := os.WriteFile(dir+"/proof.json", out, 0o644); err != nil {
		panic(err)
	}
}
