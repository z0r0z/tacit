# Praxis statement v2: the BLS12-381 key

Version 1 (`ceremony-phase2/STATEMENT.md`) fixed what a lock encrypts to under the BN254 ceremony's Groth16 key. BN254 is
no longer trusted, so both the lock group and the Groth16 statement move to BLS12-381. Version 2 is version 1 with the
changes below; everything not named here (the five public inputs and their order, the kinds, the gate program's role, the
decryptor stack to pin) is as in version 1.

## What changes

| | v1 | v2 |
|---|---|---|
| lock group (`praxis/src/lock.rs`) | BN254 | BLS12-381 |
| Groth16 key | BN254 ceremony key for SP1 v6.1.0's wrap circuit | a Groth16 key for SP1's wrap circuit on BLS12-381 (our port of SP1 v6.2.4, branch `bls12-port`) |
| statement tag | `tacit-praxis-statement-v1` | `tacit-praxis-statement-v2` |
| nonce tag | `tacit-praxis-nonce-v1` | `tacit-praxis-nonce-v2` |
| encoder words (`TABLE4`) | n = 4608 | n = 4864, K = 75, K1 = 152, K2 = 16, c0 = 7 (n must divide q - 1 on BLS12-381; `tests/params.rs` recomputes the paper's conditions) |

`S = "tacit-praxis-statement-v2" ‖ u32 kind ‖ u32 len ‖ params`; the nonce is the first 16 bytes of
`SHA-256("tacit-praxis-nonce-v2" ‖ ciphertext id)`. The public-values digest stays `sha256(S) & (2^253 - 1)` and the
vk root stays SP1 v6.1.0's `0x002f850e…`: the port changes the wrap's outer curve, not the recursion keys. A v1 proof
never opens a v2 lock and the reverse, both by the tags and by the key.

## The key, for now

Until the BLS12-381 ceremony seals (phase 1 at 2^24 from scratch, then phase 2 on the frozen wrap circuit), locks are made
for a single-party **dev** key, labelled as such wherever it is published. Whoever ran the dev setup could open every lock
made for it, so dev-key locks are for testnets only. When the ceremony seals, only the key changes: a new export file, a
new set of locks; the tags, the gate program and the pool stay.
