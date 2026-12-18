# A real Ziren proof, made from the public beta sources

A Ziren proof of a one-spend test block, made on 2026-12-18 from the public `starfish-beta` tags of `z0r0z/Ziren` and `z0r0z/OPSuccinct`
and this repository, following [`docs/REPRODUCE-BETA.md`](../../../../docs/REPRODUCE-BETA.md) step 4. It is for reviewers who want to
rebuild the verifier entry (step 5) without spending about 80 minutes proving first.

| File | What it is |
| --- | --- |
| `b.in` | the block's input (`prove_input bench 1`: a block of one synthetic spend, no real user data) |
| `b.pv` | the block's public values, 0x hex (the `--expect` argument of `prove_input prove`) |
| `shrink/` | what the recursion chain wrote for that block, the `REC_DIR` that `programs/ziren-entry.sh` takes: `application_vk.bin`, `public_values.bin`, `shrink.bin`, `step4.bin` |

SHA-256:

```
4bf5bfc18531c3daf0a0a98de4c72157e93e672679214b6e5c09a56dad8438c6  b.in
17b4d9cc98232367a6216c2fbb861b464955b56c115f3648be5291c550b8d265  b.pv
2ab942184712b36d7945bf47b44526707d5cdeefac432483955de76db889520a  shrink/application_vk.bin
c40f987a3073cd4edda76c655e23c70c1b15fdeca3a9aa74e985f1231c73ee3d  shrink/public_values.bin
43253821dd3f3050865fbf23e8e8a7039313e0e23ad7dfce2b2ca2871f0819a7  shrink/shrink.bin
2955139aea771c3f46faff710f2e06d2fcaa4065bf014d868a5e033903b13e60  shrink/step4.bin
```

Made on one machine with 64 cores (AMD EPYC 7D12) and 252 GB of memory: core and compress proof 836 s (peak 53 GB), zero-knowledge wrap
700 s, steps 4 and 5 (the plain Keccak shrink) 3,502 s.

A proof uses fresh randomness, so yours will differ from these bytes. The entry rebuilt from either is the same: the verifier's code
depends on the proof system's shape, not on one proof.
