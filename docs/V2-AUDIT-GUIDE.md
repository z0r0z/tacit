# TacitBlocks v2: guide for external auditors

This guide is for auditors new to this codebase. It names what is in scope, what is not, what the system relies on, what is already
known, and how to build and test it. Paths are relative to the repository root unless stated otherwise. Every other V2 document is
listed in [`V2-START-HERE.md`](V2-START-HERE.md).

**V2 is live on Ethereum mainnet** since 10 December 2026: `TacitBlocksV2` at `0x0000000000000c9e1d42cbd694a1dd3715e22d83`
(deploy block 26,599,069; first block landed the same day at 16:41 UTC). Every deployed contract and its role is listed at
[tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/#contracts); the eight Solidity contracts are source-verified on
Sourcify, and the deployed program pins are in [`contracts/starfish/programs/pins.json`](../contracts/starfish/programs/pins.json).
The contracts are immutable, so a finding against the deployed code matters most; section 9 says how to report one.

**For reviewers, and for agents you point at the code.** Read in this order: section 1 (what it is), section 4 (what must hold),
`contracts/starfish/SOUNDNESS.md` (what breaks if one part alone is wrong), then section 2's P0 files. Section 5 lists what is
already known, so a finding that repeats it is noise unless it brings new information. Section 3 says what is out of scope.
Things that look like bugs and are not:

- `contracts/starfish/vendor/` is upstream Plonky3 with one documented change, and the `TODO`s in it are upstream's.
- Fixed constants such as the staging root `/tmp/tacit-v2-guests` are deliberate: the path is built into the program.
- The Ziren verifier contract that the chain calls is generated code held outside this repository (section 3). `ZirenBlockVerifier`
  checks it by code hash.
- `contracts/starfish/src/zk/`, `e2e/zk/` and `prove-ziren-zk-leg.sh` are the *direct* route (post the zero-knowledge Keccak shrink itself). No deployed contract uses them and the launch route does not (section 3). Skip them.

A useful finding names the file and line, the state or input that breaks the invariant (section 4), and a test or trace that
shows it. Everything builds and tests offline except the mainnet-fork tests and the two zkVM provers (section 6).

## 1. What v2 is

TacitBlocks v2 is a private-notes chain on Ethereum for four fixed assets: ETH (asset 1), TAC (2), DAI (3) and wstETH (4). Users
deposit into a share pool per asset, transfer notes privately inside the chain, and exit to Ethereum addresses. Each spend carries
a client-side, hash-based, zero-knowledge proof (a Plonky3 AIR over KoalaBear with a hiding FRI commitment). A leader batches spends
into a block. One block program checks every spend and moves the state, and the block is proven twice, by two independent zkVMs, Ziren and SP1 (this guide calls each one's check a *leg*).
`TacitBlocksV2.land` accepts a block only if every verifier in the fixed set accepts the same 18 public words. The contract has no
owner and no upgrade path. An ops multisig holds four narrow powers: caps, delayed verifier drops, retirement, and a one-time TAC
switch. Censorship is answered by a forced-spend queue, an escape rule for entries the provers cannot read, and an exodus that lets
every note out with hashes alone once the chain has stalled for 30 days.

**Code under review:** branch `starfish-spec` (public PR #267). The deployed contracts are the authority: compare a source file
with its Sourcify match before relying on it. The sizes below are from `9c60f2d42`.

**Terms used here.**
- **Leg:** one zkVM's proof check, on chain. The Ziren leg is hash-based. The SP1 leg uses Groth16 on BN254.
- **Pins:** the recorded SHA-256 of each block program's compiled code and its program key (`contracts/starfish/programs/pins.json`),
  which the deploy script checks.
- **Release build:** the exact code that was deployed on 10 December 2026. Its pins are the ones in `pins.json`. (Not to be
  confused with the exodus `freeze`, which stops the chain.)
- **Initial launch:** the first mainnet deployment, live since 10 December 2026, with low deposit caps (section 8).
- **House:** the operator's default leader seats in `TacitSeatsV2`.
- **Shrink:** the last, small proof of a block that the chain's verifier checks.
- **Praxis ceremony:** the multi-party trusted setup for the SP1 leg's Groth16 wrapper.
- **starfish:** the internal codename. Directories and the branch (`starfish-spec`) use it.

Specification: [`docs/TACITBLOCKS-V2.md`](TACITBLOCKS-V2.md). Per-part trust table: [`contracts/starfish/SOUNDNESS.md`](../contracts/starfish/SOUNDNESS.md).
Public overview: [`docs/TacitV2.md`](TacitV2.md). Deployed addresses: [tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/#contracts).

## 2. Scope

Line counts were taken at `9c60f2d42`. Two figures are given: **total** is `wc -l`, and
**code** is non-blank lines that are not comment-only, counted with `grep -vE '^\s*$|^\s*//|^\s*/?\*'` for Solidity and
`grep -vE '^\s*$|^\s*//'` for Rust and JavaScript. The Rust figures exclude the test modules, which live in separate files
(`tests.rs`, `tests/`).

Priority: **P0** means funds or soundness rest on it directly. **P1** means it holds or moves funds within narrower bounds.
**P2** means liveness or a deploy-time check. **P3** means context only.

### Contracts (`contracts/starfish/src/`, solc 0.8.39, via-IR, optimizer 200 runs, EVM `prague`)

| File | Total | Code | Priority | Role |
|---|---:|---:|---|---|
| `TacitBlocksV2.sol` | 1,186 | 764 | **P0** | Holds all four assets. Handles `land`, `deposit`, `reclaim`, `force`, `withdraw`, the escape (`skipWait`), `stuck`, governance (`setCaps`, `scheduleDrop`/`cancelDrop`/`drop`, `retire`, `switchTac`) and the exodus (`freeze`, `commit`, `bind`, `exit`). Also contains `SwitchedTac` |
| `TacitV2Hasher.sol` | 471 | 407 | **P0** | KoalaBear Poseidon2 and SHA-256's compression function, as the exodus needs them. They must match the spend relation and the nullifier tree exactly |
| `SP1BlockVerifier.sol` | 48 | 27 | **P0** | SP1 leg. Pins the SP1 block program's vkey and requires a fixed version verifier (one exposing `VERIFIER_HASH`), never the SP1 gateway |
| `ZirenBlockVerifier.sol` | 74 | 42 | **P0** | Hash leg. Records the shrink entry's code hash and refuses an entry that can run DELEGATECALL, CALLCODE or SELFDESTRUCT, or that is an EIP-7702 delegation |
| `sp1-praxis/SP1VerifierPraxis.sol` | 60 | 36 | P1 | SP1 v6 Groth16 wrapper keyed by the Praxis ceremony |
| `sp1-praxis/Groth16Verifier.sol` | 567 | 311 | P1 | Generated Groth16 (BN254) verifier holding the Praxis verifying key |
| `TacitV2Boxes.sol` | 269 | 179 | P1 | CREATE2 deposit boxes. Completion and reclaim require the owner's EIP-712 signature. A TAC box first collects the live chain's credit |
| `TacitV2Zap.sol` | 199 | 129 | P1 | One-transaction deposits through EIP-2612, DAI's permit, Permit2, and ETH to wstETH. Holds nothing between calls |
| `TacitSeatsV2.sol` | 251 | 165 | P1 | Leader turns. Holds staked TAC. Affects liveness only, never soundness |
| `FixedTurns.sol` | 22 | 12 | P3 | One fixed leader. An alternative to `TacitSeatsV2` for test deployments |

### ZK programs

| File | Total | Code | Priority | Role |
|---|---:|---:|---|---|
| `contracts/starfish/spend/src/lib.rs` | 823 | 610 | **P0** | Spend relation: the AIR (`eval`), `read`, `verify`, `check`, `leaf`, `nullifier`, `owner_of`, and value balance by 16-bit limbs |
| `contracts/starfish/spend/src/shape.rs` | 172 | 115 | **P0** | `holds` and `encoded_len`. A proof reaches Plonky3 only in its one shape and one encoding, because a guest cannot catch a panic |
| `contracts/starfish/spend/src/relation.rs` | 82 | 58 | **P0** | Relation id (`ID_DESCRIPTION`), `FIXED_COLUMNS_ROOT`, `SIZING` |
| `contracts/starfish/vendor/p3-uni-stark/` | | | P1 | Plonky3 `uni-stark` vendored at `0d80373`. The only change is that the verifier key and quotient sizing are passed in as constants. Review the diff against upstream |
| `contracts/starfish/block/src/lib.rs` | 1,524 | 1,141 | **P0** | Block program: `run`, `plan`, `apply`, `effects`, `forced_parts`, `time_word`, `pools_word`, `deposit_record`, plus share pricing (`Pool`: `covers`, `pays`, `tip`, `least_fee`) and `MIN_FEE`/`VIRTUAL` |
| `contracts/starfish/block/src/nf_tree.rs` | 110 | 86 | **P0** | SHA-256 nullifier tree (same genesis root as the live chain) |
| `contracts/starfish/block/src/relation.rs` | 34 | 8 | P1 | The `Relation` trait the program is generic over |
| `contracts/starfish/sp1-block/program/src/main.rs` | 16 | 8 | P1 | SP1 guest: reads `BlockIn`, runs `tacit_block_v2::run`, commits the 18 words |
| `contracts/starfish/ziren-block/guest/src/main.rs` | 13 | 8 | P1 | Ziren guest: the same |

Both guests are thin. Soundness rests on `block` and `spend`, which both legs prove identically. The guests' `verify` crates
(`sp1-block/verify`, `ziren-block/verify`) and the hosts are test and pinning tools.

### Deploy

| File | Total | Code | Priority | Role |
|---|---:|---:|---|---|
| `contracts/starfish/script/DeployTacitBlocksV2.s.sol` | 646 | 493 | P2 | Uses CREATE3 through CreateX (`script/create3.json`). Reads the pins from `programs/pins.json`, never from the environment, and checks creation and runtime code hashes and every immutable after deployment (`verifyDeployment`, `check()`). Refuses an `EMPTY_ROOT` other than the empty tree's root under the hasher |
| `contracts/starfish/programs/pins.sh`, `pins.json` | | | P2 | Reproducible rebuild of both block programs, recording each ELF's SHA-256 and program key |

### Leader and node (liveness only)

Every block is checked on chain, so these can delay the chain but cannot make it accept an invalid block. Review them for liveness:
blocks keep landing, forced entries get in, and the escape works.

| Files | Total | Code |
|---|---:|---:|
| `starfish-leader/*.mjs` (`leader`, `abi`, `announce`, `provers`, `ziren`, `registry`, `fees`, `archive`, `exits`) | 1,707 | 1,223 |
| `contracts/starfish/node/src/` excluding `tests.rs` (`serve`, `http`, `lib`, `addresses`, `main`, `relation`, `sham`) | 2,575 | 2,029 |

### Reference only

`contracts/starfish/wallet/` (`tacit-wallet-v2`) holds the key derivation, memos, boxes and the exodus call builders. Read it for
context. Its key derivation decides which secret each exodus `bind` reveals.

## 3. Out of scope, and work in progress

- **`contracts/starfish/src/zk/`, `e2e/zk/`, `prove-ziren-zk-leg.sh`: the direct route, not used at launch.** A design in which the
  chain checks a zero-knowledge Keccak shrink of the block directly (80M to 134M gas over nine transactions). No deploy script or
  contract uses it. Be aware that `programs/pins.json` `ziren_zk.shrink_key_id`, `programs/pins.sh ziren-zk` and
  `e2e/zk/build-zk-fork.sh` pin and build *this* route's binary (`zkshrink_leg`); they say nothing about the launch route below.
- **Ziren's on-chain verifier contract.** It is generated code (OPSuccinct's `contracts/ziren-shrink-verifier` generator, outside
  this repository) and is out of scope. `ZirenBlockVerifier`'s checks on it are in scope.
- **The Ziren recursion route and the zero-knowledge wrap, in our fork (in the outside review).** The launch route
  (`e2e/prove-ziren-rec-leg.sh`) is: (1) Ziren core and compress prove the block program, an ordinary proof that is **not**
  zero-knowledge; (2) a zero-knowledge wrap of that compress proof over Poseidon2-KoalaBear (hiding WHIR, example `zk_p2_wrap`),
  which is never posted; (3) step 4, a plain recursion proof of a program that verifies the whole zk wrap and re-commits its
  statement (the SHA-256 digest of the public values, the application key digest and the recursion root); (4) step 5, a plain
  compact Keccak shrink over step 4 with the step-4 key fixed in its program; (5) the generator's streaming entry contract checks
  step 5's proof on chain. **The only Ziren proof on chain is that plain step-5 shrink**; it has the same shape as the plain
  shrink, so `ZirenBlockVerifier` and `TacitBlocksV2` do not change. Its trace data is derived from the zk wrap, so the privacy
  of the block rests on the hiding of the wrap. The chain checks the entry's code hash only: the entry bakes in the block
  program's key and the recursion root and exposes neither, and `checkEntryBinding` and `checkZirenEntry` in
  `script/DeployTacitBlocksV2.s.sol` compare `pins.json` fields with each other and the entry's code hash with its pin. The
  program key is therefore carried by the pinned entry code hash.
  The recursion code is in our Ziren fork, [`z0r0z/Ziren`](https://github.com/z0r0z/Ziren) at the commit `programs/pins.json`
  names (`ziren_zk.commit`, branch `final`), on top of upstream Ziren `d991994`. It holds the zero-knowledge wrap (Keccak and
  Poseidon2 rings), the shard verifier as a recursion circuit (`crates/recursion/circuit/src/zk_shard.rs`, `logup_gkr_zk.rs`,
  `zerocheck_zk.rs`, `jagged_zk.rs`, `zk_whir_circuit.rs`, `machine/zk_rec.rs`) and the two outer steps
  (`crates/prover/src/shrink/zk_rec.rs`). Native code and the circuit agree on a 2,228-case corpus of tampered proofs. Internal
  reviews found nothing to exploit. A written hiding argument for the wrap, its evidence and its open gaps are in the external
  review package (a separate gist); nothing in it has had outside review, and a written argument that the plain step-4 and step-5
  proofs add nothing to what a simulated wrap shows is not yet written.
- **The proving script for that route** (`e2e/prove-ziren-rec-leg.sh`) and the leader's hand-off to it are in this repository.
- **The deployed pins.** In `contracts/starfish/programs/pins.json`, which the deployed build matches (the Ziren entry on mainnet,
  `0x00000000000142412d89f92d9bb215f96cf8741d`, has code hash `0xebdaade5...b864c`), the Ziren program
  key is `0x003476c2...2e91`, `ziren.entry_codehash` is `0xebdaade5...b864c`, `ziren_zk.vk_root` and `ziren.entry_recursion_root` are
  `0x00fa748b...2943`, `code.ziren_kernels_hash` is `0xf245a113...3e6b`, and the fork commit is `df22272f` (`ziren_zk.commit` and the
  `rev` in `ziren-block/host/Cargo.toml`): `d0613bca` plus two commits, a prover-side check that the zero-knowledge prover respects
  its hiding budgets (no verifier change) and a build guard on the zk wrap prover. Checked on one real 1-spend block through the launch
  route with the patched prover: the final shrink's key and the public values are byte-identical to the unpatched run. Before the
  deployment both legs were rebuilt and matched every pin, and a mainnet-fork rehearsal of the deploy passed. Any change to `block/`, `spend/`, `vendor/`,
  `sp1-block/` or `ziren-block/` changes the program keys.
- **The Ziren verifier's final WHIR stage is accounted at about 128 bits, under conventions; this is not a quantum security level.**
  The chosen schedule (folds 3,4,4,3,3; rates 2^-6 to 2^-11; `johnson_m` 1; 28-bit grinding; final polynomial 2^4) measures
  141.99 bits (weakest component) at full grinding credit and 127.99 with every grinding bit counted at half, for this final WHIR stage
  alone (the pinned scoring function floors the batching term, 114.2 raw bits at 21 stacking-height bits and 544 stripes, to 114 and adds the
  exact 28-bit grinding credit, 27.989; an earlier outside review found the previous 142.01 / 128.01 did not follow from it, so the
  half-credit figure is about 128, not above it; the union figure was not recomputed). Two independent reviews corrected the batching row: the earlier figures 145.00 / 142.02 and
  131.00 / 128.02 that `fv/ziren/params.py` prints are superseded (the script is unchanged; `--quantum` is the half-credit
  accounting). Half credit for grinding is a convention, not a theorem. 128 is a per-component accounting target, not an end-to-end block-proof level: the Ziren security section (`docs/paper/sections/065_security.tex` in the fork) states a per-component error target of 2^-128 and derives a lower composite level for a recursion tree, about 123 bits from the hash-collision term alone, under further assumptions. With no grinding credit the batching row is 114.01 raw
  (8-column union), or 117.01 in the Jo26 form (a lead, not checked by us), and in the pinned build every query phase and folding step of
  the compact schedule is solved to at least 112 raw with no grinding credit (b = 48; an earlier build's weakest component was about
  101.5 raw). The previous
  default schedule measured 127.15 and 113.65 in the old accounting. See `docs/QUANTUM-STATUS.md`. The verifier is regenerated with Q6 and 30-round Poseidon2 (`params.py` as shipped prints weakest
  component 145.00 bits, union of 27 components 142.02; with the batching row corrected, about 141.99 for the weakest component). On local Anvil with the transaction cap enforced it accepts a complete real
  Ziren shrink proof in three transactions: `begin` 11,641,140, `step0` 2,960,100, `step1` 5,350,041, **19,951,281 gas in total**,
  +1.04% over the earlier Q6 figure of 19,746,216 (the previous default schedule measured 19,563,178). `begin` is about 283K higher,
  plausibly the added `begin` checks that refuse a nonzero unread field and nonzero blank slots; this was not isolated by a build
  without them.
- **Ziren's Poseidon2 has 30 internal rounds in the pinned fork** (upstream 20), constants regenerated by Plonky3's own script;
  the key map, the recursion root and the generated verifier were rebuilt under it. It touches Ziren's hash only. The spend proofs
  and `TacitV2Hasher.sol` keep the standard parameters. Consistency of the count across the code is in the external review
  package; the official round-number script was not run.
- **Wallet UI** (the dapp and the browser bindings).
- **v1:** the live `TacitBlocks`, `contracts/src/`, `contracts/sp1/`, and the pay pool.
- **Superseded code in the same directory:** `StarfishPool.sol`, `StarfishPoolFactory.sol`, `StarfishBoxes.sol` and
  `script/DeployStarfish.s.sol`.
- **Trusted base:** solc 0.8.39, EVM semantics, Ethereum consensus, Plonky3, SP1 v6, Ziren and their verifiers, SHA-256, Keccak-256,
  KoalaBear Poseidon2, the Praxis Groth16 setup, external tokens (TAC, DAI, wstETH), Permit2, CreateX, and the ops multisig's
  signers.

## 4. Trust model and key invariants

Read [`contracts/starfish/SOUNDNESS.md`](../contracts/starfish/SOUNDNESS.md) first. It gives, for each part, what breaks if that part
alone is wrong. In short:

- **Soundness rests on the spend relation and the block program.** Both legs prove the same program, so a bug in either is proven
  faithfully by both.
- **The legs are redundant against each other.** A forged block needs a flaw in the Ziren leg and in the SP1 leg at the same time.
  The SP1 leg (Groth16, BN254) does not survive a quantum attacker. The Ziren leg is hash-based.
- **`TacitBlocksV2` holds the funds directly.**

Top invariants. Exact rules are in the spec; the constants are in `TacitBlocksV2.sol`.

1. **Conservation and solvency.** For each asset, the token balance (the contract's balance for ETH) covers
   `(inChain + pendingIn) × UNIT + totalOwed` after every call. A block's pools (words 13 and 14) must equal what the contract keeps
   for that asset's notes. Inside the program each pool is the deposits less the exits, the share rate never falls, and a spend of
   notes pays at least `MIN_FEE`.
2. **Nullifier uniqueness.** No nullifier is spent twice, including twice within one spend. A deposit's nullifier is
   `SHA-256("tacit-v2-deposit-nf" ‖ body)`. During the exodus, `exit` proves absence in the frozen nullifier tree and records each
   payout.
3. **Only proofs move notes.** The state, the note root, the pools and the lists change only in `land`, only on top of the current
   `state` and `noteRoot`, and only when every enabled verifier returns true. Every published list is checked against its hash in the
   public words.
4. **Forced inclusion and timing.**
   - An entry is overdue once it has waited `FORCE_DELAY` (deploy default 1 h, bounds 10 min to 1 day) by the block's own time, or
     `FORCE_DELAY + OVERDUE_SLACK` (10 min) by the clock.
   - Every landing reaches each overdue entry or reads `MAX_FORCED` (16) of them.
   - A block's time is at most `TIME_WINDOW` (1 h) before the landing and never earlier than the previous block's.
   - Entries are between `MIN_FORCED_LEN` (default 64 KiB) and `MAX_FORCED_LEN` (124 KiB) long.
5. **Escape.** A block may pass the queue's next entries over unread (the count is in word 12) only once the chain is stuck:
   - nothing has landed for `skipWait()`;
   - the first unreached entry has been overdue for all of `skipWait()`;
   - every entry passed over is overdue.

   `skipWait()` is 7, 14 and then 28 days across a run of such blocks (`SKIP_AFTER << run`, with the run capped at 3). The fourth
   wait would be 56 days, past the exodus.
6. **Exodus.**
   - `freeze` is allowed once the oldest unreached entry has been overdue for 30 days (`EXODUS_AFTER`), whatever landed since (a
     prover that lands now and then, reading only entries ahead of the waiting one, cannot hold it out of the exodus; a flood the
     provers cannot read in 30 days freezes the chain). An idle chain with an empty queue never freezes.
   - After the freeze, `land`, `force` and `deposit` are closed for good. `reclaim` (immediately) and `withdraw` keep working.
   - `commit` and then `bind` (after `REVEAL_DELAY`, 1 h) tie an owner to an address. The earliest commitment revealed holds the
     binding, and a binding pays only once it is `BIND_SETTLE` (1 day) old.
   - `exit` pays notes at the frozen rate from `exodusHeld`.
7. **Caps.**
   - Caps bound only what a landing takes in through deposits, judged by the caps in force at the block's time (`capsAt`, word 17).
   - They never stop an exit, a move or a reclaim.
   - `setCaps` takes effect at most once per `TIME_WINDOW`.
   - A pending deposit that no longer fits the caps can be reclaimed early.
8. **Governance cannot move funds.**
   - The verifier set never grows, and one verifier always stays.
   - `scheduleDrop` takes effect after `DROP_DELAY` (7 days).
   - The first (hash) leg drops only from a retired chain that is `stuck`: no landing for `skipWait() + 1 day` (8 days on a first
     stall) while the oldest unreached entry stayed overdue. A landing cancels a scheduled drop of that leg.
   - `retire(next)` can be called once. It stops deposits, while blocks, exits and moves continue.
   - `switchTac` can be called once. It mints exactly what the chain owes in TAC (its TAC notes and unwithdrawn TAC credits, counted by the chain) to
     `SWITCHED_TAC`, and the old TAC stays locked. No cap bounds that amount: credits count against none (section 5, `switchTac`).
9. **Deposits.**
   - A pending deposit is keyed by its record (asset, shares, body, amount) and its refund address. Only the refund address may
     `force` it or receive its reclaim.
   - A deposit is taken in once or reclaimed once, never both.
   - No payout, refund or tip goes to a dead end: the chain itself, a token it holds, or `SWITCHED_TAC`.
10. **TacitSeatsV2 leader rule.**
    - A seat is `SEAT` TAC locked in the contract. On mainnet the deploy script copies `SEAT` and `SLOT_BLOCKS` from the live
      `TacitSeats`; elsewhere the defaults are 1,000 TAC and 50 blocks.
    - Each slot (`SLOT_BLOCKS` Ethereum blocks) is led by one seat. The seat is drawn from the slot number and the epoch's
      seed, which is `block.prevrandao` in the first of the epoch's blocks 1 to 4 (`SEED_BLOCKS`) in which anyone calls `turn`. An
      epoch is 16 slots.
    - A seat taken or left counts from the next epoch.
    - `HOUSE` holds `HOUSE_SEATS` standing seats (default 10) and leads any epoch whose seed nobody kept. After `retire`, those cases
      have no leader.
    - A seat's TAC is returned `EXIT_DELAY` (7 days) after the seat is left. There is no owner. `turn` never reverts.
    - `TacitBlocksV2.land` enforces the turn only while fewer than `WINDOW` seconds have passed since the last landing (default 600)
      and the queue is not `backlogged`. A leader can delay blocks but cannot stop them.

### Attacker models worth trying

Each line names who the attacker is, what they control, and where to start. The public words a block carries (18, with the layout of
words 12, 13, 14 and 17) are in [`docs/TACITBLOCKS-V2.md`](TACITBLOCKS-V2.md), section "Public words".

- **A prover or leader who wants to steal or inflate.** Controls every block byte and the proofs. Start at `TacitBlocksV2.land`, the
  block program's `run`/`apply`/`pools_word`, and the pool and share arithmetic. Goal: a block that moves value without conservation
  (invariant 1) or reuses a nullifier (2).
- **A prover or leader who wants to censor.** Controls which blocks exist. Start at the forced queue, `skipWait`, `stuck`, `freeze`
  and the exodus (invariants 4 to 6). Goal: keep a forced entry out, or freeze the chain without the 30-day rule holding.
- **An exodus participant.** After `freeze`, anyone can `commit`, `bind` and `exit`. Start at `bind`'s earliest-commitment rule, the
  `BIND_SETTLE` wait, and the nullifier absence proof. Goal: take another owner's payout, or pay one note twice.
- **A depositor or griefer.** Chooses refund addresses, deposit bodies and timing. Start at `deposit`, `force`, `reclaim`, `withdraw`,
  and the caps (invariants 7 and 9). Goal: strand funds, double-take a deposit, or move a cap in a way that stops an exit.
- **A signer or relayer around boxes and the zap.** Replays, front-runs and reorders permits and EIP-712 completions. Start at
  `TacitV2Boxes` and `TacitV2Zap`. Goal: complete a box for someone else, or pull more than the signed amount.
- **A token or receiver with unusual behaviour.** A re-entering ETH receiver, a token that refuses transfers, fee-on-transfer
  surprises. Start at every payout path (invariant 9's dead ends) and the TAC switch.
- **The ops multisig, if its signers act against users.** Holds `setCaps`, `scheduleDrop`/`drop`, `retire` and `switchTac`. Start
  at invariant 8: show a governance sequence that moves funds or drops the hash leg while the chain is live.
- **A forged spend proof.** Controls a client-side proof. Start at `spend`'s `eval`, `shape.rs`, and the vendored verifier's
  quotient sizing. Goal: a proof that passes `verify` with a balance, ownership or nullifier constraint broken.

### Cryptographic parameters in one place

- **Ziren profile digest.** The fork's frozen schedule (profile digest) is `33571d26120d736b0c9756710a33860f4248ef1420e74317001b107676267f82`, pinned in `crates/pcs/src/profile.rs` and `crates/prover/vk_map_profile.txt` of the fork commit in `programs/pins.json` (`ziren_zk.commit`); the 420-chunk key map was built under it.
- **Proof system security.** Ziren leg (the final shrink): 141.99 bits (weakest component) classical accounting and 127.99 (weakest component; the union was not recomputed) with grinding bits at half, for that final WHIR stage only (section 3). **No end-to-end quantum security level is claimed for the proof system**; upstream Ziren claims none either, and neither of two independent external reviews (9 December 2026) certifies one. The challenge field is a degree-5 extension (`X^5 + X^2 - 1`). The "about 2^45.6 queries" ledger figure is a reproduction under unproven assumptions, not a result. Open obligations: `docs/QUANTUM-STATUS.md`.
  Spend proofs (32 queries, blowup 64, 20 grinding bits): about 113.5 bits proven under DKT26 with the 20 grinding bits credited (about 95.8 with no credit, by an independent port of the calculator's formulas; the repo's `security_bits` test prints its own figures), 96.6 under BCIKS20, 128 conjectured (section 5). Figures of 109.14 and 89.83 in other reports are the same calculator at 30 queries, the parameters before the change to 32.
- **Hash digests.** Ziren and the spend relation use KoalaBear Poseidon2 with 8-element (about 248-bit) digests: about 124 bits
  against classical collisions. Against quantum collision search the textbook count is lower (about 83 bits), and counting a
  realistic quantum machine's memory cost brings it back near the classical figure. These are benchmarks for an ideal 8-element
  hash. The proof needs more than collision resistance: the assumption is whole-tree quantum extractability of the complete
  prehashed Merkle tree plus the shared duplex. The earlier raw two-to-one compressor `prefix8(P(L || R))` was not collision-resistant for
  anyone with inverse-permutation access (preimages in one call, collisions in two); that is not a Merkle forgery, because children
  must be reachable subtree roots. Both the proof-system Merkle compressor and Tacit's application hash (owner, leaf, nullifier, note tree, exodus hasher) now use the feed-forward form `prefix8(P(x)+x)` with `x = L || R`; the raw form discussed here is the earlier design, kept to explain the choice. The hash-only limit of the earlier ledger, "2^72.4", was misattributed: the nominal hash term alone
  reaches probability 1/2 at log2 Q = 79.89. The on-chain proof's own Fiat-Shamir transcript uses Keccak. Poseidon2 has no known attack at the standard round counts;
  the pinned fork's instance has 30 internal rounds in place of upstream's 20 (section 3).
- **The SP1 leg** uses BN254 and a Groth16 ceremony. It is not post-quantum and can be dropped on 7 days' notice (section 5). The
  post-quantum statement excludes it and assumes it is dropped (`scheduleDrop(1)`, then `drop()` after 7 days, by a classical
  governance multisig). Also outside the claim: wallet-signature accounts, reused deposit boxes, classical transport, and any Ziren
  proof that is not the zero-knowledge fork.
- **What we can and cannot claim.** Hash-based proofs with no known quantum attack, parameters chosen for a stated target under named
  assumptions, memos hybrid ML-KEM-768 and secp256k1. Not "proven post-quantum", not a NIST category, not "as secure as ML-KEM-768".
- **Open quantum proof obligations** (full table in `docs/QUANTUM-STATUS.md`): whole-tree quantum extraction (A1); recursion composition
  with its query shifts, factors of two and commutativity errors (A2, the "depth adds no growth" rule is unsupported); quantum
  Fiat-Shamir for the duplex; a PRG hybrid for the masks (the prover expands 256-bit seeds in `random_cells`, `crates/pcs/src/whir/zk.rs`);
  a joint model for the one shared permutation; a census of nodes, rounds and queries; binding regenerated artifacts to the intended
  application key. Fixed in the pinned build: a power-of-two auxiliary-table blind direction (F1)
  and the last mixing challenge's budget, now a 14-bit grind before the challenge, with the final mix itself at 119.52 raw bits (F2).

## 5. Known issues and accepted decisions

The issues below are already known. Please do not report them again unless you have new information, such as a cheaper attack, a
larger impact, or a broken assumption.

- **Ziren's compact shrink of a block is not zero-knowledge on its own.**
  - Posted directly, it would open values of the block program's trace and could reveal how a block's own spends fit together:
    which deposit funded which outputs, which spend paid which exit, and their amounts.
  - It never reveals keys, note secrets or memos, because every spend proof is zero-knowledge on its own.
  - The initial launch does not post it. It uses the recursion route (section 3): an ordinary proof of the block is wrapped in
    zero knowledge, a recursion program checks that wrap in full, and only a plain proof of the recursion program goes on chain.
    The design intent is that this reveals nothing beyond the block's result, which rests on the hiding of the wrap; that
    argument is written but not externally reviewed. The final proof has the same shape, so `ZirenBlockVerifier` and
    `TacitBlocksV2` are the same either way; only the proved program and its pins differ.
  - Source: `docs/TacitV2.md`.
- **The SP1 leg is not post-quantum.** It is Groth16 over BN254, trusts the Praxis ceremony, and falls to a quantum computer or the
  ceremony's toxic waste. Both legs are required, so this alone forges nothing. The SP1 leg can be dropped on 7 days' notice.
- **Nothing on chain ties the Ziren entry to `ziren.program_vkey`, because the entry exposes no key.** The deploy script pins the
  entry's code hash and the hash of its kernels' code. For the release build, the entry's built-in key words are recomputed from
  the program key.
- **A junk entry before the first block** (closed). Until a first block lands, a single forced entry left unserved lets anyone
  freeze the chain after 30 days. The first block landed on 10 December 2026, within hours of the deployment.
- **The escape and exodus trade-off.** An entry no block can read, if re-posted after each pass within a month, ends the chain in an
  exodus instead of a stall. This is accepted: it is what bounds a censoring prover to three passes.
- **What `bind` reveals.**
  - `bind` reveals the bind key and the nullifier key. These are one pair per seed, the same on every v2 deployment.
  - The spend key is never revealed. The relation's owner key is `compress(bind_hash, nk)`, and the test
    `a_revealed_bind_key_spends_nothing` in `spend` and in `wallet` covers this.
  - Once a seed is bound, anyone can derive that seed's nullifiers on every deployment.
  - A deployment the seed had not committed on before the reveal belongs to the first copier, which is why the wallet commits
    everywhere before it binds anywhere.
- **An exodus reveals keys and a payout address, permanently, on every deployment.**
  - `bind` posts the bind key, the nullifier key and the payout address `to` in calldata. The owner key of every note of that seed is
    derived from the two keys, and a v2 address contains that owner key, so the reveal links the ETH payout address to the seed's
    tacit2 address.
  - The nullifier key names every nullifier of the seed, so anyone can compute which of its notes were spent, and when, from the nullifier
    tree: the spend history of the seed is exposed. The pair is the same on every deployment the seed has notes on, so the
    exposure holds on all of them, even where no exodus happened.
  - The reveal is chain data and cannot be taken back. The spend key is never revealed (see "What `bind` reveals"), so funds are not at risk; privacy is.
- **Single-operator alpha.** Today only HOUSE (the house leader, holding the standing seats of `TacitSeatsV2`) can realistically
  land blocks: the hash leg's prover is run by one party. If it stops, blocks stop (forced entries wait, then are passed over and
  the exodus follows its timers, invariants 4 to 6). Operators monitor the leader's wallet balance and that blocks keep landing, and a second leader (a second seat holder with its own provers) is advisable; the
  contracts allow it and the runbook (`V2-DEPLOY-RUNBOOK.md`) keeps the leader's settings.
- **Caps are global.** One holder can fill an asset's whole cap and leave nothing for anyone else until it exits. Accepted for the alpha:
  the caps bound the loss, not the access. Governance may raise them (`setCaps`, visible to every block by its time).
- **`retire(next)` is a unilateral, irreversible kill switch for deposits.** The ops multisig can call it once, at any time: from then
  on no deposit is taken (blocks, exits and moves go on), and nothing undoes it. It is also the first condition of dropping the hash leg (below). Users are never locked in: they exit, or move to `next`.
- **`scheduleDrop(1)` reduces the chain to the hash leg.** Governance can schedule dropping the SP1 leg (index 1) at any time, and
  `drop()` makes it after `DROP_DELAY` (7 days) unless cancelled; the hash leg then proves every block alone. That is the intended
  post-quantum posture and a decision for governance: a chain that drops the SP1 leg trusts the Ziren leg alone. Dropping the hash leg
  (index 0) is harder: it needs a retired chain (`retire` first) and `stuck()` (no landing for a day past `skipWait` while the first
  queue entry stays overdue), and one leg always stays.
- **Cheap forced-entry flooding can stall landings, and eventually open the exodus.** `force` costs its sender the calldata of one entry, at least `MIN_FORCED_LEN`
  (default 65,536) bytes, which is cheap next to the block the leader would otherwise build for it. Entries that no block can read stall a landing until the chain passes them over after `skipWait` (7, 14,
  then 28 days); re-posting one after each pass takes the chain to the fourth wait, where anyone may freeze it and the exodus opens.
  This is an availability limit, not a loss of funds: every holder can leave through the exodus. The leader holds entries until one is due
  so they do not make it pay for blocks (`HOLD_FORCED`).
- **Wallets must add slippage margin to exact-cost deposits.** `deposit` refuses (`BadValue`) one whose amount no longer buys its shares at the
  rate the last block left (`stale`). A wallet that deposits the exact cost of a spend will see it revert whenever a block that moves the
  rate lands between its quote and its transaction; it must add margin (the wallet's `slackBps`) and take the
  difference back in the spend, or retry.
- **`switchTac` must be sent privately, and the TAC cap does not bound what it switches.** It mints new TAC for every TAC note and every TAC credit
  not yet withdrawn (`inChain * UNIT + totalOwed`). Credits (an exit's payout and the refund of a deposit that paid above its shares' cost) count against no
  cap: the cap holds the notes only, so a deposit of the cap's room that exits in the same block, or a one-share deposit that overpays, leaves the same room
  free for the next block. TAC that a forger of the old token took in before the switch is switched too, which is the authors' choice (the contract cannot
  tell a deposit from any other once a block took it in). What bounds it is how long TAC deposits stay open after a forgery, not the cap: the run book
  (`V2-DEPLOY-RUNBOOK.md`, "TAC switch") sets the TAC cap to zero first, waits `TIME_WINDOW`, reclaims what is pending, pays every TAC credit with
  `withdraw` (open to anyone; it pays the old TAC, honest credits included) and only then calls `switchTac`. The natspec on `switchTac` in the deployed source says the TAC cap bounds a forged deposit; it is wrong for credits, and the source cannot change, so this entry and the run book are the statement to rely on. Found by the outside fix review (FR-1).
- **Spend-proof security level.** The spend proofs (32 queries, blowup 64, 20 grinding bits) reach about 113.5 bits under DKT26 (including 20 bits of query-grinding work credit, a classical credit and not a quantum figure; about 95.8 bits raw by an independent port of the calculator, which the `security_bits` test should confirm; the same calculator at 30 queries, the earlier setting, gives 109.14 and 89.83) and 96.6 bits under BCIKS20, with 128 bits
  conjectured. Run the `security_bits` test to reproduce these figures. Proof size (about 120.5 KB, 119 to 123 KB) caps the query count, because a
  forced spend must fit one mempool transaction.
- **Block gas.** A block is about 20M gas over four transactions: about 19.7M for the three that settle the Ziren proof on the
  streaming verifier (each at most about 115 KB of calldata, under the public mempool's limit), and 0.4M to 0.8M for `land`,
  depending on the block's deposits and forced entries. These were measured from the real deploy on a mainnet fork; the local Osaka
  run in `contracts/starfish/e2e/README.md` gives 19,441,127 and 403,218 for the earlier default schedule. The recursion route posts the same kind of proof at about
  the same gas. `land` keeps the four pools in two storage words (words 13 and 14 as the block states them), which cut its execution
  gas by 5.2% over the fixture blocks (`test/gasprop/LandGas.t.sol`).
- **`p3-poseidon2-air` is marked for removal upstream.** The relation pins its revision.
- **One solvency-invariant failure whose cause is not yet known.** The adversarial fuzz harness's solvency check failed in one
  20,000-run campaign on the packed-pools code, and again, for one fixed seed, on the earlier contract. Replaying the saved failing
  calls passes in both cases. The failure follows the forge version: seeds `0x101` (current contract) and `0x1` (earlier contract) fail under forge 1.5.1 and
  pass under forge 1.10.0, deterministically for each seed and version, and replays never fail. The failure also disappears on 1.5.1 with `--isolate` and on every run of forge 1.8.0 or later (30 of 30 fresh seeds and 25 of
  25 mutants on 1.10.0). That points to a forge issue in non-isolated mode on 1.5.1 to 1.7.1; the mechanism inside forge is not identified. The earlier statement that six
  of six fixed seeds pass is superseded. Recorded as open in `fv/RESULTS.md` ("Packed pools").

## 6. Build and test

Toolchains: Foundry (use `forge 1.10.x`: the solvency fuzz invariant fails for fixed seeds under 1.5.1 and passes under 1.10.0, see section 5; the test counts below were recorded under 1.5.1), solc 0.8.39 (from `foundry.toml`), Rust stable, and Node 20 or later. The
zkVM legs additionally need SP1 6.10 (`sp1up`, `protoc`, nightly-2026-03-04) and Ziren's guest toolchain at `d991994c` (`zkmup` release 20260917,
nightly-2026-09-17; the host SDK is our fork at the commit `ziren_zk.commit` names, `df22272f`), both on Linux x86-64.

### Forge

```sh
cd contracts/starfish
forge build
forge test --no-match-path '*Fork*'
```

At `9c60f2d42` this run passed **244 tests in 25 suites, 0 failed** (the `ExodusAudit.t.sol` scratch file, if present locally, is
skipped with `--skip test/ExodusAudit.t.sol`). The suites include unit, fuzz, invariant,
exodus, a replay of random blocks from the block program (`TacitBlocksV2Replay.t.sol`), and a fixture of three blocks built by the
block program (`TacitBlocksV2Fixture.t.sol`). Larger runs: `FOUNDRY_FUZZ_RUNS`, `FOUNDRY_INVARIANT_RUNS`,
`FOUNDRY_INVARIANT_DEPTH`.

### Mainnet fork

```sh
cd contracts/starfish
forge test --match-path '*Fork*' --fork-url https://ethereum-rpc.publicnode.com
```

These are `DeployTacitBlocksV2Fork.t.sol` and `TacitV2PeripheryFork.t.sol`. They passed **12 tests in 2 suites, 0 failed**.

### Rust crates

```sh
(cd contracts/starfish/spend  && cargo test --release)
(cd contracts/starfish/block  && cargo test --release --features testing)
(cd contracts/starfish/wallet && cargo test --release)
(cd contracts/starfish/node   && cargo test --release)
```

Long-running tests in `spend` are `#[ignore]`d. Run them explicitly:

- `cargo test --release -- --ignored malformed_proofs_are_refused_without_panicking` (native fuzz over mutants of an honest
  proof; `FUZZ_ITERS` per thread);
- `CORPUS_DIR=... cargo test --release -- --ignored write_the_malformed_corpus` (writes the 3,004-entry corpus that each zkVM's
  `verify` guest replays through its host's `corpus` command);
- `cargo test --release -- --ignored security_bits --nocapture`.

The block crate's `src/tests/` holds the seeded engine (`engine.rs`), the escape (`escape.rs`) and liveness (`liveness.rs`). Its
`fixture` test writes `contracts/starfish/test/fixtures/tacit-blocks-v2.json`, which the forge fixture suite lands. A drift on either
side breaks one of them.


### Pins (Linux x86-64, no Docker)

```sh
contracts/starfish/programs/pins.sh sp1     # rebuild the SP1 block program and compare with pins.json
contracts/starfish/programs/pins.sh ziren   # the same for Ziren
```

Each command rebuilds its leg's guest from scratch at the fixed staging path `/tmp/tacit-v2-guests` (the path is built into the program, so `pins.sh` refuses any other `PINS_ROOT`) and
compares the ELF's SHA-256 and the program key against `programs/pins.json`. `--write` records new values. To print the code hashes
the deploy script checks, run `forge script script/DeployTacitBlocksV2.s.sol --sig 'codePins()'`. The recorded pins are the
deployed ones (section 3).

### Leader and end to end

```sh
node tests/starfish-leader-units.test.mjs
# local anvil, stand-in proofs, 9 blocks end to end (build first):
(cd contracts/starfish/node && cargo build --features sham --bins --examples) && (cd contracts/starfish && forge build)
node tests/starfish-leader-anvil.mjs
```

[`contracts/starfish/e2e/README.md`](../contracts/starfish/e2e/README.md) records how a four-asset block was proven by both zkVMs
and landed on `TacitBlocksV2`, with both real verifiers, on a local Osaka node that enforces the 16,777,216-gas transaction cap. The
scripts (`e2e-v2.sh`, `land-both.sh` and related) were run on a rented machine with the paths given there. They need the zkVM
toolchains, OPSuccinct and a large CPU or GPU prover.

## 7. Formal verification

Start with [`fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md): what has been checked, how strongly and what is not, in plain
words. In short: 833 kernel-checked Lean theorems about models of the block program and the contract, which use only Lean's three
standard axioms, with their limits in [`fv/lean/LIMITATIONS.md`](../contracts/starfish/fv/lean/LIMITATIONS.md) and their premises in
[`fv/lean/AXIOMS.md`](../contracts/starfish/fv/lean/AXIOMS.md); Halmos 11 of 11; 4,000,000 adversarial fuzz calls on the chain suite;
44 of 44 contract mutants killed. The Lean models are transcribed from the code and checked against it by differential tests, not by
a refinement proof, so a mismatch between a model and the code is a finding worth reporting.

The tool package is [`contracts/starfish/fv/`](../contracts/starfish/fv/). It contains Halmos, Certora, Kontrol, Kani,
cargo-fuzz, Apalache, static analysis and differential entry points, each with a `run.sh`. Its layout and assumptions are in
[`fv/README.md`](../contracts/starfish/fv/README.md), and the results are in
[`fv/RESULTS.md`](../contracts/starfish/fv/RESULTS.md). The property ids (C1 to C13, B1 to B6, S1, P1 to P4, W1 to W4) are those of
[`docs/V2-FV-BRIEF.md`](V2-FV-BRIEF.md) section 4 (a historical brief, kept for these ids). RESULTS.md says which were proved, which were bounded, which were fuzzed, and
which remain open. Spend your effort on what is open or only bounded.

RESULTS.md also covers the Ziren shrink verifier (`fv/ziren/`): on the regenerated verifier (30-round Poseidon2, Q6): a 1,515-case differential against Ziren's native verifier with 47
disagreements, all of them the on-chain verifier refusing what native accepts (the `begin` hardening; 0 unexpected, 0 cases of
on-chain accepting what native refuses), a mutation run over 542 sites with 510 killed, 3 not compiling and 29 survivors that are
all accounted for, and 6,600 fuzzed streaming transactions with no violation (the previous build: 0 disagreements in 1,514
cases, 140 of 140 mutants, 11,400 transactions). The recursion circuit's checks are on the Ziren branch: a per-chip under-constraint export (`crates/fv/rec-det/`),
statement, trace-fuzz and challenger tests (`crates/recursion/circuit/src/zk_*_tests.rs`), and statement mutation.

## 8. Deployment

- Deployed on 10 December 2026, deploy block 26,599,069, from the CREATE3 salts below.
- Runbook: [`docs/V2-DEPLOY-RUNBOOK.md`](V2-DEPLOY-RUNBOOK.md) covers the release build, the pins, the Ziren entry, the fork rehearsal, the
  deploy, the leader, and the first block.
- Leader settings: [`docs/V2-LAUNCH-SETTINGS.md`](V2-LAUNCH-SETTINGS.md).
- Addresses: [tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/#contracts), each with its Etherscan and Sourcify
  links. These are CREATE3 addresses through CreateX, from the salts in `contracts/starfish/script/create3.json`.
- Deploy defaults are in `DeployTacitBlocksV2.s.sol`:
  - `WINDOW` 600 s;
  - `FORCE_DELAY` 1 h;
  - `MIN_FORCED_LEN` 65,536 (the script accepts 32,768 to 98,304);
  - initial-launch caps of 10 ETH, 100,000 TAC, 25,000 DAI and 10 wstETH (the caps in force now);
  - `TacitSeatsV2` with the house (default leader seats): 10 house seats, and the live `TacitSeats`' seat stake and slot length;
  - the ops multisig and TAC read from `contracts/deployments/1.json`.
- The SP1 leg proves only under the Praxis key: `sp1-block/host`'s `prove_input` refuses to run without `SP1_GROTH16_VK` and
  checks every proof against it. `SP1_PROVER=cuda` proves on a GPU and falls back to the CPU (`e2e/prove-sp1-leg.sh`).

## 9. Reporting

Report findings through PR #267. See the PR for the contact and reporting channel.
