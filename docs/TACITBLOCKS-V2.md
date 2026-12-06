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
is about 86 KB, so a forced spend is one ordinary transaction (`MAX_FORCED_LEN` = 128 KB).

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

The commitments and the transcript hash with SHA-256: leaves and transcript through the `sha2` crate, Merkle nodes with SHA-256's
compression function (the nullifier tree's `h64`). It is the one hash both block zkVMs run as a precompile (SP1 and Ziren both patch
`sha2`), so a block program checks a spend at about the cost of its arithmetic. The verifier key (the fixed columns' Merkle root) and
the quotient sizing are written down as constants that tests check (`FIXED_COLUMNS_ROOT`, `SIZING`): upstream works both out on every
verify, about 78M zkVM instructions for the sizing alone. Plonky3's `uni-stark` is vendored at `0d80373` with that one addition
(`contracts/starfish/vendor/p3-uni-stark`).

Measured on a rented box: a spend proof is **85-87 KB**, proves in **75-90 ms** and verifies in about **1 ms**.

Tests: the AIR's permutation is the native one; honest spends hold (ETH transfer with exit, TAC deposit with fee, values that
carry across every limb); the constraints refuse more out than in, an exit beyond the inputs, someone else's note, a spent note
hidden behind a zero nullifier, the wrong position, ETH passed off as TAC, and a value limb past 16 bits; a proof fails against a
changed body, exit or outputs (all public values are absorbed into the transcript), and two proofs of one spend differ (the
blinding comes from the operating system; only the public fixed columns use a fixed seed); a proof is read whole (no bytes after it).

**A queued proof cannot stop the chain.** A zkVM guest cannot catch a panic, so a forced spend whose proof made the verifier panic
would make every later block unprovable. A source review of Plonky3's verify path for this configuration found no reachable panic
(the proof's height is pinned to the key before anything depends on its shape), and an ignored test
(`malformed_proofs_are_refused_without_panicking`) mutates honest proofs structurally (every list and option, through JSON) and
byte-wise on every core: about 530,000 mutants across the Keccak and SHA-256 configurations, no panic, none accepted.

**Open:** the security parameters. The quartic extension gives about 100 bits conjectured but about 69 proven; KoalaBear has
quintic and octic extensions (Ziren 2.1 moved to the quintic for 128 proven bits per component). Plonky3 marks
`p3-poseidon2-air` for removal in a future release; the relation pins the revision and would carry its own copy of those
constraints after that.
## The block verifiers (open)

The set is two legs, every one of which must accept each block:

- **The hash leg, Ziren (`ZirenBlockVerifier`).** Ziren's compact shrink of the block program (`contracts/starfish/ziren-block`):
  Keccak commitments, no curve anywhere, checked by the Solidity verifier ZKM's OPSuccinct repository generates for one program
  (`contracts/ziren-shrink-verifier`, which fixes the program's key), against SHA-256 of the fourteen words. The public pairing that
  works today is Ziren `d1932fd9` (the commit OPSuccinct's lockfile pins; its branch was merged and deleted, the commit is still
  fetchable) with OPSuccinct `f7fcb14`; both lock ZKM's Plonky3 fork at `5ccd557f`. OPSuccinct measured **13.6-13.75M gas** per
  proof and a **182-207 KB** packet, which is over the 128 KB mempool limit, so the leader sends blocks to builders directly; the
  modules deploy for about 145M gas over several transactions. Ziren's main branch has since merged the suite-configurable compact
  shrinker (the 2.1 code); a generated verifier for it is not public yet.
- **The SP1 leg (`SP1BlockVerifier`).** The live chain's path: SP1's on-chain verifier against the block program it pins
  (`contracts/starfish/sp1-block`). It keeps v2 no weaker than the live chain while the hash leg is new.

Rollout:

1. **Pocket change:** a deployment with a cap, so a broken verifier reaches little.
2. **Full:** a deployment with {Ziren compact shrink, SP1} and no cap, once the hash leg's verifier is checked; users move by
   exiting into it. Later, drop SP1 (7 days' notice) for a hash-only chain.
## Moving in: deposit boxes (`TacitV2Boxes`)

A counterfactual address per deposit: its address fixes the deposit record (asset, shares, amount, body hash), the refund address
and a deadline. Anything can pay it with a plain transfer: an exit from the live chain, a withdrawal from the v1 pool, the pay pool
or Tornado, an exchange withdrawal. Anyone then completes it into v2 as exactly that deposit, or after the deadline it pays its
refund address back. A holder moves from the live chain by spending there with an exit to its box; the v2 spend that takes the
deposit in goes to the leader or the queue as any other. No owner and no admin function.

## The SP1 leg (`SP1BlockVerifier`)

The live path as one verifier of the set: SP1's on-chain verifier against the one block program it pins. Both legs run the same
block program (`tacit_block_v2::run` with the spend relation), so they prove the same fourteen words of the same block.
## Cost inside a zkVM

Real blocks of real spend proofs (`tacit_spend_v2::bench::blocks`: n ETH deposits, then n spends of those notes), each zkVM's output
checked against the block program run natively:

| Block | SP1 6.10 (instructions) | Ziren `d1932fd9` (cycles) |
|---|---|---|
| 1 spend | 9.1M | 10.8M |
| 4 spends | 32.4M | 37.3M |
| 16 spends | 127.5M | 144M |

About 8M per spend in either, plus 1-2M per block. Before the changes above a spend cost 90M in SP1, and with Keccak commitments
Ziren (which has a Keccak sponge but no bare permutation) spent 29M per spend and 75M per block.
## Not yet

The hash leg end to end: a Ziren proof of a block shrunk, the verifier generated for the block program, deployed and checked on a
local Osaka node, then a block landed on `TacitBlocksV2` with both proofs; real proving times (Ziren's GPU prover runs in Docker,
which the rented box lacks); the leader's host and node for v2; private moves in from the live chain (exit through a box until
then); the wallet's prover (WASM); the security parameters.
