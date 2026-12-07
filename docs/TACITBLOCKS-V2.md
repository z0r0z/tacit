# TacitBlocks v2: the staging ground as one chain (draft 3)

Draft for the core team, 2026-12-07. Facts about the live chain are from `contracts/src/TacitBlocks.sol` and
`contracts/sp1/confidential/tacit-block/common` on `origin/main`; the rest is design. Code: `contracts/starfish/src/TacitBlocksV2.sol`
(the landing contract), `contracts/starfish/block` (the block program, `tacit-block-v2`), `contracts/starfish/spend` (the spend
relation, `tacit-spend-v2`) and `contracts/starfish/wallet` (the wallet core, `tacit-wallet-v2`).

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
   every block cannot freeze funds and the hash leg cannot be dropped while it works (a block landing cancels a scheduled drop of
   the first verifier, so a later stall needs a fresh schedule and its notice). One verifier always stays. It can never add
   one or point at other code.
2. **Two assets, fixed.** ETH is asset 1 and TAC asset 2, in the contract and in the circuit. No listing.
3. **Deposits name their spend by its body hash.** `deposit(asset, shareCount, amount, body, refund)`: ETH by value, TAC by
   transfer; `refund` (not the caller) gets a reclaim, so a deposit box or an exit escrow can deposit for someone.
4. **A cap per asset** (`ETH_CAP`, `TAC_CAP`, immutable) on what the chain answers for, its notes and its pending deposits (what is
   sent to the contract otherwise counts for nothing): the first deployment can be pocket change, so whatever a broken verifier could
   reach is bounded, and a later deployment can drop the cap. Whatever the cap, an asset's notes and pending deposits stay within u64
   value units, the block program's counts, and a TAC deposit must buy its shares at the rate when it is made.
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
| 12 | who the block's ETH fees are owed to (20 bytes) and the block time |
| 13 | ETH fees (owed to whoever lands the block), TAC pool and shares |

## Forced spends

A fixed header the contract reads, ahead of the opaque proof: `anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit)
‖ [shares (8) ‖ amount (8) ‖ body (32)]`, then the spend's 10 public values, the proof (u32 length, bytes), a memo per output slot
and the rest of its body. The block program takes a spend whose proof verifies and whose header matches it, and passes over anything
else, so no entry can make a block unlandable. Only a deposit's refund address may queue the spend that takes it in. A spend proof
is at most about 116 KB, so a forced spend is one ordinary transaction (`MAX_FORCED_LEN` = 128 KB, the mempool's limit).

**Reviewed before an audit (12-07).** An outside-the-code review of the contracts found, among others, that one forced TAC deposit
past u64 would have made every later block unprovable; that an entry posted while a block was proven could make it late; and that
a drop of the first verifier once scheduled stayed armed. Fixed: the block program passes over an entry that would carry the pool,
the shares or the fees past u64, and the contract keeps every asset within u64 value units; an entry is overdue by the block's own
time; a landing cancels a scheduled drop of the first verifier; the block names who its fees are owed to; the proofs are checked
after everything cheaper; a stale TAC deposit is refused when made; boxes complete only until their deadline. `switchTac` must be
sent privately (a forged TAC deposit placed just ahead of it would be switched too).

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
  (`contracts/ziren-shrink-verifier`, which fixes the program's key), against SHA-256 of the fourteen words. The public pairing that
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
block program (`tacit_block_v2::run` with the spend relation), so they prove the same fourteen words of the same block.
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
2. **Build the block.** Up to about 45 of its own spends (the transaction cap; ETH fees and TAC first), then the contract's queue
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

## The wallet (`contracts/starfish/wallet`)

The wallet core, `tacit-wallet-v2`: keys, the address, memos, scanning and spends, all from one 32-byte seed and the lists blocks
publish. What a wallet stores is a cache: one restored from the seed alone reaches the same notes, positions, paths and spent marks.
Below, prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x).

**Keys.** From the seed:

| Key | Derivation |
|---|---|
| spend secret (8 KoalaBear elements) | prf(seed, "tacit-v2-spend-secret" ‖ 0) ‖ prf(seed, "tacit-v2-spend-secret" ‖ 1), each 8 bytes big-endian mod the prime |
| owner key | `owner_of(secret)`; a note's nullifier is `nullifier(secret, position)` |
| scan key (secp256k1) | prf(seed, "tacit-v2-scan" ‖ 0) ‖ prf(seed, "tacit-v2-scan" ‖ 1) mod (n - 1), plus one |
| ML-KEM-768 key pair | FIPS 203 keygen from d ‖ z = prf(seed, "tacit-v2-kem" ‖ 0) ‖ prf(seed, "tacit-v2-kem" ‖ 1) |
| spend key | prf(seed, "tacit-v2-spend-rand"): every spend's salt and memo randomness |

**Address.** Version (1) ‖ owner key (32) ‖ scan key, compressed (33) ‖ ML-KEM-768 encapsulation key (1,184) ‖ checksum (4), 1,254
bytes, the checksum being SHA-256("tacit-v2-address" ‖ the 1,250 bytes before it)[0..4]; as text, `tacit2:` and the bytes in hex
(2,515 characters). The encapsulation key fixes the size whatever the encoding (base64url would still be 1,672 characters); hex needs
no alphabet table, reads in either case, and in capitals fits a QR code's alphanumeric mode in one symbol, while bech32m's error
detection is designed for strings under 90 characters. Reading an address checks that the owner key is eight canonical elements, the
scan key a curve point other than the identity, and the encapsulation key passes FIPS 203's modulus check. Nothing binds the three
keys to one another, so an address is authenticated as any address is, where it is handed over.

**Memo** (`MEMO_LEN`, 1,152 bytes):

```text
memo  = ML-KEM-768 ciphertext (1,088) ‖ ephemeral secp256k1 key, compressed (33) ‖ value ciphertext (8) ‖ tag (16) ‖ pad (7)
s     = SHA-256("tacit-v2-shared-secret" ‖ ML-KEM shared secret ‖ ECDH point (33) ‖ ephemeral key ‖ recipient's scan key ‖ ciphertext)
value = BE64(value) ⊕ prf(s, "tacit-v2-memo-value")[0..8]
tag   = prf(s, "tacit-v2-memo-tag" ‖ ciphertext ‖ ephemeral key ‖ value ciphertext ‖ pad)[0..16]
rho   = prf(s, "tacit-v2-rho")[0..24], three 8-byte big-endian values mod the prime
```

A memo's randomness is one 32-byte entropy: the ephemeral key is prf(entropy, "tacit-v2-memo-eph" ‖ 0) ‖ prf(entropy,
"tacit-v2-memo-eph" ‖ 1) mod (n - 1), plus one, ML-KEM's m is prf(entropy, "tacit-v2-memo-kem") and the pad prf(entropy,
"tacit-v2-memo-pad")[0..7]. s needs both key exchanges, so a recorder who later breaks secp256k1 still cannot read a memo, work out a
note's rho or tell whom it was for without also breaking ML-KEM. The tag covers every other byte and is checked in constant time; a
memo for someone else and a changed memo fail it alike (ML-KEM's implicit rejection gives a pseudorandom key, not an error). The asset
is not in the memo: the recipient tries each one when it recomputes the leaf. A payment and change to oneself are sealed the same way.
The tests pin fixed vectors (seed 07…07), and `vectors.mjs` reproduces them with noble's secp256k1 and ML-KEM-768.

**A spend's randomness.** k = prf(spend key, "tacit-v2-spend" ‖ chain ‖ asset ‖ input nullifiers ‖ each output's address and value
‖ deposit, exit and fee ‖ destination ‖ amounts ‖ nonce); the salt is prf(k, "tacit-v2-salt") and each memo's entropy prf(k,
"tacit-v2-memo-entropy" ‖ output slot). One spend built twice is the same spend, byte for byte; two different spends share no
randomness.

**Scanning.** Each landed block in order: its leaves, memos, nullifiers and deposit records as the landing contract's calldata carries
them, and the note root its `Landed` event names. The wallet opens every memo; where one opens, it recomputes the leaf for each asset
with its owner key, the value and rho, and a match at output i is its note at the tree's length before the block plus i. It keeps the
tree's frontier and, for each note it owns, a Merkle path that every later append moves (a right sibling the new leaves fall under is
one of the nodes the append computes), so it never stores the tree. A note is spent when its nullifier is published. A block that
does not follow (its root after is not the published one) is refused and changes nothing.

**Building.** Every spend has two outputs, each with a memo:

- send: up to two notes of one asset (the smallest that covers the payment and fee alone, else the two largest), the payment and the
  change, and a fee;
- exit: notes in, the change and a zero-value note out, and the exit to an Ethereum address, paying what its shares pay out at the
  rate;
- deposit: no notes in, the deposit less its fee and a zero-value note out to the wallet, with `deposit(asset, shares, amount, body,
  refund)`'s arguments; a nonce makes each deposit's body new (the least nonce whose body no landed block took in).

Each builder returns a `Draft` that passes the spend crate's `check`; its proof (feature `prove`: the spend crate's prover, the proof
then checked against the spend's public words as the block program checks it) gives the block crate's `SpendIn`, the two memos and the
`forced_payload` bytes, which carry everything and are what a leader or `force` takes.

**Terms.** Each asset's rate (pool, shares) and least fee are inputs: a share pool counts shares at (pool + VIRTUAL) / (shares +
VIRTUAL), a deposit buys at it, an exit pays at it less 10 bps, and a spend of notes gives at least the least fee's worth of shares; a
plain asset counts units one for one. No block lowers a rate, so exits and fees built at the rate a wallet last saw still hold when
they land; a deposit buys with room to spare (`bought`'s slack), and a TAC deposit gone stale goes back from the landing contract at
once. The arithmetic is tested against the block program's at an uneven rate, one unit or share either side.

**Recovery.** Notes, positions, paths and spent marks follow from the seed and the published blocks. A deposit made but not yet taken
in is found from its record (`find_deposit`, over candidate fees and nonces) and its spend rebuilt byte for byte; past those
candidates, its refund address reclaims it after `RECLAIM_AFTER`. What a wallet sent to others is not on the chain in a form it can
read: a memo opens only for its recipient.

**Browser.** Feature `wasm`: wasm-bindgen bindings for keys and the address, scanning, and building and proving, which compile for
`wasm32-unknown-unknown`; proving draws its blinding from `crypto.getRandomValues`.

**Tests.** Memos open for their recipient and for no one else, and any changed byte or length is refused; keys come from the seed
alone and addresses read back, with typos and keys that are no keys refused; the terms are the block program's; every path follows the
tree through appends of every shape; three wallets through three blocks (deposits, a send from two notes, exits, queued entries) each
find exactly their own notes, with paths to the chain's root and the nullifiers the block publishes; a wallet restored from the seed
reaches the same state; one spend builds the same and two share no randomness; every builder's spend passes `check` and the block
program takes it, as its own or from the queue; a pending deposit is rebuilt from its record; and a deposit and a send proven for real
land through the block program with the spend relation.

## Not yet

Zero-knowledge for Ziren's shrink (ZKM's PR #586); real proving times and multi-shard blocks on Ziren's GPU prover (it runs in
Docker, which the rented box lacks; a two-deposit block did not prove on the CPU prover there); the leader's host and node for v2; private moves in from the live chain (exit through a box until
then); the wallet in a browser (its bindings compile for WebAssembly and have not run there); the security parameters.
