# TacitBlocks v2: the staging ground as one chain (W1 contract and W2 block program, draft 2)

Draft for the core team, 2026-12-07. Replaces the per-asset pool plan for the staging ground (that code stays in
`contracts/starfish/` as a fallback with no operator). Facts about the live chain are from `contracts/src/TacitBlocks.sol`
on `origin/main`; the rest is design.

## Why blocks

A hash-based proof check costs about 6-14M gas on Ethereum today, whatever it proves. One block proof covers every spend
in the block, so the check is shared: about 0.3-0.7M gas a spend at 20 spends a block, 60-140k at 100. Every asset on
one chain puts all spends into the same proofs and one anonymity set, so v2 is a single contract holding every asset.

## Kept from the live chain, unchanged in behaviour

Blocks land only on top of the state digest; leader turns (`TacitSeats`) with `WINDOW`, after which anyone may land; the
forced-spend queue (`force`, `FORCE_DELAY`, `MAX_FORCED`, `backlogged`); deposits a depositor reclaims after
`RECLAIM_AFTER`; exits credit `owed` and `withdraw` pays out; every published list checked against a hash in the public
words, in calldata or blobs; `OP_MIGRATE` out to a successor; no owner and no upgrade path.

## Changed

1. **Verifiers: a fixed set with a quorum.** One to four verifier contracts are fixed at deployment, with a quorum `K`.
   `land` takes one proof per verifier it uses and needs at least `K` distinct verifiers to accept (2-of-3 independent
   zkVMs is the target: a soundness bug in one proof system cannot land a block). The ops multisig may disable a verifier
   for good, only while at least `K` stay enabled. It can never add one or point at other code.
2. **Assets.** An asset registry keyed by asset id (`assetOf(token)`, `address(0)` = ETH): token, unit scale (so every
   value fits 64 bits). An id is SHA-256 with its top byte cleared, one value of any field the relation might use. TAC's id
   is fixed, the same on every deployment (SHA-256("tacit-v2-asset" ‖ "TAC"), cleared), so the block program and the
   client circuit know it without a deployment input; TAC cannot be listed a second time. TAC keeps the share model (`pool`/`shares`: fees raise every TAC share). Every other asset is a
   plain value with its own escrow total `inChain[asset]`, so an asset can only ever pay out what was deposited in it.
   Only TAC's total is checked against the program's count (the pool word), because the share rate needs both sides to
   agree; plain assets need no such word, since every spend conserves value per asset and the escrow total caps payouts.
   ETH and TAC are listed at deployment; the ops multisig may list more ERC-20s (not rebasing, not fee-on-transfer).
3. **Fees in TAC.** Every spend pays its fee from a TAC input (the fee leg, enforced by the block program); the fee goes
   to the TAC pool, as on the live chain.
4. **No curve points.** A spend's deposit, exit and fee values are public values of its proof, so there is no commitment
   to open, and a deposit names its spend by the spend's body hash alone. Nothing in the contract is tied to BN254: the
   field checks and the curve check go. The empty note root (fixed by the relation's hash) is a constructor input; the
   nullifier tree is SHA-256 in the block program, so its genesis root is the live chain's constant.
5. **Deposits from anywhere.** `deposit(asset, shareCount, amount, body, refund)`: ERC-20s by transfer, ETH by value;
   `refund` (not the caller) gets a reclaim, so a deposit box or an exit escrow can deposit for someone. Deposit boxes live
   in a separate small contract (`StarfishBoxes`, adapted).
6. **Migration out is asset-aware.** A move publishes `to ‖ asset ‖ item` with `item = SHA-256("tacit-v2-migrate" ‖ to ‖
   asset ‖ note ‖ value)`; totals are per successor and asset, and each total is sent as the block lands.
7. **Retirement.** The ops multisig may name a successor once; from then on deposits are refused, while blocks, exits and
   migrations go on.

## Dropped

Hops into the v1 confidential pool (v1 is being retired), locks and their claims and refunds (the fast bridge's adaptor
swap), the TAC inbox and `sweep`/`giveBack` (replaced by deposit boxes), and every BN254 constant.

## Later (W1b)

Migration in from the live tacit chain: claims of its `OP_MIGRATE` moves under rules R1-R5 (`STARFISH-V2.md`). The
public word for it is reserved below; until then, live-chain holders exit and deposit.

## Public words (19, all 32-byte)

| # | Word | Live chain | v2 |
|---|---|---|---|
| 0 | state before | same | same |
| 1 | state after | same | same |
| 2 | note root before | same | same |
| 3 | note root after | same | same |
| 4 | outputs list hash (tag 1) | same | same |
| 5 | nullifiers list hash (tag 2) | same | same |
| 6 | anchors list hash (tag 3) | same | same |
| 7 | deposits list hash (tag 4) | asset ‖ shares ‖ cx ‖ cy ‖ body ‖ amount (192 B) | asset ‖ shares ‖ body ‖ amount (128 B) |
| 8 | exits list hash (tag 5) | TAC only | any listed asset: asset ‖ amount ‖ address (96 B) |
| 9 | spend relation id | `SPEND_VK` | same role, the hash-based relation's id |
| 10 | queue position after | same | same |
| 11 | queue hash there | same | same |
| 12 | was: hops list hash (tag 6) | hops | **reserved**; zero |
| 13 | was: claims list hash (tag 7) | lock claims | **reserved for W1b** (migration-in claims); zero |
| 14 | block time | same | same |
| 15 | blob commitments hash, or 0 | same | same |
| 16 | migrations list hash (tag 8) | to ‖ item (52 B) | to ‖ asset ‖ item (84 B) |
| 17 | migration totals list hash (tag 9) | to ‖ value (64 B) | to ‖ asset ‖ value (96 B) |
| 18 | TAC pool and shares | same | same |

## Forced spends

The live chain parses the Halo2 spend layout to find the anchor root, asset, deposit and exit. v2 puts what the contract
needs in a fixed header ahead of the opaque proof, so the contract does not depend on the client proof format:
`anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit) ‖ [shares (8) ‖ amount (8) ‖ body (32)] ‖ rest`,
where the rest is the spend's 12 public values ‖ proof length (u32) ‖ proof ‖ a memo for each output slot ‖ the rest of
its body. The block program checks that the header matches the spend it proves and passes over anything else, so no entry
can make a block unlandable: the anchor is the spend's root (zero for a spend of no notes), the asset is the spend's, bit 1
is set exactly when it exits, and a deposit's fields are the record it takes in.

## The block program (W2)

`contracts/starfish/block` (crate `tacit-block-v2`), forked from the live `tacit-block-common`. The state, the nullifier
tree, the note tree's frontier, the forced-spend queue, list hashing, the share rate and the blob path are the live code with
the v2 domains; hops, locks, claims and every BN254 dependency are gone (it needs only `sha2` and `num-bigint`).

**The relation is a parameter.** `Relation` gives the proof check, what a canonical field value is, and the note tree's node
hash and empty roots; its id is public word 9. The relation (W3) is not chosen, so tests use `Sham`, a stand-in that proves
nothing. A spend's 12 public values: note root (zero for no inputs), body hash, asset, three nullifiers, three output leaves,
and the deposit, exit and fee values. Slots 0 and 1 hold the spend's asset; slot 2 is TAC, the fee leg. The relation proves
value balance: for an asset other than TAC, in0 + in1 + deposit = out0 + out1 + exit and in2 = out2 + fee; for TAC, all
three slots together.

**Fees.** Every spend of notes gives the TAC holders a fee of at least 0.002 TAC worth of shares (the live chain's least
fee), from its TAC input; the shares end and the TAC stays, so every share is worth more. A TAC exit or move also pays out at
most its shares' worth less 10 bps, as on the live chain. Any other asset exits at its value. Deposits need no fee, so ETH can
come in before its owner holds TAC, but spending it needs a TAC note.

**The body** binds the chain, the asset, the output leaves, the three values, each output's memo hash, where the exit goes (an
address or a successor and its note), the amounts that cross the edge and the spender's salt. A deposit names the body hash,
so it names its whole spend; its nullifier is SHA-256("tacit-v2-deposit-nf" ‖ body), so no spend takes a deposit twice.

**Checked against the contract.** The crate's test `fixture` builds two blocks (TAC and ETH deposits, one forced through
the queue, junk in the queue, a TAC exit, an ETH exit, an ETH and a TAC move with their fees, a queued double spend passed
over) and writes them to `contracts/starfish/test/fixtures/tacit-blocks-v2.json`; `TacitBlocksV2Fixture.t.sol` lands both
on the contract and checks the state, the pool, every payout and every move. Either side drifting breaks one of the two.

**Not yet:** the zkVM guest for each verifier in the quorum, and the leader's host and node.

## The spend circuit (W3)

`contracts/starfish/circuit` (Noir, `tacit_spend_v2`), for ProveKit (Noir `v1.0.0-beta.26`, Spartan + WHIR, zero-knowledge
witness). It proves the relation the block program assumes (`relation.rs`): each live input is a note in the tree at
`root` owned by whoever knows its secret, with nullifier H(secret, position); each live output is a note of the stated value;
slots 0 and 1 are the spend's asset, slot 2 is TAC; value balances per asset, or over all slots for TAC; empty slots carry
nothing. Values are u64, so no sum nears the field's size.

**Hashes.** Poseidon2 over BN254's scalar field, Noir's permutation (only the field is BN254's; no curve, so nothing rests on
BN254's discrete log). A tree node is Noir's standard two-input sponge, perm([a, b, 0, 2^65])[0]; the owner key, the note key,
the leaf and the nullifier each take one permutation with a tag (1-4) in the capacity element. `block/src/poseidon2.rs` is the
same hash in Rust for the block program; it matches Noir's own test vectors for the permutation and the sponge.

**Checked so far.** `block/src/circuit_tests.rs` builds a spend in Rust (alice's ETH note and TAC note, a send to bob, an
exit, a fee from the TAC note), puts its notes in a tree with the block program's `Notes::append`, and writes
`circuit/Prover.toml`; `nargo execute` accepts it, so the circuit's tree and the block program's are the same. Six altered
witnesses fail with the intended message: an inflated output, an underpaid fee, a spent input hidden behind nullifier 0, an
inflated exit, ETH notes called TAC, a wrong position. **The body is bound by the proof alone** (nothing reads it): ProveKit
hashes the public inputs into its Fiat-Shamir transcript and also checks them against the witness, so a proof made for one body
fails for another.

**Cost note.** ProveKit's verifier evaluates the circuit's R1CS matrices itself (Spartan without a matrix commitment), so
verifying a spend inside the block program costs in proportion to the circuit's size, not only to the proof.
