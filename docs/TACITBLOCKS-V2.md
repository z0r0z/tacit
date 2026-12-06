# TacitBlocks v2: the staging ground as one chain (W1 design, draft 1)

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
   value fits 64 bits). TAC keeps the share model (`pool`/`shares`: fees raise every TAC share). Every other asset is a
   plain value with its own escrow total `inChain[asset]`, so an asset can only ever pay out what was deposited in it.
   Only TAC's total is checked against the program's count (the pool word), because the share rate needs both sides to
   agree; plain assets need no such word, since every spend conserves value per asset and the escrow total caps payouts.
   ETH and TAC are listed at deployment; the ops multisig may list more ERC-20s (not rebasing, not fee-on-transfer).
3. **Fees in TAC.** Every spend pays its fee from a TAC input (the fee leg, enforced by the block program); the fee goes
   to the TAC pool, as on the live chain.
4. **Hash commitments.** A deposit names its note by a 32-byte hash commitment, not a BabyJubJub point. Nothing in the
   contract is tied to BN254: the field checks and the curve check go, and the empty note root and nullifier genesis root
   (fixed by the relation's hash) become constructor inputs.
5. **Deposits from anywhere.** `deposit(asset, shareCount, amount, commit, body, refund)`: ERC-20s by transfer, ETH by
   value; `refund` (not the caller) gets a reclaim, so a deposit box or an exit escrow can deposit for someone. Deposit
   boxes live in a separate small contract (`StarfishBoxes`, adapted).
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
| 7 | deposits list hash (tag 4) | asset ‖ shares ‖ cx ‖ cy ‖ body ‖ amount (192 B) | asset ‖ shares ‖ commit ‖ body ‖ amount (160 B) |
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
`anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit) ‖ [shares (8) ‖ amount (8) ‖ commit (32) ‖ body (32)]
‖ rest`. The block program checks that the header matches the spend it proves.
