# TacitBlocks v2: what each part is trusted for

A block lands only if every verifier of the set accepts it. At launch the set is two legs, the Ziren leg (hash-based) and the SP1
leg (Groth16 over BN254), each pinned to one block program. This page says, for each part, what breaks if that part alone is wrong.

## The table

| Part | Trusted for | If it alone is wrong |
|---|---|---|
| Spend relation (`spend`, hash-based AIR) | A spend proof shows the spender owns the notes, the nullifiers are theirs, and values balance | The block program accepts a bad spend; both legs prove it faithfully. **Soundness rests on it.** Checked by the relation's tests, and the malformed corpus; formal verification (S1) is in progress, status in `fv/RESULTS.md` |
| Block program (`block`) | Applies only valid spends, conserves every pool, refuses double spends, honours caps, the queue and fees | Both legs prove the wrong rule. **Soundness rests on it.** Checked by unit, property and replay tests against the contract; formal verification (B1 to B6) is in progress, status in `fv/RESULTS.md` |
| Ziren leg (`ZirenBlockVerifier`, the streaming verifier of our Ziren fork's compact shrink) | The block program ran on this input and committed these public values | A forger still needs a valid SP1 proof too. Privacy: the route posts a plain proof of a recursion program that checks the block's zero-knowledge proof, which is meant to reveal nothing beyond the block's result (that rests on the hiding of the wrap, `docs/V2-AUDIT-GUIDE.md` section 5); Ziren's compact shrink of the block itself is never posted, since it could show how a block's spends link (never keys, note secrets or memos) |
| SP1 leg (`SP1BlockVerifier`, `SP1VerifierPraxis`, the Praxis ceremony key) | The same statement, independently | A forger still needs a valid Ziren proof too. A quantum computer or the ceremony's toxic waste breaks this leg alone |
| Both legs together | Block validity | A forged block needs a flaw in each leg at once. Neither leg alone is trusted with funds |
| `TacitBlocksV2` | Holds funds; pays exits and reclaims only as landed words and lists say; enforces the queue, the escape run, caps, drops and the exodus | Funds are at risk directly. Checked by unit, fuzz, invariant, replay and fork tests; formal verification (C1 to C13, P2) is in progress, status in `fv/RESULTS.md` |
| `TacitV2Hasher` | The exodus's Poseidon2 and the nullifier tree's compression, matching the relation | An exodus could pay a note that is not one, or refuse one that is. Pinned by code hash; vectors from the Rust crates |
| `TacitV2Boxes`, `TacitV2Zap` | Move funds in on the owner's signature only | A deposit in flight could be misdirected. Neither holds funds between calls |
| `TacitSeatsV2` | Whose turn it is to land (the mainnet default); holds the TAC staked for seats | Liveness only for the chain: `land` asks `turn()` only within `WINDOW` of the last landing and while the queue is not backlogged, so a wrong or reverting turn delays each block by at most `WINDOW` (at most a day). Its own funds are the stakers' TAC: a bug in `join`, `leave` or `claim` could lock or misdirect staked TAC, never the chain's notes or deposits |
| `FixedTurns` | Whose turn it is to land (test deployments) | Liveness only: anyone may land once a queued entry waits past the window |
| Leader and node | Liveness and fees | Nothing on soundness: every block is checked on chain. A leader can delay, and halting the chain to pass a forced spend over runs into the exodus after three passes |
| Wallet | Keys, proofs, memo encryption | A wallet bug can lose or expose that user's notes, never another's |
| solc 0.8.39 (via-IR, optimizer), the EVM, Ethereum consensus | Everything on chain | Out of scope: trusted base |

## Post-quantum standing

What follows says which parts are hash-based or hybrid. It is **not** a proven post-quantum level and not a NIST category: two
independent external reviews (9 December 2026) found that the quantum proof for the Ziren leg is incomplete (whole-tree quantum
extraction, recursion composition, quantum Fiat-Shamir for the duplex, a PRG hybrid for the masks). The challenge field is a
degree-5 extension. See `docs/QUANTUM-STATUS.md`.

- **Spends:** hash-based proofs. Owner keys and nullifiers are hashes of the wallet's secrets. The owner key is
  `compress(bind_hash, nk)`: the exodus's `bind` reveals the bind key and the nullifier key, never the spend key, so a revealed bind
  spends nothing (`a_revealed_bind_key_spends_nothing` in `spend` and `wallet`). It does let anyone derive the nullifiers of that
  wallet's notes on that deployment, which links its spends there. Keys are per deployment (`Keys::for_chain` in `wallet/src/keys.rs`), so a
  `bind` reveals no key of any other deployment (`keys_revealed_on_one_deployment_bind_nothing_on_another` in `wallet`).
- **Memos:** ML-KEM-768 together with a classical key; reading one takes breaking both.
- **Blocks:** the Ziren leg is hash-based, with no known quantum attack and no proven quantum level; the SP1 leg is not post-quantum.
  With both required, a quantum computer alone cannot forge a block. The post-quantum statement covers the Ziren leg only and assumes
  the SP1 leg is dropped (`scheduleDrop(1)`, then `drop()` after 7 days, by a classical governance multisig); that leaves a chain
  resting on hash-based proofs. Wallet-signature accounts, reused deposit boxes, classical transport and any Ziren proof that is not
  the zero-knowledge fork are outside the claim.
- **Exodus:** hashes only; no proof system at all.

## What the pins cover

The deploy script checks each contract's code hash against `programs/pins.json`, and each leg's program key is fixed in its
verifier. `programs/pins.sh` rebuilds both block programs from source and reproduces the keys, so anyone can check that the deployed
verifiers check exactly this code. `script/verify-pins.sh <rpc url>` compares the deployed contracts with the pins
(`docs/REPRODUCE-BETA.md`, step 2).
