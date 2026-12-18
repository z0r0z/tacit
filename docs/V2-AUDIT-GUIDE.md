# TacitBlocks v2: guide for external auditors

This guide is for auditors new to this codebase. It names what is in scope, what is not, what the system relies on, what is already
known, and how to build and test it. Paths are relative to the repository root unless stated otherwise. Every other V2 document is
listed in [`V2-START-HERE.md`](V2-START-HERE.md).

**V2 is live on Ethereum mainnet** since 16 December 2026: `TacitBlocksV2` at `0x000000000000001a8f86d612db457d7c0252a282`
(deploy block 26,645,808). Every deployed contract and its role is listed at
[tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/#contracts), and the addresses are in
[`contracts/starfish/script/create3.json`](../contracts/starfish/script/create3.json). The deployed Solidity contracts of section 2 are
source-verified on Sourcify, and so is the generated Ziren entry. The deployed program pins are in
[`contracts/starfish/programs/pins.json`](../contracts/starfish/programs/pins.json).
[`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) rebuilds the proof program and checks the deployed contracts against this source; the
researchers' page is [tacit.finance/starfish/docs/#researchers](https://tacit.finance/starfish/docs/#researchers).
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
every note out with hashes alone once a forced spend has gone unreached for 30 days past its hour and one more condition holds
(invariant 6 has the exact rule).

**Code under review:** `contracts/starfish/` and these documents, on branch `main`. The deployed contracts are the authority:
compare a source file with its Sourcify match before relying on it. The sizes below are from `75a045a49`.

**Terms used here.**
- **Leg:** one zkVM's proof check, on chain. The Ziren leg is hash-based. The SP1 leg uses Groth16 on BN254.
- **Pins:** the recorded SHA-256 of each block program's compiled code and its program key (`contracts/starfish/programs/pins.json`),
  which the deploy script checks.
- **Release build:** the exact code that was deployed on 16 December 2026. Its pins are the ones in `pins.json`. (Not to be
  confused with the exodus `freeze`, which stops the chain.)
- **Initial launch:** the mainnet deployment, live since 16 December 2026, which opened with low deposit caps (section 8).
- **House:** the operator's default leader seats in `TacitSeatsV2`.
- **Shrink:** the last, small proof of a block that the chain's verifier checks.
- **Praxis ceremony:** the multi-party trusted setup for the SP1 leg's Groth16 wrapper.
- **starfish:** the internal codename. Directories and file names use it.

Specification: [`docs/TACITBLOCKS-V2.md`](TACITBLOCKS-V2.md). Per-part trust table: [`contracts/starfish/SOUNDNESS.md`](../contracts/starfish/SOUNDNESS.md).
Public overview: [`docs/TacitV2.md`](TacitV2.md). Deployed addresses: [tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/#contracts).

## 2. Scope

Line counts were taken at `75a045a49`. Two figures are given: **total** is `wc -l`, and
**code** is non-blank lines that are not comment-only, counted with `grep -vE '^\s*$|^\s*//|^\s*/?\*'` for Solidity and
`grep -vE '^\s*$|^\s*//'` for Rust and JavaScript. The Rust figures exclude the test modules, which live in separate files
(`tests.rs`, `tests/`).

Priority: **P0** means funds or soundness rest on it directly. **P1** means it holds or moves funds within narrower bounds.
**P2** means liveness or a deploy-time check. **P3** means context only.

### Contracts (`contracts/starfish/src/`, solc 0.8.39, via-IR, optimizer 200 runs, EVM `prague`)

| File | Total | Code | Priority | Role |
|---|---:|---:|---|---|
| `TacitBlocksV2.sol` | 1,534 | 963 | **P0** | Holds all four assets. Handles `land`, `deposit`, `reclaim`, `force` (payable: it escrows ETH), `refundForced`, `withdraw`, the escape (`skipWait`), `stuck`, governance (`setCaps`, `scheduleDrop`/`cancelDrop`/`drop`, `retire`, `switchTac`) and the exodus (`freeze`, `commit`, `bind`, `exit`). Also contains `SwitchedTac` |
| `TacitV2Hasher.sol` | 475 | 411 | **P0** | KoalaBear Poseidon2 and SHA-256's compression function, as the exodus needs them. They must match the spend relation and the nullifier tree exactly |
| `SP1BlockVerifier.sol` | 81 | 50 | **P0** | SP1 leg. Pins the SP1 block program's vkey and requires a fixed version verifier (one exposing `VERIFIER_HASH`), never the SP1 gateway |
| `ZirenBlockVerifier.sol` | 77 | 42 | **P0** | Hash leg. Records the shrink entry's code hash and refuses an entry that can run DELEGATECALL, CALLCODE or SELFDESTRUCT, or that is an EIP-7702 delegation |
| `sp1-praxis/SP1VerifierPraxis.sol` | 60 | 36 | P1 | SP1 v6 Groth16 wrapper keyed by the Praxis ceremony |
| `sp1-praxis/Groth16Verifier.sol` | 567 | 311 | P1 | Generated Groth16 (BN254) verifier holding the Praxis verifying key |
| `TacitV2Boxes.sol` | 304 | 200 | P1 | CREATE2 deposit boxes. Completion and reclaim require the owner's EIP-712 signature. A TAC box first collects the live chain's credit |
| `TacitV2Zap.sol` | 199 | 129 | P1 | One-transaction deposits through EIP-2612, DAI's permit, Permit2, and ETH to wstETH. Holds nothing between calls |
| `TacitV2Calls.sol` | 330 | 208 | P1 | Exit and call: an exit pays an escrow whose address fixes an intent (calls to run with the funds), and anyone may then run them (`execute`), the caller taking a bounty. Holds funds only in those escrows. The core has no hook for it |
| `TacitSeatsV2.sol` | 338 | 220 | P1 | Leader turns. Holds staked TAC. Affects liveness only, never soundness |
| `ZirenStreamGate.sol` | 63 | 32 | P2 | The Ziren entry's `begin` and `step` calls, sent through it, stop early and cheaply when the block they settle can no longer land. Stateless, no owner; the entry takes the same calls from anyone, so the gate can neither block a leader that skips it nor help a forger |
| `IZirenStream.sol` | 21 | 6 | P2 | The Ziren entry's call signatures, in one place |
| `TacitV2Lens.sol` | 69 | 57 | P3 | Advisory `check` of whether a block could land now. Nothing in the core reads it |
| `FixedTurns.sol` | 22 | 12 | P3 | One fixed leader. An alternative to `TacitSeatsV2` for test deployments |

### ZK programs

| File | Total | Code | Priority | Role |
|---|---:|---:|---|---|
| `contracts/starfish/spend/src/lib.rs` | 830 | 612 | **P0** | Spend relation: the AIR (`eval`), `read`, `verify`, `check`, `leaf`, `nullifier`, `owner_of`, and value balance by 16-bit limbs |
| `contracts/starfish/spend/src/shape.rs` | 172 | 115 | **P0** | `holds` and `encoded_len`. A proof reaches Plonky3 only in its one shape and one encoding, because a guest cannot catch a panic |
| `contracts/starfish/spend/src/relation.rs` | 82 | 58 | **P0** | Relation id (`ID_DESCRIPTION`), `FIXED_COLUMNS_ROOT`, `SIZING` |
| `contracts/starfish/vendor/p3-uni-stark/` | | | P1 | Plonky3 `uni-stark` vendored at `0d80373`. The only change is that the verifier key and quotient sizing are passed in as constants. Review the diff against upstream |
| `contracts/starfish/block/src/lib.rs` | 1,534 | 1,145 | **P0** | Block program: `run`, `plan`, `apply`, `effects`, `forced_parts`, `time_word`, `pools_word`, `deposit_record`, plus share pricing (`Pool`: `covers`, `pays`, `tip`, `least_fee`) and `MIN_FEE`/`VIRTUAL` |
| `contracts/starfish/block/src/nf_tree.rs` | 110 | 86 | **P0** | SHA-256 nullifier tree (same genesis root as the live chain) |
| `contracts/starfish/block/src/relation.rs` | 34 | 8 | P1 | The `Relation` trait the program is generic over |
| `contracts/starfish/sp1-block/program/src/main.rs` | 16 | 8 | P1 | SP1 guest: reads `BlockIn`, runs `tacit_block_v2::run`, commits the 18 words |
| `contracts/starfish/ziren-block/guest/src/main.rs` | 13 | 8 | P1 | Ziren guest: the same |

Both guests are thin. Soundness rests on `block` and `spend`, which both legs prove identically. The guests' `verify` crates
(`sp1-block/verify`, `ziren-block/verify`) and the hosts are test and pinning tools.

### Deploy

| File | Total | Code | Priority | Role |
|---|---:|---:|---|---|
| `contracts/starfish/script/DeployTacitBlocksV2.s.sol` | 1,487 | 1,088 | P2 | Uses CREATE3 through CreateX (`script/create3.json`). Reads the pins from `programs/pins.json`, never from the environment, and checks creation and runtime code hashes and every immutable after deployment (`verifyDeployment`, `check()`). Refuses an `EMPTY_ROOT` other than the empty tree's root under the hasher |
| `contracts/starfish/programs/pins.sh`, `pins.json` | | | P2 | Reproducible rebuild of both block programs, recording each ELF's SHA-256 and program key |

### Leader and node (liveness only)

Every block is checked on chain, so these can delay the chain but cannot make it accept an invalid block. Review them for liveness:
blocks keep landing, forced entries get in, and the escape works.

| Files | Total | Code |
|---|---:|---:|
| `starfish-leader/*.mjs` (18 files: `leader`, `abi`, `announce`, `archive`, `check`, `exits`, `fees`, `follow-store`, `guest-gate`, `held-store`, `mirror`, `provers`, `reads`, `refill`, `registry`, `seat`, `settlement-state`, `ziren`) | 2,784 | 1,985 |
| `contracts/starfish/node/src/` excluding `tests.rs` (`serve`, `http`, `lib`, `addresses`, `main`, `relation`, `sham`) | 2,827 | 2,222 |

### Reference only

`contracts/starfish/wallet/` (`tacit-wallet-v2`) holds the key derivation, memos, boxes and the exodus call builders. Read it for
context. Its key derivation decides which secret each exodus `bind` reveals.

## 3. Out of scope, and work in progress

- **`contracts/starfish/src/zk/`, `e2e/zk/`, `prove-ziren-zk-leg.sh`: the direct route, not used at launch.** A design in which the
  chain checks a zero-knowledge Keccak shrink of the block directly. No deploy script or contract uses it. Be aware that `programs/pins.json` `ziren_zk.shrink_key_id`, `programs/pins.sh ziren-zk` and
  `e2e/zk/build-zk-fork.sh` pin and build *this* route's binary (`zkshrink_leg`); they say nothing about the launch route below.
- **Ziren's on-chain verifier contract.** It is generated code (the `contracts/ziren-shrink-verifier` generator of
  [`z0r0z/OPSuccinct`](https://github.com/z0r0z/OPSuccinct), tag `starfish-beta`, outside this repository) and is out of scope.
  `ZirenBlockVerifier`'s checks on it are in scope.
- **The Ziren recursion route and the zero-knowledge wrap, in our fork.** The launch route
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
  program key is therefore carried by the pinned entry code hash; `programs/pins.sh ziren-entry` records the entry's baked keys only
  after `programs/check-binding.py` has compared them with the generator's compiled program.
  The recursion code is in our Ziren fork, [`z0r0z/Ziren`](https://github.com/z0r0z/Ziren) at the commit `programs/pins.json`
  names (`ziren_zk.commit`, `9dad0989`, public as tag `starfish-beta`), on top of upstream Ziren `d991994` (`ziren_zk.base`). It holds
  the zero-knowledge wrap (the `ZkCompactShrink` and `ZkPoseidon2` profiles), the shard verifier as a recursion circuit
  (`crates/recursion/circuit/src/zk_shard.rs`, `logup_gkr_zk.rs`, `zerocheck_zk.rs`, `jagged_zk.rs`, `zk_whir_circuit.rs`,
  `machine/zk_rec.rs`) and the two outer steps (`crates/prover/src/shrink/zk_rec.rs`).
- **The proving script for that route** (`e2e/prove-ziren-rec-leg.sh`) and the leader's hand-off to it are in this repository.
- **The deployed pins.** In `contracts/starfish/programs/pins.json`, which the deployed contracts match (the Ziren entry on mainnet,
  `0x000000000001a133bb85ca514d60ef5a62acbeea`, has code hash `0x1d831543...22de`), the Ziren program
  key is `0x00f874be...3b28`, `ziren.entry_codehash` is `0x1d831543...22de`, `ziren_zk.vk_root` and `ziren.entry_recursion_root` are
  `0x0086542d...8052`, `code.ziren_kernels_hash` is `0x5bf1d064...0528`, and the fork commit is `9dad0989` (`ziren_zk.commit` and the
  `rev` in `ziren-block/host/Cargo.toml`). `script/verify-pins.sh <rpc url>` checks the deployed contracts against these pins, and
  [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) rebuilds the Ziren guest, the entry and the kernels. Any change to `block/`, `spend/`,
  `vendor/`, `sp1-block/` or `ziren-block/` changes the program keys.
- **The Ziren verifier's final WHIR stage is accounted at about 128 bits, under conventions; this is not a quantum security level.**
  The chosen schedule (`CompactWhirParameters::default()` in the fork's `crates/pcs/src/whir/compact_params.rs`: folds 3,4,4,3,3;
  rates 2^-6 to 2^-11; `johnson_m` 1; 28-bit grinding; final polynomial 2^4) measures 141.99 bits (weakest component) at full
  grinding credit and 127.99 with every grinding bit counted at half, for this final WHIR stage alone. The pinned scoring function
  (`batching_credit_bits` in `crates/pcs/src/whir/jagged.rs`) floors the batching term, 114.2 raw bits at 21 stacking-height bits and
  544 stripes, to 114 and adds the exact 28-bit grinding credit, 27.989. The union over all components was not recomputed, and the
  figures of the earlier scripts (145.00 / 142.02, and 131.00 / 128.02 at half credit) are superseded (`docs/QUANTUM-STATUS.md`,
  "Q6 batching, corrected"). Half credit for grinding is a convention, not a theorem. 128 is a per-component accounting target, not an
  end-to-end block-proof level: the Ziren security section in the fork (`docs/paper/sections/065_security.tex`) states a per-component
  error target of 2^-128 and derives lower levels for one compiled proof and for a recursion tree, under further assumptions. With no
  grinding credit, every query phase and folding step of the compact schedule is solved to at least 112 raw bits (b = 48 in the
  reviewers' `T = 2b + 16` convention), and the batching term at the 544-stripe cap is above 112 raw bits. See
  `docs/QUANTUM-STATUS.md`. What a block costs in gas is in section 5, "Block gas".
- **Ziren's Poseidon2 has 30 internal rounds in the pinned fork** (Plonky3's count is 20: `POSEIDON2_ROUNDS_P` in
  `crates/primitives/src/lib.rs`), with constants from Plonky3's own generator script (`crates/primitives/scripts/poseidon2_rc.py`).
  It touches Ziren's hash only. The spend proofs and `TacitV2Hasher.sol` keep the standard parameters (8 full and 20 partial rounds).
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
   `(inChain + pendingIn) × UNIT + totalOwed` after every call, and for ETH also `forcedEscrow × UNIT`, the escrow of the
   queued forced entries. A block's pools (words 13 and 14) must equal what the contract keeps
   for that asset's notes. Inside the program each pool is the deposits less the exits, the share rate never falls, and a spend of
   notes pays at least `MIN_FEE`.
2. **Nullifier uniqueness.** No nullifier is spent twice, including twice within one spend. A deposit's nullifier is
   `SHA-256("tacit-v2-deposit-nf" ‖ body)`. During the exodus, `exit` proves absence in the frozen nullifier tree and records each
   payout.
3. **Only proofs move notes.** The state, the note root, the pools and the lists change only in `land`, only on top of the current
   `state` and `noteRoot`, and only when every enabled verifier returns true. Every published list is checked against its hash in the
   public words.
4. **Forced inclusion and timing.**
   - An entry is overdue once it has waited `FORCE_DELAY` (1 h, the only value the deploy script takes on mainnet; the contract's
     bounds are 10 min to 1 day) by the block's own time, or `FORCE_DELAY + OVERDUE_SLACK` (10 min) by the clock.
   - Every landing reaches each overdue entry or reads `MAX_FORCED` (4) of them (it may read more), passed-over entries aside. None is
     owed before `openUntil()`, a day after the last block that passed entries over.
   - A block's time is at most `TIME_WINDOW` (1 h) before the landing and never earlier than the previous block's.
   - Entries are between `MIN_FORCED_LEN` (64 KiB at launch) and `MAX_FORCED_LEN` (124 KiB) long.
   - `force` is payable and escrows ETH: at least `forceFeeNow()`, the base fee times `FORCE_FEE_GAS` (4,500,000), between `FORCE_FEE`
     (0.001 ETH at launch) and 0.01 ETH, in whole value units. The escrow is paid to whoever lands the block that takes the entry (the
     block's tip payee, or the lander if it names none). The escrow of an entry a block passes over unread stays in the chain for
     good. After a freeze, `refundForced(i)` credits the escrow of an entry no block reached back to its poster.
5. **Escape.** A block may pass the queue's next entries over unread (the count is in word 12) only once the chain is stuck:
   - nothing has landed for `skipWait()`;
   - the first unreached entry has been overdue for all of `skipWait()`;
   - every entry passed over is overdue.

   `skipWait()` is 7, 14 and then 28 days across a run of such blocks (`SKIP_AFTER << run`, with the run capped at 3). The fourth
   wait would be 56 days, past the exodus.
6. **Exodus.**
   - `freeze(s, i)` is allowed once the oldest unreached entry (or entry `i`, if it is later in the queue) has been overdue for 30 days
     (`EXODUS_AFTER`) and one of these holds: its lag has also passed (the time the entries posted ahead of it are allowed at one
     per `SERVICE_TIME`, 450 s, at most `MAX_LAG`, 335 days), whatever landed since; nothing has landed for `STUCK_AFTER` (8 days);
     or a run of pass-over blocks is on (`_exodusDue`). A prover that lands now and then, reading only entries ahead of the waiting
     one, cannot hold it out of the exodus past that. An idle chain with an empty queue never freezes.
   - After the freeze, `land`, `force` and `deposit` are closed for good. `reclaim` (immediately), `withdraw` and `refundForced` keep
     working.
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
   - `scheduleDrop` takes effect after `DROP_DELAY` (7 days), and lapses if `drop()` is not made within `DROP_GRACE` (30 days) of that
     time; governance then schedules it anew.
   - The first (hash) leg drops only from a retired chain that is `stuck`: no landing for `skipWait() + 1 day` (8 days on a first
     stall) while the oldest unreached entry stayed overdue. A landing cancels a scheduled drop of that leg.
   - `retire(next)` can be called once, and only for a `next` that has code, is no dead end and is no EIP-7702 delegation. It stops
     deposits, while blocks, exits and moves continue.
   - `switchTac` can be called once, while no TAC deposit is pending (`PendingTac`) and the chain is not frozen. It makes a new TAC at
     `SWITCHED_TAC` whose whole supply, minted once to the chain, is what the chain owes in TAC (its TAC notes and unwithdrawn TAC
     credits, counted by the chain), and the old TAC stays locked. No cap bounds that amount: credits count against none (section 5,
     `switchTac`).
9. **Deposits.**
   - A pending deposit is keyed by its record (asset, shares, body, amount) and its refund address. Only the refund address may
     `force` it or receive its reclaim.
   - A deposit is taken in once or reclaimed once, never both.
   - No payout, refund or tip goes to a dead end: the chain itself, a token it holds, or `SWITCHED_TAC`.
   - `land` pays each payout as the block lands (exits, a deposit's refund of what it paid above its shares' cost, a move's total, the
     escrow of the forced entries it took): ETH with at most `PUSH_GAS` (10,000) gas in the receiver, a token by a transfer that may fail.
     What cannot be paid is credited (`owed`) and pulled with `withdraw`; what is credited to a dead end stays with the chain.
10. **TacitSeatsV2 leader rule.**
    - A seat is `SEAT` of the stake token locked in the contract: `CHAIN.tacToken()`, which is TAC until `switchTac`. On mainnet the
      deploy script copies `SEAT` and `SLOT_BLOCKS` from the live `TacitSeats`; elsewhere the defaults are 1,000 TAC and 50 blocks.
    - Each slot (`SLOT_BLOCKS` Ethereum blocks) is led by one seat. The seat is drawn from the slot number and the epoch's
      seed, which is `block.prevrandao` in the first of the epoch's blocks 1 to 4 (`SEED_BLOCKS`) in which anyone calls `turn`. An
      epoch is 16 slots.
    - A seat taken or left counts from the next epoch.
    - `house` holds `HOUSE_SEATS` standing seats (10 on mainnet) and leads any epoch whose seed nobody kept. After the seats contract's
      `retire`, those cases have no leader. The house changes hands only by its own `proposeHouse`, accepted by the address it names
      (`acceptHouse`).
    - A seat's TAC is returned `EXIT_DELAY` (7 days) after the seat is left. There is no owner. `turn` never reverts.
    - `TacitBlocksV2.land` enforces the turn only while fewer than `WINDOW` seconds have passed since the last landing (1,200 on
      mainnet) and the queue is not `backlogged`. A leader can delay blocks but cannot stop them.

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

- **Ziren profile digest.** The fork's frozen schedule (profile digest) is `4b51e3de30af9d3b351d49215d3dff0f290deb2f2933804957f19e2516e84fa1`, pinned in `crates/pcs/src/profile.rs` and `crates/prover/vk_map_profile.txt` of the fork commit in `programs/pins.json` (`ziren_zk.commit`).
- **Proof system security.** Ziren leg (the final shrink): 141.99 bits (weakest component) classical accounting and 127.99 (weakest component; the union was not recomputed) with grinding bits at half, for that final WHIR stage only (section 3). **No end-to-end quantum security level is claimed for the proof system.** The challenge field is a degree-5 extension (`X^5 + X^2 - 1`). The "about 2^45.6 queries" ledger figure is a reproduction under unproven assumptions, not a result. Open obligations: `docs/QUANTUM-STATUS.md`.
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
    The design intent is that this reveals nothing beyond the block's result, which rests on the hiding of the wrap. The final
    proof has the same shape, so `ZirenBlockVerifier` and `TacitBlocksV2` are the same either way; only the proved program and its
    pins differ.
  - Source: `docs/TacitV2.md`.
- **The SP1 leg is not post-quantum.** It is Groth16 over BN254, trusts the Praxis ceremony, and falls to a quantum computer or the
  ceremony's toxic waste. Both legs are required, so this alone forges nothing. The SP1 leg can be dropped on 7 days' notice.
- **Nothing on chain ties the Ziren entry to `ziren.program_vkey`, because the entry exposes no key.** The deploy script pins the
  entry's code hash and the hash of its kernels' code. `programs/pins.sh ziren-entry` checks that the generator's compiled program
  bakes in the pinned program key and recursion root, and step 5 of [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) rebuilds the entry and
  compares it with the deployed one.
- **The escape and exodus trade-off.** An entry no block can read, if re-posted after each pass within a month, ends the chain in an
  exodus instead of a stall. This is accepted: it is what bounds a censoring prover to three passes.
- **What `bind` reveals.**
  - `bind` reveals the bind key and the nullifier key. Keys are per deployment (`Keys::for_chain` in `wallet/src/keys.rs`), so these two
    are that deployment's own and no key of the same seed on any other deployment
    (`keys_revealed_on_one_deployment_bind_nothing_on_another` in `wallet`).
  - The spend key is never revealed. The relation's owner key is `compress(bind_hash, nk)`, and the test
    `a_revealed_bind_key_spends_nothing` in `spend` and in `wallet` covers this.
  - Once a wallet is bound, anyone can derive the nullifiers of its notes on that deployment.
  - The earliest commitment revealed holds the binding (`bind` in `TacitBlocksV2.sol`): a copier who sees the keys can only commit
    later, so cannot bind over the owner.
- **An exodus reveals keys and a payout address, permanently, on the deployment it happens on.**
  - `bind` posts the bind key, the nullifier key and the payout address `to` in calldata. The owner key of every note of that wallet on
    that deployment is derived from the two keys, and a v2 address contains that owner key, so the reveal links the ETH payout address
    to the wallet's tacit2 address there.
  - The nullifier key names every nullifier of the wallet's notes on that deployment, so anyone can compute which of them were spent,
    and when, from the nullifier tree: the spend history of the wallet there is exposed. No key of the wallet on any other deployment
    is.
  - The reveal is chain data and cannot be taken back. The spend key is never revealed (see "What `bind` reveals"), so funds are not at risk; privacy is.
- **A leader that stops.** A block needs both legs' proofs, so only a party running both provers can land one. `TacitSeatsV2` names
  who has the turn (the house leader holds its ten standing seats), and once `WINDOW` (1,200 s on mainnet) has passed without a
  landing anyone may land. If no one with provers does, forced entries wait, then are passed over and the exodus follows its timers
  (invariants 4 to 6). Operators monitor the leader's wallet balance and that blocks keep landing, and a second leader (a second seat
  holder with its own provers) is advisable; the contracts allow it and the runbook (`V2-DEPLOY-RUNBOOK.md`) keeps the leader's
  settings.
- **Caps are global.** One holder can fill an asset's whole cap and leave nothing for anyone else until it exits. Accepted: the caps
  bound the loss, not the access. Governance may raise them (`setCaps`, visible to every block by its time).
- **`retire(next)` is a unilateral, irreversible kill switch for deposits.** The ops multisig can call it once, at any time: from then
  on no deposit is taken (blocks, exits and moves go on), and nothing undoes it. It is also the first condition of dropping the hash leg (below). Users are never locked in: they exit, or move to `next`.
- **`scheduleDrop(1)` reduces the chain to the hash leg.** Governance can schedule dropping the SP1 leg (index 1) at any time, and
  `drop()` makes it after `DROP_DELAY` (7 days), within `DROP_GRACE` (30 days) of that time, unless cancelled; the hash leg then
  proves every block alone. That is the intended
  post-quantum posture and a decision for governance: a chain that drops the SP1 leg trusts the Ziren leg alone. Dropping the hash leg
  (index 0) is harder: it needs a retired chain (`retire` first) and `stuck()` (no landing for a day past `skipWait` while the first
  queue entry stays overdue), and one leg always stays.
- **Forced-entry flooding can stall landings, and eventually open the exodus.** `force` costs its sender the calldata of one entry, at least
  `MIN_FORCED_LEN` (65,536 bytes at launch), and an ETH escrow of at least `forceFeeNow()` (0.001 to 0.01 ETH). A landing must reach
  every overdue entry or read `MAX_FORCED` (4) of them, so a deep queue takes several landings. Entries that no block can read stall a landing until
  the chain passes them over after `skipWait` (7, 14, then 28 days; the escrow of a passed-over entry stays in the chain);
  re-posting one after each pass takes the chain to the fourth wait, where anyone may freeze it and the exodus opens.
  This is an availability limit, not a loss of funds: every holder can leave through the exodus. The leader holds entries until one is due
  so they do not make it pay for blocks (`HOLD_FORCED`).
- **Wallets must add slippage margin to exact-cost deposits.** `deposit` refuses (`BadValue`) one whose amount no longer buys its shares at the
  rate the last block left (`stale`). A wallet that deposits the exact cost of a spend will see it revert whenever a block that moves the
  rate lands between its quote and its transaction; it must add margin (the wallet's `slack_bps`, `wallet/src/terms.rs`) and take the
  difference back in the spend, or retry.
- **`switchTac` must be sent privately, and the TAC cap does not bound what it switches.** It mints new TAC for every TAC note and every TAC credit
  not yet withdrawn (`inChain * UNIT + totalOwed`). Credits (an exit's payout and the refund of a deposit that paid above its shares' cost) count against no
  cap: the cap holds the notes only, so a deposit of the cap's room that exits in the same block, or a one-share deposit that overpays, leaves the same room
  free for the next block. TAC that a forger of the old token took in before the switch is switched too, which is the authors' choice (the contract cannot
  tell a deposit from any other once a block took it in). What bounds it is how long TAC deposits stay open after a forgery, not the cap: the run book
  (`V2-DEPLOY-RUNBOOK.md`, "TAC switch") sets the TAC cap to zero first, waits `TIME_WINDOW`, reclaims what is pending, pays every TAC credit with
  `withdraw` (open to anyone; it pays the old TAC, honest credits included) and only then calls `switchTac`. The contract refuses the
  switch while a TAC deposit is pending (`PendingTac`), and a pending deposit that a queued entry names stays pending
  (`DepositQueued`) until a block reaches or passes over the entry, or the chain freezes.
- **Spend-proof security level.** The spend proofs (32 queries, blowup 64, 20 grinding bits) reach about 113.5 bits under DKT26 (including 20 bits of query-grinding work credit, a classical credit and not a quantum figure; about 95.8 bits raw by an independent port of the calculator, which the `security_bits` test should confirm; the same calculator at 30 queries, the earlier setting, gives 109.14 and 89.83) and 96.6 bits under BCIKS20, with 128 bits
  conjectured. Run the `security_bits` test to reproduce these figures. Proof size (about 120.5 KB, 119 to 123 KB) caps the query count, because a
  forced spend must fit one mempool transaction.
- **Block gas.** A block lands in three transactions: two settle the Ziren proof on the streaming verifier (`begin` and `step`), and
  `land` checks the SP1 proof and moves the state. Measured on mainnet, the block at height 141 took 12,798,521 gas for `begin`
  (127,428 bytes of calldata), 5,134,250 for `step` (87,556 bytes) and 471,062 for `land`: 18,403,833 in all. Each streaming call is
  under the 16,777,216-gas transaction cap, and the larger calldata is under the public mempool's 128 KiB limit (131,072 bytes).
  `land` took 461,204 to 950,774 gas over the ten blocks at heights 133 to 142, depending on the block's deposits and forced
  entries.
- **`p3-poseidon2-air` is marked for removal upstream.** The relation pins its revision.

## 6. Build and test

Toolchains: Foundry (`forge` v1.5.1, as `contracts/starfish/programs/toolchain.json` pins it; `programs/install-forge-deps.sh` fetches
the two forge libraries at the commits it names), solc 0.8.39 (from `foundry.toml`), Rust stable, and Node 20 or later. The
zkVM legs additionally need SP1 6.10 (`sp1up`, `protoc`, nightly-2026-03-04) and Ziren's guest toolchain at `d991994c` (`zkmup` release 20260917,
nightly-2026-09-17; the host SDK is our fork at the commit `ziren_zk.commit` names, `9dad0989`), both on Linux x86-64.

### Forge

```sh
cd contracts/starfish
forge build
forge test --no-match-path '*Fork*'
```

The suites include unit, fuzz, invariant,
exodus, a replay of random blocks from the block program (`TacitBlocksV2Replay.t.sol`), and a fixture of blocks built by the
block program (`TacitBlocksV2Fixture.t.sol`). Larger runs: `FOUNDRY_FUZZ_RUNS`, `FOUNDRY_INVARIANT_RUNS`,
`FOUNDRY_INVARIANT_DEPTH`.

### Mainnet fork

```sh
cd contracts/starfish
forge test --match-path '*Fork*' --fork-url https://ethereum-rpc.publicnode.com
```

These are `DeployTacitBlocksV2Fork.t.sol` (the deploy script, run whole on a fork), `TacitV2PeripheryFork.t.sol`,
`TacitV2CallsNewCoreFork.t.sol` (the calls router against this source's `TacitBlocksV2`) and `TacitV2CallsFork.t.sol` (the same router
against the core at the `CORE` address in that file, which is not the core of section 8).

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
deployed ones (section 3). `contracts/starfish/script/verify-pins.sh <rpc url>` compiles the contracts from this source and compares
them with the pins and with what is deployed at the addresses of `script/create3.json` (run `programs/install-forge-deps.sh`
first); [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) walks through all of it, including the Ziren entry.

### Leader and end to end

```sh
node tests/starfish-leader-units.test.mjs
# local anvil, stand-in proofs, blocks end to end (build first):
(cd contracts/starfish/node && cargo build --features sham --bins --examples) && (cd contracts/starfish && forge build)
node tests/starfish-leader-anvil.mjs
```

[`contracts/starfish/e2e/README.md`](../contracts/starfish/e2e/README.md) records how a four-asset block was proven by both zkVMs
and landed on `TacitBlocksV2`, with both real verifiers, on a local Osaka node that enforces the 16,777,216-gas transaction cap. The
scripts (`e2e-v2.sh`, `land-both.sh` and related) were run on a rented machine with the paths given there. They need the zkVM
toolchains, OPSuccinct and a large CPU or GPU prover.

## 7. Formal verification

Start with [`fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md): what has been checked, how strongly and what is not, in plain
words. In short: kernel-checked Lean theorems about models of the block program and the contract, with their limits in
[`fv/lean/LIMITATIONS.md`](../contracts/starfish/fv/lean/LIMITATIONS.md) and their premises in
[`fv/lean/AXIOMS.md`](../contracts/starfish/fv/lean/AXIOMS.md), symbolic checks, adversarial fuzzing and contract mutation testing. The
counts, and the source each result was measured on, are in the overview. These results are for the contract as of 8 to 10 December
2026 (the Lean proofs: commit `8e8dfab21`); the beta contract of 16 December changed after them and is not covered by them. The Lean
models are transcribed from the code and checked against it by differential tests, not by a refinement proof, so a mismatch between a
model and the code is a finding worth reporting.

The tool package is [`contracts/starfish/fv/`](../contracts/starfish/fv/). It contains Halmos, Certora, Kontrol, Kani,
cargo-fuzz, Apalache, static analysis and differential entry points, each with a `run.sh`. Its layout and assumptions are in
[`fv/README.md`](../contracts/starfish/fv/README.md), and the results are in
[`fv/RESULTS.md`](../contracts/starfish/fv/RESULTS.md). The property ids (C1 to C13, B1 to B6, S1, P1 to P4, W1 to W4) are those of
[`docs/V2-FV-BRIEF.md`](V2-FV-BRIEF.md) section 4 (a historical brief, kept for these ids). RESULTS.md says which were proved, which were bounded, which were fuzzed, and
which remain open. Spend your effort on what is open or only bounded.

RESULTS.md also covers the Ziren shrink verifier (`fv/ziren/`), for the entry build it names (code hash `0xcb04bb9a...ee06`), not the
deployed entry (`0x1d831543...22de`). The recursion circuit's tests are in the Ziren fork:
`crates/recursion/circuit/src/logup_gkr_zk_tests.rs`, `zc_zk_tests.rs` and `zk_constraint_diff_tests.rs`.

## 8. Deployment

- Deployed on 16 December 2026, deploy block 26,645,808, from the CREATE3 salts below.
- Runbook: [`docs/V2-DEPLOY-RUNBOOK.md`](V2-DEPLOY-RUNBOOK.md) covers the release build, the pins, the Ziren entry, the fork rehearsal, the
  deploy, the leader, and the first block.
- Reproduce and check: [`docs/REPRODUCE-BETA.md`](REPRODUCE-BETA.md); researchers' page
  [tacit.finance/starfish/docs/#researchers](https://tacit.finance/starfish/docs/#researchers).
- Leader settings: [`docs/V2-LAUNCH-SETTINGS.md`](V2-LAUNCH-SETTINGS.md).
- Addresses: [tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/#contracts), each with its Etherscan and Sourcify
  links. These are CREATE3 addresses through CreateX, from the salts in `contracts/starfish/script/create3.json`.
- Deploy defaults are in `DeployTacitBlocksV2.s.sol` (on chain id 1 the script takes only the launch values below, and the caps below
  exactly):
  - `WINDOW` 1,200 s;
  - `FORCE_DELAY` 1 h;
  - `MIN_FORCED_LEN` 65,536;
  - `FORCE_FEE` 0.001 ETH;
  - initial-launch caps of 10 ETH, 100,000 TAC, 25,000 DAI and 10 wstETH (the ops multisig can change them, at most once an hour);
  - `TacitSeatsV2` with the house (default leader seats): 10 house seats, and the live `TacitSeats`' seat stake and slot length;
  - the ops multisig and TAC read from `contracts/deployments/1.json`.
- The SP1 leg proves only under the Praxis key: `sp1-block/host`'s `prove_input` refuses to run without `SP1_GROTH16_VK` and
  checks every proof against it. `SP1_PROVER=cuda` proves on a GPU and falls back to the CPU (`e2e/prove-sp1-leg.sh`).

## 9. Reporting

Report findings through PR #267. See the PR for the contact and reporting channel.
