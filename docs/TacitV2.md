# V2.0: Starfish: Start

![Tacit v2](https://gist.githubusercontent.com/z0r0z/d262d7ec465ec07309b4373f13b74b6a/raw/starfish.svg?v=2)

## Post-quantum privacy with native yield

Tacit v2 is a multi-asset private pool on Ethereum, built on hash-based proofs and hybrid post-quantum memos with a quantum computer in mind. Every pool earns.

- **Private.** Send to anyone inside the chain, exit to any Ethereum address. No one sees who holds what or who paid whom.
- **Earning.** Every spend and every exit pays into its asset's pool, so every share is worth more over time.
- **Hash-based.** Spends are proven with hashes, and every block carries a hash-based proof beside a classical one.
- **Batched.** A block costs about the same gas however many spends it holds, so the fuller the block, the less each spend pays.
- **Migratory.** The chain can retire to a successor, and notes cross to it privately. That is how v2 keeps pace with new
  cryptography: a proof system can be dropped or replaced without anyone giving up their privacy.

v1 stays exactly as it is. You move to v2 when you choose.

## The problem

A privacy pool is only as private as its crowd. Every holder who stays inside makes everyone else harder to pick out. But money
inside a pool has always sat idle, so people deposit, move what they need to, and leave. The crowd that hides them stays thin.

v2 pays you to stay. Each pool earns from its own traffic: every spend and every exit leaves a fee behind for the holders. The
longer you hold, the more your notes are worth, and the bigger the crowd grows for everyone in it.

## Scope

v2.0 launches with four core assets: ETH, wstETH, DAI and TAC. No issuer can freeze any of them. A token whose issuer can
blacklist an address can't back a private pool honestly, because one call from outside could lock every note in it.

The set is small on purpose, and it is a gas choice as much as a safety one. Every asset is a pool the block program carries and
every block proves, so a tight set keeps each block cheap to prove and cheap to land today. Ethereum's next upgrades make
verification cheaper again: Glamsterdam's gas repricing and the rising block gas limit both lower what a block costs. Later
versions add assets as that headroom arrives, and notes cross to them privately.

Everything else plugs in at the edges. Zaps are small periphery contracts that move funds into and out of the core in one
transaction, and the core never trusts them. Today's zap takes tokens with a permit and turns ETH into wstETH on the way in. The
same pattern reaches all public liquidity: swap any token into a core asset on the way in, or exit straight into a trade or another
protocol on the way out. New routes ship as new periphery contracts, without touching the core or its audit. The core itself has no
owner and no upgrades.

## Safer yield

Most on-chain yield comes from lending your money somewhere else. That ties your savings to another protocol's code, its oracles,
its liquidations and its bad debt, and when any of them fails, the yield goes with it, sometimes the deposit too.

v2 lends nothing. The pool never stakes, lends or deposits anywhere else. Every note is backed one to one by tokens the contract
holds, and the yield is only the fees paid inside the pool. There is no oracle to bend, no position to liquidate, and no outside
protocol whose failure takes the pool down. The only outside code in a pool is its asset.

The wstETH pool earns twice. wstETH already grows with Ethereum staking rewards, and a wstETH note also earns the pool's fees, so
ETH held privately as wstETH collects staking yield and v2's yield at once, without ever leaving your control. The zap turns ETH
into wstETH on the way in.

## Why the incentives line up

- **Staying pays, and staying is what makes it private.** Holders earn from traffic, and each holder who stays is cover for
  everyone else. The pull of yield and the need for a big crowd point the same way.
- **Leaving pays the ones who stay.** Each exit leaves 0.1% with the holders who remain. A rush for the door can't hurt anyone
  still inside, because every note is fully backed and nothing is lent out. It only raises the share price for whoever is left.
- **A share's price never falls.** Fees only ever add to a pool. There is no lending loss, no bad debt and no impermanent loss.
- **Every new user makes everyone's spend cheaper.** A block costs about the same with two spends or sixteen. More traffic means
  fuller blocks, a smaller slice of gas per spend, and more yield for holders.
- **TAC has a job.** Leaders stake TAC for seats and keep the tips from the blocks they land. Tips paid in TAC cost half, which
  makes TAC the cheapest way to use v2, and the protocol's own leader keeps every TAC tip it earns.
- **Leaders compete, users don't wait.** A leader who stalls loses the block: twenty minutes after the last block, anyone may land the
  next one. Owners can force ignored spends in, and a chain that stops for good opens the exodus.

## How it compares

- **No single curve holds it up.** Most privacy pools on Ethereum rest on one Groth16 proof over one elliptic curve, BN254. A v2
  block needs that kind of proof and a hash-based one too, so breaking the curve alone forges nothing.
- **Fees come back to you.** Deposits are free. Exits cost 0.1%, and that 0.1% stays in the pool for its holders, along with a
  small fee on each spend. Railgun charges 0.25% to shield and 0.25% to unshield. Privacy Pools v2 charges no deposit fee on its
  yield pools, keeps a share of their yield, and has withdrawals pay its relayer.

## Notes

You hold notes. A note is a private claim on shares of one asset's pool. Deposits and exits are public where they touch Ethereum;
everything between happens inside the chain, and nothing there links one to the other. Each spend pays a small least fee in shares
and each exit leaves 0.1% behind, both kept by the pool.

## How a block lands

1. Your wallet proves your spend on your device and hands it to the leader's node. Nothing secret leaves the device.
2. The leader gathers waiting spends into a block, proves it twice, once with Ziren and once with SP1, and lands it on Ethereum.
3. The contract accepts the block only if both proofs check, then records the new state and pays out exits.

Leaders take turns, set by TacitSeatsV2: anyone can stake TAC for a seat, and the protocol holds ten standing seats so there is
always a leader. If no block lands for twenty minutes, anyone may land the next one.

### What a block costs

Private blocks with a hash-based proof land directly on Ethereum mainnet, with no rollup or bridge in between. A block is about 18.4M gas,
roughly 0.0018 ETH at 0.1 gwei, shared by every spend inside it. At sixteen spends a block, each pays about 0.000115 ETH. The cost
barely moves as a block fills, so the busier v2 gets, the less each spend pays.

It stays this low because the heavy work happens off chain. A block of any size is proven down to one plain hash-based proof and
one small classical proof, and the chain checks only those two.

The 18.4M is spread over three transactions. Two settle the Ziren proof on its streaming verifier (`begin` and `step`, about 12.8M and
5.1M gas), and `land` checks the SP1 proof and moves the state (449,123 to 1,057,380 gas over the 145 blocks at heights 1 to 145). Each
fits under Ethereum's 16,777,216-gas transaction cap, and the larger calldata, 127,428 bytes, is under the public mempool's 128 KiB
limit. These are measured numbers, from mainnet: the block at height 141 took 12,798,521 + 5,134,250 + 471,062 gas.

## Post-quantum by design

- **Spends:** hash-based proofs, with no known quantum attack.
- **Memos:** ML-KEM-768, the NIST post-quantum standard, together with a classical key. Reading one means breaking both.
- **Blocks:** two proofs, both required. Ziren's is hash-based (Keccak); SP1's is the proof system v1 runs on today. A forger has
  to break SP1 and also find a flaw in the Ziren verifier, so v2 is never weaker than v1, and a quantum computer alone is not
  enough. SP1 can later be dropped on 7 days' notice, leaving a chain that rests on hash-based proofs. This is not a proven quantum
  security level: the complete proof is still open (`docs/QUANTUM-STATUS.md`).
- **Exodus:** hashes only, no proof system at all.

### Private blocks

Ziren is ZKM's zero-knowledge virtual machine, but the compact proof it ships is not zero-knowledge. Posted on chain, it could show
how a block's spends fit together: which deposit funded which outputs, which spend paid which exit, and the amounts. It never shows
keys, note secrets, balances or memos, because every spend proof is zero-knowledge on its own.

Tacit closes that gap with recursion: zero-knowledge inside, plain outside. The block is proven with a zero-knowledge Ziren proof, a
recursion program checks that proof in full, and only a plain proof of the recursion program goes on chain. What's posted is meant
to say nothing about the block beyond its result.

This route runs end to end on real blocks today ([source](https://github.com/z0r0z/Ziren/tree/starfish-beta)).

Each proof leg checks exactly one block program, fixed at deployment. Anyone can rebuild both programs from source and get the same
bytes and keys (`contracts/starfish/programs/pins.sh`, step by step in `docs/REPRODUCE-BETA.md`).

## Guarantees

- **Forced spends.** If the leader ignores your spend, post it to the contract yourself, with an ETH escrow that goes to whoever lands
  the block that reads it (at least `forceFeeNow()`, which follows the base fee between 0.001 and 0.01 ETH). An hour later every block
  must reach it (a block reads at most 4 overdue entries, so a longer backlog takes more blocks). A leader can pass it over only by
  halting the whole chain for a week, in public, and each further pass in a row doubles the halt (14 days, then 28). There is no
  fourth: the exodus opens first. A prover with no competitor could also land a block now and then that reads only the entries ahead
  of yours (a queue of its own junk, each entry paid for in gas), so the chain never halts; that holds your entry no longer than an
  hour plus 30 days plus the time the entries ahead of it are allowed (450 seconds each, at most 335 days), because the exodus opens
  on how long the oldest unreached entry has waited, whatever landed meanwhile.
- **Deposits come back.** A deposit no block takes in returns to its refund address after 7 days. One that no longer fits under
  the cap can be taken back at once.
- **Exodus.** Anyone can freeze the chain once a forced spend has gone unreached for 30 days past its hour and one of these holds:
  the time the entries posted ahead of it are allowed has passed too (450 seconds each, at most 335 days), whether or not other
  blocks landed meanwhile; no block has landed for 8 days; or a leader keeps passing forced spends over. Every note then leaves on
  its own, with no leader and no proof, and the escrow of an entry no block reached is credited back to its poster.
- **No owner, no upgrades.** The ops multisig can do four things:
  - set the deposit caps, at most once an hour;
  - schedule dropping a proof leg, effective after 7 days so anyone who disagrees can leave first (the hash-based leg only from a
    retired chain stuck for 8 days);
  - retire the chain to a successor, once (deposits stop, exits go on);
  - switch to a new TAC, once, if the bridge that mints TAC is ever exploited.

  It can never add a verifier, move funds, or change what a block may do.

## Fees

| | ETH | TAC | DAI | wstETH |
|---|---|---|---|---|
| Least fee per spend | 0.00001 | 0.01 | 0.02 | 0.00001 |
| Deposit | free | free | free | free |
| Exit | 0.1% | 0.1% | 0.1% | 0.1% |

The least fee and the exit fee stay in the pool for holders. Both are fixed in the block program and pinned by the verifiers.

The tip pays the leader, who pays the gas. It is one spend's share of a full block plus 20%, about 0.00016 ETH at 0.1 gwei, quoted
live by the node (`GET /fee`) and payable in the asset you spend. There is no minimum tip, and a tip paid in TAC costs half.

## Caps

v2 opened with a cap on what each pool may hold: 10 ETH, 100,000 TAC, 25,000 DAI and 10 wstETH. The cap limits deposits only;
exits, moves and reclaims always work. The ops multisig can change the caps, at most once an hour. The live value is on the
contract (`capOf`) and the node (`GET /fee`).

## Moving from v1

A deposit box moves notes from v1 into v2 in one step, with nothing to claim by hand. A box also lets anyone pay you with a plain
transfer: they send to your box's address, and one signature from you brings the funds into v2 as your note. The zap handles
one-transaction deposits: tokens with a permit, and ETH turned into wstETH on the way in.

## Contracts

The same address on every chain (CREATE3 through CreateX).

| Contract | Address | Role |
|---|---|---|
| TacitBlocksV2 | `0x000000000000001a8f86d612db457d7c0252a282` | The chain: deposits, blocks, forced spends, exits, caps, exodus |
| TacitV2Zap | `0x0000000000005d6d505cda49ff6c6b2fa23c3632` | One-transaction deposits: tokens with a permit, ETH as wstETH |
| TacitV2Boxes | `0x0000000000004a589ba6e2eda4b4f4909bba600c` | Deposit boxes: move in from v1, or receive with a plain transfer |
| TacitV2Calls | `0x000000000001d6c63b3b5a3013ab50215c407afb` | Exit and call: a spend exits to an escrow whose address fixes the calls to run with the funds (a swap, a zap, a repayment). Public; the core has no hook for it |
| ZirenBlockVerifier | `0x0000000000005e0ddc8e5d477bcda62e21b5f1fc` | Proof leg 1: a block's Ziren proof |
| ZirenShrinkVerifier | `0x000000000001a133bb85ca514d60ef5a62acbeea` | The Ziren proof checker leg 1 calls, streamed in two transactions |
| ZirenStreamGate | `0x0000000000015049bb296f7709d3994b1ec5cd17` | Stops a streaming call early and cheaply when its block can no longer land. Holds nothing; the checker takes the same calls without it |
| SP1BlockVerifier | `0x000000000000d3a9d3c6ca12d444d32e4e42681b` | Proof leg 2: a block's SP1 proof |
| SP1VerifierPraxis | `0x000000000000fa120efbce808fb2e21a1fba21f6` | SP1's Groth16 checker, keyed by Tacit's own setup ceremony (Praxis) |
| TacitSeatsV2 | `0x000000000001c30175a9c8d3f72cd1b756fcd312` | Whose turn it is to land a block: TAC stakers hold seats, the protocol holds ten standing ones |
| TacitV2Hasher | `0x000000000000d60948f04bae9eef705346924947` | The hashes the exodus needs |
| TacitV2Lens | `0x0000000000013d13b17f26ed92c1a145c047ef05` | Advisory read: whether a block could land now. Nothing in the chain reads it |

The Ziren proof checker also uses a WHIR verifier, a closing module and 36 kernel contracts; their addresses and salts are in
`contracts/starfish/script/create3.json`, with the rest of the table. The chain's code hashes and the Ziren program key are in
`contracts/starfish/programs/pins.json`, and `contracts/starfish/script/verify-pins.sh` checks them against these contracts
(`docs/REPRODUCE-BETA.md`).

Stealth payments use Ethereum's standard ERC-5564 Announcer and ERC-6538 registry.

## Where it stands

**Live on Ethereum mainnet** since 16 December 2026 (deploy block 26,645,808), at the addresses above. Blocks land with both real
proofs.

**Formal verification:** Lean proofs about models of the block program and the contract, symbolic checks and fuzzing on the compiled
contract, and planted bugs that the tests catch. Each report states its scope, in
[`fv/RESULTS.md`](https://github.com/z0r0z/tacit/blob/main/contracts/starfish/fv/RESULTS.md). These results are for the contract as
of 8 to 10 December; the beta contract of 16 December changed after them and is not covered by them.

**For reviewers:** start with the [auditors' guide](https://github.com/z0r0z/tacit/blob/main/docs/V2-AUDIT-GUIDE.md) and
[`docs/REPRODUCE-BETA.md`](https://github.com/z0r0z/tacit/blob/main/docs/REPRODUCE-BETA.md), which rebuilds the proof program and
checks the deployed contracts against the source. The researchers' page is
[tacit.finance/starfish/docs/#researchers](https://tacit.finance/starfish/docs/#researchers).
