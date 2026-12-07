# TacitBlocks v2: the staging ground as one chain (draft 3)

Draft for the core team, 2026-12-07. Facts about the live chain are from `contracts/src/TacitBlocks.sol` and
`contracts/sp1/confidential/tacit-block/common` on `origin/main`; the rest is design. Code: `contracts/starfish/src/TacitBlocksV2.sol`
(the landing contract), `contracts/starfish/block` (the block program, `tacit-block-v2`) and `contracts/starfish/spend` (the spend
relation, `tacit-spend-v2`).

## What it is

Private ETH, TAC, DAI and wstETH notes on Ethereum, spent within the chain or exited, with no BN254 anywhere in the path. Every
asset has a share pool, as the live chain's TAC does: a note counts shares of its asset's pool, every spend of notes gives the
holders a fee worth at least the asset's least, and every exit leaves 10 bps, so holders earn by holding. What a spend's fee is
worth above the least is a tip for whoever builds its block (the leader, who pays the gas). Users opt in; the live chain stays as
it is.

## Why blocks

A hash-based proof check costs millions of gas on Ethereum today, whatever it proves. One block proof covers every spend in the
block, so the check is shared, and the leader pays it; spends pay the holders their least fee and the leader whatever they add
above it.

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
   every block cannot freeze funds and the hash leg cannot be dropped while it works (a block landing cancels a scheduled drop of
   the first verifier, so a later stall needs a fresh schedule and its notice). One verifier always stays. It can never add
   one or point at other code.
2. **Four assets, fixed, each a share pool.** ETH is asset 1, TAC 2, DAI 3 and wstETH 4, in the contract and in the circuit (no
   listing); all have 18 decimals, and one value unit is 1e-8 of a token. Every asset's notes count shares of its own pool, the live
   chain's TAC pool for each: a deposit buys shares at the rate before its block, an exit pays at most their worth less 10 bps, and
   a spend of notes pays a fee in shares worth at least the asset's least at that rate (`MIN_FEE`: 0.00001 ETH, 0.002 TAC, 0.02 DAI,
   0.00001 wstETH). The fee's shares end, so what they are worth up to the least stays in the pool for the holders. What they are
   worth above it is a tip, rounded down spend by spend: the block pays each asset's tips as one exit to the address it names beside
   its time (word 12), or leaves them in the pool where it names none. A deposit alone has no least, so its whole fee is a tip. Each
   rate counts a few dollars' worth of pool and shares that no note holds (`VIRTUAL`: 0.001 ETH or wstETH, 1 TAC or DAI), so no
   deposit or burn sets a share's price alone; the part of every fee those shares earn stays in the pool for good, so it is kept
   small. The
   least fees, the exit fee and `VIRTUAL` are written down in one place in the block program.
3. **Deposits name their spend by its body hash.** `deposit(asset, shareCount, amount, body, refund)`, every one naming the shares
   it buys: ETH by value, TAC, DAI and wstETH by transfer (all of it must arrive, so a token that keeps part of a transfer is
   refused); `refund` (not the caller) gets a reclaim, so a deposit box or an exit escrow can deposit for someone.
4. **A cap per asset** (`ETH_CAP`, `TAC_CAP`, `DAI_CAP`, `WSTETH_CAP`, immutable) on what the chain answers for, its notes and its
   pending deposits (what is sent to the contract otherwise counts for nothing): the first deployment can be pocket change, so
   whatever a broken verifier could reach is bounded, and a later deployment can drop the cap. Whatever the cap, an asset's notes and
   pending deposits stay within u64 value units, the block program's counts, and a deposit must buy its shares at the rate when it
   is made (one the rate has since passed goes back at once).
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

## Public words (15, all 32-byte)

| # | Word |
|---|---|
| 0, 1 | state before, after |
| 2, 3 | note root before, after |
| 4 | outputs list hash (leaf ‖ memo hash) |
| 5 | nullifiers list hash |
| 6 | anchors list hash (roots older than the recent 32) |
| 7 | deposits list hash: asset ‖ shares ‖ body ‖ amount (128 B) |
| 8 | exits list hash: asset ‖ amount ‖ address (96 B), the tips among them |
| 9 | the spend relation's id (`SPEND_VK`) |
| 10, 11 | queue position after, queue hash there |
| 12 | 4 zero bytes, who the block's tips are paid to (20 bytes), the block time |
| 13 | ETH pool, ETH shares, TAC pool, TAC shares (u64 each) |
| 14 | DAI pool, DAI shares, wstETH pool, wstETH shares (u64 each) |

The state ends with the same eight counts in the same order. The contract holds every asset's pool to the value it keeps for that
asset's notes (`inChain`), so a block that says otherwise of any asset does not land.

## Forced spends

A fixed header the contract reads, ahead of the opaque proof: `anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit)
‖ [shares (8) ‖ amount (8) ‖ body (32)]`, then the spend's 10 public values, the proof (u32 length, bytes), a memo per output slot
and the rest of its body. The block program takes a spend whose proof verifies and whose header matches it, and passes over anything
else, so no entry can make a block unlandable. Only a deposit's refund address may queue the spend that takes it in. A spend proof
is at most about 116 KB, so a forced spend is one ordinary transaction (`MAX_FORCED_LEN` = 128 KB, the mempool's limit).

**Reviewed before an audit (12-07).** An outside-the-code review of the contracts found, among others, that one forced TAC deposit
past u64 would have made every later block unprovable; that an entry posted while a block was proven could make it late; and that
a drop of the first verifier once scheduled stayed armed. Fixed: the block program passes over an entry that would carry its
asset's pool or shares past u64, and the contract keeps every asset within u64 value units; an entry is overdue by the block's own
time; a landing cancels a scheduled drop of the first verifier; the block names who its tips are paid to; the proofs are checked
after everything cheaper; a stale deposit is refused when made; boxes complete only until their deadline. `switchTac` must be
sent privately (a forged TAC deposit placed just ahead of it would be switched too).

## The block program (`contracts/starfish/block`)

Forked from the live `tacit-block-common`; depends only on `sha2`. It is generic over `Relation` (the proof check, what a
canonical digest is, the note tree's node hash and empty roots). A spend's 10 public values: note root (zero for no inputs), body
hash, asset, two nullifiers, two output leaves, and the deposit, exit and fee values, all counting shares of the asset's pool. The
program checks the body, the anchor, the fee (for a spend of notes at least the asset's least, at the rate before the block), the
deposit and exit amounts (at that rate, less 10 bps on exit), that no key is spent twice, and moves the trees, the queue and each
asset's pool by its own spends alone. The pricing is checked u128 arithmetic: a fee whose worth overflows refuses its spend, and a
queued spend that would carry its asset's pool or shares past u64 is passed over.

The body binds the chain, the asset, the output leaves, the three values, each output's memo hash, the exit address, the amounts
that cross the edge and the spender's salt. A deposit names the body hash, so it names its whole spend; its nullifier is
SHA-256("tacit-v2-deposit-nf" ‖ body). The body hash is SHA-256 with the top two bits of each 4-byte word cleared, so it is eight
values of a 31-bit field.

**Checked against the contract.** The crate's test `fixture` builds two blocks (deposits in all four assets, the ETH and wstETH ones
forced through the queue, junk in the queue; then exits and transfers in ETH, TAC and DAI, some paying the least fee and some
tipping the leader the block names, a wstETH exit forced through the queue, a queued double spend passed over) and writes
`contracts/starfish/test/fixtures/tacit-blocks-v2.json`; `TacitBlocksV2Fixture.t.sol` lands both on the contract and checks the
state, every asset's pool, what the contract holds of each, the tips and every payout. Either side drifting breaks one of the two.
A seeded run of a few hundred random blocks (deposits, sends and exits in every asset, some queued, tips paid or kept, then every
note that can pay its way out exiting) checks after each block, in each asset, that the pool is at least the shares, the rate never
falls, the shares are the notes' and the pool is what came in less what went out.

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

The challenge field is KoalaBear's quintic extension (X^5 + X^2 - 1) and FRI runs at blowup 64 with 30 queries and 20 bits of query
grinding: **109 bits proven and 128 conjectured** as Plonky3's own calculator (`p3-security`) counts them for this AIR (the
`security_bits` test prints the sweep). The quartic extension caps near 90 proven bits whatever the other parameters, and the
previous setting (quartic, blowup 8, 28 queries, 16 bits) gave 57 proven. More queries would buy more, but a spend proof must stay
under about 120 KB so that a forced spend fits one ordinary transaction.

Measured on a rented box (2016 Xeon, no SHA extensions): a spend proof is **112-116 KB**, proves in **0.5-1.0 s** and verifies in
about **1 ms**.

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

**Open:** Plonky3 marks `p3-poseidon2-air` for removal in a future release; the relation pins the revision and would carry its own
copy of those constraints after that.
## The block verifiers (open)

The set is two legs, every one of which must accept each block:

- **The hash leg, Ziren (`ZirenBlockVerifier`).** Ziren's compact shrink of the block program (`contracts/starfish/ziren-block`):
  Keccak commitments, no curve anywhere, checked by the Solidity verifier ZKM's OPSuccinct repository generates for one program
  (`contracts/ziren-shrink-verifier`, which fixes the program's key), against SHA-256 of the fifteen words. The public pairing that
  works today is Ziren `d1932fd9` (the commit OPSuccinct's lockfile pins; its branch was merged and deleted, the commit is still
  fetchable) with OPSuccinct `f7fcb14`; both lock ZKM's Plonky3 fork at `5ccd557f`. **Measured for the block program** on a local
  Osaka node that enforces the 16,777,216-gas transaction cap: the generated verifier accepts a block's compact shrink in one
  transaction for **13,773,779 gas** (207 KB packet) or **13,648,933 gas** with the zero-run, hash-dictionary transport (182 KB),
  82% of the cap; its 49 contracts deploy for **144.5M gas** over 46 transactions. The packet is over the 128 KB mempool limit, so the
  leader sends blocks to builders directly. Proving on CPU (34 cores, 2016 Xeon): a 1-spend block's compressed proof 809 s and 48 GB,
  its compact shrink 720 s; the GPU prover (a Docker image, 24 GB of VRAM, compute capability 8.6 or more) is what a leader runs.
  Ziren's main branch has since merged the suite-configurable compact shrinker (the 2.1 code); ZKM says a generated verifier for it
  exists, and offered to prioritize zero-knowledge for the shrink (their open PR #586, a hiding WHIR opening): the shrink proof is
  posted with every block and, without it, opens values of the block program's trace, which holds what the sorted lists hide (which
  nullifiers and outputs came from one spend, bodies, salts). The SP1 leg ends in Groth16, which is zero-knowledge.

**Landed end to end** (`contracts/starfish/e2e`): on a local Osaka node with the transaction cap, a block proven by both zkVMs landed
on `TacitBlocksV2` with both verifiers real (the generated Ziren verifier and SP1's v6.1.0 Groth16 verifier) for **14,334,295 gas**
(raw packet) and moved the contract to the state the block program computes. At 0.1 gwei that is about 0.0014 ETH a block.
- **The SP1 leg (`SP1BlockVerifier`).** The live chain's path: SP1's on-chain verifier against the block program it pins
  (`contracts/starfish/sp1-block`). It keeps v2 no weaker than the live chain while the hash leg is new.

Rollout:

1. **Pocket change:** a deployment with a cap, so a broken verifier reaches little.
2. **Full:** a deployment with {Ziren compact shrink, SP1} and no cap, once the hash leg's verifier is checked; users move by
   exiting into it. Later, drop SP1 (7 days' notice) for a hash-only chain.
## Moving in: deposit boxes (`TacitV2Boxes`)

A counterfactual address per deposit: its address fixes the deposit record (asset, shares, amount, body hash), the refund address
and a deadline. Anything can pay it with a plain transfer: an exit from the live chain, a withdrawal from the v1 pool, the pay pool
or Tornado, an exchange withdrawal. Anyone then completes it into v2 as exactly that deposit until its deadline, or after it it pays its
refund address back. A holder moves from the live chain by spending there with an exit to its box; the v2 spend that takes the
deposit in goes to the leader or the queue as any other. No owner and no admin function.

## The SP1 leg (`SP1BlockVerifier`)

The live path as one verifier of the set: SP1's on-chain verifier against the one block program it pins. Both legs run the same
block program (`tacit_block_v2::run` with the spend relation), so they prove the same fifteen words of the same block.
## Cost inside a zkVM

Real blocks of real spend proofs (`tacit_spend_v2::bench::blocks`: n ETH deposits, then n spends of those notes), each zkVM's output
checked against the block program run natively, with the relation above:

| Block | SP1 6.10 (instructions) | Ziren `d1932fd9` (cycles) |
|---|---|---|
| 1 spend | 11.4M | 12.0M |
| 4 spends | 42.2M | 42.2M |
| 16 spends | 165.7M | 162.8M |

About 10M per spend in either, plus 1-2M per block. On the way here: a spend cost 90M in SP1 before the vendored sizing; with
Keccak commitments Ziren (which has a Keccak sponge but no bare permutation) spent 29M per spend and 75M per block.
## The leader (to build)

What one block takes, as the end-to-end run did it by hand (`contracts/starfish/e2e`):

1. **Take spends.** A spend arrives as its public values, proof, data and memos; the leader checks it natively (the relation's
   verify, about 2 ms, and the block program's `effects` against the current state) and holds it.
2. **Build the block.** Up to about 45 of its own spends (the transaction cap; the largest tips first), then the contract's queue
   entries it must reach (`force` payloads, with `members` answers from its full nullifier tree), `plan` for the nullifier witnesses,
   and the `BlockIn` bytes. The note tree and the nullifier tree are kept in full (the bench's `Chain` is the shape of it).
3. **Prove both legs from the same bytes.** SP1 to Groth16 (the live chain's GPU prover); Ziren compressed then compact shrink on
   Ziren's GPU prover (Docker, 24 GB of VRAM, compute capability 8.6 or more), the packet in the zero-run transport. A block's words
   do not depend on the spend proofs' blinding, so the two provers can run in parallel.
4. **Land.** `land(words, [ziren packet, sp1 proof], lists)` sent to builders directly (about 200 KB, over the mempool's limit), in
   the leader's turn (`TacitSeats`, as the live chain) or after the window; rebuild on a state change.
5. **Publish.** The lists and memos are the calldata; indexers and wallets rebuild from it. Nothing else is published.

Measured so far: a spend checks natively in about 2 ms and proves in a wallet in about 1 s (WebAssembly with SIMD); one block costs
about 14.3M gas whatever its size.

## Not yet

Zero-knowledge for Ziren's shrink (ZKM's PR #586); real proving times and multi-shard blocks on Ziren's GPU prover (it runs in
Docker, which the rented box lacks; a two-deposit block did not prove on the CPU prover there); the leader's host and node for v2; private moves in from the live chain (exit through a box until
then); the wallet's prover (WASM); the security parameters.
