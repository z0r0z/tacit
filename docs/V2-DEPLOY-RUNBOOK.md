# TacitBlocks v2: deploy runbook

The deploy after the audit, step by step. Every value below either comes from a step before it or is checked by the deploy script,
which refuses to broadcast on any mismatch.

## 0. Freeze

1. Apply the audit's fixes. Every change to `block/`, `spend/`, `sp1-block/` or `ziren-block/` changes a program, so it needs step 1
   again.
2. Tag the commit the audit signed off: `git tag v2-freeze-<date>`. Everything below runs from that tag.

## 1. Pins (Linux x86-64, no Docker)

```
contracts/starfish/programs/pins.sh sp1   --write
contracts/starfish/programs/pins.sh ziren --write
```

Each rebuilds its leg's block program from source and records the ELF's SHA-256 and the program key in `programs/pins.json`. Run
each twice, on two machines if possible: the second run must reproduce the first byte for byte (`pins.sh <leg>` without `--write`).
Commit `pins.json`. The sources are staged at the fixed root `/tmp/tacit-v2-guests` (the path is built into the program: another root
gives a different ELF and key), so `pins.sh` refuses any other `PINS_ROOT`; on a shared machine, wait for that directory to be free.

## 2. The Ziren entry

Generate the streaming shrink verifier for the pinned Ziren program (OPSuccinct's export of a real block's shrink proof) and record
its code hash as `ziren.entry_codehash` in `pins.json`. The deploy script checks the deployed entry against this hash and against
the streaming build's shape. **Open:** the final four-asset streaming verifier is not generated yet.

## 3. Rehearsal on a mainnet fork

**Open:** the script for this is not written yet. `e2e/e2e-v2.sh` lands a four-asset block with both real legs on a local node, but
not through the deploy script on a fork. The rehearsal, from the freeze tag, on an anvil fork of mainnet:

- deploy through `script/DeployTacitBlocksV2.s.sol` with the mainnet defaults (CREATE3 places, the ops multisig and TAC from
  `contracts/deployments/1.json`, TacitSeatsV2 with the house leader);
- a block with a deposit in each asset, landed with both real proofs;
- a send, an exit, a withdrawal, a reclaim, and a forced spend;
- the leader and node from the same tag, with the launch settings of `docs/V2-LAUNCH-SETTINGS.md`.

Keep the run's `block.json`: it gives `RELATION_ID` and `EMPTY_ROOT` for step 4.

The fork needs an archive RPC that stays up for the whole run: `ethereum-rpc.publicnode.com` drops the fork after about 25 minutes,
`eth.drpc.org` held. A run takes hours with CPU provers, so pick the RPC before starting, not after a failure.

## 4. Deploy

From the freeze tag, with the deployer of `script/create3.json`:

| Variable | Value |
|---|---|
| `RELATION_ID`, `EMPTY_ROOT` | from the rehearsal's `block.json` |
| `MIN_FORCED_LEN` | default (65,536) |
| `CAP_*` | defaults (10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH); on chain id 1 the script refuses any cap above these |
| `WINDOW`, `FORCE_DELAY` | defaults (600 s, 3,600 s); on chain id 1 WINDOW must be 300 to 3,600 s and FORCE_DELAY 3,600 s to 1 day |
| `HOUSE`, `LEADER`, `TURNS` | unset: TacitSeatsV2 with the house leader and the live seats' terms; on chain id 1 only this mode is taken (`HOUSE` may only be the house leader, `HOUSE_SEATS` 1 to 10) |
| `RELATION_ID` | on chain id 1 it must equal `relation_id` in `programs/pins.json` (printed by both legs' `pin` binaries) |
| `TAC_SALT` | the mined salt for `SWITCHED_TAC` |

```
forge script script/DeployTacitBlocksV2.s.sol --rpc-url $RPC --broadcast --verify
```

**What the script takes on mainnet, whatever the environment says.** On chain id 1 `config()` refuses any input but the canonical one: governance is
the ops multisig literal `0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2` (`OPS_MULTISIG`, the same address `contracts/deployments/1.json` and
`tools/verify-roles.mjs` hold), no cap above the pilot's, the house's `TacitSeatsV2` and no `LEADER` or `TURNS`, WINDOW and FORCE_DELAY in the
ranges above, and `RELATION_ID` the pinned relation id. `deploy` and `check` print the **canonical config hash**
(`configHash`: the chain id and every input of the deployment, hashed): the deployer publishes it here before broadcasting, and anyone who
runs `check` with the published environment must print the same one.

> Canonical config hash (mainnet, for the final `pins.json` and Ziren build: `ZIREN_VERIFIER` the entry's CREATE3 place `0x00000000000142412d89F92d9bB215f96Cf8741d`, `RELATION_ID` the pinned one, `EMPTY_ROOT` `0x22b9a0ca0ab64bc716cc0d725d4a01805724e64e08c28ee65c1bd5364be067fd`, every other input its default, read on a mainnet fork): `0x5b2cef249efa0379031ee9201d49e551fb663921645e886e613431379f2e7606`. A change to an input, to a code or program pin, to the Ziren entry pin or to `create3.json` changes it: rerun `check` and replace it. It covers the deployment's normalized inputs (`Config`), not every field of `pins.json`: `ziren_zk.commit` and `ziren_zk.tree` (the fork's provenance) are in no input, so a change to them leaves it as it was. Publish the exact `pins.json` (its SHA-256 or the release commit) beside it for provenance. `deploy`, `verifyDeployment` and `requireCreation` also hold `c.pins` and `c.code` to those of `programs/pins.json` on mainnet (`checkCanonical`), so a direct call cannot take others.

Then verify every contract on Etherscan and Sourcify, and check its address against `TacitV2.md`'s table.

**Check the creation transactions (anyone can, and the deployer must publish the hashes).** A CREATE3 address depends on the salt alone, so it commits to no
init code: a deployer who ran other code at a place (one that wrote a credit, a known root or a token allowance in its constructor) would pass every
check of the deployed code and slots. For each contract (`turns`, `sp1`, `zirenLeg`, `sp1Leg`, `hasher`, `chain`, `boxes`, `zap`, and from the Ziren
build directory `zirenEntry`, `zirenTail`, `zirenClosing` and `zirenKernel0` to `zirenKernel39`) take the hash of the transaction that created it and run,
with the same environment as the deploy (and `ZIREN_BUILD` for the Ziren ones) and an Ethereum RPC (no bytecode is changed, nothing is sent):

```
TX=0x<creation tx hash>
forge script script/DeployTacitBlocksV2.s.sol --sig 'checkCreation(string,string,string)' chain \
  "$(cast rpc eth_getTransactionByHash $TX --rpc-url $RPC)" "$(cast rpc eth_getTransactionReceipt $TX --rpc-url $RPC)" --rpc-url $RPC
# the hash of the transaction that made a place, from CreateX's logs (an archive RPC, or CREATION_FROM_BLOCK and CREATION_TO_BLOCK set to the deploy block):
forge script script/DeployTacitBlocksV2.s.sol --sig 'checkCreationFound(string)' chain --rpc-url $RPC
```

The transaction and its receipt are given as the JSON `cast rpc` prints (a script cannot read an RPC's JSON itself: in forge 1.5.1 `vm.rpc` returns an ABI-encoded copy of the answer, not its text).
The check requires: from the deployer of `create3.json`, to CreateX, no value, an input that is
exactly `deployCreate3(salt, initCode)` with the contract's own salt and the pinned creation code followed by its constructor arguments as `deploy`
makes them, the receipt of that same transaction with **status 1** (a reverted transaction has the right input and creates nothing), and CreateX's own two logs
for the place: `Create3ProxyContractCreation(proxy, guardedSalt)` with the proxy CREATE2 gives the guarded salt, and the one-argument `ContractCreation(newContract)` for the
place's address (that is what `deployCreate3` emits; the two-argument `ContractCreation(address,bytes32)` is `deployCreate2`'s). `checkCreationFound` takes no hash: it finds
the creation from CreateX's `ContractCreation` logs for the place, requires exactly one, and prints its transaction hash for the first command.
That leaves no room for seeded storage, balances or allowances. A deployment through a multisend or another contract is not covered: the deployer sends
each creation itself, from the key of `create3.json`. The check ran on mainnet against the deployer's own creation transactions of block 26,599,069
(the hasher's `0xcc5be9c4...1c23` and the chain's `0x9f4d5711...083d`), and `test/fixtures/createx-hasher-creation-{tx,receipt}.json` hold the real hasher
transaction and receipt for `forge test`.

The Ziren entry is native generated code whose constructor takes only addresses. `deployZiren` checks its first 80 storage slots and its balance are empty
right after it makes it (`checkZirenEntryEmpty`), and `checkZirenEntryUnused()` repeats that against a chain before the first block lands. After the first
`begin` the slots are the verifier's own and its mappings cannot be listed, so the entry's creation transaction (`checkCreation zirenEntry` on its transaction and receipt) is the check
that stays true.

## 5. Leader

Create the Render service from `starfish-leader/Dockerfile` at the freeze tag, with `docs/V2-LAUNCH-SETTINGS.md`'s values (the tip floors, the
batching, `SUBSIDY_BUDGET_WEI`, `MIN_BALANCE_WEI`, the node's per-client limits), the house leader key, and `FROM_BLOCK` = the deploy block.

**Single operator.** At launch only the house leader can realistically land. Watch its wallet balance (the leader logs `lowGas` and `notBuilt`), that
blocks keep landing, and its prover hosts; keep the kill switch at hand (`touch $ARCHIVE_DIR/PAUSE` stops new blocks, deleting it resumes), and consider a
second leader (a second seat holder with its own provers). If the house leader stops, forced entries wait for the pass-over timers.

- **Build the prover hosts the `pins.sh` way.** Take `prove_input` from `/tmp/tacit-v2-guests/target-<leg>/release` after `pins.sh <leg>`
  passes. A plain `cargo build` of the same commit embeds a different program key, and the leg's `--vkey` check refuses it (or, without
  `--vkey`, the chain refuses the proof).
- **Prover setup (measured 2026-12-08 on one box: 64 cores, 125 GiB, one 24 GB NVIDIA card, nothing else running).**
  - **SP1 on the GPU.** Build the host with `PINS_FEATURES=cuda programs/pins.sh sp1` (default `PINS_ROOT`) and set
    `SP1_PROVER=cuda` in the prover's `REMOTE_ENV`, with CUDA 12's `libcudart` on `LD_LIBRARY_PATH` (no Docker). A 16-spend
    block: 80 s to prove, 1:41 in all, 1 GiB of host memory; on the 64 CPU cores the same block takes 19.6 minutes and 118 GiB.
    `prove-sp1-leg.sh` falls back to the CPU once if the GPU prover fails. Every path proves under the Praxis key only: the
    prover refuses to start without `SP1_GROTH16_VK` and circuit files whose `groth16_vk.bin` is that key, and checks the proof
    names it (selector `0x37a97008`). The proof verifies on SP1VerifierPraxis (258,489 gas) and is refused by Succinct's.
  - **Ziren recursion leg, steps 4-5** (`prove-ziren-rec-leg.sh`): step 4 takes 110 s (it took over 49 minutes before its
    program was given the root pin class), step 5 about 10-11 minutes, peak 17.7 GiB. Run `zk_rec_leg --serve <spool>` beside
    the leg and set `ZK_REC_SERVE=<spool>`: the step-4 and step-5 proving keys are set up once and kept for every later block
    (each setup is 9 s and 1 s on an idle box, 47 s and 7 s on a busy one). Step 5 is the slowest part of the leg.
  - **Plain Ziren leg (core + compress).** A 4-spend block with the pinned host: 13:12 and 86 GiB peak with the
    defaults (shard 2^24, batch 4 on a box with over 81 GiB). `--shard-log 22` takes 14:08 at 70 GiB; `--shard-log 21
    --shard-batch 8` is slower (16:45, 80 GiB); `TRACE_GEN_WORKERS=4 RECORDS_AND_TRACES_CHANNEL_CAPACITY=4` took 12:28 (within
    run-to-run noise); a warm `ZIREN_PROGRAM_CACHE_DIR` saves nothing (12:51 cold, 12:58 warm). Keep the defaults. Ziren's GPU
    prover needs Docker, so this leg stays on the CPU.
  - **One box for both legs:** SP1 on the GPU takes about 1 GiB of host memory and under 2 minutes, so it runs beside the
    Ziren leg on the same box. The Ziren leg needs the memory: give it at least 96 GiB (its core + compress peaks near 86 GiB
    with the defaults; `--shard-log 22` brings that to 70 GiB for about a minute more), and 64 cores. Core + compress takes about 13
    minutes; the recursion leg adds the zk wrap and about 12 minutes of steps 4-5.
- **With CPU provers the leader's exclusive `WINDOW` (600 s) never applies.** `land` gives the leader the turn only until `WINDOW`
  has passed since the last landing, and a block takes longer than that to prove, so by the time it lands anyone may land. This is
  safe (the leader only loses its priority), but the turn means something only once a block proves well inside 600 s.

## 6. First block

Land the first block within days, never near the 30-day mark: until a block lands, one junk forced entry could freeze the chain.
Then announce.

## TAC switch (`switchTac`)

**What bounds the switch.** `switchTac` mints new TAC equal to `inChain(TAC_ASSET) * UNIT + totalOwed(TAC_ASSET)`: every TAC note, and every TAC
credit not yet withdrawn (an exit's payout, a move's total, and the refund a deposit gets for what it paid above its shares' cost). The TAC cap
does not bound this. It holds the notes (`inChain`) only: a credit counts against no cap, so a deposit of the whole room that exits in the same
block, or a one-share deposit that overpays (its refund is a credit), leaves the room free for the next block, and each block can add another
credit. TAC that a forger of the old token took into the chain before the switch is switched too: that is the authors' stated choice (the chain
cannot tell such a deposit from any other once a block has taken it in, and the block program knows nothing of the switch). **What bounds it
is how long TAC deposits stay open after the forgery, not the cap.** Each landed block that takes a TAC deposit in can add credits, so the
first step is the one that matters: close TAC deposits at once, then pay the credits in old TAC, then switch.

Pay the credits before the switch because `withdraw` pays in whatever `tacToken()` is when it is called: before the switch that is the
old TAC, after it the new one. Honest holders of a TAC credit are paid in old TAC too, so say so ahead of time. `withdraw(asset, to)` is open to
anyone and pays `to` (never this contract or a token it holds).

`switchTac` also needs pending TAC at zero (`PendingTac`) and is sent from the ops multisig `0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2`
(`GOVERNANCE`), through a private relay as before (with the TAC cap at zero a TAC deposit placed just ahead of it is refused anyway). The sequence,
every step checked before the next:

- [ ] 1. `setCaps` with the TAC cap at zero (the ops multisig). Read each cap now (`capOf(ETH_ASSET)`, `capOf(TAC_ASSET)`, `capOf(DAI_ASSET)`,
  `capOf(WSTETH_ASSET)`, in value units; `setCaps` takes base units, so multiply by `UNIT` = 1e10) and send the other three unchanged as
  `[ethCap, 0, daiCap, wstethCap]`: `setCaps` sets all four, and only once in any `TIME_WINDOW`. From this transaction no new TAC deposit can be made
  (`deposit` reverts `OverCap`). A pending TAC deposit can be reclaimed at once if it fits neither cap, and in any case once step 2's hour has passed.
- [ ] 2. Wait until `block.timestamp >= capsFrom() + TIME_WINDOW` (`TIME_WINDOW` = 1 hour). A block names a time at most `TIME_WINDOW` before it
  lands, and the caps it takes deposits in under are the ones in force at that time; a block timed before step 1 may still land until then and
  take a TAC deposit in under the old cap. After the hour every landing is held to the zero cap, so no landing takes a TAC deposit in.
- [ ] 3. Land a block past any forced entry that is due, so the queue ahead of every pending TAC deposit is read.
- [ ] 4. `reclaim` every pending TAC deposit until `pendingIn(TAC_ASSET) == 0` (anyone may call it; it pays the deposit's refund address in old TAC).
- [ ] 5. Pay every TAC credit in old TAC: call `withdraw(TAC_ASSET, to)` for each address that is credited. List them from the `Published` logs since the
  deploy block, TAC entries only (asset 2): the addresses in each block's `exits` list (the exits' payees), its `refunds` list (a refund address is credited only when its deposit
  paid more than its shares' cost), and its `migrationTotals` list (a move's successor); `owed(TAC_ASSET, to)` is the amount for each. Read
  `totalOwed(TAC_ASSET)` after the last one. It reads zero, or only what is owed to the addresses `withdraw` refuses (this contract, old TAC,
  `SWITCHED_TAC`, DAI and wstETH: such a credit stays with the chain and is switched with it); any other remainder means an address was
  missed. Exits can still land after step 2 (they take notes out and move TAC from `inChain` to credits), so run this step again right
  before step 6 and send step 6 at once after it.
- [ ] 6. `switchTac()`, through a private relay.
- [ ] 7. Read `tacToken()`: it is `SWITCHED_TAC`. Then set the TAC cap to its new value.

Forged old TAC that a block took in before step 1 and that is still held in notes (or in a credit left in step 5) is switched: new TAC is minted for
it. Nothing in this sequence undoes that, and nothing in the contract can. Closing deposits at once (step 1) and paying credits in old TAC (step 5)
are what keep a forger from turning credits into new TAC without limit. The window that matters runs from the first forged deposit a block takes in to the end of
step 2. Every block that lands in it may take up to 45 spends (the node's `MAX_SPENDS`), and each deposit that overpays gives a credit of up to the
whole room under the cap (pending deposits count against no cap, so many can each claim the whole room). Run step 1 on the first sign of a
forgery: the time the multisig takes to sign counts as time the deposits stay open.

A stranger can delay step 4 by `force`ing a poisoned TAC deposit of its own (`reclaim` reverts `DepositQueued` while that entry is ahead of the chain); the remedy is an atomic land-then-reclaim bundle, or waiting for the pass-over (7, 14 or 28 days) or the exodus freeze. This is an availability limit, not a loss of funds; minting for pending deposits was refused because it is unbacked supply.

`checkGenesis` (run by `deploy`) reads only the first 80 storage slots, the genesis getters, the caps and the balances; mapping entries are not checked, so outsiders must read the creation transaction.

The SP1 leg's code scan reads bytes and can fail closed on a verifier whose metadata holds 0x5b followed by 0xf2, 0xf4 or 0xff; the deploy rehearsal against the real verifier must pass.

## Operating notes from the outside review (status of its Low and Informational items)

- **Measured prover cost (L-1), SP1 leg, overflow-checks on, 64-core box.** Execution: 12.6M instructions per spend (16 spends 201M, 45 spends 566M; 9 s and 16 s to execute). Compressed CPU proof of a 16-spend block: 1730 s (program key 0x00be99d1...ec697). The 45-spend proof was started and stopped after about 10 minutes: it was NOT measured. Cost is linear in spends, so the estimate is about 80 minutes on CPU, which is why a 45-spend block must be proved on GPU (or split). The 16-forced-entries-failing-late case and the Ziren leg were NOT measured (no Ziren prover on this box). MAX_SPENDS stays 45 until the GPU numbers exist.
- **The node's request slots (L-2, I-3).** The node reads at most `readers` (256) request bodies at once, 4 per client, and 16 more
  for the machine itself (the leader), counted apart. A slow-body flood needs 64 distinct client identities, each holding its
  slots for `body_time` at most. Put an edge in front that buffers whole bodies before forwarding (nginx and Render's edge do); no
  per-address connection cap is added behind a proxy, where every client comes from the proxy's own addresses and a cap would cap
  everyone at once.
- **The page's wallet wasm (FR-8).** `dapp/tacit_wallet_v2_bg.wasm` and its glue (`dapp/tacit_wallet_v2.js`, `.d.ts`) are built from `contracts/starfish/wallet` with
  `tools/starfish-wallet-glue.sh` (`wasm-bindgen` 0.2.130 as the lockfile pins, rustc 1.100.1: `RUSTUP_TOOLCHAIN=1.100.1`). Rebuild it from the freeze tag and commit the three
  files together: the wasm in the repo was once older than the last change of `wallet/src/exodus.rs` (it ran the exodus functions before `bde7213ca`), and a wasm built on
  another host or path differs in bytes, so check a rebuild by its exports and by the same calls through both builds, not by hash. The page calls only `exodusCommitCalls`
  and `exodusBindCall`; nothing in `dapp/*.js` calls `exodusExitCalls` or `exodusNullifiers`, so the page's exodus stops at `bind`.
- **Client identity (L-3): set the proxy secret on both ends, or every page user is one client.** The node counts its per-client limits by the
  address it reads for a caller. The leader image sets `TACIT_NODE_TRUST_PROXY=1` (the node takes the entry the proxy appended to `X-Forwarded-For`),
  and every page user reaches the node through the API server (`server/v2-node.mjs`), so the node sees one address for all of them: it then allows
  `TACIT_NODE_PENDING_PER_CLIENT` (8) waiting spends in all, and deposit-only spends are tip-free, so one user can fill them without a tip, a higher tip does not displace them, and every other user's next
  spend is refused. The fix is three settings, and the secret alone does nothing without the header:
  1. Pick a long random value `S` (for example `openssl rand -hex 32`) and keep it as a secret on both services; never in the repository.
  2. On the leader/node service: `TACIT_NODE_PROXY_SECRET=S` and `TACIT_NODE_CLIENT_HEADER=x-tacit-v2-client` (the header the API server sets). With a
     header rule the node takes that header only from a request that carries `x-tacit-proxy` equal to `S`, and a request without it counts as its
     own address; `TACIT_NODE_TRUST_PROXY` is then not used. The leader passes every `TACIT_NODE_*` variable on to its node.
  3. On the API server: the same `TACIT_NODE_PROXY_SECRET=S` beside `V2_NODE_URL` (it sends `x-tacit-proxy` with each request it forwards).
  Do not publish the node's port beside the API: with a header rule and no secret any caller who reaches the node names whatever address it likes.
  `starfish-leader/start.sh` prints a `WARNING:` line at start when `TACIT_NODE_PROXY_SECRET` is unset (and another when it is set without
  `TACIT_NODE_CLIENT_HEADER`, where the secret is never read): read the leader's start log after each deploy.
- **A flood of queue entries can freeze the chain (FR-7).** A landing must read every overdue queue entry or, if more wait, `MAX_FORCED` = 16 of them
  (it may read more; the leader reads at most 16 a block), so an attacker who keeps the queue deeper than 16 entries per landing keeps the head
  unread. Once the head entry has waited `FORCE_DELAY + EXODUS_AFTER` (3,600 s + 30 days, 30 days 1 hour on mainnet) unread, anyone may call `freeze`,
  and a freeze is final (the exodus is then the users' way out: no funds are lost). Each entry costs the attacker its calldata: at the deployed
  `MIN_FORCED_LEN` of 65,536 bytes (up to `MAX_FORCED_LEN` = 126,976): 0.94M gas for a zero-filled entry (`force`'s own execution measured at 658k with
  `forge test --isolate`, its calldata priced by the EIP-7623 rule; 1.78M at the maximum length) and 2.63M for one of random bytes (the calldata floor),
  so the cheap kind is the one that matters.
  One landing an hour for 30 days is 16 x 24 x 30 = 11,520 entries, about 10.8 billion gas: about 2.2 ETH at 0.2 gwei, 10.8 ETH at 1 gwei. The price
  scales with how often blocks land (one landing every 15 minutes is four times that), not with anything the leader can raise except that rate.
  What the leader pays per landing under load does not grow with the junk it reads: `FEE_BLOCK_GAS` (20.4M gas, 0.0204 ETH per gwei) plus its
  proving, which was NOT measured for 16 junk entries the block program passes over (see the L-1 note above); so it pays about as much per landing as the
  attacker does to keep it busy (16 entries x 0.94M = 15M gas). To watch: `queued() - queueDone()` (the queue's depth; it must fall back to zero between
  landings: a depth that grows by more than 16 per landing means the head will not be reached), and the head's age, `block.timestamp - queuedAt(queueDone())`,
  against 30 days 1 hour (`freeze` opens then). The only levers are to land more often (each landing takes 16 more off the head) and to have a second
  prover land too (anyone may land once `WINDOW` has passed since the last landing). Before the first block lands there is nothing to read the queue,
  so the 30 days run from the first entry: see "First block".
- **Deposits near a cap (FR-9).** `deposit` tests the amount the depositor funds (margin included) against the cap, where `land` and `reclaim` test only the
  shares' cost, so near a cap a deposit that would have fitted by its cost is refused with `OverCap`. What users see: "the cap is nearly full:
  deposit with less margin or wait for room". A deposit already pending is not cut short by this (reclaim tests the cost).
- **What the raw node tells a reader (M-01).** `GET /mempool` lists the ids of the spends held only to the leader (the admin bearer); a client is told how many. A receipt is read by its id (the hash of the spend's bytes) and holds which keys and which new notes the one spend carried, so a list of ids would give out the grouping the block's sorted lists keep back. `/v2/` carries a receipt by its id and no listing. Keep the raw port off the public internet all the same.
- **The address book's file (L-03).** `addresses.txt` is read a line at a time, written again with the live addresses alone at start and whenever its lines pass twice `TACIT_NODE_ADDRESS_CAP` (about 2,516 bytes a line), and an address the node could not write is refused (503), not taken as kept.
- **A grind can have no nonce (round-2 review).** A grind searches the field's own elements (p = 2^31 - 2^24 + 1). At the plain Keccak shrink's 28 bits a search finds none with probability (1 - 2^-28)^p, about 0.036 %, and the shrink makes 23 grinds, so about one proof in 120 reaches no nonce in some round and the prover stops ("failed to find a PoW witness"); the wrap's own 21 grinds (27 bits over Poseidon2) fail about once in 400,000. These are model-qualified figures, not measured rates. Steps 4-5 take no coins, so `prove-ziren-rec-leg.sh` proves the wrap again (it draws fresh coins) up to `ZK_REC_ATTEMPTS` times (default 4) when steps 4-5 report no nonce or their server dies, and stops at once on any other failure; a stopped serve daemon is started again by the operator, and the next attempt runs in a fresh process meanwhile. The leader still ends an attempt that fails and builds the block again. `tests/starfish-rec-leg-retry.test.mjs` covers the loop with stub provers.
- **A prover daemon outlives its binary (I-05).** `prove-ziren-rec-leg.sh` checks the binary on disk; restart the daemons after any release change (a new binary path or version), or a process may still hold the earlier code.
- **The prover box (I-2).** The proving machine writes the settlement calls and sees every spend of the block it proves. The leader
  holds the returned public values to the block it built (`proveLeg`), so a prover cannot commit other words, but it is a holder of
  the block's private data: run it on a box you control.
- **A settlement paid twice (I-1).** The leader asks what `land` would refuse (state, turn, time, queue) before the hash leg's
  settlement and again right before `land`; a block another leader lands between the two still wastes one settlement.
- **The WHIR base-case step (I-4).** The review's 107.58-bit figure is for the schedule it read; the Ziren branch in use grinds
  before the last mix (`final_mix_pow_bits`) and asserts its budget (`ZkBudget::stage_violations`). It is not re-measured here:
  re-run the budget formula on the final schedule before launch.
