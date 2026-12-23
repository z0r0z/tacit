# Prove with the sealed key, and check the proof

This is the check run before the keys were published (the leading `_` keeps Go from building it as part of the tool).

```sh
git clone --depth 1 --branch v6.1.0 https://github.com/succinctlabs/sp1
cp -r <this folder> sp1/crates/recursion/gnark-ffi/go/provecheck      # main.go, kb.c, cgo.go from this folder
(cd sp1/crates/recursion/gnark-ffi/go && go build -o ~/provecheck ./provecheck)   # Go 1.24 or later, and a C compiler
GROTH16=1 ~/provecheck <tacit dir> [<succinct dir>]
```

`<tacit dir>` holds `groth16_circuit.bin`, `groth16_witness.json` (both from [../../CLOSE.md](../../CLOSE.md)),
`groth16_pk.bin` and `groth16_vk.bin`. With a second folder holding Succinct's `groth16_vk.bin`, the same proof must be
refused by it. It needs about 32 GB of memory and a few minutes.

`solcheck.py <Groth16Verifier.sol> <proof.json> <work dir>` (needs Foundry) checks that the Solidity verifier accepts the
proof written as `<tacit dir>/proof.json`, or `../sample-proof.json`, and refuses it with a changed input.
