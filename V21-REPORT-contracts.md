# V2.1 contracts report (class K core, plus a periphery router)

Branch `successor/v21-contracts`, cut from origin/starfish-spec 84865cc34. Everything is local: nothing pushed, no transaction sent,
no deploy. Compiler solc 0.8.39 (prague, via_ir), forge 1.5.1 (the version CI pins). Class K means a new deployment: the core's
ABI gains functions and one constructor argument, and the code pin moves.

Read first:

* The core's runtime is 24,527 bytes (optimizer_runs 200) against EIP-170's 24,576: 49 bytes of room (the alpha: 23,742). It was 24,418
  before the gas-tracking forced fee (2.2) was added. Forge tests do not enforce the limit, so `test_theCodeFitsTheContractSizeLimit`
  does. The first V2.1 build was 27,093 bytes and could not have been deployed. A build setting buys room without touching a source
  line: see 2.7b (optimizer_runs 50 gives 306 bytes more than 200 for +21 gas a block, 20 gives 364 for about +400).
* Governance is kept as live: same functions, same selectors, same conditions. The diff against origin/starfish-spec is NOT literally
  empty, only mechanically different in four functions (section 2.8). `switchTac()` keeps its live signature (0x3be5e48c) and
  conditions, but the SwitchedTac creation code now comes from storage (`tacCode`, slot 26) instead of being embedded in the runtime.
* FROZEN: `TacitBlocksV2.sol` at commit ca79211fc (the gas-tracking forced fee, the last source change) and `TacitSeatsV2.sol` at
  919b1e0ef. After them only tests, the report and the unpinned gate changed. No storage slot moved at any point.
* Fork tests (public RPC, a fork at the latest block, nothing sent) now run and pass: `DeployTacitBlocksV2ForkTest` 7/7 (with scratch places
  made on the fly), `TacitV2CallsForkTest` 4/4, the new `TacitV2CallsNewCoreForkTest` 2/2, `TacitV2PeripheryFork` 8/8. A separate rehearsal
  (`/Users/z/q6-final/v21/contracts-rehearsal/REHEARSAL-REPORT.md`, done by another agent) landed 34 real mainnet blocks through the new core
  with their real proofs and the real Ziren entry's code; its measured gas replaces my fixture estimates (below). Not run by me: the FV
  tools, JS/anvil tests. Section 6.
* The deployment inputs: `script/create3.json` is now the NEW deployment's places (eight core places from the salt bank, the Ziren
  places carried over; made by `script/gen-create3-places.py`); the alpha's file is the fixture `test/fixtures/create3-alpha.json`;
  `CREATE3_PLACES` points the script at any other file. `TAC_SALT_MAINNET` / `SWITCHED_TAC_MAINNET` hold the mined pair, CONFIRMED BY z (14 Dec 2026)
  for the core place 0x000000000000001a8f86d612db457d7c0252a282 (2.12).

## 1. What changed, in short

| | Alpha | V2.1 |
|---|---|---|
| A landing whose parent was overtaken | the ~20.5M gas of streaming txs is spent before `land` says `NotOnTop` | `check` (a free `eth_call`) and `ZirenStreamGate` (atomic check on every streaming tx) refuse it first |
| Forced entry (`force`) | free; an overdue entry must be included | needs `forceFeeNow()` ETH: the gas of carrying one maximum-size entry (4.5M) at the block's base fee, at least `FORCE_FEE` (0.001 ETH default) and at most 0.01 ETH, held, and paid to the address the block names (`fee_to`, else the lander) |
| Exits, tips, deposit overpay, successor totals | credited; someone pays a `withdraw` tx (48-65k gas, 1-2 a block) for each | pushed inside `land`; credited only when the receiver refuses (`withdraw` stays for those) |
| `inChain(asset)` | a mapping, written whenever a landing moves a pool | a view: the pool word the last landing wrote minus `exodusTaken` (no extra writes) |
| Deploy script | needs exactly as many kernel places as the entry has kernels (40 vs 38 fails closed) | `ZirenKernelCount` in the places file picks how many are used |
| Seats `HOUSE` | immutable | storage `house`, two-step handover (`proposeHouse`, `acceptHouse`) |
| Runtime size | 23,742 B | 24,527 B (limit 24,576), held by a test |

Measured on REAL blocks (the rehearsal: 34 real mainnet alpha blocks replayed from genesis through the new core with their real land
calldata, real Groth16 proofs and real streaming txs, section 3): `land` averages 499,345 gas against the alpha's 533,660 (-6.4%), and
-17.4% against the alpha's `land` plus the leader's `withdraw` txs (604,489). My four-fixture-block figure of -41% (1,873,762 to 1,105,688)
does NOT hold on real blocks: the fixtures are exit-heavy. Whatever the figure, it is small against the whole settlement: the ~20.5M of
streaming and the ~0.2M Groth16 check dominate, so the contract-side saving is about 0.1M of about 21M (0.5%). The value of the package is
robustness (a loser stops cheaply, forced entries pay the leader, users get paid without a pull), not gas.

## 2. The six items: what I found, what I did, why

### 2.1 Loser pays the full settlement

Finding (read in the code): `land` already checks `NotOnTop`, `BadTime`, `BadQueue` and the rest BEFORE it calls any verifier, so a
loser's own `land` reverts cheaply. The waste is the streaming transactions before `land`: the entry (`begin`/`step`, the generated
Ziren shrink verifier, not mine) records segments and knows nothing about the chain's head.

Considered and rejected: an on-chain claim/lease of a block (a free claim lets a squatter hold off honest leaders for one cheap tx per
lease, a bond is out by design, and it adds state and a liveness argument); a head check inside the entry (the verifier agent's scope).
Cheap early reverts for already-landed blocks already exist and do not touch the real cost.

Done: a stateless view `check(lander, publicValues)` on the chain that runs exactly the pre-verification admission `land` runs (the same
internal `_admit`, the same errors in the same order; the turn check is included when `turn()` can be read without writing, by an
assembly `staticcall` that skips the check when it fails), and `ZirenStreamGate(chain, entry)`, stateless and ownerless:

* `begin(address lander, bytes publicValues, bytes chunk)` calls `chain.check(lander, publicValues)`, stops with `AlreadyVerified` when
  the entry already holds the digest (`verify("", digest)`; an entry whose `verify` reverts counts as not holding it), then
  `entry.begin(chunk, sha256(publicValues))`.
* `step(address lander, bytes publicValues, uint256 index, bytes state, bytes chunk)` calls `check`, then `entry.step`.

The gate judges the `lander` it is told of, never `msg.sender` (see the finding below). It is optional and cannot block anyone: the
entry (no CALLER or ORIGIN opcode in the live entry's runtime, scanned) takes the same calls from anyone, the gate records nothing, and
the chain does not know it exists.

Finding from the evaluation agent (2.10 of the eval note), CONFIRMED in my first version and FIXED: the gate judged `msg.sender` as the
lander, so a worker wallet with no seat would have got `NotYourTurn` inside WINDOW even when streaming for the leader. Now any wallet
may stream for the lander it names; naming a lander that is not on turn only makes the call fail (so the choice costs nobody else
anything); `land` is unchanged (its turn rule applies to the sender of `land`). Tests: a worker wallet streams for the leader inside
WINDOW, the gate judges the named lander and not the sender, after WINDOW any wallet streams and lands.

What it saves, honestly: a refused tx still pays its calldata (EIP-7623 floor), so by arithmetic (not re-measured) a refused `begin` costs
about 2.5M instead of 11.65M, a refused `step 1` costs what it costs anyway, a refused `step 2` about 3.9M instead of 5.35M. A loser
overtaken before its `begin` is mined pays about 2.5M instead of 20.5M. The gate costs gas when the leader has no rival, MEASURED on the
real entry's code (rehearsal, block 1, fresh entry copies, isolated txs): begin +72,519, step 1 +47,147, step 2 +79,686, about +199,000
gas a block (0.97% of about 20.4M), +640-670 bytes of calldata per call (`check` alone is 22.7k-28.0k of it). My earlier figure of 0.10-0.14M
came from a stub entry and was wrong; the real entry makes it about 0.2M.

RECOMMENDATION: a lone leader should NOT send its streaming txs through the gate. It should call `check(lander, publicValues)` as an
`eth_call` (free) before each streaming tx and before `land`, and send straight to the entry. The gate is only worth its +199k when a rival
may overtake the block while a tx is in flight (about 12 s), and then only for the txs already sent.

The gate does not read the entry's state layout (I could not confirm it for the alpha's generated entry). Against the real generated
entry's runtime (etched, immutables blank) `verify("", digest)` answers without reverting and not true for an unstreamed digest
(`test_theRealEntryDoesNotSayDoneForAnUnstreamedDigest`); `begin`/`step` of the real entry were not run (they need its kernels).

### 2.2 Forced entries

What the block program enforces (guest code, read only, `contracts/starfish/block/src/lib.rs`): a spend of notes must pay a fee of
at least `MIN_FEE` (ETH 1000 units = 1e-5 ETH, TAC 1,000,000, DAI 2,000,000, wstETH 1000), and that minimum STAYS IN THE POOL (it goes
to the share holders); only the part above it is a tip, paid by the block as one exit per asset to the word-12 `fee_to` address (or left
in the pools when `fee_to` is zero). A spend with no live notes (a deposit alone) has minimum 0, so its whole fee, a tip, can be 0. So a
forced spend can carry a zero tip and the leader that must include it earns nothing. The guest cannot change, so the fix is in the
contract.

Done: `force(bytes payload)` is `payable` and needs `msg.value >= forceFeeNow()` and a whole number of value units (1e10 wei).
`forceFeeNow()` is a public view, `min(FORCE_FEE_CAP, max(FORCE_FEE, ceil_to_unit(block.basefee * FORCE_FEE_GAS)))`:

* `FORCE_FEE` (the floor): an immutable constructor argument, a multiple of the unit and at most the cap (the constructor refuses
  more); the deploy script defaults it to 0.001 ETH (`FORCE_FEE` env) and refuses more than 0.01 ETH.
* `FORCE_FEE_GAS` = 4,500,000: the gas a landing spends to carry one entry of the largest size. Derivation: MAX_FORCED_LEN is 126,976
  bytes; the EIP-7623 floor is 40 gas for a nonzero byte (5.08M if all were nonzero), and my measured landing (45,924 B of calldata, 4,719
  of them zero) costs 37.4 gas a byte at the floor (4.75M for a full entry); 4.5M is 35.4 gas a byte, a deliberate 5% under the
  measured mix (a real payload has zero bytes; the evaluation agent's estimate was 4.4M-4.5M). It is a policy number, not an exact cost.
* `FORCE_FEE_CAP` = 0.01 ether (a multiple of the unit, so 1e6 units, far inside the uint56 packing): a gas spike cannot price the
  emergency door out of reach. At a base fee of 2,222,222,222 wei (2.2 gwei) and above, `force` asks the cap.
* Both are compile-time constants, `internal` (no getters: public getters cost bytes the core could not spare), no governance, no
  storage; the per-entry fee still packs in the `forcedAt` slot. The fee math is unchecked and cannot overflow (the product is taken only
  under the cap and a larger base fee short-circuits to the cap), tested at a base fee of 2^64 - 2.
* Wallet quote: read `forceFeeNow()`; the base fee can rise about 12.5% a block, so send some margin (any more than the minimum is
  escrowed whole and goes to the block's payee). Examples: 0.08 gwei -> floor 0.001 ETH; 1 gwei -> 0.0045 ETH; 2 gwei -> 0.009 ETH;
  2.23 gwei and up -> 0.01 ETH.

The value is held per entry (packed in the entry's existing `forcedAt` slot with the post time and the poster: no extra storage write)
and a landing pays the sum of the entries it took (`queueDone` to `done`, passed-over entries included) to the block's `fee_to`, or to
`msg.sender` when `fee_to` is zero. `ForcedPaid(height, to, amount)` is emitted; a payee that cannot take it in `PUSH_GAS` is credited.
No bond, no admin, nothing that can change. The no-censorship guarantee is untouched: any user that pays the fee can force, an overdue
entry must still be included. If the chain freezes, `refundForced(i)` credits an entry no block took to its poster (the freeze counts the
escrow as kept, so it never enters the exodus pool).

Who is paid (a design question from the FV session): NOT necessarily the wallet that sends `land`. The payee is the block's own
`fee_to` word (word 12, the same address the block's tips go to), which whoever proves and builds the block chooses; `msg.sender`
is paid only when that word is zero. That is intended: the leader/prover that built the block is paid for it whichever wallet sends
the transaction, and a copy of the landing sent by someone else takes nothing (`test_theLanderOfTheBlockThatTakesTheEntriesIsPaidTheirEscrow`).

Two judgement calls to review: (1) the escrow of an entry the block PASSED OVER unread is paid like one it took (the loop runs
from `queueDone` to `done`). Intended: an entry can be passed over only once the chain has been stuck on it for `skipWait` (7 days or
more) with it overdue for all of it, so it is exactly the junk or unreadable entry that held the chain; its fee is the price of that
stall and of the landing that clears it, not a deposit to return. Refunding skipped entries would make a junk entry that stalls the
chain free for its poster. The fee of a junk entry is therefore lost by its poster and paid to the block's payee; the poster of a real
spend pays the same fee and gets its spend taken. An honest leader prefers to include a readable entry (the same payout plus its tips). (2) The sum is a loop of one cold read per entry taken, only when
any escrow is held (about 2.3k gas each); posting an entry costs at least `MIN_FORCED_LEN` bytes of calldata, about 450 times more.

### 2.3 Withdraw payouts

Measured: in the fixture world the alpha's payouts needed 425,399 gas of `withdraw` txs after block 2 and 180,996 after block 4.
Options: pay in `land`, let recipients pull (the alpha, with the leader paying to push), or let anyone call with an incentive (needs a
rule and state). Decision: pay in `land`.

Exits, deposit overpay, successor totals (moves) and the escrow are paid when the block lands, after every book is settled
(`land`, `withdraw`, `deposit`, `force`, `reclaim` are `nonReentrant`). All payouts are written into one memory list (3 words each)
while the block's lists are checked and paid in one loop (`_payOrCredit`): ETH by `trySafeTransferETH` with `PUSH_GAS` = 10,000 gas in
the receiver, tokens by an assembly `_tryTransfer` (a revert, a false, or no code is a refusal). A payee that is a dead end, refuses
or needs more gas is credited exactly as before (`owed`, `totalOwed`) and `withdraw` pays it. `Withdrawn` is emitted for a pushed
payout too. Order of writes: every book (state, roots, pools, queue, escrow) is written before the first push; the only writes after a
push are a refusing receiver's `owed`/`totalOwed` credit.

Consequences: a refusing or gas-burning receiver costs the lander at most `PUSH_GAS` plus a credit write (tested); a token that calls
back into the chain cannot re-enter (tested for `withdraw`, `force`, `reclaim`, `deposit`, `land`); a receiver that is a fresh account
costs the lander the 25k new-account charge (why the worst-case heavy block rose); contract wallets that need more than about 12k gas in
`receive` are credited and pull. The leader can no longer skip dust exits, since landing pays every exit.

### 2.4 Gas of `land`

* `inChain` is the pool word the previous landing wrote (no mapping, no extra SSTOREs): a landing keeps the four counts in memory and
  checks the block's pool words against them. `freeze` keeps the old semantics (a frozen state naming a larger pool than the chain
  counted has the excess counted as `exodusTaken` at once, so exits stay held to the chain's own count; the repo's adversarial solvency
  invariant caught the first version of this).
* Pushed payouts: no `owed`/`totalOwed` SSTOREs on the common path; one memory list and one loop (this also took 602 bytes of code out).
* The packed `forcedAt` slot (post time, escrow, poster); `check`/`_admit` split so the admission code exists once.

Looked at and not done: the `Published` event (25-30k for a 1-spend block) is the wallets' data availability and stays; `_listHash`
copies a list twice (a few hundred gas per nullifier, not worth the complexity); the `knownRoot` write is needed for forced anchors;
the clock fields already share two slots.

### 2.5 Streaming interface, and the 40-vs-38 kernels

* The Ziren leg is one external call to the entry's `verify`, which reads what `begin`/`step` recorded; a landing whose proof was
  recorded costs the same as any other, nothing to save there. The gate removes a duplicate `begin` of a digest the entry holds.
* `script/create3.json` holds 40 kernel places, the R33 candidate build has 38, and the deploy script required the two to agree.
  `readPlaces` now counts only keys of the form `ZirenKernelNN` and, when the places file has `"ZirenKernelCount": N`, uses the first N
  (1 up to the number of places). The entry's `kernelCount()` and each kernel's address are still checked on deploy and on verify, so a
  wrong N is refused there. The Ziren places of `script/create3.json` still list 40 kernels with no count key: whoever deploys R33 adds
  `"ZirenKernelCount": 38`. Tested (and on the live 40-kernel entry by the rehearsal: a count of 38 is refused there, 0 and 41 too).

### 2.6 Hardening

Reviewed (read in the current code): the new payout paths; `land` ordering; reentrancy; griefing and liveness (turn, WINDOW, backlog,
overdue and skip rules, queue skipping, freeze, exodus accounting); caps; Seats `turn()` and the leader draw; Boxes; Zap.

Found and fixed: the freeze count mismatch above (adversarial FV invariant C1); the gate's `msg.sender` flaw (2.1); `FORCE_FEE` is
bounded in the deploy script; the gate no longer depends on the entry's state layout or on `verify("")` not reverting; the invariant
handler exercises the escrow; a token-hook test shows no entry point re-enters while a landing pays. No exploitable issue found in the
unchanged code. Seats, Boxes and Zap were read, not re-audited in depth (the 12-07 audit stands).

Suspicions I could not confirm or close:

* The state layout of the alpha's generated entry (does it begin with the digest): unverified; the gate does not need it.
* The cost of a real Seats `turn()` read inside the gate's check: not measured (the rehearsal's turn stub names no one; `check` alone was
  22.7k-28.0k).
* A live exit to a contract wallet needing more than ~12k gas is credited, not paid; the wallet/leader should say so.
* `FORCE_FEE` is a policy number (0.001 ETH), chosen from block costs, not from live forced-entry data.
* The FV artifacts (halmos, lean, kani, kontrol, certora, apalache) describe the alpha; see 2.11 for what the new code breaks in them.

### 2.7 Contract size (EIP-170)

| step | core runtime bytes |
|---|---|
| first V2.1 build | 27,093 |
| `switchTac(bytes)` with the creation code in calldata | 25,125 |
| all payouts in one list and one payout loop | 24,523 |
| `_tryTransfer` in assembly | 24,416 |
| `freeze` reads each asset's count in its loop | 24,341 |
| `check` reads `turn()` with an assembly `staticcall` (still the calldata `switchTac(bytes)`; abandoned, see 2.8) | 24,278 |
| stored-code `switchTac()` (governance-preserving) | 24,418 |
| gas-tracking forced fee (`forceFeeNow()`, two internal constants; public constants and checked math had made it 24,694, over the limit) | **24,527 (final)** |

Runtimes now (from the build artifacts): core 24,527 (margin 49); Seats 5,719; stream gate 1,585; router 3,413; router box 1,645;
Boxes 5,982; Zap 3,257; ZirenBlockVerifier 619; SP1BlockVerifier 739. Anything added to the core must watch the 49 bytes. I tried
replacing the CREATE2 revert bubbling by a `BadToken` check: 24,465 bytes (at that time, against 24,418), worse, so not used.

### 2.7b The optimizer_runs knob (measured, nothing changed on the branch)

`FOUNDRY_OPTIMIZER_RUNS=n` on the commit before the fee change (core 24,418 at 200). Runtime bytes of the core / Seats / gate / router:
200: 24,418 / 5,719 / 1,585 / 3,413; 100: 24,329 / 5,706 / 1,576 / 3,403; 50: 24,270 / 5,741 / 1,576 / 3,403; 30: 24,229 / 5,728; 20:
**24,212** / 5,739 / 1,576 / 3,412; 15 and below: 24,328 (the same for 15, 10, 5, 2, 1: the curve is not monotonic, 20 is the minimum).
So the knob buys at most about 200 bytes (about 250 on the current source). Land gas against 200 (fixture blocks): n=50 +21 gas a
block (+69 on one), heavy 16-entry landing +21; n=20 +117 / +404 / +186 / +240 on the four blocks, heavy +937 (0.07%), and the Groth16
check +754 (214,205 -> 214,959). At 0.08 gwei 1,000 gas is 8e-8 ETH (about $0.0002 at an assumed ETH price of $3,000): the worst
case, +404 gas a block, is about $0.0001. A changed `optimizer_runs` changes every bytecode compiled here and so every code pin
for the new deployment: `programs/pins.json` `.code` (TacitBlocksV2, TacitV2Boxes, TacitV2Box, TacitV2Zap, ZirenBlockVerifier,
SP1BlockVerifier, SP1VerifierPraxis, FixedTurns, TacitSeatsV2) and `exodus.hasher_codehash` (the runtime hash of TacitV2Hasher: if V2.1
reuses the already-deployed hasher, its code was built at 200 and cannot be repinned, so the options are a new hasher or keeping 200
for that contract), plus the `SWITCHED_TAC` / `TAC_SALT_MAINNET` mining (it hashes SwitchedTac's creation code). The Ziren entry's pins
do not come from this compile. Not regenerated.

Literal alpha `switchTac` (a throwaway copy, `new SwitchedTac{salt: TAC_SALT}()`, no `tacCode`), measured on the commit before the fee
change: 26,246 bytes at 200 and 26,016 at 20 (1,670 and 1,440 over EIP-170), still 25,838 at n=20 with the push branch of `_payOrCredit`
cut out (an approximation: the payout list stays; the push code is worth only about 184 bytes). So the knob cannot make governance
literally identical to live while keeping the K package; that needs about 1.3-1.5 KB cut elsewhere (not measured which parts).

### 2.8 Governance: what is the same and what is not

Per z's call the beta core keeps live governance exactly: the ops multisig, `switchTac`, `scheduleDrop`/`cancelDrop`/`drop`, `setCaps`,
`retire`; `drop()` is unchanged (no extra guard for index 1). Checked:

* Constructor `governance` = the live ops multisig: live core `0x0000000000000c9e1d42cbd694a1dd3715e22d83` `GOVERNANCE()` =
  `0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2` = the script's `OPS_MULTISIG` = `contracts/deployments/1.json` `engineAdmin`
  (compared byte for byte, `cast call`, read only, earlier session).
* Initial caps = the live `caps()` values: 10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH (= the script defaults and `PILOT_CAP_*`).
* Diff against origin/starfish-spec, function by function, comments and whitespace ignored (a throwaway script, re-run on the final
  source): IDENTICAL: `onlyGovernance, scheduleDrop, cancelDrop, _cancelDrop, drop, skipWait, setCaps, capsAt, capOf, retire, verifierAt,
  _enabledCount, _capIn, _packCaps, _units, _deadEnd, _delegated, tokenOf`. DIFFERENT, mechanically, same semantics: `switchTac`
  (`inChain[TAC_ASSET]` -> `inChain(TAC_ASSET)`, and `new SwitchedTac{salt: TAC_SALT}()` -> `_newTac()`, a CREATE2 of the stored code
  that reverts with the create failure's returndata), `stuck` and `_skipRun` (`queuedAt[queueDone]` -> `queuedAt(queueDone)`),
  `_pastCaps` (`inChain[asset]` -> `inChain(asset)`). So the diff is NOT empty. Why: a literally identical `switchTac` body embeds
  SwitchedTac's creation code in the runtime (+2 KB), which does not fit EIP-170 together with this package. Options were: A, the
  creation code stored at construction in `tacCode` (chosen; the selector and every condition are the live ones; covered by the code pin,
  `checkCode` and `_sameGenesisSlots`; costs about 1.44M gas once at deploy); B, calldata `switchTac(bytes)` (changes the multisig's
  call, abandoned); C, drop K features (2.7b: dropping the push code frees only about 184 bytes and the optimizer knob at most about 250, against
  about 1.8 KB the literal body costs, so this means cutting something larger, for example the forced-entry escrow; not measured).
* Test: `test_switchTacMakesTheTokenFromTheCodeTheChainKept`.

### 2.9 Seats: two-step handover of the house

`HOUSE` was an immutable. Now `address public house; uint64 public houseGoneFrom; address public proposedHouse;` (house shares a
slot with `houseGoneFrom`). Functions: `proposeHouse(address next)` (only the house; `next` nonzero else `BadTerms`; a new proposal
overwrites), `cancelHouseProposal()` (only the house; `Nothing()` if none), `acceptHouse()` (only `proposedHouse`). Events:
`HouseProposed(house indexed, next indexed)` (next zero = withdrawn) and `HouseChanged(from, to)`. There is no owner, admin or pause;
`HOUSE_SEATS`, `SEAT`, `SLOT_BLOCKS`, `EPOCH_SLOTS` stay immutable. The constructor argument is now `house_`. The `HOUSE()` getter is
REMOVED (no alias): readers must call `house()`. `retire`, `announce` and `leaderAt` read `house`; `leaderAt` follows the new house at once
including past blocks (no history); retirement and the standing seats pass with the role; the new house must `announce` its endpoint.
Because `house` is storage, the code pin cannot see it, so `checkGenesis` now requires `house() == given house`, `proposedHouse() == 0`
and `houseGoneFrom() == 0`. Gas: `turn()` costs +148 to +154 gas in the three cases measured (first turn in the seed window 29,715 ->
29,869; after the seed is kept 8,779 -> 8,927; past the seed window with the house leading 9,108 -> 9,259), because the second read is
warm (the eval note guessed about 2.1k, wrong for this packing). The only fork test that read `HOUSE()` now reads `house()`. 22 tests.

### 2.10 Exit-and-call router (periphery, class PERI)

`src/TacitV2Calls.sol`: no core change, no hook in `land`. A user exits (spends notes in a block) to the escrow of an intent; whoever
runs the intent makes the calls it names (a swap, a zap, a repayment) with what the exit paid. A block never fails for a user's call.

Types (file level): `Call{target, value, token, amount, push, data}` and `Intent{asset (1..ASSETS, bytes32), amount (base units),
bounty, calls[], outTokens[], minOuts[], to, refund, deadline (uint64), nonce}`. The escrow is a PUSH0 clone (`LibClone`) of one box code
at a CREATE2 address salted by `keccak256(abi.encode(INTENT_TAG, chainid, intent))`; the exit's proof binds the destination (the escrow)
and the exact amount, so a relayer cannot change a call, an output or a recipient (any change is another escrow, with nothing in it).
The box takes payments before and after it exists.

Interface (selectors from the build artifacts; `I` = the Intent tuple):

* `escrowOf(I) view returns (address)` 0x88e2d3a8: where the exit must pay.
* `announce(I)` 0x1ddf640c: logs `Announced(escrow indexed, intent)` for discovery/recovery; moves nothing, anyone may publish any.
* `execute(I)` 0x737158ef: anyone, until `deadline` (`Expired` after). Needs the escrow to hold `amount` of the exit's token, after
  pulling the core's credit with `core.withdraw` if the exit was credited rather than pushed (else `NotFunded`). Pays the `bounty` (in
  the exit's asset) to the caller FIRST, runs `calls` in order (forbidden targets: core, router, the escrow itself, `BadTarget`; a
  call's token is pushed or approved, the approval reset to 0 after; a failing call reverts the whole run with its own revert data),
  then sweeps the whole balance of each `outTokens[i]` to `to` (at least `minOuts[i]`, else `ShortOutput`) and the leftover exit asset
  to `refund`. Emits `Executed(escrow, keeper, bounty)`. A failed run leaves the funds in the escrow to be run again until the deadline.
* `refund(I, address token)` 0x857afb85: anyone, after the deadline (`NotExpired` at or before); sends the escrow's whole balance of
  `token` to `intent.refund`, repeatable whenever something more arrives; pulls the core's credit first when `token` is the exit's
  token. Emits `Refunded`. `NothingToRefund` when empty.
* Views: `CORE()` 0x6b6c0774, `BOX_IMPL()` 0xad9b3776, `INTENT_TAG()` 0x5fb9571d. Reentrancy guard on `execute`/`refund` (transient).
* Who pays: the keeper pays the gas and earns the bounty; the user pays the bounty out of the exit. Nothing is held between txs but escrows.
* Leader/keeper protocol: the wallet builds the whole intent (random `nonce`), derives `escrowOf`, makes its spend exit to it, and
  keeps the intent (or `announce`s it); a keeper (the leader, or anyone) calls `execute` after the exit lands (`land` pushes the exit,
  so the escrow is funded inside the landing). The user's output can go to the user's V2 deposit box (`TacitV2Boxes.boxOf`), and a
  `Complete` deposit then puts it back into the pool.

Limitations: the calls cannot name the escrow itself (its address is the hash of the intent), so a protocol must pay `msg.sender` (and
`outTokens` sweeps it) or name the final receiver; non-fungible outputs need the call to deliver them; the escrow address is 160 bits
(the wallet builds the whole intent with a random nonce); this is public composability, not privacy (calls, outputs and executor are
public); a lost intent cannot be refunded (keep it or `announce`); if TAC is switched between exit and run, old TAC stays refundable by
`refund(intent, oldToken)`; the router is not in the deploy script or the pins (a wallet's dead-end list must add its address).

Gas (forge, mock DEX and core): `execute` ETH exit pushed + 1 swap + 1 output + bounty + box created 187,750; same intent with the box
existing 60,726; DAI exit credited and pulled + approve + swap + bounty + box created 229,977; ETH exit no calls no bounty box created
59,122; `refund` 60,090 (box created) / 16,949 (box exists); `announce` 14,821; `escrowOf` 4,960. With the real core and real Boxes:
pushed ETH exit + swap + DAI into the owner's box + ETH change + bounty + box created 191,295; credited DAI exit pulled by a real
`withdraw`, no calls, bounty, box created 117,105. Whole loop tested end to end: exit lands, keeper `execute`s a swap, the output lands in
the owner's `TacitV2Boxes` DAI box, the owner-signed `complete` deposit is taken into a block (pool +1e8 units).

Tests: 35 mock-core unit tests (`TacitV2Calls.t.sol`), 7 against the real core and Boxes (`TacitV2CallsCore.t.sol`), and two fork suites
(run with `--fork-url https://ethereum-rpc.publicnode.com`, skipped without a fork), both PASSING now:
`TacitV2CallsForkTest` 4/4 (the router against the LIVE alpha core, its `owed` written by cheatcode, with real Uniswap V2 swaps: an ETH
exit to DAI, a DAI exit to ETH, a credited exit refunded) and `TacitV2CallsNewCoreForkTest` 2/2 (the router against the NEW core of this
branch with stand-in proof legs: an exit lands, the landing pushes it to the escrow, the keeper's `execute` swaps half an ether for real DAI,
the bounty and the change go where the intent says; and a run whose swap floor no real swap meets reverts whole, the refund before the
deadline is refused, and after it the escrow goes to the refund address). A first version of the live-core test failed 1 of 4 because
`makeAddr("user")` is a real mainnet account with an EIP-7702 delegation that sweeps ETH; the tests now use accounts of fixed keys
(`vm.addr`) and require on the fork that they hold no code, no ether and no DAI. Not verified: a sender forwarding only the 2,300 stipend to
an existing clone (EIP-2929 cold delegatecall); forge's EVM did not reproduce a failure, so nothing relies on it.

### 2.11 What the new code does to the FV material (for its owner; I did not run any FV tool)

* Storage layout versus the alpha (checked with `forge inspect`): slot 7 is `forcedAt` (was `queuedAt`; the value is now packed: time,
  then fee in units `<< 40`, then poster `<< 96`; `queuedAt(i)` is a view returning the time); slot 10 is `exodusTaken` (where the alpha's
  `inChain` was); `forcedEscrow` is a `uint64` in slot 3 at offset 22; slot 14 `poolWords` carries the counts `inChain(asset)` reads;
  `tacCode` is slot 26. All other slots are as the alpha. The Halmos fixtures' `S_IN_CHAIN` (10) now names `exodusTaken`.
* `mutate.py`: of its 46 original anchors, 42 still matched once; M01, M14, M15 and M20 matched zero times. The FV session rebased the list
  (55 mutants, 34 of them chain mutants, every anchor matches once; committed 8c93e2cbb) and ran the chain mutants against my committed
  harness (7a017a880): 25 killed, 9 survived (M01 exit not taken from the pool; M26/M27 a payout lost or credited without `totalOwed`, which C1's
  inequality cannot see; M28 a refund not cleared; M31/M33/M34 the floor and the cap of `forceFeeNow` unchecked; M32 push gas via `gasleft()`;
  M14 the exodus pool bound). All nine were gaps of the HARNESS: the contract code has each of the properties; none is a contract bug.
  The FV patches (applied here as separate commits, below) kill M01, M26, M27, M28, M31, M32, M33, M34; M14 still survived them, and a
  directed test of mine kills it (`test_exodus_exits_never_exceed_the_pool`: a frozen state with entries no block took and an ETH pool
  of 1,000 units; two notes worth 60% of the pool each in one call are refused `Insolvent`, one pays and sets `exodusTaken`, the next
  call is refused; confirmed with `mutate.py M14`, whose own anchor removes the bound check and the running total: "1 of 1 killed").
* The Lean models are hash-pinned and hand-transcribed against the alpha; the ETH solvency formula now includes `forcedEscrow * UNIT`.

### 2.13 The Ziren guest takes the fork's runtime (build recipe, not contracts)

FV review G3 (`/Users/z/fv-work/results/guest-review/G3-wiring.md`) found, and I confirmed in the files, that a guest built by the repo's own
recipe had UPSTREAM's runtime: `ziren-block/guest/Cargo.toml` depended on `zkm-zkvm` at ProjectZKM/Ziren `d991994c` with no redirect (the lock
too), `programs/pins.sh` staged only block, spend, vendor and the leg's directory, and only the host took the fork; so none of the fork's
runtime fixes (live-frame guard, STACK_RESERVE, input cap, zeroed fresh blocks) reached the guest, and the stale comment in `pins.sh` named
c7e7058 while the host pins df22272f. Fixed (commit 075798886), nothing built or pinned (no Ziren toolchain on this laptop):

* `guest/Cargo.toml`: `[patch."https://github.com/ProjectZKM/Ziren"] zkm-zkvm = { path = "../../../ziren-fork/crates/zkvm/entrypoint" }`, the
  path of the fork as `pins.sh` stages it at `/tmp/tacit-v2-guests/ziren-fork`. The path brings the fork's `zkm-lib` and `zkm-primitives` too.
  `guest/Cargo.lock`: the three `source` lines of those crates are gone, which I checked by running `cargo metadata` on a staged scratch tree
  with the fork at f78fe755: cargo's own lock differs from the old one in exactly those three lines and the committed lock is byte-identical to
  cargo's. (A different fork head with other dependencies would change the lock: re-run `cargo metadata` there.)
* `programs/pins.json`: `ziren.guest_runtime_commit` (next to the guest's ELF pin, which it explains), a marked PLACEHOLDER until the prover
  agent builds against the final fork head (successor/ziren-v2-merge f78fe755 or later). The ELF pins themselves are untouched; they are
  those of the old upstream-runtime guest, so a build by the new recipe will differ from them until re-pinned with `--write`.
* `programs/pins.sh ziren`: stops unless the field is a 40-hex commit and `ZIREN_FORK_TREE` is a checkout whose HEAD is that commit with
  `Cargo.toml`, `crates/zkvm` and `crates/primitives` clean; stages those from the commit (`git archive`) at `$ROOT/ziren-fork`; resolves the
  staged guest with `cargo metadata --locked`; and `programs/check-guest-runtime.py` refuses it unless `zkm-zkvm`, `zkm-lib` and `zkm-primitives`
  are the staged fork's path crates (a guest built without the redirect resolves them from upstream's git source and is refused BEFORE any
  build, so it can never be pinned). The checker self-tests on every run (the fork passes; upstream, a path outside the fork, a mix, a missing
  or a duplicated zkm-zkvm are refused) and passed on the real metadata of the redirected scratch guest. The guards of `pins.sh` (placeholder,
  no fork tree, wrong commit) and the staging of the fork were run against a shimmed toolchain; the full build was not.
* Consequences for others: the FV source lock (`fv/lean/source-lock.json` and round files) hashes `programs/pins.json` and `pins.sh`, which moved;
  tools that append their own `[patch."https://github.com/ProjectZKM/Ziren"]` to a staged guest manifest (like the prover agent's `succ-build.sh`)
  would now duplicate the table and must drop theirs; scripts that build the guest in another directory (`e2e/ziren-host.sh`, `zmain-setup.sh`)
  find no `../../../ziren-fork` and stop until they stage the fork there.

## 3. Gas, before and after

All numbers in this section come from forge tests in this branch (`test/gasprop/V21Gas.t.sol`, `LandGas.t.sol`, `TacitBlocksV2Gas.t.sol`,
`TacitBlocksV2K.t.sol`, `TacitSeatsV2.t.sol`) except 3b, which is the rehearsal's; the alpha is `test/gasprop/TacitBlocksV2Alpha.sol`, a renamed copy from 84865cc34, used
only for comparison (never deploy it). "land" is gas used inside the call; "withdraw txs" is what the alpha needed to pay the same
payouts as separate transactions (21,000 intrinsic + calldata + execution each).

Four fixture blocks, same world, both contracts (`test_gas_v21AgainstTheAlpha`, non-isolated):

| block | alpha land | alpha + withdraw txs | V2.1 land (all payouts inside) |
|---|---|---|---|
| 1 (deposits in every asset) | 369,004 | 369,004 | 288,775 |
| 2 (spends, exits, tips to the leader) | 453,046 | 878,445 | 421,808 |
| 3 (passes over two queue entries, no payout) | 107,103 | 107,103 | 100,955 |
| 4 (after the caps change) | 338,214 | 519,210 | 294,150 |
| total | 1,267,367 | 1,873,762 | 1,105,688 (-41.0%) |

Cold storage per call (`--isolate`): alpha 2,151,062 (land 404,504 / 492,546 / 132,603 / 374,914 + withdraw txs 522,599 + 223,896)
against V2.1 1,258,788 (319,275 / 472,008 / 126,455 / 341,050): -41.5%.

The repo's own fixture test (`LandGasTest`, a slightly different world): V2.1 blocks 279,775 / 421,808 / 100,955 / 294,150, total
1,096,688; the alpha, measured at the start: 365,004 / 453,046 / 107,103 / 278,514, total 1,203,667. (Block 4 is higher in V2.1
because it pays its exits; the alpha left them to `withdraw` txs.)

Heavy landing (16 forced entries each as heavy as a spend gets, a tip in every asset to a fresh address; `TacitBlocksV2GasTest`, stub
verifiers; Groth16 check 214,205 and calldata 45,924 B unchanged): land execution 1,223,539 -> 1,293,037 (+5.7%); whole tx with both
legs 2,141,900 -> 2,211,398 (+3.2%), well under the 16.7M cap. After the gas-tracking fee the same test posts every entry with its escrow at
a 1 gwei base fee, so the landing also sums and pays the 16 escrows: land 1,341,557 (+48.5k for the sum and the payout), whole tx 2,259,918, still
under the cap. The extra is about 20 payouts to never-seen accounts (about 35-40k each,
25k of it the new-account charge) that the alpha left to up to 20 `withdraw` txs.

Gate with a STUB entry (my test, the alpha's real call sizes): +28,064 / +51,047 / +41,946 execution for begin / step 1 / step 2. That
understated it; the real entry's figures are below. Seats `turn()`: +148 to +154 gas (2.9). Router: 2.10.

### 3b. Real blocks and the real entry (the rehearsal, by another agent; I did not run these, I read its log and report)

Source: `/Users/z/q6-final/v21/contracts-rehearsal/REHEARSAL-REPORT.md` (a mainnet fork, heads b4d8bf5ec and ca79211fc, isolated txs). 34
real alpha blocks (heights 1-34), their real `land` calldata with the real Groth16 proofs and their real three streaming txs each, replayed from
genesis through the NEW core, with the live Ziren entry's runtime over the live kernels and the live SP1 leg: all 34 landed in order (block
14 takes the alpha's real forced entry and pays its escrow; the same calldata again is refused `NotOnTop`; a flipped proof or public-value byte
is refused by the right leg). Averages over the 34:

| tx | alpha (chain receipts) | new core path |
|---|---|---|
| `begin` | 11,648,580 | 11,651,661 (+0.026%, the entry is untouched) |
| `step` 1 | 2,982,396 | 2,985,879 |
| `step` 2 | 5,347,907 | 5,350,871 |
| `land` | 533,660 | 499,345 (-6.4%; min 442,186, max 640,706) |
| `land` + the leader's `withdraw` txs | 604,489 | 499,345 (-17.4%) |

So on real blocks the saving is -6.4% inside `land` and -17.4% counting the withdraw txs the alpha needed, not the -41% of my exit-heavy
fixtures. `force` costs 4,952,059 on the new core against 4,942,630 on the alpha (+0.19%). Gate on the real entry: begin +72,519, step 1
+47,147, step 2 +79,686 (+199k a block, 0.97%; section 2.1). The rehearsal also noted (not mine, the live SP1 verifier the alpha has): a real
proof with one flipped byte makes the live SP1 verifier burn almost all the gas it is given.

(An earlier version of this section estimated the live-block saving from the fixtures; section 3b replaces that estimate with the measured
real-block figures.)

## 4. Interface for the leader (and wallet) agent

New and changed on `TacitBlocksV2` (selectors from the build artifacts):

* Constructor: one more argument at the end, `uint256 forceFee` (wei, a multiple of 1e10, at most 0.01 ether; 16 arguments).
* `FORCE_FEE()` 0x67561b06 (the floor); `PUSH_GAS()` 0x2b68f2a5 (10,000).
* `forceFeeNow() view returns (uint256 fee)` 0xe6a772b5: the least ETH `force` takes right now, in wei (2.2). Quote it, add margin.
  `FORCE_FEE_GAS` (4,500,000) and `FORCE_FEE_CAP` (0.01 ether) are internal constants, with no getters.
* `force(bytes payload) payable` 0x4965c9d5: needs `msg.value >= forceFeeNow()` and a multiple of 1e10; the poster pays. The dapp wallet's
  `force` must send the fee (`dapp/starfish-v2-wallet.js` is not in this worktree).
* `check(address lander, bytes publicValues) view` 0xe2b24085: reverts with the error `land` would give before it verifies anything
  (`Frozen`, `NotYourTurn` when `turn()` can be read without writing, `BadPublicValues`, `NotOnTop`, `BadTime`, `BadFeeTo`,
  `WrongRelation`, `BadQueue`, `BadSkip`, `WrongCaps`, `QueueOverdue`); returns nothing when the block could land from `lander` now.
  Use it as an `eth_call` before every streaming tx and before `land`. It does not look at proofs or lists, and writes nothing.
* `forcedEscrow()` 0x8e43725d (units held for entries no block has taken), `forcedFee(uint256 i)` 0xecab9b5d (units), `forcedBy(uint256 i)`
  0x04dc98f0, `queuedAt(uint256 i)` 0x9ac498de (same ABI), `refundForced(uint256 i)` 0x26153147 (after the freeze only; credits an
  untaken entry to its poster).
* `inChain(bytes32)` 0x72245946 (same ABI, now a function), `exodusTaken(bytes32)` 0x945d1224.
* Events: new `ForcedPaid(uint256 indexed height, address indexed to, uint256 amount)`, `ForcedRefunded(uint256 indexed index, address
  indexed to, uint256 amount)`; `Withdrawn(asset, to, amount)` is also emitted when `land` pushes a payout.
* `switchTac()` 0x3be5e48c: unchanged signature and conditions (2.8).
* `starfish-leader/abi.json` is regenerated for the 5 contracts it holds (the core now has 179 entries, alpha 168). It does not hold
  Seats, the gate or the router.

`ZirenStreamGate` (new, `src/ZirenStreamGate.sol`, constructor `(address blocks, address entry)`, deploy one at any address; it is harmless
anywhere):

* `begin(address lander, bytes publicValues, bytes chunk) returns (bytes)` 0x64e0f2b9; `step(address lander, bytes publicValues, uint256
  index, bytes state, bytes chunk) returns (bytes)` 0x8cf6831c. `BLOCKS()` 0xfc5fe8f8, `SHRINK()` 0x2d40ddcc. Error `AlreadyVerified()`.
* ANY wallet may send them (a worker wallet); `lander` is the wallet that will send the `land`. The caller pays everything, as with the
  entry directly; the entry sees the gate as its caller. Reverts carry the chain's errors above.

`TacitSeatsV2`: new `house()` 0xff9b3acf (replaces `HOUSE()`, removed), `proposedHouse()` 0xe38ace85, `houseGoneFrom()` 0x74042823,
`proposeHouse(address)` 0x7030be36, `cancelHouseProposal()` 0x2eabb132, `acceptHouse()` 0xf57f2bc0; events `HouseProposed` topic
0x9abe327e..., `HouseChanged` topic 0x0294c503.... Wallets/dapp read `house()` and follow `HouseChanged`.

Router: 2.10 (`escrowOf`, `announce`, `execute`, `refund`).

Payout semantics the leader must know: after `land` the exits, the leader's tips, deposit overpays and successor totals have already
been sent; `owed(asset, to)` is nonzero only for receivers that refused, and `withdraw(asset, to)` stays as their pull. `exits.mjs`'s pass
will mostly read zero and should treat a zero as done. The leader's fee model should count forced-entry escrow as income (`forcedFee(i)`
for the entries it will take), and land gas estimates should include the pushes (no separate `withdraw` tx). A leader naming a contract
wallet as `fee_to` needs a `receive` under about 12k gas or its tips are credited.

Other consumers: `tests/starfish-leader-anvil.mjs` and `tests/starfish-stack-lib.mjs` deploy the chain and post forced entries without
value and need the extra constructor argument and a `value` on `force` (not in this worktree, not changed); the docs also say exits are
credited and `force` is free (not in this worktree).

Deploy script: `FORCE_FEE` env (default 0.001 ether, at most 0.01 ether, a multiple of 1e10), optional `ZirenKernelCount`, the Seats
genesis check (`house`, no proposal, not gone), pins in `programs/pins.json` for the core (`0xb88ce054...f3cb`) and Seats (`0x525dbe96...18d9`);
the other pins did not move. The gate and the router are not in the script or the pins. The places file and the TAC pair: 2.12.

### 2.12 (placed here for the interface reader) The places file and the mined TAC pair

* `CREATE3_PLACES` (env) names the places file; the default is `script/create3.json`. The rehearsal found that the committed file was the live
  alpha's: all 51 places held code on mainnet, so the script refused (`CREATE3: a place already taken`), 4 of the 6 old fork tests failed, and
  the new chain's `SWITCHED_TAC` differs from the alpha's for a chain at another place. Fixed without a code edit per deployment:
  the alpha's file is now the fixture `test/fixtures/create3-alpha.json` (the structure tests read it); `script/create3.json` is the NEW
  deployment's file, made by `python3 script/gen-create3-places.py` (it takes the best UNSPENT salts of deployer 0x68575B07 from
  `https://api.tacit.finance/prover/salt/bank`, a GET, or from a saved copy with `--bank FILE`, keeps the 43 Ziren places of the base file, and
  recomputes every CREATE3 address itself with `cast` against the bank's). It gave the chain the 59-bit salt (place
  0x000000000000001a8f86d612db457d7c0252a282), then boxes, zap, the two legs, hasher, SP1 verifier, seats (49 down to 47 bits). The bank is live
  and other users of it may spend a salt: regenerate right before the deployment. On mainnet the script refuses a places file whose chain place
  is the alpha's (`ALPHA_CHAIN_MAINNET`), and `test_fork_theNewPlacesFileIsFreeAndItsSaltsGiveItsAddresses` checks the file on a fork against
  the live CreateX (every core place the deployer's, where CreateX puts its salt, empty; the Ziren places hold code; no two alike).
* `TAC_SALT_MAINNET` = 0xfa605ce73b390917ed735f9229b8ca4ad8310e20e695669e000005126501dea5 and `SWITCHED_TAC_MAINNET` =
  0x00000000000032A8b4B1cC7f99b5403Ae705715e (50 leading zero bits), mined 2026-12-14 (`/Users/z/q6-final/v21/vanity/TAC-SALT-REPORT.txt`) for the
  core place 0x000000000000001a8f86d612db457d7c0252a282 and the SwitchedTac creation-code hash 0xea629bb9...b947 (optimizer_runs 200).
  z confirmed the core place and so this pair on 14 Dec 2026; I re-derived the address with `cast create2`.
  `test_theMainnetTacSaltGivesItsAddress` pins the pair to the places file's chain place and the code hash, and fails if either moves (another
  core place, another optimizer_runs). The script reads the pair through `tacSaltMainnet()` / `switchedTacMainnet()` (virtual, so the fork suite
  can stand in with a scratch pair for its scratch places); with either zero, mainnet `config`, `deploy`, `check` refuse by name
  (`requireTacMined`), which `PlaceholderTacScript` tests on the fork.
* The fork suite no longer needs a hand patch: `DeployTacitBlocksV2ForkTest` makes SCRATCH places for the eight core contracts on the fly (the
  deployer's salts, addresses from the live CreateX) and a scratch TAC pair for them, and is 7/7.

## 5. Tests run

All with forge 1.5.1 from `contracts/starfish`, `nice -n 10`. The CI-command and invariant runs use no RPC; the fork runs below say so.

* CI's command, `forge test --no-match-test invariant --no-match-contract Fork`, after the FV patches and the M14 test (source files as frozen at
  ca79211fc / 919b1e0ef): **28 suites, 374 passed, 0 failed, 0 skipped** (368 on the freeze commit; +2 places-file tests, +3 FV harness tests,
  +1 the M14 test). Invariants 128 x 100 pass again, with the new `invariant_forced_escrow_books` (7 invariants in all).
  Suites worth naming: `TacitBlocksV2KTest` 31 (the new core features, the gate, `check`, the size test, and for the fee: the least escrow
  at a low base fee (the floor), at 1 and 2 gwei (gas times base fee), with rounding up to a unit, at the cap and at 2^64 - 2, a fuzz of the
  whole range, `msg.value` one unit short reverts, more than the least is escrowed whole, the floor-above-cap constructor is refused, and
  16 entries posted at 16 different base fees are all paid to the block's payee),
  `TacitSeatsV2Test` 22, `DeployTacitBlocksV2Test` 36, `TacitV2CallsTest` 35, `TacitV2CallsCoreTest` 7, `V21GasTest` 4, `LandGasTest` 4,
  `TacitBlocksV2GasTest` 1 (the 16 heavy entries now escrow and are paid),
  and the existing `TacitBlocksV2Test` 62, Exodus 29, Fuzz 32, Boxes 29, Zap 10, adversarial 1, replay 1, fixture 3, E2E 2, ReviewFixes 3,
  hasher 9, ZirenBlockVerifier 2, SP1 3+5, ZkShrinkStream 4, StarfishPool 35. Existing tests pass; the ones that touch an ABI that
  changed were adjusted (`HOUSE()` -> `house()`, the constructor argument, `force` value).
* Test-only commits after the freeze: the adversarial harness (`fv/adversarial/TacitBlocksV2Adversarial.t.sol`) now deploys with a nonzero
  `FORCE_FEE` (0.001 ETH), `force` is called with the least of the day (a base fee moving 0 to 2.5 gwei) at the floor and above it, a
  handler action calls `refundForced`, and `invariant_C1_solvency` counts `forcedEscrow * UNIT` for ETH (a non-vacuity assert in
  `test_reach`); `fv/lean/symbolic/TacitRound3Solvency.t.sol`'s payout checks now expect pushed payouts (a refused push is credited and
  withdrawn in the checks that need an owed amount; two new `check_` functions cover the pushed and the refused cases). Those `check_`
  functions are Halmos specs: I did not run Halmos; the FV session did (post-freeze pass, `/Users/z/fv-work/results/POST-FREEZE-HALMOS-ca79211fc.md`):
  `TacitBlocksV2HalmosC` 11/11 pass on the regenerated fixture; `TacitRound3Solvency` 7 pass (among them `failed_withdraw_rolls_back`,
  `switch_currency_backing`) and 6 TIMEOUT, which means NO RESULT, not a pass: `cost_fit_blocks_early_reclaim`, `land_and_payout_keep_backing`,
  `over_cap_land_rolls_back_refund`, `overfunded_land_refund` and `overfunded_land_refund_is_pushed` (900 s, still no result) are not
  established, and `land_credits_a_refused_payout_and_keeps_backing` passed when run alone (12.7 s) after timing out under load; do not cite
  the timed-out ones. The 2 `TacitBlocksV2Halmos` errors (`vm.expectRevert(bytes4)` unsupported by Halmos 0.3.3) are a tool limit, also at the alpha.
  The adversarial run after the harness change: C1 solvency and properties 128 x 100 pass, `test_reach` passes. The FV patches (burner
  receiver, books-conserved, escrow book, fee formula and floor, refund once; the rebased mutant list; the Halmos seeding for the new layout
  with the `check_layout` fix; the fixture regenerated from the frozen core) were applied as commits a9eddf90e, 85fe83104, 8c93e2cbb,
  4daa3abae, 21b0e4222; the adversarial suite now has 8 tests.
* Invariants (`FOUNDRY_INVARIANT_RUNS=128 FOUNDRY_INVARIANT_DEPTH=100 forge test --match-test invariant --no-match-contract Fork`):
  `invariant_theBooksHold` 128 runs x 12,800 calls pass (the handler now posts, lands and skips with escrow); adversarial `invariant_C1_solvency`
  and `invariant_properties` pass; exodus `everyPayoutIsExact`, `everythingOwedIsHeld`, `exitsStayWithinWhatWasSetAside` (64 runs) pass.
* Adversarial tests added: a refusing, a gas-burning and a re-entering payee/token; a forged `lander`; an overtaken block; a worker wallet
  streaming; a `verify` that reverts; the two-step house handover with wrong callers and replaced proposals; the freeze with an oversized
  state.
* Fork runs on the head of this report (`--fork-url https://ethereum-rpc.publicnode.com`, a fork at the latest block, nothing sent):
  `DeployTacitBlocksV2ForkTest` **7/7** (the script deploys and wires everything with the real entry's runtime, a deposit goes in, a box
  completes with its owner's signature, every mainnet check refuses what it is for, the new places file is free and its salts give their
  addresses on the live CreateX); `TacitV2CallsForkTest` **4/4** and `TacitV2CallsNewCoreForkTest` **2/2** (router, 2.10);
  `TacitV2PeripheryFork` **8/8**. Before the fix, 4 of the 6 old deploy fork tests failed (the alpha's places were taken) and 1 of 4 router
  fork tests failed (the 7702 account), see 2.12 and 2.10.

## 6. Risks and what was not verified

* Not run by me: the FV tools; the repo's JS/anvil tests; a transaction of any kind (the deploy script ran only in forge fork tests and, in
  the rehearsal, in a simulation on a fork).
* Not exercised by me, exercised by the rehearsal (section 3b): a real Groth16 proof plus the real entry through the new core (34 blocks), the
  gate on the real entry. Still not exercised anywhere: the real Seats `turn()` draw/stake against the new core live (only its genesis was
  checked), blocks past height 34, the R33 38-kernel entry, a leader losing a real race through the gate.
* The TAC pair is confirmed by z for the core place 0x000000000000001a8f86d612db457d7c0252a282. The salt bank is live, so the places file must
  be regenerated and re-verified right before the deployment (the chain's 59-bit salt must stay unspent).
* OPEN ITEM, places: the Ziren entry, tail, closing and kernel places in `script/create3.json` are still the ALPHA's (the generator carries
  them over from the fixture). They must be replaced with fresh places when the new entry is final. And the seats place is a 47-bit salt: the
  bank has no more unspent salts of 48 bits or better (the other core places got 49, 49, 49, 48, 48, 48 bits).
* The size margin is 49 bytes at optimizer_runs 200: any later change to the core can push it over EIP-170 (the test catches it). The
  build setting (2.7b) is the lever that does not touch a source line.
* The governance diff is not literally empty (2.8), and the core stores 2 KB of creation code at deploy (about 1.44M gas once).
* Behaviour changes for consumers: `force` without value reverts, the constructor has one more argument, `owed` is zero for most exits,
  Seats `HOUSE()` is gone, the gate's calls take a `lander`. Anything built against the alpha's ABI needs section 4.
* The escrow policy (who is paid, a skipped entry's fee going to the payee, 0.001 ETH floor, 0.01 ETH cap, 4.5M gas) is a judgement call;
  `FORCE_FEE_GAS` is below the measured floor cost of a full entry on purpose (2.2).
* Router: public composability only; the stipend-only payment to a clone is unverified (its fork tests pass, 2.10).
* The Lean models need rework by their owner (2.11); the Halmos fixture and the mutation anchors were redone by the FV session (applied here).
  Five Round3 Halmos checks have no result (timeouts), the others in 2.11/5 are as stated there.

## 7. Commits (all local, netspek lines; oldest first, on top of 84865cc34)

`git log --format='%h %s' 84865cc34..HEAD` prints them whole. Hashes and areas:

```
bca1da382 K  check + ZirenStreamGate + forced-entry escrow + exits paid as the block lands
6b60ef82c K  gas test of the new contract against the alpha, with the withdraw txs it saves
78216eb70 K  inChain read from the last block's pool words
d214825d0 K  deposit overpay and successor totals paid as the block lands too
2f9e279d5 K  readPlaces reads ZirenKernelCount
97e6868ef K  gate gas test on real-sized calls
cca5b96f0 test  invariant books hold the forced-entry fee
45b6f9f11 K  gate does not read the entry's state layout
b3284b6a7 K  deploy script bounds FORCE_FEE
4f411697b K  freeze holds exits to the chain's count
0dbfbed81 test  token-hook re-entry while a landing pays
498d7d573 K  code pin
484d3e55e K  size fix (calldata switchTac variant, superseded)
965bd016b K  switchTac keeps the live signature and conditions, stored creation code, size, tests, pin
919b1e0ef K  TacitSeatsV2 two-step house handover, genesis check, pin
8dbf119f7 K  gate judges the lander it is told of, not msg.sender
d30f442e9 PERI  TacitV2Calls router + mock-core tests
77ce7b72b PERI  router tests against the real core and Boxes
89fb814e4 PERI  router fork test (written; run and fixed later, see 7659872e9)
4d3d16322 K  gate tolerates an entry whose verify reverts; test with the real generated entry
ca79211fc K  forced-entry escrow follows the base fee (`forceFeeNow()`), tests, new core code pin, abi.json  <- FREEZE of TacitBlocksV2.sol
1f963e5ed test  adversarial harness: nonzero FORCE_FEE, forces at and above the floor, forcedEscrow in the solvency invariant
8243270a1 test  Round3 solvency checks expect pushed payouts
a9eddf90e test  FVBurner receiver (FV patch)
85fe83104 test  adversarial harness: books conserved, burner never pushed, escrow book, fee formula/floor, refund once (FV patch)
8c93e2cbb test  mutation list rebased, 34 chain mutants (FV patch)
4daa3abae test  Halmos seeding for the new layout, check_layout fix (FV patch)
21b0e4222 test  Halmos fixture regenerated from the frozen core (FV patch)
7a017a880 V21  report (fee design, optimizer study, answers)
0556ae7e7 script  places file is an input (CREATE3_PLACES), alpha places a fixture, TAC pair loud placeholder, fork test with scratch places
7659872e9 test  router fork tests: accounts of fixed keys, and the router against the new core with a real Uniswap swap
5f5fbe710 script  new places file from the salt bank + generator, the mined TAC pair (then a candidate), fork check on CreateX
fc5434f4b script/test/report  TAC pair and core place confirmed by z; open places items recorded
075798886 programs  Ziren guest takes the fork's runtime (path patch, lock, pins.sh staging and checks, pins.json field, stale comment)
```

The report's own commit follows these. Core source frozen at ca79211fc, Seats at 919b1e0ef.

## 8. Scope ranking, if z wants a smaller proof surface (value per FV cost)

The measured gas gain is small (about 0.5% of a live settlement); the value is robustness. In order of what to keep:

1. `check` + `ZirenStreamGate`: KEEP. The biggest waste item (a loser pays up to 20M); `check` is a view reusing land's admission and the gate is
   outside the chain's trust base. Near-zero FV cost beyond the `_admit` split.
2. Forced-entry fee and escrow: KEEP. The only contract-level answer to a zero-tip forced spend. Real FV cost (the escrow-sum invariant,
   `refundForced`, the ETH solvency formula), moderate value.
3. Seats two-step house and the router: outside the core's FV scope (Seats is small; the router is periphery with no core hook).
4. Pushed payouts in `land`: OPTIONAL. Saves about 0.1M a block, mostly as 1-2 `withdraw` txs, and users get funds without a pull; but it is
   the biggest FV addition (external calls in `land`, `PUSH_GAS`, credit on refusal). First to cut after 5. (Size: its code is only about 184 bytes.)
5. `inChain` removal: LOWEST value (at most 10-20k a landing), real FV cost (slot 10 changes meaning, `freeze` rewritten with
   `exodusTaken`, it caused the one bug the adversarial suite found, three mutation anchors break). Cut first.

CORRECTION to an earlier version of this section: cutting 4 and 5 would NOT free room for the alpha's literal `switchTac`. Measured (2.7b),
push payouts are only about 184 bytes and the literal body costs about 1.8 KB; even with push cut and optimizer_runs 20 the core was 25,838.
A literally identical governance diff needs something much larger cut (the forced-entry escrow is the next candidate; not measured).
