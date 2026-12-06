# TacitBlocks v2: the staging ground as one chain (draft 3)

Draft for the core team, 2026-12-07. Facts about the live chain are from `contracts/src/TacitBlocks.sol` and
`contracts/sp1/confidential/tacit-block/common` on `origin/main`; the rest is design. Code: `contracts/starfish/src/TacitBlocksV2.sol`
(the landing contract), `contracts/starfish/block` (the block program, `tacit-block-v2`) and `contracts/starfish/spend` (the spend
relation, `tacit-spend-v2`).

## What it is

Private ETH and TAC notes on Ethereum, spent within the chain or exited, with no BN254 anywhere in the path. TAC keeps the live
chain's share pool: every spend of TAC notes gives the holders a fee and every TAC exit leaves 10 bps, so holders earn by holding.
ETH notes are plain values and give the holders nothing: an ETH spend may pay whoever lands its block a fee (the leader, who pays
the gas), and none is required, so a simple replacement for a Tornado-style pool with no protocol fee. Users opt in; the live chain
stays as it is.

## Why blocks

A hash-based proof check costs millions of gas on Ethereum today, whatever it proves. One block proof covers every spend in the
block, so the check is shared, and the leader pays it; ETH spends may pay the leader a fee for it, TAC spends pay the holders.

## Kept from the live chain, unchanged in behaviour

Blocks land only on top of the state digest; leader turns (`TacitSeats`) with `WINDOW`, after which anyone may land; the
forced-spend queue (`force`, `FORCE_DELAY`, `MAX_FORCED`, `backlogged`); deposits a depositor reclaims after `RECLAIM_AFTER`; exits
credit `owed` and `withdraw` pays out; every published list checked against a hash in the public words; the state layout, the
SHA-256 nullifier tree (same genesis root as the live chain), the note tree's frontier, the share rate and its fees; no owner and
no upgrade path.

## Changed

1. **Verifiers: a fixed set, all of which must accept.** One to four verifier contracts are fixed at deployment and every one
   not dropped must accept each block (`proofs[i]` for verifier i). The plan is two: the hash-based leg first (Ziren's compact
   shrink, Keccak) and the live SP1 path second, so a forged block needs both a BN254 break and a flaw in the new verifier, and
   v2 is never weaker than the live chain. The ops multisig may schedule a drop, which takes effect after `DROP_DELAY` (7 days,
   time to leave); the first verifier drops only while no block has landed for `STUCK_AFTER` (7 days), so a verifier that refuses
   every block cannot freeze funds and the hash leg cannot be dropped while it works. One verifier always stays. It can never add
   one or point at other code.
2. **Two assets, fixed.** ETH is asset 1 and TAC asset 2, in the contract and in the circuit. No listing.
3. **Deposits name their spend by its body hash.** `deposit(asset, shareCount, amount, body, refund)`: ETH by value, TAC by
   transfer; `refund` (not the caller) gets a reclaim, so a deposit box or an exit escrow can deposit for someone.
4. **An optional cap per asset** (`ETH_CAP`, `TAC_CAP`, immutable): the first deployment can be pocket change, so whatever a
   broken verifier could reach is bounded, and a later deployment can drop the cap.
5. **Retirement.** The ops multisig may name a successor once; from then on deposits are refused, while blocks and exits go on.
   Users move by exiting into the successor.
6. **The TAC switch.** Once, at once, the ops multisig may switch the chain to a new TAC (`switchTac`): v2 makes a token whose
   whole fixed supply, equal to all the old TAC it holds (notes, credits, pending deposits), is minted to itself, with no mint
   afterwards; from then on every TAC deposit, exit, credit and reclaim is in the new TAC, and the old TAC stays locked in v2 for
   good. It is for a bridge exploit that inflates TAC on Ethereum: TAC that entered before the switch keeps its value, forged TAC
   cannot come in after it. It must be immediate (a notice would let a forger deposit first), it cannot take anything (the new
   TAC is fully backed 1:1), and the DAO and indexers still have to recognize the new TAC.

## Dropped

Hops into the v1 confidential pool, locks and their claims, the TAC inbox and `sweep`, moves to a successor (exit instead), the
blob path, ERC-20 listing, and every BN254 constant.

## Public words (14, all 32-byte)

| # | Word |
|---|---|
| 0, 1 | state before, after |
| 2, 3 | note root before, after |
| 4 | outputs list hash (leaf ‖ memo hash) |
| 5 | nullifiers list hash |
| 6 | anchors list hash (roots older than the recent 32) |
| 7 | deposits list hash: asset ‖ shares ‖ body ‖ amount (128 B) |
| 8 | exits list hash: asset ‖ amount ‖ address (96 B) |
| 9 | the spend relation's id (`SPEND_VK`) |
| 10, 11 | queue position after, queue hash there |
| 12 | block time |
| 13 | ETH fees (owed to whoever lands the block), TAC pool and shares |

## Forced spends

A fixed header the contract reads, ahead of the opaque proof: `anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit)
‖ [shares (8) ‖ amount (8) ‖ body (32)]`, then the spend's 10 public values, the proof (u32 length, bytes), a memo per output slot
and the rest of its body. The block program takes a spend whose proof verifies and whose header matches it, and passes over anything
else, so no entry can make a block unlandable. Only a deposit's refund address may queue the spend that takes it in. A spend proof
is about 88 KB, so a forced spend is one ordinary transaction (`MAX_FORCED_LEN` = 128 KB).

## The block program (`contracts/starfish/block`)

Forked from the live `tacit-block-common`; depends only on `sha2`. It is generic over `Relation` (the proof check, what a
canonical digest is, the note tree's node hash and empty roots). A spend's 10 public values: note root (zero for no inputs), body
hash, asset, two nullifiers, two output leaves, and the deposit, exit and fee values. The program checks the body, the anchor, the
fee (for ETH any amount, owed to whoever lands the block; for a spend of TAC notes at least 0.002 TAC worth of shares, to the holders), the deposit and exit amounts (TAC at the share
rate, less 10 bps on exit; ETH at its value), that no key is spent twice, and moves the trees, the queue and the pool.

The body binds the chain, the asset, the output leaves, the three values, each output's memo hash, the exit address, the amounts
that cross the edge and the spender's salt. A deposit names the body hash, so it names its whole spend; its nullifier is
SHA-256("tacit-v2-deposit-nf" ‖ body). The body hash is SHA-256 with the top two bits of each 4-byte word cleared, so it is eight
values of a 31-bit field.

**Checked against the contract.** The crate's test `fixture` builds two blocks (TAC and ETH deposits, one forced through the queue,
junk in the queue, a TAC exit and a TAC transfer paying fees, a free ETH exit and ETH transfer, a queued double spend passed over)
and writes `contracts/starfish/test/fixtures/tacit-blocks-v2.json`; `TacitBlocksV2Fixture.t.sol` lands both on the contract and
checks the state, the pool, the ETH held and every payout. Either side drifting breaks one of the two.

## The spend relation (`contracts/starfish/spend`)

One Plonky3 AIR over KoalaBear, proven with a hiding FRI commitment (zero-knowledge). Every row is one Poseidon2 permutation
(Plonky3's own Poseidon2 AIR); fixed columns pin each row's role: per input, the owner key from the secret, the leaf, 32 Merkle
steps, the nullifier; per output, its leaf. A leaf is `compress(owner, [rho, asset, value as four 16-bit limbs])`, a nullifier
`compress(secret, [2, position])`. Value balances over the integers: each limb decomposed into bits, sums carried limb by limb.

Measured on a 36-core rented box, Plonky3 `0d80373`: a spend proof is **88 KB**, proves in **79 ms** and verifies in **21 ms**.
A spend-sized proof's verifier runs about 20 million instructions of real work (after a one-time setup a block program would hard
code), against about 650 million for the same spend under ProveKit (BN254 field, Spartan without SPARK, 350-384 KB proofs), which
is why the relation moved off Noir/ProveKit: it is 30-50 times cheaper to check inside a block proof.

Tests: the AIR's permutation is the native one; honest spends hold (ETH transfer with exit, TAC deposit with fee, values that
carry across every limb); the constraints refuse more out than in, an exit beyond the inputs, someone else's note, a spent note
hidden behind a zero nullifier, the wrong position, ETH passed off as TAC, and a value limb past 16 bits; a proof fails against a
changed body, exit or outputs (all public values are absorbed into the transcript), and two proofs of one spend differ (the
blinding comes from the operating system; only the public fixed columns use a fixed seed).

**Open:** the security parameters. The quartic extension gives about 100 bits conjectured but about 69 proven; KoalaBear has
quintic and octic extensions (Ziren 2.1 moved to the quintic for 128 proven bits per component). Plonky3 marks
`p3-poseidon2-air` for removal in a future release; the relation pins the revision and would carry its own copy of those
constraints after that.

## The block verifiers (open)

Ziren 2.1 (ZKM, released December 2026) has no curve anywhere in its proofs, 128 bits per component under proved bounds, and an
opt-in compact shrink that an Ethereum contract checks directly (Keccak). Its Solidity verifier lives in ZKM's zkOP repository and
was measured at 13.6-13.75M gas per proof, 182-207 KB of calldata (over the 128 KB mempool limit, so the leader sends it to
builders directly), on a Ziren branch from before 2.1; the 2.1 verifier is not public yet. The block program is no_std-friendly
Rust (sha2 only) and runs in Ziren or SP1 unchanged; the spend verifier inside it is Plonky3's, pure Rust over a 31-bit field.

Rollout:

1. **Pocket change:** a deployment with a cap, so a broken verifier reaches little.
2. **Full:** a deployment with {Ziren compact shrink, SP1} and no cap, once ZKM's 2.1 verifier is out and checked; users move by
   exiting into it. Later, drop SP1 (7 days' notice) for a hash-only chain.

## Moving in: deposit boxes (`TacitV2Boxes`)

A counterfactual address per deposit: its address fixes the deposit record (asset, shares, amount, body hash), the refund address
and a deadline. Anything can pay it with a plain transfer: an exit from the live chain, a withdrawal from the v1 pool, the pay pool
or Tornado, an exchange withdrawal. Anyone then completes it into v2 as exactly that deposit, or after the deadline it pays its
refund address back. A holder moves from the live chain by spending there with an exit to its box; the v2 spend that takes the
deposit in goes to the leader or the queue as any other. No owner and no admin function.

## The SP1 leg (`SP1BlockVerifier`)

The live path as one verifier of the set: SP1's on-chain verifier against the one block program it pins. The Ziren leg's adapter
waits for ZKM's 2.1 verifier interface.

## Cost inside a zkVM

`contracts/starfish/bench/sp1-verify` verifies a real spend proof inside SP1 6.10's executor: 32.6M instructions to derive the
verifier key (a block program keeps it as a constant) and 93.3M to verify, about 70% of which is Plonky3's symbolic analysis of
the AIR, rerun on every verify; computed once per block (a small Plonky3 change) that leaves about 30M per spend, so a 20-spend
block is about 0.6-0.7B instructions. The same spend under ProveKit would be 200-400M with 256-bit precompiles.

## Not yet

The zkVM guests for the block program (the verifier inside runs, measured above) and ZKM's 2.1 shrink verifier, the Plonky3 change
that computes the AIR analysis once, real block proving times on the house GPUs, the leader's host and node for v2, private moves
in from the live chain (exit through a box until then), the wallet's prover (WASM), and the security parameters.
