# TacitBlocks v2: the specification

The specification of `TacitBlocksV2`, deployed on Ethereum mainnet on 2026-12-16 (block 26,645,808) at
`0x000000000000001a8f86d612db457d7c0252a282`. Where it and the code differ, the code wins. For a readable walk-through start with
[`V2-README.md`](V2-README.md); every V2 document is listed in [`V2-START-HERE.md`](V2-START-HERE.md); [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md)
rebuilds the proof program and checks the deployed contracts against this source. "The live chain" below is v1's `TacitBlocks`
(`contracts/src/TacitBlocks.sol`, `contracts/sp1/confidential/tacit-block/common` on `main`). Code: `contracts/starfish/src/TacitBlocksV2.sol`
(the landing contract), `contracts/starfish/block` (the block program, `tacit-block-v2`), `contracts/starfish/spend` (the spend
relation, `tacit-spend-v2`) and `contracts/starfish/wallet` (the wallet core, `tacit-wallet-v2`).

The deployed set, with the addresses `contracts/starfish/script/create3.json` fixes:

| Contract | Address |
|---|---|
| `TacitBlocksV2` (the chain) | `0x000000000000001a8f86d612db457d7c0252a282` |
| `TacitSeatsV2` (whose turn it is to land) | `0x000000000001c30175a9c8d3f72cd1b756fcd312` |
| `ZirenBlockVerifier` (verifier 0, the hash leg) | `0x0000000000005e0ddc8e5d477bcda62e21b5f1fc` |
| `SP1BlockVerifier` (verifier 1) | `0x000000000000d3a9d3c6ca12d444d32e4e42681b` |
| `SP1VerifierPraxis` (the Groth16 verifier the SP1 leg calls) | `0x000000000000fa120efbce808fb2e21a1fba21f6` |
| `TacitV2Hasher` (the exodus's hashes) | `0x000000000000d60948f04bae9eef705346924947` |
| `TacitV2Boxes` (deposit boxes) | `0x0000000000004a589ba6e2eda4b4f4909bba600c` |
| `TacitV2Zap` | `0x0000000000005d6d505cda49ff6c6b2fa23c3632` |
| `TacitV2Calls` | `0x000000000001d6c63b3b5a3013ab50215c407afb` |
| `TacitV2Lens` | `0x0000000000013d13b17f26ed92c1a145c047ef05` |
| `ZirenStreamGate` | `0x0000000000015049bb296f7709d3994b1ec5cd17` |

The Ziren leg's own entry contract and its parts are listed under The block verifiers.

The chain was deployed with the ops multisig `0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2` as its governance, `WINDOW` 1,200 seconds,
`FORCE_DELAY` 3,600 seconds, `MIN_FORCED_LEN` 65,536 bytes and `FORCE_FEE` 0.001 ether, and the two verifiers above in that order. The
seats' `house` (the protocol's leader, `0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d`) holds the standing seats.

## What it is

Private ETH, TAC, DAI and wstETH notes on Ethereum, spent within the chain or exited. Every spend proof and every block's first
proof are hash-based; the second block proof, SP1's Groth16 on BN254, is a check beside it that governance may drop (below). Every
asset has a share pool, as the live chain's TAC does: a note counts shares of its asset's pool, every spend of notes gives the
holders a fee worth at least the asset's least, and every exit leaves 10 bps, so holders earn by holding. What a spend's fee is
worth above the least is a tip for whoever builds its block (the leader, who pays the gas). Users opt in; the live chain stays as
it is.

## Why blocks

A hash-based proof check costs more gas on Ethereum than one transaction may spend (16,777,216): the Ziren leg is settled over
several transactions (The block verifiers). One block proof covers every spend in the block, so the check is shared, and the leader
pays it; spends pay the holders their least fee and the leader whatever they add above it.

## Kept from the live chain, unchanged in behaviour

Blocks land only on top of the state digest; leader turns (`TacitSeatsV2`, as the live chain's `TacitSeats`) with `WINDOW`, after
which anyone may land; the forced-spend queue's shape (`force`, `FORCE_DELAY`, `backlogged`; what v2 changes is under Forced
spends); deposits that go back to their refund address after `RECLAIM_AFTER`, by anyone's call (at once once stale); every
published list checked against a hash in the public words; the state layout, the SHA-256 nullifier tree (same genesis root as the
live chain), the note tree's frontier, the share rate and its fees; no upgrade path.

## Changed

1. **Verifiers: a fixed set, all of which must accept.** One to four verifier contracts are fixed at deployment (each has code,
   no two are the same) and every one not dropped must accept each block (`proofs[i]` for verifier i; a dropped verifier's proof is
   ignored). The deployed chain has two: the hash-based leg first (Ziren, index 0) and the SP1 leg second (index 1), so a forged
   block needs both a BN254 break and a flaw in the hash-based verifier. The ops multisig may schedule a drop (`scheduleDrop`,
   `cancelDrop`), which anyone may make (`drop`) from `DROP_DELAY` (7 days, time to leave) after it was scheduled until
   `DROP_GRACE` (30 days) later, when it lapses; scheduling one over another not yet made cancels that one. The first verifier, the hash
   leg, drops only from a chain that is `stuck`: retired, with no block landed for a day past `skipWait` (below; `STUCK_AFTER`, 8
   days, on a first stall) while the oldest entry in the queue no block has reached has been overdue for all of it. The day is the
   escape's: a block that passes the stalling entry over may always land before the hash leg can go. So the drop is a way out on
   the other leg for those already in, never a quiet downgrade of a chain still taking deposits, and an idle chain keeps its hash
   leg however long nothing lands: no landing is not demand left unserved. A block landing cancels a scheduled drop of the first
   verifier, so a later stall needs a fresh schedule and its notice. One verifier always stays. Governance can never add one or
   point at other code.
2. **Four assets, fixed, each a share pool.** ETH is asset 1, TAC 2, DAI 3 and wstETH 4, in the contract and in the circuit (no
   listing); one value unit is 1e10 base units, 1e-8 of a token of 18 decimals. Every asset's notes count shares of its own pool,
   the live chain's TAC pool for each: a deposit buys shares at the rate before its block, an exit pays at most their worth less
   10 bps, and a spend of notes pays a fee in shares worth at least the asset's least at that rate (`MIN_FEE`: 0.00001 ETH, 0.01
   TAC, 0.02 DAI, 0.00001 wstETH). The fee's shares end, so what they are worth up to the least stays in the pool for the holders.
   What they are worth above it is a tip, paid as an exit of that worth (less 10 bps, which stays in the pool, so tipping a fee
   back to oneself is never cheaper than exiting), rounded down spend by spend: the block pays each asset's tips as one exit to the
   address it names beside its time (word 12), or leaves them in the pool where it names none. A deposit alone has no least, so its
   whole fee is a tip. Each rate counts pool and shares that no note holds (`VIRTUAL`: 0.001 ETH or wstETH, 1 TAC or DAI), so
   no deposit or burn sets a share's price alone; the part of every fee those shares earn stays in the pool for good. The least
   fees, the exit fee and `VIRTUAL` are written down in one place in the block program.
3. **Deposits name their spend by its body hash.** `deposit(asset, shareCount, amount, body, refund)`, every one naming the shares
   it buys: ETH by value, TAC, DAI and wstETH by transfer (all of it must arrive, so a token that keeps part of a transfer is
   refused); `refund` (not the caller) gets a reclaim, so a deposit box can deposit for someone. The body must be one a spend can
   have (each 4-byte word below 2^30, as `body_hash` makes it). Neither `refund` nor whom `withdraw` pays is ever the contract
   itself or a token it holds (TAC before and after a switch, DAI, wstETH: its dead ends), which could not pass a payment on, and
   `refund` is never zero (an exit credited to a dead end stays with the chain).
   **A deposit pays what it says and the pool takes in what its shares cost.** The block program checks a deposit pays at least the
   cost of its shares at the rate before the block (`Pool::cost`, their worth rounded up) and adds only that cost to the pool; the
   landing contract works the same cost out from the pool counts of the block it lands on (`_cost`) and pays the rest of what was
   paid to the deposit's refund address as the block lands (`owed` when that payment fails, Payouts below), so a page that asks for
   a little fewer shares than the amount buys (room against a rate that moves) loses nothing: the room comes back. A block that
   takes in a deposit whose amount is below its shares' cost does not land (`Insolvent`).
   A pending deposit is kept by its record (asset, shares, body, amount) and its refund address, so one who copies a pending
   deposit's record makes a deposit of its own and keeps no one out. A landing names, beside the block's deposit records, the
   refund address of the pending deposit it takes in for each (two kept for one record are one spend's: whichever is taken, the
   other goes back to its own refund address), and `force` finds a deposit by its record and the caller as its refund address,
   which is how only that address may queue the spend that takes it in.
4. **A cap per asset** (`caps`, in value units, packed as word 17; `capOf(asset)` reads one) on what the chain holds for the
   asset's notes, its pool (what is sent to the contract otherwise counts for nothing), set at deployment and after by the ops
   multisig (`setCaps`), so a chain can start small and grow without a new deployment. Each block names the caps it takes deposits
   in under (word 17), and the contract holds them to those in force at the block's time (`capsAt`): a change applies to blocks
   timed from it on, and a block timed before it, proven under the caps before (`capsBefore`), still lands. Governance changes them
   at most once in any `TIME_WINDOW` (several in one second count as one), so at most one change falls after any landable block's
   time and every block finds its caps. The block program takes a deposit in only while its pool, counting what comes in to it in
   the block (exits aside), stays within the cap: the builder's own deposits past it refuse its block, and a queued one past it is
   passed over and stays pending, reclaimable. The contract refuses a deposit that could not fit the caps at once, and a landing
   that would take what it holds past the caps in force, whatever its block says. No cap keeps a note in: exits and moves never
   read one, and a pending deposit that no longer fits (the caps lowered, or others taken in first) goes back without waiting out
   `RECLAIM_AFTER`: at once, or, if it still fits the caps before a change, once `TIME_WINDOW` has passed since it (until then a
   block proven before the change may take it in, and pulling it out would make that block fail). Pending deposits count nothing
   against the cap, so no deposit keeps another out. Whatever the cap, an asset's notes and pending deposits stay within u64 value
   units, the block program's counts, and a deposit must buy its shares at the rate when it is made (one the rate has since
   passed goes back at once).
5. **Retirement.** The ops multisig may retire the chain once (`retire`), naming an address with code that is no dead end and no
   EIP-7702 delegation; the chain records it for wallets. From then on deposits are refused, while blocks, exits and moves go on.
   Users move privately by moving their notes to that chain (Moving to the next chain, below), or by exiting into their own
   deposit boxes there, which only their owner's signature moves. The chain sends a move wherever its spend says.
6. **The TAC switch.** Once, at once, the ops multisig may switch the chain to a new TAC (`switchTac`): the chain makes a token
   (`SwitchedTac`, a fixed Solady ERC20 made by CREATE2 under a salt set at deployment, `TAC_SALT`, mined for a short address) whose
   whole fixed supply, what the chain counts for TAC (`inChain(TAC) × 1e10` base units, its notes) plus the credits not yet
   withdrawn (`totalOwed`), is minted to itself, with no mint afterwards. The creation code takes no argument (it reads the supply
   from the chain while `switchTac` runs), so the token's address (`SWITCHED_TAC`) is known from the chain's deployment on and
   nothing can be paid to it before the switch; from then on every TAC deposit, exit, credit and reclaim is in the new TAC, and the
   old TAC stays locked in the chain for good. Notes keep their shares and the pool its count. The switch is refused while a TAC
   deposit is pending (`PendingTac`), after the chain has frozen (`Frozen`) and once made (`Switched`). A pending TAC deposit
   that a queued entry names stays pending (`DepositQueued`) until a block reaches or passes over the entry, or the chain freezes.
   To prepare a switch: the TAC cap to zero, a wait of `TIME_WINDOW`, a landing past any forced entry, and everything pending
   reclaimed.
7. **Payouts are pushed as a block lands.** Once every book is settled, `land` pays the block's exits (the tips among them), then
   what each deposit paid above its shares' cost, then each destination's totals of moves, then the escrow of the forced entries
   the block took (Forced spends). ETH goes with at most `PUSH_GAS` (10,000) gas in the receiver; a token goes by a transfer that
   reports failure instead of reverting. A payout to a dead end or one the receiver cannot take is credited in `owed` for
   `withdraw(asset, to)`, which anyone may call and which pays a receiver that is no dead end.

**Governance.** The ops multisig (`GOVERNANCE`, fixed at deployment) may only: switch TAC once; schedule and cancel a verifier
drop, the first verifier only from a retired chain that is `stuck`; set the caps; and retire the chain once. It can never add a
verifier or, apart from that switch of the token TAC is paid in, move funds or change what a block may do, a binding, an exit or
what one pays. After a freeze none of these reaches the exodus: no block lands to need a verifier or caps, retiring stops only
deposits that have stopped already, and `switchTac` is refused.

## Dropped

Hops into the v1 confidential pool, locks and their claims, the TAC inbox and `sweep`, the blob path and every BN254 constant of
the block program. Moves to the chain this one retires to are kept, in a new form for four assets (below).

## Public words (18, all 32-byte)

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
| 12 | how many queue entries the block passed over unread (u32), who the block's tips are paid to (20 bytes), the block time (these two the prover's choice: see below) |
| 13 | ETH pool, ETH shares, TAC pool, TAC shares (u64 each) |
| 14 | DAI pool, DAI shares, wstETH pool, wstETH shares (u64 each) |
| 15 | moves list hash: destination ‖ item (52 B) |
| 16 | destinations' totals list hash: destination (left-padded) ‖ asset ‖ amount (96 B) |
| 17 | the caps the block took deposits in under: ETH, TAC, DAI, wstETH (u64 each, all ones for none), those in force at its time |

The state ends with the same eight counts in the same order (no cap is in it: each block names its caps). The contract holds
every asset's pool to the value it keeps for that asset's notes (`inChain(asset)`: the pool the last block named, less what the
exodus has taken): a landing counts what comes in (each deposit's cost) and goes out (exits and moves) and a block whose pool
words say otherwise of any asset does not land (`Insolvent`). At most `MAX_SPENDS` (45) nullifier keys may be published in one
block: a spend publishes one to three, and the keys of the queue entries a block takes count too.

Word 12's time and tips address are whoever proves the block's free choice; the block program reads neither. The contract holds the
time within `TIME_WINDOW` before the landing and no earlier than the last block's (it judges which queued entries are overdue,
below), and refuses tips named to itself or a token it holds, where nothing paid could be passed on; zero leaves the tips in the
pools. The same address is paid the escrow of the queue entries the block takes (the lander when zero). Its first four bytes count
the queue entries the block passed over unread, which the program sets from its input and the contract allows only once the chain
is stuck (Forced spends, below).

## Forced spends

A fixed header the contract reads, ahead of the opaque proof: `anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit)
‖ [shares (8) ‖ amount (8) ‖ body (32)]`, then the spend's 10 public values, the proof (u32 length, bytes), a memo per output slot
and the rest of its body. `force` refuses (`BadPayload`) an entry shorter than the header or `MIN_FORCED_LEN` or longer than
`MAX_FORCED_LEN`, or with a flag other than the two; an anchor that is neither zero nor a root a landed block produced
(`UnknownAnchor`); an asset that is not one of the four when the entry exits; and, when it takes a deposit in, one that is not
pending for that record with the caller as its refund address (`NotDepositor`) or is already queued (`DepositQueued`). The block
program takes a spend whose proof verifies and whose header matches it, and passes over anything else; an entry it cannot read at
all (one that would stop the program, or that one leg's build refuses and the other's takes) a block passes over unread once the
chain has been stuck on it for `skipWait()` (below), so no entry holds the chain for good. Only a deposit's refund address may
queue the spend that takes it in.

A spend proof is about 120.5 KB (122.6 KB the largest measured), so a forced spend is one ordinary transaction: `MAX_FORCED_LEN` is
126,976 bytes (124 KiB), which leaves room under the public mempool's 128 KB limit on a whole transaction for the call's framing
and the transaction's own fields. An entry must also be at least `MIN_FORCED_LEN` long, fixed at deployment (65,536 bytes; the deploy script accepts 32,768
to 98,304): every entry a block can take carries a spend proof, so the floor costs a real spend nothing, while each junk entry pays
for its bytes. Whoever proves blocks reads up to `MAX_FORCED` (4) entries a block, so this is what bounds the work junk can push
onto it. `MAX_FORCED` is a floor, what the weakest landing the design counts on can prove: a stronger prover reads more per
landing, and a deeper queue is read over several landings. A landing may have to take `MAX_FORCED` overdue entries of up to three
nullifier keys each and a block publishes at most `MAX_SPENDS` (45) keys, so 3 × `MAX_FORCED` stays within it (a test holds it).

**The escrow.** `force` is payable and escrows ETH with the entry. It takes at least `forceFeeNow()`: `FORCE_FEE_GAS` (4,500,000)
gas at the block's base fee, rounded up to a whole value unit (1e10 wei), never less than `FORCE_FEE` (0.001 ether at deployment)
or more than `FORCE_FEE_CAP` (0.01 ether). What it takes must be a whole number of value units, at most 2^31 − 1 of them (about
21.47 ETH); any more than the least is escrowed whole. The price is a policy, about what posting an entry of the largest size costs,
so that the emergency door costs what it costs to post and a junk entry pays for the work it makes a prover do; it follows the base
fee and is never out of reach (the cap). The escrow is kept with the entry (`forcedFee(i)`, summed in `forcedEscrow`) beside who
posted it (`forcedBy(i)`).

- When a block takes the entry, the escrow is paid as the block lands (`ForcedPaid`) to the address the block names for its tips
  (word 12), or to whoever lands the block when it names none; it is credited in `owed` if that address cannot take it in
  `PUSH_GAS`.
- The escrow of an entry a block passes over unread is paid to no one and stays in the contract (`forcedEscrow` keeps counting it).
- After a freeze, anyone may call `refundForced(i)` for an entry no block reached: its escrow is credited in `owed` to whoever posted
  it (`ForcedRefunded`). The freeze sets the escrow aside from what the exits share (Exodus).

**When an entry must be reached.** A block names its own time (word 12), at most `TIME_WINDOW` (1 hour) before it lands and no
earlier than the last block's. An entry is overdue once it has waited `FORCE_DELAY` by that time, or `FORCE_DELAY` +
`OVERDUE_SLACK` (10 minutes) by the clock, and every block reaches each overdue entry or reads `MAX_FORCED` of them (those it passes
over unread, below, count nothing toward that). So an entry posted while a block is proven makes the block late only if proving and
landing take longer than `FORCE_DELAY` + `OVERDUE_SLACK`, and the bound is that: any landing `FORCE_DELAY` + `OVERDUE_SLACK` or
more after an entry was posted reaches it, or takes `MAX_FORCED` entries ahead of it. In the leader's turn, while an entry has
waited `FORCE_DELAY` + `WINDOW` (`backlogged`), anyone may land, and only a block that reaches past that entry. Neither holds in the
open day: for a day after a block that passed entries over landed (`openUntil()`), no queued entry is owed, a block need read none
and nothing is `backlogged`, so notes can exit or move even with another entry no block can read already queued.

**Passing entries over.** A queued proof that stops a guest, or that one leg's guest accepts and the other's refuses, would stop
every later block, so the chain has a way past one that no one has to govern:

1. **The block program passes over entries unread.** `BlockIn` carries, after the leader's own spends and ahead of the posted
   entries it reads, the payload hashes (SHA-256 of each `force` payload) of the queue's next entries it does not read: a u32
   count, then 32 bytes each. `choose` steps the queue's hash chain over those hashes (`queue_step`) before the entries it reads,
   and never sees their bytes; a block of nothing but entries passed over is a block. The count goes in word 12's first four bytes
   (big-endian), ahead of whom the tips are paid to and the block time. The queue hash after the block still has to be the
   contract's `queueHash` at the new position, so a hash that is not the posted payload's cannot pass: the block moves the queue
   past exactly what was posted, without parsing it. An entry passed over costs the program's input 32 bytes however long it is.
2. **The contract allows it only once the chain is stuck.** `land` reads the count (`skip`) and refuses the block (`BadSkip`)
   unless, by the block's own time `t` (at most the clock): the block reached at least `skip` entries (`skip <= done - queueDone`,
   so none past the queue's end); nothing has landed for `skipWait()` (`t >= lastLanded + skipWait()`); the first entry no
   block had reached has waited overdue for all of it (`t >= queuedAt[queueDone] + FORCE_DELAY + skipWait()`); and the last entry
   passed over is overdue (`t >= queuedAt[queueDone + skip - 1] + FORCE_DELAY`, so every one is, `queuedAt` never falling). The
   entries after them are judged as ever: the block reaches every overdue one or reads `MAX_FORCED` of them, and those passed over
   count nothing toward that. `skipWait()` is `SKIP_AFTER` (7 days) doubled for each block of a run that passed entries over: a
   stall continues the run when its first entry fell overdue within `EXODUS_AFTER` (30 days) of the last such landing
   (`lastSkipped`, `skipRun`, at most 3). So a run waits 7, 14 and 28 days, and its fourth stall would wait 56: the exodus (below)
   opens first. Only a month in which no entry fell overdue ends a run.
3. **What an entry passed over loses.** Nothing but its place and its escrow: a forced spend is posted again; a forced deposit stays
   pending (its `forced` mark is behind the queue, so its refund address may force it again, or reclaim it once `RECLAIM_AFTER`
   has passed). An entry can be passed over only after `skipWait()` (a week at least) in which no block landed, and anyone may land
   after the window, reading it. Whoever posted it may post it again at once, and each time it is passed over again the next wait
   doubles, so an entry is held out at most three times in a row (waits of 7, 14 and 28 days with the chain halted in public); in
   the fourth stall the exodus opens before a pass-over could.
4. **Both legs at once.** A proof that only one leg's guest refuses stops the chain the same way (the legs commit different words
   for every block that reads it); passing it over unread clears it in both.

Tests: in the block program (`src/tests/escape.rs`), a block passing over the queue's next k entries moves the queue exactly where
the contract chained them, says k in word 12, takes none of them and holds none of their bytes in its input; an entry that stops the
program or that one leg refuses is passed over unread. On the contract (`TacitBlocksV2.t.sol`), each condition of the stuck rule at
its edge, poisons posted one after another passed over together, neither an idle chain nor a flooded queue lets a block pass over
anything, entries passed over count nothing toward `MAX_FORCED`, the escrow of entries passed over is paid to no one, and a deposit
whose spend is passed over is queued again or reclaimed; `TacitBlocksV2OpenDay.t.sol` holds the open day, and the fuzz and
invariant suites (`TacitBlocksV2Fuzz.t.sol`, `TacitBlocksV2Invariant.t.sol`) take blocks that pass entries over.

## Exodus: every note out with no proof system (`freeze`, `commit`, `bind`, `exit`)

If blocks stop landing for good (no prover is left, or a verifier refuses every block), the notes would be stuck behind a proof
system no one runs. The exodus lets every unspent note leave with only hashes checked on Ethereum, at the rate of the last block,
with no proof, no admin and no fee.

1. **Freeze.** Anyone may call `freeze(stateBytes, i)`, once. It is judged on queue entry `i`, by that entry's own posting time and
   lag; an `i` already reached (so 0 always) reads as the oldest entry no block has reached (`queueDone`). A queue with no such entry
   never freezes: an idle chain never does. It is never allowed before `FORCE_DELAY` + `EXODUS_AFTER` (30 days) after the entry was
   posted, and then needs one of three things:
   - the entry's lag has passed as well. An entry's lag is fixed when it is posted: the time a server reading one entry every
     `SERVICE_TIME` (450 seconds, 192 a day) would still need for the entries ahead of it. It is the lesser of what the previous
     entry's lag leaves (that entry's posting time and lag plus one `SERVICE_TIME`, less the time now; nothing once that has passed),
     so entries posted slower than the rate earn none, and `SERVICE_TIME` times the entries ahead of it that no block has reached, so
     a burst already read earns nothing for whoever posts after it; and at most `MAX_LAG` (335 days). A flood of entries therefore
     does not freeze a chain whose provers read 192 a day until it outlasts `EXODUS_AFTER` + `MAX_LAG`, and an entry posted behind
     older entries that carry a longer lag is judged at its own deadline;
   - nothing has landed for `STUCK_AFTER` (8 days: a day past the first pass-over's wait, so a pass-over comes first); or
   - a pass-over run is on (`skipWait`, Forced spends): a block has passed entries over, every entry queued before the run began has
     been reached, and the entry fell overdue within `EXODUS_AFTER` of the last landing that passed entries over. A run waits 7, 14
     and 28 days and its fourth stall would wait 56, so `EXODUS_AFTER` of that stall comes first: an entry no block reads, posted
     again after each pass, is passed over three times in a row and the chain freezes 30 days into the fourth stall. Only a month in
     which no entry fell overdue ends a run.

   `stateBytes` are the last landed state's 2,264 bytes (the block program's `State::to_bytes`; the node's `GET /exodus` serves
   them), checked against `state`; from them the contract keeps the note root and count, the nullifier tree's root and record count,
   and each asset's pool and shares. For each asset it sets aside `exodusHeld`: the pool's worth (`pool × UNIT`), or what the chain
   holds of the asset beyond its pending deposits and credits (and, for ETH, the escrow of the queued entries) where that is less.
   That is what the exits share. From then on `land`, `force` and `deposit` revert for good (`Frozen`); `reclaim` pays every pending
   deposit back at once (no `RECLAIM_AFTER` wait and no queued-entry check), `withdraw` pays credits as ever, and `refundForced`
   credits the escrow of each entry no block reached to whoever posted it. Every governance call stays callable and none reaches the
   exodus: no block lands to need a verifier or caps, retiring stops only deposits that have stopped already, and `switchTac` is
   refused.
2. **Commit, then bind.** A note's owner key is `compress(compress(bind, [4, 0, …]), nk)` (`ownerOf`): the bind key and the
   nullifier key, which is a hash of the spend key. With no proof system the owner shows the bind key and the nullifier key, and a
   copier who reads them in the mempool must not win. Neither spends a note: the spend key never leaves the wallet. `commit(c)` may be
   sent at any time, before the freeze or after, with `c = keccak256(abi.encode(chainid, lander, bind, nk, to))`: five 32-byte
   words, the chain id, the landing contract's address, the bind key and the nullifier key (each a digest of eight KoalaBear
   elements, four bytes each, big-endian) and the address the notes will pay. The contract keeps the first time each `c` was sent. After the freeze,
   once `c` is `REVEAL_DELAY` (1 hour) old, `bind(bind, nk, to)` works the owner key out on chain, keeps the nullifier key and binds
   the owner to `to`, which must not be zero, the contract or a token it holds. A bind whose commitment is earlier replaces a
   binding at any time, so the earliest commitment revealed holds it; a binding pays only once it is `BIND_SETTLE` (1 day) old.
   A copier can commit only after seeing the keys, so the owner's commitment, made before they were out, is the earlier one: the
   copier cannot bind over the owner, and a binding the copier made first is the owner's to take back whenever the owner binds. What
   paid to the copier's binding before then stays paid, and only a note whose opening the copier knows (one it sent) can have paid.
3. **Exit.** Anyone may send `exit(owner, notes)` for an owner whose binding is `BIND_SETTLE` old. Each note carries its opening
   (asset, six-element rho, value in shares), its position and its 32 siblings in the frozen note tree, and the frozen nullifier
   tree's record just below the note's nullifier (its value, next value, index and 32-level path). The contract works out the leaf
   and the nullifier (with the owner's nullifier key), checks that the path reaches the frozen note root, and that the record is in
   the frozen nullifier tree, below the nullifier and pointing past it or at nothing: the note was never spent. It marks the
   nullifier out and credits the binding's address with `units × exodusHeld / pool` base units, where `units = value × (pool +
   VIRTUAL) / (shares + VIRTUAL)`, rounded down, at the frozen pool and shares (`withdraw(asset, to)` pays them out). An empty list, a zero-value
   note and a position past the frozen note count are refused; a note that has exited already is skipped, so one sent ahead of a
   batch does not undo the rest of it, and a call that pays nothing at all reverts (`AlreadyExited`). The block program keeps the
   pool at or above its shares and the unspent notes' values add up to the shares, so the exits add up to at most the pool; the
   contract also refuses an exit that would take an asset's units past what is left of the pool (`Insolvent`), so payouts never reach
   pending deposits or credits. If the contract held less than the pool's worth at the freeze, every exit of that asset pays the
   same share of its worth. What stays behind once every note is out is VIRTUAL's part of what the fees added, `(pool − shares) ×
   VIRTUAL / (shares + VIRTUAL)` units, and each payout's rounding.
4. **The hasher (`TacitV2Hasher`).** Pure code, no storage and no owner: KoalaBear Poseidon2 of width 16 (the spend crate's constants)
   for the note tree and the owner key (`compress`, `ownerOf`, `leaf`, `nullifier`, `noteRoot`), and SHA-256's compression function
   on one block with no padding (`h64`, `nfRoot`: the nullifier tree's hash, which the SHA-256 precompile cannot give), refusing any
   input that is not canonical. The chain takes its address in its constructor; the deploy script checks its code hash against
   `programs/pins.json` (`exodus.hasher_codehash`). `script/gen-hasher.mjs` writes it (`--check` confirms the checked-in source is
   what it writes) from `test/fixtures/exodus-hashes.json`, which the spend and block crates produce
   (`cargo run --example exodus_vectors` in `contracts/starfish/spend`): the permutation's constants and vectors, compressions, owner
   keys, leaves, nullifiers, both trees' empty roots, note-tree paths, SHA-256 vectors and nullifier-tree witnesses. `TacitV2HasherTest`
   matches every one.
5. **Clients.** The wallet (`exodus.rs`) makes the commitment (`exodus_commit_call`), the `bind` call (`exodus_bind_call`) and the
   `exit` calls for every unspent note worth anything (`exodus_exits`, `exodus_exit_calls`), `EXITS_PER_CALL` (5) notes at most a
   call, so that a call fits the 2^24 gas a transaction may take. It makes the `bind` call only from what the chain says at one
   block it has settled: `commits(c)` set and earlier than that block's time (a copier, who commits only after the reveal, is later,
   never tied), the chain `frozen()`, and the commitment `REVEAL_DELAY` old. It makes exits once it has scanned exactly to the
   frozen state and each witness shows its nullifier absent from the frozen tree, and only while the chain's `bindings(owner)` names
   the wallet's own address: an exit pays whoever is bound. With another address bound, the wallet's `bind` takes the binding back
   only if its commitment to its address is earlier than the bound one (`bindings(owner).committedAt`). In the browser the calls are
   `exodusCommitCall`, `exodusCommitCalls`, `exodusBindCall`, `exodusNullifiers` and `exodusExitCalls`. The node's `GET /exodus`
   serves the frozen state's bytes and, asked with a position and a nullifier, the note's path and the nullifier's witness (asking
   names the note to the node; a wallet that keeps its own note tree and builds the nullifier tree from `GET /nullifiers` needs
   neither). The leader lands nothing on a frozen chain.

**Cost.** Calldata, from the contract's ABI: `commit` 36 bytes, `bind` 100, `freeze` 2,372 (the state's 2,264 bytes, padded to
2,272, and the entry index), `exit` 2,532 bytes for one note and 2,432 more for each note after it (five notes: 12,260 bytes). An
exit checks one 32-level note path and the leaf and nullifier hashes (35 Poseidon2 compressions) and a 33-compression SHA-256
path; `test_gas` in `TacitBlocksV2Exodus.t.sol` and in `TacitV2Hasher.t.sol` prints each call's gas and each hash's (`forge test
--match-test test_gas -vv`).

**What binding reveals.** The bind key and the nullifier key are the wallet's keys on one deployment (a chain id and a landing
contract; The wallet, below, derives them from the seed and the deployment), so a `bind` reveals no key of any other deployment.
Neither spends anything: a spend proves knowledge of the spend key, which no `bind` reveals and the nullifier key only hashes (a test
in each of the spend and wallet crates, `a_revealed_bind_key_spends_nothing`, holds it). Once bound, anyone can work out the nullifier
of every note of that wallet on the deployment, as every exit must, so the wallet's spends there are linked. The earliest commitment
revealed holds a binding, so a copier's commitment, made after the keys are out, comes too late, and the owner's `bind` takes any
binding the copier made first. A wallet that has committed to more than one address on a deployment is bound to the earliest of
them, whoever reveals it: the first address a wallet commits to on a deployment is the one its notes pay. Anyone who knows a note's
opening can send its exit, which pays whoever is bound; the wallet makes exits only while `bindings(owner)` names its own address
(the openings an exit carries are public once sent).

**Tests.** `TacitV2HasherTest` (`test/TacitV2Hasher.t.sol`) matches every vector and refuses every non-canonical input.
`TacitBlocksV2ExodusTest` (`test/TacitBlocksV2Exodus.t.sol`) runs a world built with the hasher: an idle chain never freezes; the
freeze waits for each clock to the second; a landing, or a block that passes an entry over, does not reset the clock; a censor that
passes an entry over runs into the exodus, and a month with no stall ends a run; the state bytes are taken once and after the freeze
nothing lands, comes in or queues while reclaims and withdrawals pay in full; the freeze sets aside no pending deposit or credit;
binding needs the freeze and an old enough commitment, keeps a commitment's first time, refuses dead ends, never lets a copier
overtake the owner, and an earlier commitment takes a binding back, even after a payout to the copier's; every unspent note exits
and pays its share; a spent note, a note already out, a wrong opening, position or path and another owner's note are refused; a batch
whose first note exited ahead of it pays the rest; anyone may send an exit; a shortfall scales every exit alike; governance after the
freeze reaches no exit. `TacitBlocksV2Flood.t.sol` holds `freeze`'s three doors: the service clock (the lag, its cap, a queue read at
the rate), the no-landing door and the pass-over door. `TacitBlocksV2ExodusInvariant` drives a frozen chain in any order (exits of
unspent notes, tries at spent notes and at notes already out, reclaims, withdrawals, gifts to the chain and the clock) and keeps what
each exit should pay. End to end, `TacitBlocksV2ExodusE2ETest` lands four blocks in all four assets that the wallet crate's
`exodus_fixture` builds with the block program over the spend relation's real Poseidon2 note tree (the spend and block proofs are
stand-ins), lets the chain stall until anyone may freeze it, freezes it on the last state's bytes, binds three wallets' notes with
each wallet's own commit, bind and exit calldata, pays every unspent note out (each wallet's total exactly what the frozen rate
gives, every exit call within 2^24 gas), refuses every spent note, and withdraws every credit in full. The node's `GET /exodus` test
(`node/src/tests.rs`) replays the same blocks and its witnesses make the same exit calls.

## The block program (`contracts/starfish/block`)

Forked from the live `tacit-block-common`; depends only on `sha2`. It is generic over `Relation` (the proof check, what a canonical
digest is, the note tree's node hash and empty roots). A spend's 10 public values: note root (zero for no inputs), body hash, asset,
two nullifiers, two output leaves, and the deposit, exit and fee values, all counting shares of the asset's pool. The program checks
the body, the anchor, the fee (for a spend of notes at least the asset's least, at the rate before the block), the deposit and exit
amounts (at that rate, less 10 bps on exit), that no key is spent twice (nor by one spend: a note whose key is its own deposit's is
refused, and a queued one not taken), and moves the trees, the queue and each asset's pool by its own spends alone. Each asset's
pool may be capped: a block names the caps it takes deposits in under (`BlockIn::caps`, public word 17), which the contract holds to
those in force at the block's time, and a deposit is taken in only while its pool, counting what comes in to it in the block, stays
within the asset's cap (a block's own deposit past it refuses the block; a queued spend that would carry its asset's pool past its
cap is read and not taken, and its deposit stays pending). The pricing is checked u128 arithmetic: a fee whose worth overflows
refuses its spend, and a queued spend that would carry its pool or shares past u64 is read and not taken. It is public on `Pool`,
with the asset's index: the checks the program makes (`covers`, `pays`, `tip`) and the most or least each takes (`bought`,
`paid_out`, `least_fee`), which the wallet builds with.

A deposit's record names what was paid; the pool takes in only `Pool::cost` of its shares at the rate before the block, and the
landing contract credits the difference to the deposit's refund address (see Deposits name their spend). Both guests build with
`overflow-checks = true` (`[profile.release]` in each guest manifest), so an arithmetic wrap panics and the block is unprovable,
never a block that proves a wrapped value; the block crate's tests build in debug, which checks the same.

The body binds the chain, the asset, the output leaves, the three values, each output's memo hash, where the exit goes, the amounts
that cross the edge and the spender's salt. A deposit names the body hash, so it names its whole spend; its nullifier is
SHA-256("tacit-v2-deposit-nf" ‖ body). The body hash is SHA-256 with the top two bits of each 4-byte word cleared, so it is eight
values of a 31-bit field (240 bits in all).

**Checked against the contract.** The crate's test `fixture` builds four blocks on a chain whose DAI and wstETH pools are capped
and writes `contracts/starfish/test/fixtures/tacit-blocks-v2.json`:
1. deposits in all four assets (an ETH and a wstETH deposit forced through the queue by their depositors, junk in the queue, and a
   second DAI deposit, forced, that would carry DAI's pool past its cap and is not taken);
2. exits and transfers in ETH, TAC and DAI, some paying the least fee and some tipping the leader the block names, a wstETH exit
   forced through the queue, and a queued spend of a note the block's own spends first, not taken;
3. after a week in which no block landed, a block that passes over unread the queue's first two entries (junk, and the spend of an
   ETH deposit) and takes the third, a DAI send;
4. four moves to two other chains (two in TAC, one in ETH forced through the queue, one in DAI), under caps governance has set anew.

`TacitBlocksV2Fixture.t.sol` lands all four on the contract and checks each block's words (the caps in word 17, the count of entries
passed over in word 12, the same words naming a second earlier refused as `BadSkip`), the state, the note root, every asset's pool
and what the contract holds of it, the tips and every payout, the three totals the fourth block publishes (a destination's total in
an asset), and that the
deposit the third block passed over may be queued again or reclaimed; and that the contract prices a deposit as the program does
(the most shares a million units buy at the last rate, and one share more is stale). Either side drifting breaks one of the two.

The scenario engine (`src/tests/engine.rs`) builds random blocks as a leader would (deposits, sends and exits in all four assets,
some forced through the queue, some kept for the next block, junk and second spends of a note in the queue, tips paid or kept,
deposits that wait, go stale or are reclaimed, caps set anew in some runs, stalls after which a block passes entries over, and last
blocks that exit every note that can pay its way out) and checks each against a model of the chain written apart from the program: its lists,
words and state, and, in every asset after every block, that the pool is at least the shares, the rate never falls, the shares are
the notes' and the pool is what came in less what went out. By default it runs 12 seeds of 150 random blocks (`TACIT_V2_SEEDS`,
`TACIT_V2_BLOCKS`, and `TACIT_V2_SEED` for one seed). A smaller set of the same runs (8 seeds of 18 random blocks) is the replay
fixture (`tacit-blocks-v2-random.dat`) that `TacitBlocksV2Replay.t.sol` lands block by block; each block that passes entries over
comes with its words naming the moment before it could, which the contract must refuse. `src/tests/escape.rs` holds the passed-over
entries that stop the program or split the legs (Forced spends), and `src/tests/liveness.rs` the rest of what anyone may post:
whatever it is, a block that reaches it builds and applies, passes it over unless it is a spend the block may take, and the queue
moves past it.

## The spend relation (`contracts/starfish/spend`)

One Plonky3 AIR over KoalaBear, proven with a hiding FRI commitment (zero-knowledge). Every row is one Poseidon2 permutation
(Plonky3's own Poseidon2 AIR); fixed columns pin each row's role: per input, the nullifier key from the spend key, the owner key,
the salted owner, the leaf, 32 Merkle steps, the nullifier (37 rows); per output, its leaf. `compress(a, b)` is the first half of the
permutation of a ‖ b with the input's first half added back (prefix8(P(x) + x)). The nullifier key is `compress(spend, [3, 0..])`,
the owner key `compress(bind_hash, nk)` with `bind_hash = compress(bind, [4, 0..])` a witness (so the bind key spends nothing), a
leaf `compress(compress(owner, [rho3, rho4, rho5, 5, 0..]), [rho0, rho1, rho2, asset, value as four 16-bit limbs])` (rho six
elements, about 186 bits) and a nullifier `compress(nk, [2, position])`, the spend key's alone. Value balances over the integers:
each limb decomposed into bits, sums carried limb by limb. The relation's id (public word 9, which `SPEND_VK` pins) is SHA-256 of
`ID_DESCRIPTION`, a string that names the relation, the Plonky3 revision and the proof parameters; a test checks it.

The commitments and the transcript hash with SHA-256: leaves and transcript through the `sha2` crate, Merkle nodes with SHA-256's
compression function (the nullifier tree's `h64`). It is the one hash both block zkVMs run as a precompile (SP1 and Ziren both patch
`sha2`). The verifier key (the fixed columns' Merkle root) and the quotient sizing are written down as constants that tests check
(`FIXED_COLUMNS_ROOT`, `SIZING`), so a guest does not work them out. Plonky3's `uni-stark` is vendored at `0d80373` with one
addition to its verifier, which takes a sizing worked out beforehand (`contracts/starfish/vendor/p3-uni-stark`).

The challenge field is KoalaBear's quintic extension (X^5 + X^2 - 1) and FRI runs at blowup 64 (`LOG_BLOWUP` 6), folding by up to 8
a round (`MAX_LOG_ARITY` 3) down to a constant, with 32 queries (`NUM_QUERIES`) and 20 bits of query grinding (`QUERY_POW_BITS`), on
a trace of 128 rows (`ROWS`) with five random codewords (`RANDOM_CODEWORDS`). Plonky3's own calculator (`p3-security`) counts
**113 bits proven and 128 conjectured** for this AIR (the `security_bits` test prints the figures: `cargo test --release -- --ignored
security_bits --nocapture`). The proven figure is the list-decoding regime's, and it rests on the 2026 Johnson-regime proximity-gap
bound (Dao, Kominers and Thaler, DKT26, Theorem 5.12) for FRI's folding rounds and the opening batch; it counts the 20 grinding bits
as work credit. With the 2020 bound those two terms used before (Ben-Sasson et al., BCIKS20, Theorem 1.5, which ethSTARK's analysis
also uses), the same composite gives **96.6 bits**; the test computes both and checks that its composite with the 2026 bound is the
calculator's own. The calculator is fed the height every committed matrix has (2^8 rows with the zero-knowledge ones, which the
shape tests check). A spend proof is about 120.5 KB (122.6 KB the largest measured), so a forced spend fits one ordinary
transaction (`MAX_FORCED_LEN`, 124 KiB); `a_proof_verifies_and_binds_its_statement` prints a proof's size and its proving and
verifying times.

Tests: the AIR's permutation is the native one; honest spends hold (an ETH transfer with exit, a TAC deposit with fee, values that
carry across every limb); the constraints refuse more out than in, an exit beyond the inputs, someone else's note, a spent note
hidden behind a zero nullifier, the wrong position, ETH passed off as TAC, and a value limb past 16 bits; what an exodus reveals, the
bind key and the nullifier key, spends nothing (`a_revealed_bind_key_spends_nothing`); a proof fails against a changed body, exit or
outputs, and two proofs of one spend differ (the blinding comes from the operating system; only the public fixed columns use a fixed
seed); a proof is read whole (no bytes after it) and in its one encoding (a varint written long is refused); the written key and
sizing are the AIR's own; the shape's constants follow from the AIR and the parameters, an honest proof has exactly that shape, and
every list one item longer or shorter, emptied or left out is refused; and the block program takes real spend proofs (a deposit, then
a spend of that note with an exit and a fee; a proof with one byte changed is refused).

**A queued proof cannot stop the chain.** A zkVM guest cannot catch a panic, so a forced spend whose proof made the verifier panic
would make every later block unprovable, and so would a proof that one leg's guest accepts and the other's refuses. Plonky3's own
README warns that its verifier may panic on some malformed proofs, so the verifier is handed only proofs of the one shape an honest
prover makes (`tacit_spend_v2::read`):

- **One shape.** The AIR and the parameters fix the length of every list in a proof (the commitments, the opened values of each
  matrix at each point, the random codewords' values, FRI's rounds, the queries, each round's openings and salts, the final
  polynomial) and `degree_bits`; only a Merkle multiproof's length depends on where the queries land, and it is at most the queries
  times its tree's height. `shape::holds` checks all of them, reading lengths (and that each grinding witness is zero, where the
  parameters grind nothing), before Plonky3 reads anything. The tests work each constant out from the AIR and the parameters and
  check an honest proof against them.
- **One encoding.** postcard reads a varint written longer than it needs, so one proof had many byte strings. A proof is read only
  when its bytes are exactly as long as its one encoding, which `shape::encoded_len` works out from the shape and the multiproofs'
  lengths: that holds only with every varint as short as it can be, so the bytes are what writing the proof gives. (Writing the
  proof out to compare would cost a quarter of a verify in a zkVM.)
- **Both guests run the malformed proofs.** `write_the_malformed_corpus` writes an honest proof, the same proof against another
  statement, no bytes, the honest proof with a long varint, and `CORPUS_LEN` (3,000 by default) mutants: structural ones through
  JSON, so every list and option can change and the result still decodes, and byte-level ones, each with the verdict of the block
  program's check and the verdict of Plonky3's verifier alone on what decodes. A verifier-only guest for each zkVM
  (`sp1-block/verify`, `ziren-block/verify`, run by each host's `corpus`) checks every entry as the block program does and,
  separately, hands every proof that decodes to Plonky3's verifier with nothing checked before it; every verdict must be the native
  one and no execution may fail (a panic ends the execution, which the host reports). The corpus is the same on both machines,
  built from one honest proof (`CORPUS_HONEST`); the test asserts that no mutant verifies. The native fuzz
  (`malformed_proofs_are_refused_without_panicking`, `FUZZ_ITERS` mutants per thread, 300 by default) runs the same kinds of mutants
  through both checks on every core and fails on a panic or on any changed proof accepted.

Junk in the queue costs a block what the checks cost before they refuse it: the shape and the encoding are checked first and
Plonky3's verifier is reached only by a proof of the one shape, so an entry costs at most the work of decoding it and one verify, and
the host's `corpus` prints what single entries cost in the executor. A block need read no more than `MAX_FORCED` (4) overdue entries,
so junk adds at most the work of that many verifies to what a landing must do: a cost to the prover, never a reason the block cannot
be proven.

## The block verifiers

The deployed set is two legs, `verifierAt(0)` and `verifierAt(1)`. `land` takes one proof for each, and every leg not dropped must
accept the block's eighteen words; each leg pins one block program.

- **The hash leg, Ziren (`ZirenBlockVerifier`).** It asks an entry contract, the Solidity verifier that ZKM's OPSuccinct generator
  makes for one program (`contracts/ziren-shrink-verifier`, which fixes the program's key), whether the proof it holds is complete
  for SHA-256 of the eighteen words (the block program commits them as they are): `SHRINK.verify(proof, sha256(publicValues))`, and
  false, never a revert, when it is not. `ZirenBlockVerifier` records the entry's code hash (`SHRINK_CODEHASH`) and takes only an
  entry that is contract code, not an EIP-7702 delegation, and in which no DELEGATECALL, CALLCODE or SELFDESTRUCT can run. That the
  entry has no owner or setter, and that every module it calls is fixed, are properties of the code that hash names. The deploy
  script requires the code hash committed in `contracts/starfish/programs/pins.json` (`ziren.entry_codehash`).
  - **What is proven.** The recursion route (`e2e/prove-ziren-rec-leg.sh`, "zero knowledge inside, plain outside"): Ziren's core and
    compress proofs of the block program; a zero-knowledge wrap of that proof over Poseidon2-KoalaBear, never posted; a recursion
    program that verifies the whole wrap; and a plain compact Keccak shrink of that recursion program, the only Ziren proof the chain
    checks, never the block's compress proof itself. Ziren's compact shrink is not zero-knowledge by itself, which is why what the
    chain checks is the shrink of a program that verified a zero-knowledge proof of the block. The recursion code is in our Ziren fork
    at the commit `pins.json` names (`ziren_zk.commit`, the tag `starfish-beta` of `github.com/z0r0z/Ziren`).
  - **How it settles.** The entry is a streaming build (`programs/ziren-entry.sh`, `ENTRY_FLAGS`: `--two-step --dfs-merkle
    --merge-first-step`), whose calls `IZirenStream` fixes. `begin(wire, digest, chunk)` takes the proof's packet with its WHIR-only
    values blank, runs every kernel on it and takes the first WHIR step's chunk; `step(index, state, chunk)` takes each later segment
    of the WHIR tail with the state the call before it returned (the first one sent has index 1); `verify(proofPacket, digest)` reads
    only what they recorded. A one-transaction verifier for the pinned Ziren is past the 16,777,216-gas transaction cap, so each call
    is built to fit that cap and the public mempool's limit of 131,072 bytes. `land` then asks `verify` about the block's digest.
  - **Before the stream.** `ZirenStreamGate` (stateless, no owner) forwards `begin` and `step` to the entry after
    `TacitV2Lens.check(lander, publicValues)`, which restates from the chain's public getters what `land` checks of the block's words
    before any proof (frozen, whose turn it is, the state and note root it is on top of, its time, the tips address, the relation id,
    the queue position and hash, the entries passed over, the caps and the overdue queue) and reverts with the error `land` would
    give. A leader whose block can no longer land then pays one cheap reverted call, not the rest of the stream. The gate judges the
    `lander` it is told of, not `msg.sender`, and `begin` reverts `AlreadyVerified` when the entry already holds the digest. The entry
    takes the same calls from anyone, and nothing in `TacitBlocksV2` reads the gate or the lens.
- **The SP1 leg (`SP1BlockVerifier`).** The live chain's path: SP1's on-chain verifier (an SP1 STARK wrapped in Groth16 over BN254)
  against the one block program it pins (`contracts/starfish/sp1-block`; its key `PROGRAM_VKEY` is `sp1.vkey` of `pins.json`). The
  verifier is one SP1 version's own, never SP1's gateway, whose owner could route proofs to verifiers added later: it must be contract
  code that runs only itself and name itself by a `VERIFIER_HASH`, whose first four bytes every proof it takes begins with. It is
  `SP1VerifierPraxis`, SP1 v6.1.0's Groth16 verifier over the key the Tacit Praxis ceremony sealed. `verify` is true when the
  verifier accepts and false, never a revert, otherwise. A forged block needs both a BN254 break and a flaw in the hash-based
  verifier.

The Ziren leg's contracts, at the places of `contracts/starfish/script/create3.json`:

| Contract | Address |
|---|---|
| `ZirenShrinkVerifier` (the entry) | `0x000000000001a133bb85ca514d60ef5a62acbeea` |
| `ZirenWhirTail` | `0x957bd8bba24a7deaccdfeed898a5eef299e909e4` |
| `ZirenClosing` (the closing module) | `0xb94e9fa560a219b0d607c5dcd8eb6927c879fc99` |
| `ZirenKernel00` to `ZirenKernel35` (36 kernels, the entry's `kernels(i)` in order) | `create3.json` |

The entry's code hash fixes the addresses of the tail and the closing module, which its code holds as immutables, and
`code.ziren_kernels_hash` of `pins.json` fixes the kernels' addresses and code hashes. The deploy script checks that the tail, the
closing module, each kernel, the proof cache module the entry made and the closing driver the closing module made are contract
code, not an EIP-7702 delegation, in which no DELEGATECALL, CALLCODE or SELFDESTRUCT can run, and that the entry's kernel table is
exactly a STOP and the kernels' addresses in order.

**The pinned programs** (`contracts/starfish/programs/pins.json`): each leg's block program as its ELF's SHA-256 and its key (SP1's
`vkey`; Ziren's `program_vkey`), the code hash of the Ziren entry, the relation id both legs print (`relation_id`), the empty note
tree's root and the hasher's code hash (`exodus`), the creation-code hashes of the contracts and the hash over the kernels
(`code`), and the recursion code's commit, tree and keys (`ziren_zk`). Anyone can rebuild the programs and check what each
verifier pins: `programs/pins.sh sp1|ziren` rebuilds a leg's guest from nothing and compares it with the pins (`--write` records
them), and `script/verify-pins.sh [RPC URL]` compiles the contracts and compares them with the pins and, given an RPC URL, with what
is deployed at the places of `create3.json` ([`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) walks through both). The build is the same on any
Linux x86-64 machine with the toolchains (SP1 6.10 with rustup's nightly-2026-03-04; Ziren's guest toolchain, `zkmup` release 20260917
with rustup's nightly-2026-09-17, with the guest's runtime and the host's SDK from our Ziren fork at `ziren.guest_runtime_commit`) and
needs no Docker: the sources are staged at one fixed path, `/tmp/tacit-v2-guests`, which the program carries, so no other root
reproduces the pins, and the cargo home is reached through a link at another; the dependencies are locked and the toolchains pinned.
Any change to `block`, `spend`, `vendor` or a leg's directory moves the pins.

The deploy script reads the pins from this file, never from the environment. On mainnet it requires the deployment's pins and code
pins to be this file's, whole, and `RELATION_ID` and `EMPTY_ROOT` to be the ones it records; `check()` reruns the post-deploy checks,
sending nothing, against the places of `create3.json` (each contract is the pinned creation code run with its arguments at its place,
and the immutables the chain, the legs, the boxes and the zap hold are the inputs). Nothing on chain ties the entry to
`ziren.program_vkey` (the entry exposes no key), so `programs/pins.sh ziren-entry` compares the application key and the recursion root
its generator baked into the entry with the pinned program key and `ziren_zk.vk_root` and records them (`ziren.entry_application`,
`ziren.entry_recursion_root`), and the deploy script refuses a file that does not say they match. The deployed `ZirenBlockVerifier`
records `ziren.entry_codehash` and the deployed `SP1BlockVerifier` pins `sp1.vkey`.

## Moving in: deposit boxes (`TacitV2Boxes`)

A counterfactual address anything can pay with a plain transfer: an exit from the live chain, a withdrawal from the v1 pool, the pay
pool or Tornado, an exchange withdrawal. Its owner then completes it into v2 as a deposit, or sends what it holds anywhere. A holder
moves from the live chain by spending there with an exit to its box; the v2 spend that takes the deposit in goes to the leader or the
queue as any other. No owner of the contract and no admin function.

**Boxes a wallet finds from its seed alone.** A box is fixed by its asset and its owner only, and everything else is signed when it
is used, so a wallet restored from its seed finds the boxes it was paid to by scanning their indices and can move what each holds
(a box funded past a longer run of unused indices than the scan allows, or a TAC box holding only a credit on the live chain,
which has no balance yet, is found only by a longer scan or by reading the live chain's `owed`):

- **The address.** `boxOf(asset, owner)`: CREATE2 by the boxes contract with the salt `keccak256(abi.encode(asset, owner))` and the
  box code's hash, which the contract exposes (`BOX_CODE_HASH`). `owner` is the Ethereum address of a key the wallet derives from its
  seed and the box's index (the wallet section), so a wallet's boxes are the addresses it derives for indices 0, 1, 2, … in the four
  assets, and a restored wallet finds every funded box by reading their balances. A box is created on first use, so one that was used
  and emptied still has code, and the scan counts it as used rather than stopping at it. No box has the zero address as its owner
  (`boxOf` refuses it): no signature could move it.
- **`complete(asset, owner, shares, amount, body, refund, tip, tipTo, validUntil, signature)`.** Anyone may send it. The contract
  recovers the signer of the EIP-712 digest of `Complete(bytes32 asset,uint256 shares,uint256 amount,bytes32 body,address
  refund,uint256 tip,address tipTo,uint64 validUntil)` under the domain (name "TacitV2Boxes", version "1", the chain id, the boxes
  contract) with `ecrecover`. It takes only a signature of 65 bytes (r ‖ s ‖ v) with s at most half the group order and v 27 or 28,
  whose signer is `owner` and not zero, while `block.timestamp <= validUntil`, and only once: it records each digest it takes for its
  owner. A TAC box then collects what the live chain's exits have credited it (the live chain's `withdraw(box)`, while the token
  the chain takes for TAC is the live chain's; a live chain that cannot pay now leaves the credit owed to the box for a later call,
  and the box's own balance moves anyway); the box releases `amount × 1e10` base units for `CHAIN.deposit(asset, shares,
  amount, body, refund)`; and it pays `tip` base units of the same token to `tipTo`, or to whoever sent the call when `tipTo` is
  zero. The call reverts as a whole unless the box holds the deposit and the tip in the token the chain takes for the asset and the
  chain takes the deposit (a retired chain, a rate that has passed the deposit, and anything else its rules refuse leave the box as
  it was and the signature unused). What the box holds above the deposit and the tip stays for a later reclaim. The deposit is
  chosen at completion, at the rate then: a rate that moved, a retired chain or a switched TAC strands nothing, since the owner
  signs a new completion or a reclaim.
- **`reclaim(asset, owner, token, to, validUntil, signature)`.** The same checks, for `Reclaim(bytes32 asset,address token,address
  to,uint64 validUntil)`: the box's whole balance of `token` (zero: ETH) goes to `to`, with what the live chain owes the box first
  when `token` is the live chain's TAC. It works at any time and whatever the chain's state, for any token, so anything paid to a
  box by mistake comes back too. No deadline is needed: the owner's key reclaims whenever it wants, and a box no one signs for holds
  what it holds. Since each message is taken once, a second reclaim of the same token to the same address names another time.
- **Dead ends.** No `refund`, `to` or named `tipTo` may be the boxes contract, `CHAIN`, the live chain, TAC, the chain's current
  `tacToken`, the live chain's TAC, DAI or wstETH, and no `refund` or `to` may be zero: what goes to one of them stays there. The
  wallet refuses them too, but for the live chain itself, which its `Lander` does not name (a call naming it is refused here).
- **ETH sent to the boxes contract.** `receive` takes ETH only from the box releasing it for a deposit, so a plain send to the
  contract by mistake is refused. ETH forced in (by a self-destruct, or a payer that force-sends when its call fails) cannot be
  refused; nothing pays it out, so it stays there for good.
- **Vectors.** The wallet's test `box_vectors` pins box 0 of seed 07…07 (owner `0xe4a3…b2b0`, box `0xf401…cd46` for the boxes
  contract `0xbb…bb` and code hash `0xc0…c0` on chain 31337), the domain separator, and the digests and signatures of a completion
  with a tip and of a reclaim. `TacitV2BoxesVectorsTest` deploys the contract at `0xbb…bb` on chain 31337 and gets the same values:
  the domain separator, the box (CREATE2 with that code hash, and the contract's own `boxOf` by the same rule with its real one),
  both digests and the signer of each signature; the contract then takes both calls.

## Moving to a successor (`Dest::Move`)

A spend's exit may go to a successor chain as a move instead of to an address: its body names the successor and a note there (32
bytes in the successor's own format, which this chain never reads), and it pays out as an exit does, at the rate less the 10 bps
exit fee, with the spend's fee as any spend of notes. The block publishes it in two lists, not as an exit record:

- the moves (list 6, word 15), each `successor ‖ SHA-256("tacit-v2-migrate" ‖ successor ‖ asset ‖ note ‖ amount (u64 BE))`, sorted:
  the item binds the note the successor makes and the value units it is worth, and shows neither;
- each successor's total in each asset (list 7, word 16), one record per successor and asset, sorted.

The landing contract credits each total to its successor in `owed`, as it credits an exit (so `withdraw` pays it, and the leader
passes it on as it does exits), records it by height (`migrated(height, successor, asset)`), and keeps the moves' hash
(`migrationsOf(height)`). A successor makes a note from a move once shown the block's moves list (which hashes to `migrationsOf`), the
move's position in it, its note and its amount, each position once; what it makes from a block is bounded by that block's totals.
So a move shows its successor and its asset to everyone, and its value and the note it makes to no one but its spender and the
block's prover; only the per-block totals are public. A successor that trusts this chain's proofs can take a block's total into its
pool at once and make each note from it pro rata, so its own records show no single move's value either; one that does not must
count what it makes from each block, which shows each claim's value.

The chain moves value wherever a spend says; wallets name only the successor `retire` records (`Wallet::migrate`). A total to this
contract or a token it holds stays with the chain, as an exit's would. Exits and boxes stay open to everyone throughout.

**From the live chain into v2.** The live Tacit chain (TacitBlocks, TAC only, on BN254) has the same kind of move, and v2 does not
take its moves as notes. The live chain's proofs rest on BN254, so v2 must bound what it makes from each live block by the TAC the
live chain actually sent, and that bound shows each move's value, as a deposit's. A live-chain user therefore moves by exiting (or
moving) to a deposit box at v2 (`TacitV2Boxes`, below), an address derived from a fresh key of their wallet: the amount is public, as
any deposit's, and nothing links the box to the notes spent on the live chain or to any other address.

## Zaps, and moving in from v1 (`TacitV2Zap`, `TacitV2Boxes`)

Every deposit is one transaction from the depositor, and every move out of the v1 system the v1 spend that pays a box and a
completion its owner signs, with no transaction of its own; whoever sends the completion does the rest. A deposit starts the same
way either way: the wallet builds the deposit spend (`Wallet::deposit`, or `Wallet::complete_box` for a box), whose `DepositCall` is
(asset, shares, amount, body, refund), the body fixing the amount, so nothing below chooses an amount, a note or a fee. The refund
address is public (in the deposit, and in a box's completion once sent), gets the deposit back if no block takes it in, and is the
one address that may queue the deposit's spend: one the wallet controls and has not shown elsewhere.

**Depositing.** With `cost = amount × 1e10` base units:

- ETH: the chain's own `deposit{value: cost}(…)`.
- TAC or wstETH: sign an EIP-2612 permit of exactly `cost` to the zap (the token's `nonces` and `DOMAIN_SEPARATOR`), then
  `depositWithPermit(deposit, deadline, v, r, s)`.
- DAI: sign DAI's permit (holder, the zap, DAI's nonce, expiry, allowed), then `depositWithDaiPermit(deposit, nonce, expiry, v, r, s)`.
  DAI's permit allows everything; the zap pulls only from its caller, so only the holder can spend that allowance, on its own
  deposits.
- Any of the three tokens through Permit2: sign a `PermitTransferFrom` of (token, `cost`) with the zap as spender and an unused nonce,
  then `depositWithPermit2(deposit, nonce, deadline, signature)`. TAC, a Solady token, gives Permit2 a standing allowance; DAI and
  wstETH approve Permit2 once.
- ETH into wstETH: `wstethCost(amount)` is the least ETH that mints the deposit (Lido's share count rounds down); send a little more
  (Lido's oracle moves the rate once a day) to `depositEthAsWsteth(deposit)`. wstETH stakes it, exactly the deposit goes in, and the
  wstETH minted above it goes to the refund address.

A permit is tried and the allowance then checked: one taken from the mempool and submitted first leaves its allowance, and the
deposit goes through; a wrong or missing one stops with `NotAllowed` before anything moves. The zap takes only from its caller, holds
nothing between calls and allows the chain exactly the deposit, which the chain's pull spends to zero.

**Moving in from v1.** A v1 payout pays one of the wallet's boxes, and the box's owner signs the deposit once the payout has landed.
The wallet:

1. takes its next box of the asset (`new_box`): the address follows from the seed and the box's index, so nothing about the move
   needs keeping;
2. makes its one v1 spend pay the box what it means to move:
   - the live Tacit chain, which holds TAC alone (no ETH): an exit to the box; the block that takes it credits the box (`owed`);
   - the v1 EVM pool's ETH: a withdrawal with the box as `recipient`; the relayer's fee is the pool's own `fee`, paid apart;
   - tETH: a withdrawal leg from the confidential pool of tETH (`0x3cba71e1…03126f34`) to the box. tETH is that pool's native ETH,
     with no token of its own: the withdrawal pays ETH from the pool's escrow, one unit for 1e10 wei, which is v2's unit of ETH, so
     nothing is left to redeem and an ETH box takes it as it is. A tETH note held on Bitcoin comes back to Ethereum first (a
     Bitcoin-homed batch pays no escrow);
3. once the payout has landed, however late, builds the deposit of what the box holds at the rate then, less any tip
   (`complete_box`: the deposit's spend and the `complete` call its box key signs, naming the refund address, the tip and who gets
   it, and the time the signature is good until), and hands both to the leader or a keeper. Anyone may send the completion; a TAC
   box collects the live chain's credit in the same call. `contracts/starfish/script/CompleteV1Migration.s.sol` sends it from the
   signed completion (without `--broadcast` it prints the box, what it needs and holds, what the live chain owes it and whom the
   signature names). The deposit's spend then goes to the leader or the queue as any other.

A tip is in base units of the box's token, fixed by the owner's signature (to `tipTo`, or to whoever sends the call when it is zero),
so a keeper chooses nothing. The owner takes back what a box holds with a signed reclaim (`reclaim_box`), at any time and for any
token: if the chain has retired, the rate has passed a signed completion, TAC has switched, or anything was paid by mistake, nothing
is stranded. The move is public: the v1 payout goes to the box whose completion makes the v2 deposit.

`script/DeployTacitBlocksV2.s.sol` deploys the boxes contract, which takes the live Tacit chain, and the zap beside the chain; on
mainnet it requires the canonical Permit2 and the live Tacit chain whose `TAC` is the chain's (`DeployTacitBlocksV2Fork.t.sol` runs
the whole script on a mainnet fork and completes a box into the chain it deploys). Every contract goes to a fixed address through
CreateX's CREATE3, under the protocol deployer's own salts in `script/create3.json` (each salt starts with the deployer's address and
a zero byte, so only the deployer reaches the address and it is the same on every chain); the script checks each salt and address
before broadcasting and each contract's address after, and mainnet takes nothing else.

Tests: `TacitV2Zap.t.sol` and `TacitV2Boxes.t.sol` with mocks (a box completes and pays its tip in each of the four assets, a TAC box
collects a live-chain credit in the same call, what a completion leaves stays for the owner, and a wrong signer, a signature taken
before, a high s, a bad v, another length, an expired signature, a wrong asset, every dead end, a plain ETH send and reentry are each
refused; on a chain, a moved rate, a retired chain and a switched TAC strand nothing; and the wallet's vectors), the box properties in
`TacitBlocksV2Fuzz.t.sol` and `TacitBlocksV2Invariant.t.sol`, and `TacitV2PeripheryFork.t.sol` on a mainnet fork (`--fork-url`,
skipped without one): the real DAI, wstETH and TAC permits, Permit2 for all three, Lido's staking through wstETH (a wei under
`wstethCost` mints too little), and a withdrawal from the v1 EVM pool, a tETH withdrawal from the confidential pool and an exit from
the live chain, each paying a box that completes into a v2 deployed on the fork, the v1 contracts running as deployed with only their
proof checks stubbed, and the keeper script completing boxes. Not exercised: real v1 proofs (a real withdrawal needs a note and its
key).

## The leader (`starfish-leader/`)

What one block takes:

1. **Take spends.** A spend arrives as its public values, proof, data and memos; the leader checks it natively (the relation's
   verify, about 2 ms, and the block program's `effects` against the current state) and holds it.
2. **Build the block.** Up to about 45 of its own spends (the transaction cap; the largest tips first), then the contract's queue
   entries it must reach (`force` payloads, with `members` answers from its full nullifier tree), `plan` for the nullifier witnesses,
   and the `BlockIn` bytes. The note tree and the nullifier tree are kept in full (the bench's `Chain` is the shape of it). Only
   when an entry stops a block (both legs' executors run on the candidate, and one fails or their words differ) and the contract's
   rule allows it at the block's time does the leader pass over the shortest run of the queue's next entries that holds every such
   entry, giving their payload hashes in place of their bytes; the honest entries in that run lose their place.
3. **Prove both legs from the same bytes.** SP1 to Groth16 under the Praxis key; Ziren by the recursion route above, on a GPU
   prover (`PROVER_SP1`, `PROVER_ZIREN`). A block's words do not depend on the spend proofs' blinding, so the two provers can run in
   parallel.
4. **Settle and land.** The three streaming transactions settle the Ziren proof on its entry (`starfish-leader/ziren.mjs`), then
   `land(words, proofs, lists)`, the lists naming each deposit's refund address, in the leader's turn (`TacitSeatsV2`) or after the
   window; rebuild on a state change.
5. **Publish.** The lists and memos are the calldata; indexers and wallets rebuild from it. Nothing else is published.
6. **Pay out, announcing stealth exits.** The leader pays each landed exit out (`withdraw(asset, to)`).
   - A spend whose exit goes to a one-time address may carry its ERC-5564 announcement (`announce` on `POST /spend`: scheme 1, or
     ERC-8441's post-quantum scheme 3).
   - The leader sends it to the Announcer just before the payout (`starfish-leader/announce.mjs`). The metadata names the token (or
     ETH) and the amount the landed exit credits.
   - The announcement is not bound to the block. A leader that skips it costs the recipient finding the payment, never the money,
     and anyone holding the fields can announce them.

Measured: a spend checks natively in about 2 ms and proves in a wallet in about 1 s (WebAssembly with SIMD); a block costs 20.5M to
20.7M gas on mainnet over its four transactions, almost all of it the Ziren settlement, whatever its size.

**Where it runs.** `starfish-leader/Dockerfile` builds one image: the node (`tacit-node-v2`, release build, the real spend relation)
and the leader that runs it, as one Render service since 2026-12-10. Browser calls use the API's sealed `/v2/` proxy. Its archive, mempool and address
book sit on a persistent disk at `/data`. The provers run on GPU machines:
`PROVER_SP1` and `PROVER_ZIREN` are the commands the leader runs to reach them (`starfish-leader/provers.mjs`). Registrations are free for the address's owner and capped per hour
(`REGISTER_PER_HOUR`, 30 by default); the leader logs each one.

## The wallet (`contracts/starfish/wallet`)

The wallet core, `tacit-wallet-v2`: keys, the address, memos, scanning, spends and deposit boxes, all from one 32-byte seed and what
the chain publishes. What a wallet stores is a cache: one restored from the seed alone reaches the same notes, positions, paths and
spent marks, finds its funded boxes, and rebuilds the two counters it keeps (the next deposit nonce and the next box index) past
everything it finds it handed out.
Below, prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x).

**Seed.** One sign-in opens the earlier wallet and this one, but the seed never comes from the earlier Tacit key: every tacit1 address
shows that key's public key, so a quantum computer that reads the key off an address would get every v2 key with it. The seed is
`seed_from_root(root)` = prf(root, "tacit-v2-seed"), with the root:

| Sign-in | Root |
|---|---|
| passkey | its PQ ID root: the passkey's PRF output for the chain-root salt (`prf-wallet.js` `CHAIN_SALT`), which the same prompt gives and which says nothing of the earlier Tacit key |
| a wallet's signature of the Tacit identity message | `signature_root(sig)` = prf(sig, "tacit-v2-identity-root") over its 65 bytes (v 27 or 28); the earlier Tacit key is SHA-256(sig), a different function of it. As safe as the wallet's own key: whoever can make the signature again can make the root. Adding a passkey later gives a PQ ID root, and the wallet moves its notes to the keys from it |

The browser bindings are `seedFromRoot` and `signatureRoot`; the tests pin both against HMAC-SHA256 worked out apart.

**Keys.** From the seed:

| Key | Derivation |
|---|---|
| spend secret (8 KoalaBear elements, never revealed) | prf(seed, "tacit-v2-spend-key" ‖ 0) ‖ prf(seed, "tacit-v2-spend-key" ‖ 1), each 8 bytes big-endian mod the prime |
| bind key (8 KoalaBear elements, revealed by an exodus `bind`) | the same from "tacit-v2-bind-key" |
| nullifier key | `nullifier_key(secret)`; a note's nullifier is `nullifier(nk, position)` |
| owner key | `owner_of(bind, secret)` = compress(bind_hash(bind), nk) |
| scan key (secp256k1) | prf(seed, "tacit-v2-scan" ‖ 0) ‖ prf(seed, "tacit-v2-scan" ‖ 1) mod (n - 1), plus one |
| ML-KEM-768 key pair | FIPS 203 keygen from d ‖ z = prf(seed, "tacit-v2-kem" ‖ 0) ‖ prf(seed, "tacit-v2-kem" ‖ 1) |
| spend key | prf(seed, "tacit-v2-spend-rand"): every spend's salt and memo randomness |
| box i's owner key (secp256k1) | prf(root, "tacit-v2-box-owner" ‖ i ‖ 0) ‖ prf(root, "tacit-v2-box-owner" ‖ i ‖ 1) mod (n - 1), plus one, with root = prf(seed, "tacit-v2-box") and i a big-endian u32; the box's owner is its Ethereum address |

**Address.** Version (1) ‖ owner key (32) ‖ scan key, compressed (33) ‖ ML-KEM-768 encapsulation key (1,184) ‖ checksum (4), 1,254
bytes, the checksum being SHA-256("tacit-v2-address" ‖ the 1,250 bytes before it)[0..4]; as text, `tacit2:` and the bytes in hex
(2,515 characters). The encapsulation key fixes the size whatever the encoding (base64url would still be 1,672 characters); hex needs
no alphabet table, reads in either case, and in capitals fits a QR code's alphanumeric mode in one symbol, while bech32m's error
detection is designed for strings under 90 characters. Reading an address checks that the owner key is eight canonical elements, the
scan key a curve point other than the identity, and the encapsulation key passes FIPS 203's modulus check. Nothing binds the three
keys to one another, so an address is authenticated as any address is, where it is handed over.

**Short address.** `tacit2:` and the address's fingerprint in hex, SHA-256("tacit-v2-address-id" ‖ its 1,254 bytes), 71 characters in
all (`encode_short`, `shortAddress`): what a person reads out, types or puts in a name record. A sender fetches the whole address from
anyone (the node, a registry, the recipient) and takes it only if its fingerprint matches (`shortAddressMatches`), so the lookup needs
no trust and no signature: it holds after a quantum computer as the hash does. A mistyped short address matches nothing; it cannot
send money elsewhere.
- **The node** keeps whole addresses by fingerprint (`POST /address`, `GET /address/<short>`).
- **The registry:** a wallet that had a tacit1 address registers its new one under the tacit1 key in the ERC-6538 registry, as
  `registerKeysOnBehalf` for scheme keccak256("tacit-v2-address-registry").
  - The registry stores only the 32-byte fingerprint. The whole address follows the call's arguments as extra calldata, which the
    registry ignores, and anyone recovers it as the transaction calldata's last 1,254 bytes.
  - This costs 119,063 gas, against 994,328 to store the whole address (the live registry's code, on anvil).
  - The node takes these registrations (`POST /register`) and its leader sends them (`starfish-leader/registry.mjs`).
  - The registry binds the address to a classical key, so a wallet keeps the first address it resolves for a contact.

A whole address cannot be shorter: ML-KEM-768's key is 1,184 of its bytes, and every standardized post-quantum
key encapsulation has a key of 800 bytes or more (ML-KEM-512's would make the address about 870 bytes at a lower security level).

**Memo** (`MEMO_LEN`, 1,152 bytes):

```text
memo  = ML-KEM-768 ciphertext (1,088) ‖ ephemeral secp256k1 key, compressed (33) ‖ value ciphertext (8) ‖ tag (16) ‖ pad (7)
s     = SHA-256("tacit-v2-shared-secret" ‖ ML-KEM shared secret ‖ ECDH point (33) ‖ ephemeral key ‖ recipient's scan key ‖ ciphertext)
value = BE64(value) ⊕ prf(s, "tacit-v2-memo-value")[0..8]
tag   = prf(s, "tacit-v2-memo-tag" ‖ ciphertext ‖ ephemeral key ‖ value ciphertext ‖ pad)[0..16]
rho   = (prf(s, "tacit-v2-rho" ‖ 0) ‖ prf(s, "tacit-v2-rho" ‖ 1))[0..48], six 8-byte big-endian values mod the prime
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
"tacit-v2-memo-entropy" ‖ the output's place in the plan, payment then change). Each output's slot is its place XOR
prf(k, "tacit-v2-slots")[0] & 1, so a slot's position says nothing of which output is the change. One spend built twice is the same
spend, byte for byte; two different spends share no randomness.

**Scanning.** Each landed block in order: its leaves, memos, nullifiers and deposit records as its `Published` event carries them
(the block's public values and every list it landed with, emitted by the contract itself, so a landing sent through another
contract reads the same), and the note root its `Landed` event names. The wallet opens every memo; where one opens, it recomputes the leaf for each asset
with its owner key, the value and rho, and a match at output i is its note at the tree's length before the block plus i. It keeps the
tree's frontier and, for each note it owns, a Merkle path that every later append moves (a right sibling the new leaves fall under is
one of the nodes the append computes), so it never stores the tree. A note is spent when its nullifier is published, and keeps the
height of the first block that published it. A block that does not follow (its root after is not the published one), or comes
without that root, is refused and changes nothing, so a block given twice finds no note twice.

**Building.** Every spend has two outputs, each with a memo:

- send: up to two notes of one asset (the smallest that covers the payment and fee alone, else the two largest), the payment and the
  change, and a fee of at least the asset's least, the rest a tip;
- exit: notes in, the change and a zero-value note out, and the exit to an Ethereum address, paying what its shares pay out at the
  rate, with a fee as a send's. A wallet made for its landing contract (`Wallet::at`, which takes a `Lander`: the contract, TAC, the
  TAC `switchTac` makes, at the contract's `SWITCHED_TAC` before it exists, DAI, wstETH and the boxes contract with its box
  code hash; the browser bindings make it so) never exits to any of those, names one for a refund or a box's tip, or reclaims a
  box to one: what reaches them stays there;
- deposit: no notes in, the deposit less its fee (all of it a tip: a deposit alone has no least) and a zero-value note out to the
  wallet, with `deposit(asset, shares, amount, body, refund)`'s arguments. A nonce makes each deposit's body new: `take_nonce` hands
  out the next of a counter that only rises, past any nonce whose body is landed or pending, so two deposits (or boxes) prepared
  before either lands never share a body, which would leave the second a deposit no block can take in;
- box: `new_box` gives the next box of an asset; `complete_box` makes the deposit of what a box holds at the rate then and the
  `complete` call its owner's key signs, with a tip in base units of the box's token to a named address or to whoever sends the
  call; `reclaim_box` the `reclaim` call.

Each builder returns a `Draft` that passes the spend crate's `check`; its proof (feature `prove`: the spend crate's prover, the proof
then checked against the spend's public words as the block program checks it) gives the block crate's `SpendIn`, the two memos and the
`forced_payload` bytes, which carry everything and are what a leader or `force` takes.

**Terms.** An asset and its pool as the last block left it are the input (`Terms::of` takes them from a state; the block's words 13
and 14 carry every pool). The wallet prices with the block crate's own `Pool` methods, the arithmetic the block program checks
spends with: what a deposit of some units buys, what an exit of some shares pays out, the least fee in shares, and the tip a fee makes,
with the asset's VIRTUAL and least fee. `exit_shares` and `fee_for_tip` find the fewest shares that pay out an amount or tip one by
searching those same checks. No block lowers a rate, so exits and fees built at the rate a wallet last saw still hold when they land;
a deposit buys with room to spare (`bought`'s slack), and one the rate has passed goes back from the landing contract at once. A test
holds each of these to the block program in all four assets at uneven rates, one unit or share either side.

**Recovery.** Notes, positions, paths and spent marks follow from the seed and the published blocks. `recover` takes the deposits
the landing contract holds pending (their records, from `Deposited`): each of the wallet's is found (`find_deposit`, over the fees it
deposits with and the nonces up to a gap past the highest found) and its spend rebuilt byte for byte, and the nonce counter moves
the gap past the highest nonce found; past those candidates, a deposit's refund address reclaims it after `RECLAIM_AFTER`. Its boxes
are found by deriving their addresses index by index until a gap of indices holds nothing, and the box counter moves past the last
one found. What a wallet sent to others is not on the chain in a form it can read: a memo opens only for its recipient.

**Browser.** Feature `wasm`: wasm-bindgen bindings for keys and the address, scanning, building and proving, the counters,
boxes with their completions and reclaims, and the exodus's calls (above), which compile for `wasm32-unknown-unknown`; proving draws its blinding from
`crypto.getRandomValues`.

**Tests.** Memos open for their recipient and for no one else, and any changed byte or length is refused; keys come from the seed
alone and addresses read back, with typos and keys that are no keys refused; the terms are the block program's; every path follows the
tree through appends of every shape; three wallets through three blocks (deposits, a send from two notes, exits, queued entries, a
tip) each find exactly their own notes, with paths to the chain's root and the nullifiers the block publishes; a wallet restored from
the seed reaches the same state; DAI and wstETH each take a deposit, a send with change and an exit, and their wallets recover from
the seed; one spend builds the same and two share no randomness; every builder's spend passes `check` and the block program takes it,
as its own or from the queue; a pending deposit is rebuilt from its record; and a deposit and a send proven for real land through the
block program with the spend relation. Two deposits on the same terms handed out before either lands have different bodies, and a
restored wallet hands out neither again; no exit, refund or box reclaim pays the landing contract, a token it holds or the boxes
contract; a funded box is found from the seed alone, completes into a deposit its owner signed with the tip it signed (and the
block takes it) or is reclaimed, and its signatures name its owner only for the message signed; the box vectors are pinned, and
`TacitV2BoxesVectorsTest` gets the same values from the contract.
