# TacitBlocks v2: the specification

The specification of the chain deployed on Ethereum mainnet on 2026-12-10 (`TacitBlocksV2` at
`0x0000000000000c9e1d42cbd694a1dd3715e22d83`, deploy block 26,599,069), revised from the core team's draft of 2026-12-07. Where it
and the code differ, the code wins. For a readable walk-through start with [`V2-README.md`](V2-README.md); every V2 document is
listed in [`V2-START-HERE.md`](V2-START-HERE.md). "The live chain" below is v1's `TacitBlocks` (`contracts/src/TacitBlocks.sol`,
`contracts/sp1/confidential/tacit-block/common` on `main`). Code: `contracts/starfish/src/TacitBlocksV2.sol`
(the landing contract), `contracts/starfish/block` (the block program, `tacit-block-v2`), `contracts/starfish/spend` (the spend
relation, `tacit-spend-v2`) and `contracts/starfish/wallet` (the wallet core, `tacit-wallet-v2`).

## What it is

Private ETH, TAC, DAI and wstETH notes on Ethereum, spent within the chain or exited. Every spend proof and every block's first
proof are hash-based; the second block proof, SP1's Groth16 on BN254, is a check beside it that governance may drop (below). Every
asset has a share pool, as the live chain's TAC does: a note counts shares of its asset's pool, every spend of notes gives the
holders a fee worth at least the asset's least, and every exit leaves 10 bps, so holders earn by holding. What a spend's fee is
worth above the least is a tip for whoever builds its block (the leader, who pays the gas). Users opt in; the live chain stays as
it is.

## Why blocks

A hash-based proof check costs millions of gas on Ethereum today, whatever it proves. One block proof covers every spend in the
block, so the check is shared, and the leader pays it; spends pay the holders their least fee and the leader whatever they add
above it.

## Kept from the live chain, unchanged in behaviour

Blocks land only on top of the state digest; leader turns (`TacitSeatsV2`, as the live chain's `TacitSeats`) with `WINDOW`, after which anyone may land; the
forced-spend queue (`force`, `FORCE_DELAY`, `MAX_FORCED`, `backlogged`; when an entry is overdue is under Forced spends); deposits
that go back to their refund address after `RECLAIM_AFTER`, by anyone's call (at once once stale); exits credit `owed` and
`withdraw` pays out; every published list checked against a hash in the public words; the state layout, the SHA-256 nullifier
tree (same genesis root as the live chain), the note tree's frontier, the share rate and its fees; no owner and no upgrade path.

## Changed

1. **Verifiers: a fixed set, all of which must accept.** One to four verifier contracts are fixed at deployment and every one
   not dropped must accept each block (`proofs[i]` for verifier i). The deployed chain has two: the hash-based leg first (Ziren,
   index 0) and the live SP1 path second (index 1), so a forged block needs both a BN254 break and a flaw in the new verifier, and
   v2 is never weaker than the live chain. The ops multisig may schedule a drop, which takes effect after `DROP_DELAY` (7 days,
   time to leave); scheduling one over another not yet made cancels that one. The first verifier, the hash leg, drops only from a
   chain that is `stuck`: retired, with no block landed for a day past `skipWait` (below; `STUCK_AFTER`, 8 days, on a first
   stall) while the oldest entry in the queue has been overdue for all of it. The day is the escape's: a block that passes the
   stalling entry over may always land before the hash leg can go. So a verifier that refuses every block cannot freeze funds (users queue their spends, nothing lands, and
   after the notice the chain goes on with the other leg), while an idle chain keeps its hash leg however long nothing lands: no
   landing is not demand left unserved. Requiring retirement makes the drop a way out for those already in, never a quiet downgrade
   of a chain still taking deposits; a stall the leader and governance make together still needs a public retirement, the notice,
   and an entry no one served for eight days, which anyone with both legs' provers can serve (posting an entry costs only gas, so it
   shows that nothing was served, not that anyone asked; and governance changes the caps at most once in any `TIME_WINDOW`, so it
   cannot make every block fail). A block landing cancels a scheduled drop
   of the first verifier, so a later stall needs a fresh schedule and its notice. One verifier always stays. It can never add one
   or point at other code.
2. **Four assets, fixed, each a share pool.** ETH is asset 1, TAC 2, DAI 3 and wstETH 4, in the contract and in the circuit (no
   listing); all have 18 decimals, and one value unit is 1e-8 of a token. Every asset's notes count shares of its own pool, the live
   chain's TAC pool for each: a deposit buys shares at the rate before its block, an exit pays at most their worth less 10 bps, and
   a spend of notes pays a fee in shares worth at least the asset's least at that rate (`MIN_FEE`: 0.00001 ETH, 0.01 TAC, 0.02 DAI,
   0.00001 wstETH). The fee's shares end, so what they are worth up to the least stays in the pool for the holders. What they are
   worth above it is a tip, paid as an exit of that worth (less 10 bps, which stays in the pool, so tipping a fee back to oneself
   is never cheaper than exiting), rounded down spend by spend: the block pays each asset's tips as one exit to the address it names beside
   its time (word 12), or leaves them in the pool where it names none. A deposit alone has no least, so its whole fee is a tip. Each
   rate counts a few dollars' worth of pool and shares that no note holds (`VIRTUAL`: 0.001 ETH or wstETH, 1 TAC or DAI), so no
   deposit or burn sets a share's price alone; the part of every fee those shares earn stays in the pool for good, so it is kept
   small. The
   least fees, the exit fee and `VIRTUAL` are written down in one place in the block program.
3. **Deposits name their spend by its body hash.** `deposit(asset, shareCount, amount, body, refund)`, every one naming the shares
   it buys: ETH by value, TAC, DAI and wstETH by transfer (all of it must arrive, so a token that keeps part of a transfer is
   refused); `refund` (not the caller) gets a reclaim, so a deposit box or an exit escrow can deposit for someone. The body must be
   one a spend can have (each 4-byte word below 2^30, as `body_hash` makes it), and neither `refund` nor whom `withdraw` pays is
   ever the contract itself or a token it holds, which could not pass a payment on (an exit credited to one stays with the chain).
   **A deposit pays what it says and the pool takes in what its shares cost.** The block program checks a deposit pays at least the cost of its shares at the rate before the block (`Pool::cost`, their worth rounded up) and adds only that cost to the pool; the landing contract works the same cost out from the pool counts of the block it lands on (`_cost`) and credits the rest of what was paid to the deposit's refund address in `owed`, as an exit's payout, so a page that asks for a little fewer shares than the amount buys (room against a rate that moves) loses nothing: the room comes back. A block that took a deposit in for less than it costs would not match the pool its words state, and fails to land.
   A pending deposit is kept by its record (asset, shares, body, amount) and its refund address, so one who copies a pending
   deposit's record makes a deposit of its own and keeps no one out. A landing names, beside the block's deposit records, the
   refund address of the pending deposit it takes in for each (two kept for one record are one spend's: whichever is taken, the
   other goes back to its own refund address), and `force` finds a deposit by its record and the caller as its refund address,
   which is how only that address may queue the spend that takes it in.
4. **A cap per asset** (`caps`, in value units, packed as word 17; `capOf(asset)` reads one) on what the chain holds for the
   asset's notes, its pool (what is sent to the contract otherwise counts for nothing), set at deployment and after by the ops
   multisig (`setCaps`), so a pilot can start small and grow without a new deployment. Each block names the caps it takes deposits
   in under (word 17), and the contract holds them to those in force at the block's time (`capsAt`): a change applies to blocks
   timed from it on, and a block timed before it, proven under the caps before (`capsBefore`), still lands. Governance changes them
   at most once in any `TIME_WINDOW` (several in one second count as one), so at most one change falls after any landable block's
   time and every block finds its caps. The block program takes
   a deposit in only while its pool, counting what comes in to it in the block (exits aside), stays within the cap: the builder's
   own deposits past it refuse its block, and a queued one past it is passed over and stays pending, reclaimable. The contract
   refuses a deposit that could not fit the caps at once, and a landing that would take what it holds past the caps in force,
   whatever its block says. No cap keeps a note in: exits and moves never read one, and a pending deposit that no longer fits
   (the caps lowered, or others taken in first) goes back without waiting out `RECLAIM_AFTER`: at once, or, if it still fits the
   caps before a change, once `TIME_WINDOW` has passed since it (until then a block proven before the change may take it in, and
   pulling it out would make that block fail). Pending deposits count nothing
   against the cap, so no deposit keeps another out; a broken verifier could reach what the chain holds (at most the cap, which
   governance sets) and the
   deposits pending, at most the cap's room of them a landing. Whatever the cap, an asset's notes and pending deposits stay
   within u64 value units, the block program's counts, and a deposit must buy its shares at the rate when it is made (one the rate
   has since passed goes back at once).
5. **Retirement.** The ops multisig may name a successor once; from then on deposits are refused, while blocks, exits and moves go
   on. Users move privately by moving their notes to the successor (Moving to a successor, below), or by exiting into their own
   deposit boxes at the successor, which only their owner's signature moves. Retirement records the successor for wallets: the chain
   sends a move wherever its spend says.
6. **The TAC switch.** Once, at once, the ops multisig may switch the chain to a new TAC (`switchTac`): v2 makes a token whose
   whole fixed supply, what the chain owes in TAC as it counts it (its notes, the credits not yet withdrawn and its pending
   deposits, whatever its old TAC balance says), is minted to itself, with no mint afterwards. The token is a fixed Solady ERC20
   made by CREATE2 under a salt set at deployment (`TAC_SALT`, mined for a short address or zero), with a creation code that takes
   no argument (it reads the supply from the chain), so its address (`SWITCHED_TAC`) is known from the chain's deployment on and
   nothing can be paid to it before the switch; from then on every TAC deposit, exit,
   credit and reclaim is in the new TAC, and the old TAC stays locked in v2 for good. It is for a bridge exploit that inflates TAC
   on Ethereum: TAC that entered before the switch keeps its value, forged TAC cannot come in after it. It must be immediate (a
   notice would let a forger deposit first), and it cannot take anything: each new TAC answers for one old TAC the chain owed.
   Nothing turns new TAC back into old: the new TAC is worth what the DAO and the indexers recognize it as, so a switch made without
   cause would leave every TAC note and credit in a token not yet recognized. Forged TAC that a block took in before the switch is
   switched too, since once a block takes a deposit in the contract cannot tell it from any other (the block program knows nothing of
   the switch), and refusing such a block would let one queued entry stop the chain. The TAC cap does not bound this: it holds the
   notes only, and credits (an exit's payout, the refund of a deposit that paid above its shares' cost) count against no cap, yet the
   switch mints new TAC for each. What bounds it is how long TAC deposits stay open after a forgery. So the switch is made in an order
   (deploy run book, "TAC switch"): the TAC cap to zero first, a wait of `TIME_WINDOW`, pending TAC reclaimed, every TAC credit paid
   with `withdraw` (open to anyone, and in old TAC, honest credits included), then `switchTac`, sent to builders privately.

## Dropped

Hops into the v1 confidential pool, locks and their claims, the TAC inbox and `sweep`, the blob path, ERC-20 listing, and every
BN254 constant. Moves to a successor are kept, in a new form for four assets (below).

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
| 15 | moves list hash: successor ‖ item (52 B) |
| 16 | successors' totals list hash: successor (left-padded) ‖ asset ‖ amount (96 B) |
| 17 | the caps the block took deposits in under: ETH, TAC, DAI, wstETH (u64 each, all ones for none), those in force at its time |

The state ends with the same eight counts in the same order (no cap is in it: each block names its caps). The contract holds every asset's pool to the
value it keeps for that asset's notes (`inChain`), so a block that says otherwise of any asset does not land.

Word 12's time and tips address are whoever proves the block's free choice; the block program reads neither. The contract holds the
time within `TIME_WINDOW` before the landing and no earlier than the last block's (it judges which queued entries are overdue,
below), and refuses tips named to itself or a token it holds, where nothing paid could be passed on; zero leaves the tips in the
pools. Its first four bytes count the queue entries the block passed over unread, which the program sets from its input and the
contract allows only once the chain is stuck (Forced spends, below).

## Forced spends

A fixed header the contract reads, ahead of the opaque proof: `anchor root (32) ‖ asset (32) ‖ flags (1: bit 0 deposit, bit 1 exit)
‖ [shares (8) ‖ amount (8) ‖ body (32)]`, then the spend's 10 public values, the proof (u32 length, bytes), a memo per output slot
and the rest of its body. The block program takes a spend whose proof verifies and whose header matches it, and passes over anything
else; an entry it cannot read at all (one that would stop the program, or that one leg's build refuses and the other's takes) a block
passes over unread once the chain has been stuck on it for `skipWait()` (below), so no entry holds the chain for good. Only a
deposit's refund address may queue the spend that takes it in. A spend proof
measures 119 to 123 KB (no bound in the code fixes that; `MAX_FORCED_LEN` refuses a longer entry), so a forced spend is one ordinary transaction (`MAX_FORCED_LEN` = 124 KiB, which leaves room under the
public mempool's 128 KB limit on a whole transaction for the call's framing and the transaction's own fields). An entry must also be
at least `MIN_FORCED_LEN` long, fixed at deployment (the deploy script sets 64 KiB and accepts 32 to 96 KiB): every entry a block
can take carries a spend proof, so the floor costs a real spend nothing, while each junk entry pays for its bytes. Whoever proves
blocks reads up to `MAX_FORCED` entries a block, so this is what bounds the work junk can push onto it.

**When an entry must be reached.** A block names its own time (word 12), at most `TIME_WINDOW` (1 hour) before it lands and no
earlier than the last block's. An entry is overdue once it has waited `FORCE_DELAY` by that time, or `FORCE_DELAY` + `OVERDUE_SLACK`
(10 minutes) by the clock, and every block reaches each overdue entry or reads `MAX_FORCED` (16) of them (those it passes over
unread, below, count nothing toward that). So an entry posted while a
block is proven makes the block late only if proving and landing take longer than `FORCE_DELAY` + `OVERDUE_SLACK`, and the bound is
that: any landing `FORCE_DELAY` + `OVERDUE_SLACK` or more after an entry was posted reaches it, or takes 16 entries ahead of it. In
the leader's turn, while an entry has waited `FORCE_DELAY` + `WINDOW` (`backlogged`), anyone may land, and only a block that reaches
past that entry.

**Escape from a poisoned queue.** The verifier's guards (`tacit_spend_v2::read`, below) make a queued proof that stops a guest
very unlikely, but a stuck queue would freeze every note, so the chain has a way past one that no one has to govern:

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
   count nothing toward that. The second and third conditions are `stuck` without retirement: every landing must reach an overdue
   entry, so they hold only when no block has landed for the whole wait while an entry was due.
   `skipWait()` is `SKIP_AFTER` (7 days) doubled for each block of a run that passed entries over: a stall continues the run
   when its first entry fell overdue within `EXODUS_AFTER` (30 days) of the last such landing (`lastSkipped`, `skipRun`, at most
   3). So a run waits 7, 14 and 28 days, and its fourth stall would wait 56: the exodus (30 days of that stall, below) opens first.
   Only a month in which no entry fell overdue ends a run.
3. **What an entry passed over loses.** Nothing but its place: a forced spend is posted again; a forced deposit stays pending (its
   `forced` mark is behind the queue, so its refund address may force it again, or reclaim it once `RECLAIM_AFTER` has passed). A
   leader that wanted to drop an honest entry this way would have to stop every block for the wait, and anyone may land after the
   window, reading it. Whoever posted it may post it again at once, and each time it is passed over again the next wait doubles,
   so a censor holds one entry out at most three times in a row (7 + 14 + 28 days, the whole chain halted in public) before the
   exodus answers it.
4. **Both legs at once.** A proof that only one leg's guest refuses stops the chain the same way (the legs commit different words
   for every block that reads it); passing it over unread clears it in both.

The first design asked each entry passed over to have been overdue for `SKIP_AFTER` itself. Two cases made that the wrong rule. An
entry posted while the chain is stuck on another is overdue once that one may be passed over, so no block may leave it unreached,
yet it has not waited `SKIP_AFTER`: passing over the first alone is refused as leaving an overdue entry, and passing over both as
too soon, so whoever posted a fresh poison every few days would hold the chain for good. And under `MAX_FORCED` an entry may wait
overdue for a week behind a flood while blocks land, reading 16 entries each; the per-entry rule would let a block pass it over with
no stall at all. The rule as built asks for what the design's argument rested on (a week with no landing while the first entry
waited overdue) and of each entry passed over only that it be overdue, so a run of poisons is passed over together and a flood is
read.

Tests: in the block program (`src/tests/escape.rs`), a block passing over the queue's next k entries moves the queue exactly where
the contract chained them, says k in word 12, takes none of them (a sound deposit among them stays pending) and holds none of their
bytes in its input; an entry that stops the program (a relation whose verifier panics on its proof) or that one leg refuses (two
relations disagreeing on it) is passed over unread and both legs commit the block's words. On the contract (`TacitBlocksV2.t.sol`),
each condition at its edge, by the block's time and not the clock; a count past what the block reached or the queue's end, or a
queue hash not the contract's, refused; poisons posted one after another passed over together; neither an idle chain nor a flooded
queue lets a block pass over anything; entries passed over count nothing toward `MAX_FORCED`; a deposit whose spend is passed over
queued again or reclaimed. The fuzz suite checks the rule against a model of it, the invariant suite lands blocks that pass entries
over after stalls, and the engine's runs stall and pass entries over (below).

**Reviewed before an audit (12-07).** An outside-the-code review of the contracts found, among others, that one forced TAC deposit
past u64 would have made every later block unprovable; that an entry posted while a block was proven could make it late; and that a
drop of the first verifier once scheduled stayed armed. Fixed: the block program passes over an entry that would carry its asset's
pool or shares past u64, and the contract keeps every asset within u64 value units; an entry is overdue by the block's own time (and
by the clock once `OVERDUE_SLACK` more has passed); a landing cancels a scheduled drop of the first verifier; the block names who
its tips are paid to; the proofs are checked after everything cheaper; a stale deposit is refused when made; a box completes only
while its owner's signature of the completion is good. `switchTac` must be sent privately, after the TAC cap is set to zero and every TAC credit is paid in old TAC (the cap does not bound what it
switches: see the TAC switch above).

## Exodus: every note out with no proof system (`freeze`, `commit`, `bind`, `exit`)

If blocks stop for good (both legs' provers gone, or a verifier that refuses every block), the notes would be stuck behind a proof
system no one runs. The exodus lets every unspent note leave with only hashes checked on
Ethereum, at the rate of the last block, with no proof, no admin and no fee.

1. **Freeze.** Anyone may call `freeze(stateBytes)`, once, when the oldest queued entry no block has reached has been overdue
   (`queuedAt[queueDone] + FORCE_DELAY`) for `EXODUS_AFTER` (30 days), whatever has landed since (`lastLanded` is not read: a prover that lands a block now and then,
   each time reading only the junk entries ahead of the one that waits, cannot keep it out of the exodus). An idle chain
   with an empty queue never freezes: whoever wants out queues a spend, and the chain freezes only if 30 days pass with that entry
   unserved. No retirement is needed. The price: a flood of entries that the provers cannot read in 30 days (each entry costs its poster the gas of 64 KiB of calldata
   or more; a landing may read as many overdue entries as its proof can carry, 16 being the least it must) freezes the chain, and the exodus is the way out for a chain that far behind. The rule reads `queueDone` as landings leave them, so a landing that passes
   entries over unread (the escape's skip, above) counts like any other; but each block of a run that passes entries over waits
   twice as long as the one before, and the fourth would wait 56 days, past `EXODUS_AFTER`. So the exodus answers a censoring prover
   too: one that keeps passing an entry over (posted again each time) gets three passes in a row, then the chain freezes 30 days
   into the fourth stall. The cost is that an entry no block can read (a bug in the block program, or one leg refusing what the
   other takes), posted four times within a month of each pass, ends the chain in an exodus instead of a stall. `stateBytes` are the last landed state's 2,264 bytes (the
   block program's `State::to_bytes`; the node's `GET /exodus` serves them), checked against `state`; from them the contract keeps
   the note root and count, the nullifier tree's root and record count, and each asset's pool and shares. For each asset it sets
   aside `exodusHeld = min(pool × UNIT, balance − pending deposits × UNIT − credits)`, what the exits share. From then on `land`,
   `force` and `deposit` revert for good; `reclaim` (at once: no `RECLAIM_AFTER` wait and no queued-entry check) and `withdraw` keep
   working. Every governance call stays callable and none reaches the exodus (the contract's top NatSpec says how each one reads
   after a freeze); a TAC switch after it pays the rest of every TAC exit in the new TAC at the share the freeze fixed.
2. **Commit, then bind.** A note names its owner key `owner_of(bind, spend)` = compress(compress(bind, [4, 0..]),
   nullifier_key(spend)) (the spend relation's **Keys**); with no proof system, the owner shows the two halves' preimages it may
   show, the bind key and the nullifier key, so a copier who reads them in the mempool must not win. Neither spends a note: the spend
   key, whose hash the nullifier key is, never leaves the wallet. `commit(c)` may be sent at any time, before the freeze or after,
   with `c = keccak256(abi.encode(chainid, lander, bind, nk, to))`: the chain id, the landing contract's address, the bind key and the nullifier key as the
   32-byte words the relation uses (eight KoalaBear elements, 4 bytes each, big-endian) and the address the notes will pay; the
   contract keeps the first time each `c` was sent. After the freeze, once `c` is `REVEAL_DELAY` (1 hour) old, `bind(bind, nk, to)`
   works the owner key out on chain (`ownerOf`), keeps the nullifier key (`nullifierKeyOf`) and binds the owner to `to`, which must not be zero, the contract or a token it holds. A bind whose commitment is earlier replaces a
   binding at any time, so the earliest commitment revealed holds it; a binding pays only once it is `BIND_SETTLE` (1 day) old. A
   copier can commit only after seeing the keys, so the owner's commitment, made before the keys were out, is the earlier one:
   the copier cannot bind over the owner, and a binding the copier made first is the owner's to take back whenever the owner binds.
   No payout locks a binding: a copier knows the opening of any note it sent the owner, and could otherwise send that note's exit to
   keep its own binding and hold the owner's other notes there for good.
3. **Exit.** Anyone may send `exit(owner, notes)` for a bound owner. Each note carries its opening (asset, six-element rho, value in shares),
   its position and its 32 siblings in the frozen note tree, and the frozen nullifier tree's record just below the note's nullifier
   (its value, next value, index and 32-level path). The contract works out the leaf, and the nullifier with the owner's nullifier key,
   checks the path reaches the frozen note root, and checks the record is in the frozen nullifier tree, below the nullifier and
   pointing past it or at nothing: the note was never spent. It marks the nullifier out and pays `value × (pool + VIRTUAL) /
   (shares + VIRTUAL)` units, rounded down, as `units × exodusHeld / pool` base units credited to the binding's address
   (`withdraw(asset, to)` pays them out). A zero-value note and an empty list are refused. The unspent notes' values add up to the
   pool's shares and the block program keeps the pool at or above its shares, so the exits add up to at most the pool; the contract
   also refuses an exit that would take an asset's units past what is left of the frozen pool, so payouts never reach pending
   deposits or credits. If the contract held less than the pool's worth at the freeze, which it never should, every exit of that
   asset pays the same share of its worth. What stays behind once every note is out, for good: VIRTUAL's part of what the fees
   added, `(pool − shares) × VIRTUAL / (shares + VIRTUAL)` units, and under a unit a note of rounding.
4. **The hasher (`TacitV2Hasher`).** Pure code, no storage and no owner: Poseidon2 over KoalaBear (width 16, the spend crate's
   constants: compress, `ownerOf(bind, nk)`, leaf, nullifier, a 32-level note path) and SHA-256's compression function (the nullifier tree
   hashes 64 bytes with no padding, which the precompile cannot do), refusing any input that is not canonical. The chain takes its
   address in its constructor; the deploy script checks its code hash against `programs/pins.json` (`exodus.hasher_codehash`).
   `script/gen-hasher.mjs` writes it (`--check` confirms the checked-in source is what it writes); `test/fixtures/exodus-hashes.json`,
   from the spend and block crates (`cargo run --example exodus_vectors` in `contracts/starfish/spend`), holds permutations,
   compressions, owner keys, leaves, nullifiers, both trees' empty roots and paths in each, and `TacitV2HasherTest` matches every one.
5. **Clients.** The wallet (`exodus.rs`) makes the commitment, the `commit` call for every deployment its seed holds notes on
   (`exodus_commit_calls`: each deployment a chain id and a landing contract, this one's first, so one CREATE3 address on two
   chains is two calls), the `bind` call, and the `exit` calls for every unspent note worth anything, five at most a call
   (`EXITS_PER_CALL`: about 2.7 million gas a note, and a transaction takes at most 2^24). It makes the `bind` call
   (`exodus_bind_call`) only from what each deployment's chain says at one block it has settled: `commits(c)` set and earlier than
   that block's time on every one (so a copier, who commits only after the reveal, is later everywhere, never tied), this chain
   `frozen()`, and its commitment `REVEAL_DELAY` old (a refused `bind` would still publish the keys). It makes exits once it has
   scanned exactly to the frozen state, each witness shows its nullifier absent, and the chain's `bindings(owner)` names the
   wallet's own address; with another bound it refuses, and only a commitment of the wallet's to its address that is earlier than
   the bound one (`bindings(owner).committedAt`) takes the binding back. In the browser `exodusCommitCall`, `exodusCommitCalls`, `exodusBindCall`, `exodusNullifiers` and `exodusExitCalls`. The node's `GET /exodus` serves the frozen state's bytes and, asked,
   a note's path and a nullifier's witness (asking names the note to the node; a wallet has its own paths and can build the
   nullifier tree from `/nullifiers`, in Rust; the browser bindings do not offer that yet). The leader refuses to land on a frozen
   chain.

**Cost** (forge): `commit` about 28,700 gas (36 bytes of calldata), `bind` about 150,000 (100), `freeze` 175,000 to 223,000 (2,340),
`exit` about 2.8 million a note (2,532 bytes for one, 2,432 more for each note after it; five notes about 14.1 million gas in 12,260
bytes). An exit is mostly its two paths: the note path's 32 Poseidon2 compressions and the leaf's two (about 1.6 million) and the nullifier record's
33 SHA-256 compressions in EVM code (about 1.0 million). A batch saves about 0.7% a note and is there for fewer transactions. A
freeze that also kept the roots of both trees' filled parts (the caller names them, the contract folds each up with the empty
subtrees once) would let a young chain's exits carry and hash only those levels: about half the gas while both trees hold under
65,536 records. It is not built.

**What binding reveals.** The bind key and the nullifier key are one pair per seed, the same on every TacitBlocks v2 deployment, so
one address serves them all and a wallet moves between them with no new address. Neither spends anything anywhere: a spend proves
knowledge of the spend key, which no `bind` reveals and the nullifier key only hashes (a test in each of the spend and wallet crates,
`a_revealed_bind_key_spends_nothing`, holds it). Once bound, anyone can work out the nullifier of every note of that seed on every
deployment, since the exit must: here the exits publish them anyway, elsewhere it links the seed's spends, past and future, so a
wallet that has used the exodus moves what it holds elsewhere to a new seed when it wants them unlinked. The bind key alone names no
nullifier. Anyone could also commit with the keys on another deployment, so
a wallet commits on every deployment its seed holds notes on before it binds on any; the earliest commitment always holds a binding,
so a copier's commitment there comes too late, and the owner's bind there takes any binding the copier made first. A deployment the
seed had not committed on before the reveal (one left out, or one its notes reach afterwards) is the first copier's for good. Until
the owner binds there, a note whose opening the copier knows (one it sent the owner) could pay the copier's binding once that is a
day old, so the wallet binds on each deployment once it freezes. The first address a seed commits to on a deployment is final
there: an earlier commitment of its own to another address holds the binding for good, and anyone may reveal it once the keys are
out. Anyone who knows a note's opening can send its exit, which pays whoever is bound; the wallet makes exits only while
`bindings(owner)` names its own address (the openings an exit carries are public once sent).

**Tests.** `TacitV2HasherTest` (every vector, every non-canonical input refused); `TacitBlocksV2ExodusTest` on a world built with
the hasher (12 notes of three owners in four assets, some spent and one of no value; a pending and a queued deposit, a credit):
freeze timing to the second on both clocks, a landing resetting it (one that passes an entry over too), the state bytes checked,
everything that must revert after it, reclaims and withdrawals, the set-aside with and without a shortfall, binding (early, late,
replaced only by an earlier commitment, a copier's binding taken back after a payout to it, dead-end addresses), every refused exit (wrong opening, path, position, witness, a spent note, a
note out, a zero-value note, an unbound or unsettled owner), anyone sending, governance after a freeze, and gas;
`TacitBlocksV2ExodusInvariant` (exits, refused exits, reclaims, withdrawals, gifts and time in any order on a chain short of ETH:
what is owed stays held, exits stay within the set-aside, every payout exact); and end to end, `TacitBlocksV2ExodusE2ETest` lands
the four blocks the wallet crate's `exodus_fixture` makes with the block program over the real note tree (three wallets, every asset,
deposits, sends, exits and tips, own and queued), freezes on the last state's bytes, runs each wallet's own commit, bind and exit
calldata, matches every wallet's total to the frozen rate, refuses every spent note by both the frozen tree's record below its
nullifier and a record from before it was spent, and withdraws every credit to the unit. The node's `GET /exodus` test replays the
same blocks and its witnesses make the same exit calls. On anvil (`tests/starfish-leader-anvil.mjs`), after the leader's nine
blocks, the prover stops, an entry waits 30 days, a third party freezes the chain on the node's state bytes, and both wallets commit,
bind, exit every unspent note with the node's witnesses and withdraw, in real transactions (a five-note exit used 13.83 million
gas, the transaction's own costs included); with its prover back, the leader refuses to land on the frozen chain.

## The block program (`contracts/starfish/block`)

Forked from the live `tacit-block-common`; depends only on `sha2`. It is generic over `Relation` (the proof check, what a canonical
digest is, the note tree's node hash and empty roots). A spend's 10 public values: note root (zero for no inputs), body hash, asset,
two nullifiers, two output leaves, and the deposit, exit and fee values, all counting shares of the asset's pool. The program checks
the body, the anchor, the fee (for a spend of notes at least the asset's least, at the rate before the block), the deposit and exit
amounts (at that rate, less 10 bps on exit), that no key is spent twice (nor by one spend: a note whose key is its own deposit's is
refused, and a queued one passed over), and moves the trees, the queue and each asset's pool by its own spends alone. A deposit is
taken in only while its pool, counting what comes in to it in the block, stays within the asset's cap, which the state carries from
genesis. The pricing is checked u128 arithmetic: a fee whose worth overflows refuses its spend, and a queued spend that would carry
its asset's pool past its cap, or its pool or shares past u64, is passed over. It is public on `Pool`, with the asset's index: the
checks the program makes (`covers`, `pays`, `tip`) and the most or least each takes (`bought`, `paid_out`, `least_fee`), which the
wallet builds with.

A deposit's record names what was paid; the pool takes in only `Pool::cost` of its shares at the rate before the block, and the landing contract credits the difference to the deposit's refund address (see Deposits name their spend). Both guests build with `overflow-checks = true` (`[profile.release]` in each guest manifest), so an arithmetic wrap panics and makes the block unprovable, never a block that proves a wrapped value; the block crate's corpus, the random engine and the mutation suite run the same checks.

The body binds the chain, the asset, the output leaves, the three values, each output's memo hash, the exit address, the amounts
that cross the edge and the spender's salt. A deposit names the body hash, so it names its whole spend; its nullifier is
SHA-256("tacit-v2-deposit-nf" ‖ body). The body hash is SHA-256 with the top two bits of each 4-byte word cleared, so it is eight
values of a 31-bit field.

**Checked against the contract.** The crate's test `fixture` builds three blocks on a chain whose DAI and wstETH pools are capped
(deposits in all four assets, the ETH and wstETH ones forced through the queue, junk in the queue, a DAI deposit forced past DAI's
cap and passed over; then exits and transfers in ETH, TAC and DAI, some paying the least fee and some tipping the leader the block
names, a wstETH exit forced through the queue, a queued double spend passed over; then, a week and ten minutes after the second,
a block passing over unread junk and the spend of an ETH deposit, and reading a DAI send after them) and writes
`contracts/starfish/test/fixtures/tacit-blocks-v2.json`; `TacitBlocksV2Fixture.t.sol` lands all three on the contract and checks the
state, every asset's pool, what the contract holds of each, the tips and every payout, that the third block's words naming a second
earlier are refused, and that the deposit it passed over may be queued again or reclaimed. Either side drifting breaks one of the
two. A seeded run of a few hundred random blocks (deposits, sends and exits in every asset, some queued, tips paid or kept, stalls
of a week or more with entries waiting, after which a block may pass the next overdue entries over, then every note that can pay its
way out exiting) checks after each block, in each asset, that the pool is at least the shares, the rate never falls, the shares are
the notes' and the pool is what came in less what went out (`src/tests/engine.rs`). Its runs, smaller, are the replay fixture
(`tacit-blocks-v2-random.dat`, version 3) that `TacitBlocksV2Replay.t.sol` lands block by block; each block that passes entries
over comes with its words naming the moment before it could, which the contract must refuse.

## Notes for a successor and for any reuse of the relation

Written down from an outside review (its I-7 to I-10); none is a defect of this chain.

- **Note tag and asset number share a cell.** A note's tag is 5 and sits in the cell the asset number also uses, so no fifth asset may
  be numbered 5. A successor with more assets keeps the tag outside the asset numbers, or gives it a cell of its own.
- **The same note in both input slots.** The relation's AIR accepts it; the block program refuses the spend (`block/src/lib.rs`, the
  keys-spent-twice check). Whoever reuses the relation under another block program carries that guard with it.
- **A block reading 1,100,000 queue entries** runs natively and stops in the Ziren guest on memory. Only a builder can make such a
  block, and the contract obliges at most `MAX_FORCED` (16) entries a landing, so no landing reaches it.
- **Four constraints for a successor.** It counts what it makes from `migrated` (what this chain credited to it), never from its
  balance, which anyone can raise; moves can precede its retirement notice, so it takes moves from heights before and after;
  it keys each claim by predecessor, block height and position in the moves list, each once; and it expects the switched TAC, not the
  token a predecessor held before `switchTac`.

## The spend relation (`contracts/starfish/spend`)

One Plonky3 AIR over KoalaBear, proven with a hiding FRI commitment (zero-knowledge). Every row is one Poseidon2 permutation
(Plonky3's own Poseidon2 AIR); fixed columns pin each row's role: per input, the nullifier key from the spend key, the owner key,
the salted owner, the leaf, 32 Merkle steps, the nullifier (37 rows); per output, its leaf. The nullifier key is `compress(spend, [3,
0..])`, the owner key `compress(bind_hash, nk)` with `bind_hash = compress(bind, [4, 0..])` a witness (so the bind key spends
nothing), a leaf `compress(compress(owner, [rho3, rho4, rho5, 5, 0..]), [rho0, rho1, rho2, asset, value as four 16-bit limbs])`
(rho six elements, about 186 bits) and a nullifier `compress(nk, [2, position])`, the spend key's alone. The relation id
(`ID_DESCRIPTION`, "relation 2 split keys rho 6") changed with them. Value balances over the integers: each limb decomposed into bits, sums carried limb by limb.

The commitments and the transcript hash with SHA-256: leaves and transcript through the `sha2` crate, Merkle nodes with SHA-256's
compression function (the nullifier tree's `h64`). It is the one hash both block zkVMs run as a precompile (SP1 and Ziren both patch
`sha2`), so a block program checks a spend at about the cost of its arithmetic. The verifier key (the fixed columns' Merkle root) and
the quotient sizing are written down as constants that tests check (`FIXED_COLUMNS_ROOT`, `SIZING`): upstream works both out on every
verify, about 78M zkVM instructions for the sizing alone. Plonky3's `uni-stark` is vendored at `0d80373` with that one addition
(`contracts/starfish/vendor/p3-uni-stark`).

The challenge field is KoalaBear's quintic extension (X^5 + X^2 - 1) and FRI runs at blowup 64 with 32 queries and 20 bits of query
grinding. Plonky3's own calculator (`p3-security`) counts **113 bits proven and 128 conjectured** (classical: a quantum attacker's
search counts for less) for this AIR (the `security_bits`
test prints the sweep). The proven figure is the list-decoding regime's, and it rests on the 2026 Johnson-regime proximity-gap bound
(Dao, Kominers and Thaler, DKT26, Theorem 5.12) for FRI's folding rounds and the opening batch. With the 2020 bound those two terms
used before (Ben-Sasson et al., BCIKS20, Theorem 1.5, which ethSTARK's analysis also uses), the same composite gives **96.6 bits**;
the test computes both and checks that its composite with the 2026 bound is the calculator's own. The unique-decoding regime, which
neither bound touches, gives 51. The calculator is fed the height every committed matrix has (2^8 rows with the zero-knowledge
ones, which the shape tests check); fed twice that, it would give 113 and 94.6. The quartic extension caps near 90 proven bits
whatever the other parameters, and the previous setting (quartic, blowup 8, 28 queries, 16 bits) gave 57 proven. More queries would
buy more, but a spend proof must stay under about 124 KB so that a forced spend fits one ordinary transaction.

Measured on a rented box (2016 Xeon, no SHA extensions): a spend proof is **119-123 KB** (mean 120.5 KB over twelve), proves in **0.5-1.0 s** and verifies in
about **1 ms**.

Tests: the AIR's permutation is the native one; honest spends hold (ETH transfer with exit, TAC deposit with fee, values that
carry across every limb); the constraints refuse more out than in, an exit beyond the inputs, someone else's note, a spent note
hidden behind a zero nullifier, the wrong position, ETH passed off as TAC, and a value limb past 16 bits; a proof fails against a
changed body, exit or outputs (all public values are absorbed into the transcript), and two proofs of one spend differ (the
blinding comes from the operating system; only the public fixed columns use a fixed seed); a proof is read whole (no bytes after it)
and in its one encoding (a varint written long is refused); the shape's constants follow from the AIR and the parameters, an honest
proof has exactly that shape, and every list one item longer or shorter, emptied or left out is refused.

**A queued proof cannot stop the chain.** A zkVM guest cannot catch a panic, so a forced spend whose proof made the verifier panic
would make every later block unprovable, and so would a proof that one leg's guest accepts and the other's refuses. Plonky3's own
README warns that its verifier may panic on some malformed proofs, so the verifier is handed only proofs of the one shape an honest
prover makes (`tacit_spend_v2::read`):

- **One shape.** The AIR and the parameters fix the length of every list in a proof (the commitments, the opened values of each
  matrix at each point, the random codewords' values, FRI's rounds, the queries, each round's openings and salts, the final
  polynomial) and `degree_bits`; only a Merkle multiproof's length depends on where the queries land, and it is at most the queries
  times its tree's height. `shape::holds` checks all of them, reading lengths (and that each grinding witness is zero, where the parameters grind
  nothing), before Plonky3 reads anything. The tests work
  each constant out from the AIR and the parameters and check an honest proof against them.
- **One encoding.** postcard reads a varint written longer than it needs, so one proof had many byte strings. A proof is read only
  when its bytes are exactly as long as its one encoding, which `shape::encoded_len` works out from the shape and the multiproofs'
  lengths: that holds only with every varint as short as it can be, so the bytes are what writing the proof gives. (Writing the
  proof out to compare would cost a quarter of a verify in a zkVM.)
- **Both guests run the malformed proofs.** `write_the_malformed_corpus` writes 3,004 entries (the honest proof, the same proof
  against another statement, no bytes, the honest proof with a long varint, and 3,000 mutants: structural ones through JSON, so
  every list and option can change and the result still decodes, and byte-level ones); a verifier-only guest for each zkVM
  (`sp1-block/verify`, `ziren-block/verify`, run by each host's `corpus`) checks every entry as the block program does and,
  separately, hands every proof that decodes to Plonky3's verifier with nothing checked before it. The corpus (422 of its entries of the one
  shape and encoding) is the same on both machines, built from one honest proof (`CORPUS_HONEST`). In SP1 6.10 and in Ziren
  `d991994c`, in both modes: 3,004 entries, every verdict the native one, no execution failed; the block program's check accepts
  one entry (the honest proof), Plonky3 alone two (it and its long-varint copy). The native fuzz
  (`malformed_proofs_are_refused_without_panicking`) runs the same kinds of mutants through both checks on every core: 183,000 in
  one run on 61 threads (58,248 structural ones that decode, 63,752 that do not, 61,000 byte-level), 26,085 of them of the one
  shape and encoding, none accepted and no panic.

What junk in the queue costs a block, measured in each guest past its reading of the entry (SP1 instructions, Ziren cycles): no
proof bytes, 4K and 21K; an entry refused by its shape or its encoding, its decoding and no more, which is less when the bytes stop
decoding partway (a proof's worth that decodes: 2.3M and 1.3M for the corpus's first mutant refused by its shape, 2.5M and 1.4M for
the long varint); one of the one shape whose values are wrong, until the first check it fails (the honest proof against another
statement: 3.8M and 3.4M); one whose author made its openings agree with its own commitments, up to a whole verify (the honest
proof: 10.2M and 10.0M). A block takes at most `MAX_FORCED` (16) queued entries, so junk adds at most about 165M SP1 instructions or
160M Ziren cycles, what 16 real spends cost: a cost to the prover, never a reason the block cannot be proven.

**Open:** Plonky3 marks `p3-poseidon2-air` for removal in a future release; the relation pins the revision and would carry its own
copy of those constraints after that.
## The block verifiers

The deployed set is two legs, every one of which must accept each block (`verifierAt(0)`, `verifierAt(1)`):

- **The hash leg, Ziren (`ZirenBlockVerifier`).** It calls the Solidity verifier that ZKM's OPSuccinct generator makes for one
  program (`contracts/ziren-shrink-verifier`), against SHA-256 of the eighteen words. `ZirenBlockVerifier` records the entry's code
  hash and takes only an entry that runs no code but its own (no DELEGATECALL, CALLCODE or SELFDESTRUCT that can run, no EIP-7702
  delegation); the deploy script requires the code hash committed in `contracts/starfish/programs/pins.json`. The deployed entry,
  `0x00000000000142412d89f92d9bb215f96cf8741d`, has that hash (`0xebdaade5...864c`).
  - **What is proven.** The recursion route (`e2e/prove-ziren-rec-leg.sh`; `V2-README.md` section 5.4): Ziren core and compress
    prove the block program; a zero-knowledge wrap of that proof (hiding WHIR over Poseidon2-KoalaBear), never posted; a recursion
    proof of a program that verifies the whole wrap; and a plain compact Keccak shrink of that, the only Ziren proof on chain. Its
    trace data comes from the wrap, so a block's privacy rests on the wrap's hiding. The recursion code is in our Ziren fork at the
    commit `pins.json` names (`ziren_zk.commit`). Ziren's compact shrink posted directly would not be zero-knowledge: it would open
    values of the block program's trace, which holds what the sorted lists hide.
  - **How it settles.** The streaming build settles a proof over three transactions (`begin`, then two `step` calls), each under
    the 16,777,216-gas transaction cap and the public mempool's size limit; `land` then reads what they recorded. On mainnet, blocks
    1, 14 and 15 took 19,956,664 to 20,006,428 gas for the three, and `land` 466,521 to 673,257 over blocks 1 to 15.
- **The SP1 leg (`SP1BlockVerifier`).** The live chain's path: SP1's on-chain verifier against the block program it pins
  (`contracts/starfish/sp1-block`), whose key the deploy script takes from `programs/pins.json`. Its Groth16 wrapper is keyed by the
  Praxis ceremony. It keeps v2 no weaker than the live chain while the hash leg is new.

**Landed end to end before deployment** (`contracts/starfish/e2e`): on a local Osaka node with the transaction cap, blocks proven
by both zkVMs landed on `TacitBlocksV2` with both verifiers real and moved the contract to the state the block program computes.

**The pinned programs** (`contracts/starfish/programs/pins.json`): each leg's block program as its ELF's SHA-256 and its key (SP1's
vkey; Ziren's program vkey, and the code hash of the shrink verifier's entry contract), so anyone can rebuild the programs and check
what each verifier pins. `programs/pins.sh sp1|ziren` rebuilds a leg's guests from nothing and compares; `--write` records them. The
build is the same on any Linux x86-64 machine with the toolchains (SP1 6.10 with rustup's nightly-2026-03-04; Ziren's guest
toolchain at `d991994c` with nightly-2026-09-17, the host SDK at our fork's pinned commit) and needs no Docker: the sources are
staged at one fixed path and the cargo home is reached through a link at another, the dependencies are locked and the toolchains
pinned. Before the deployment both legs were rebuilt and matched every pin. The deploy script checks the SP1 leg's key and the
Ziren entry's and the hasher's code hashes against the file; nothing on chain ties the Ziren entry to `ziren.program_vkey` (the
entry exposes no key), so the entry's baked key words were recomputed from it and the code hash of every contract is pinned. Any
change to `block`, `spend`, `vendor` or a leg's directory moves the pins.

Rollout:

1. **Pocket change (live since 2026-12-10):** a deployment with a cap, so a broken verifier reaches little.
2. **Full:** a deployment with {Ziren, SP1} and no cap, once the hash leg's verifier is checked; users move by
   exiting into it. Later, drop SP1 (7 days' notice) for a hash-only chain.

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

## The SP1 leg (`SP1BlockVerifier`)

The live path as one verifier of the set: SP1's on-chain verifier against the one block program it pins. Both legs run the same
block program (`tacit_block_v2::run` with the spend relation), so they prove the same eighteen words of the same block. The verifier
is one SP1 version's own, fixed for good (its `VERIFIER_HASH` names it), never SP1's gateway, whose owner may route proofs to
verifiers it adds later; the constructor refuses a verifier that names no hash.
## Cost inside a zkVM

Real blocks of real spend proofs (`tacit_spend_v2::bench::blocks`: n ETH deposits, then n spends of those notes), each zkVM's output
checked against the block program run natively, with the relation above:

Measured before the recursion route, on Ziren `d1932fd9`; the block program's own cost is the same on the route.

| Block | SP1 6.10 (instructions) | Ziren `d1932fd9` (cycles) |
|---|---|---|
| 1 spend | 11.4M | 12.0M |
| 4 spends | 42.2M | 42.2M |
| 16 spends | 165.7M | 162.8M |

About 10M per spend in either, plus 1-2M per block. On the way here: a spend cost 90M in SP1 before the vendored sizing; with
Keccak commitments Ziren (which has a Keccak sponge but no bare permutation) spent 29M per spend and 75M per block.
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

**Prover timings.** Once both prover results settle, the leader logs one `proverLegs` record per attempt, including failed attempts.
Count each record separately, since retries can share a `height`. Each of `ziren` and `sp1` has an `outcome` and elapsed `ms` from
command launch through local output checks, including remote round trips. A `success` means the command supplied a well-formed
proof string and matching public values. Verification, settlement and landing happen later. A command or output error is `failed`,
a deadline expiry is `timeout`, and the peer stopped because of either is `cancelled`. Exclude cancellations, `stub` and `disabled`
from prover failure rates. The last two have zero duration. An interrupted leader may leave no record.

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

## Still open

- **Outside review of the zero-knowledge wrap.** The recursion route is live; the written hiding argument for the wrap has not had
  outside review (`V2-AUDIT-GUIDE.md`, section 3).
- **Private moves in from the live chain.** Until then, exit through a deposit box.
- **The wallet in a browser across every flow.**
- **Quantum proof obligations** for the hash leg, listed in [`QUANTUM-STATUS.md`](QUANTUM-STATUS.md). The security parameters
  themselves are fixed in the deployed build.
