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
The Ziren leg also needs `ZIREN_FORK_TREE`, a checkout of z0r0z/Ziren at the commit `ziren.guest_runtime_commit` names (`9dad0989`, tag
`starfish-beta`): the guest's runtime is that fork's. `docs/REPRODUCE-BETA.md` has the whole procedure, with the toolchains.

## 2. The Ziren entry

Generate the streaming shrink verifier for the pinned Ziren program and record its code hash as `ziren.entry_codehash` in `pins.json`
(`pins.sh ziren-entry-code` checks an entry's runtime code against it). The generator is z0r0z/OPSuccinct, tag `starfish-beta`;
`programs/ziren-entry.sh` runs it over a real block's shrink proof, twice from clean directories, and checks that both builds are
byte-identical and bake in the pinned program key and recursion root (`docs/REPRODUCE-BETA.md`, step 5). `deployZiren` deploys the
kernels, the WHIR tail, the closing module and the entry at their places in `script/create3.json`, and with `CHECK_PINS` (the default on
mainnet) requires the entry's code hash and the kernel list's hash to be `ziren.entry_codehash` and `code.ziren_kernels_hash`.

## 3. Rehearsal on a mainnet fork

`test/DeployTacitBlocksV2Fork.t.sol` runs the deploy script whole against a fork of Ethereum (`forge test --match-path
test/DeployTacitBlocksV2Fork.t.sol --fork-url $RPC`; it is skipped without a fork), with the generated streaming Ziren entry
(`test/fixtures/ziren-streaming-entry.hex`) as the hash leg's verifier. `e2e/prove-ziren-rec-leg.sh` and `e2e/prove-sp1-leg.sh` prove a block on
each leg (`e2e/README.md`). The launch settings of the leader and node are in `docs/V2-LAUNCH-SETTINGS.md`.

## 4. Deploy

From the freeze tag, with the deployer of `script/create3.json`:

| Variable | Value |
|---|---|
| `RELATION_ID`, `EMPTY_ROOT` | `relation_id` and `empty_note_root` of `programs/pins.json` (`relation_id` is printed by both legs' `pin` binaries); on chain id 1 the script refuses any other |
| `ZIREN_VERIFIER` | the entry's place in `script/create3.json` (`ZirenShrinkVerifier`) |
| `MIN_FORCED_LEN`, `FORCE_FEE` | defaults (65,536 bytes, 0.001 ETH); on chain id 1 exactly these |
| `CAP_*` | defaults (10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH); on chain id 1 exactly these |
| `WINDOW`, `FORCE_DELAY` | defaults (1,200 s, 3,600 s); on chain id 1 exactly these |
| `HOUSE`, `LEADER`, `TURNS` | unset: TacitSeatsV2 with the house leader and the live seats' terms; on chain id 1 only this mode is taken (`HOUSE` may only be the house leader, `HOUSE_SEATS` exactly 10) |
| `TAC_SALT` | the mined salt for `SWITCHED_TAC` |

```
forge script script/DeployTacitBlocksV2.s.sol --rpc-url $RPC --broadcast --verify
```

**What the script takes on mainnet, whatever the environment says.** On chain id 1 `config()` refuses any input but the canonical one: governance is
the ops multisig literal `0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2` (`OPS_MULTISIG`, the same address `contracts/deployments/1.json` and
`tools/verify-roles.mjs` hold, and its code must be the 45-byte multisig clone), the starting caps and the launch values above exactly,
the house's `TacitSeatsV2` with its ten seats and no `LEADER` or `TURNS`, and `RELATION_ID` and `EMPTY_ROOT` the pinned ones. `deploy` and
`check` print the **canonical config hash** (`configHash`: the chain id and every input of the deployment, hashed): anyone who runs `check` with the
same environment prints the same one. A change to an input, to a code or program pin, to the Ziren entry pin or to `create3.json` changes it. It covers the
deployment's normalized inputs (`Config`), not every field of `pins.json`: `ziren_zk.commit` and `ziren_zk.tree` (the fork's provenance) are in no
input, so a change to them leaves it as it was. `deploy`, `verifyDeployment` and `requireCreation` also hold `c.pins` and `c.code` to those of
`programs/pins.json` on mainnet (`checkCanonical`), so a direct call cannot take others.

`contracts/starfish/script/verify-pins.sh <rpc url>` compares the pins with the contracts deployed on mainnet (`docs/REPRODUCE-BETA.md`, step 2).

Then verify every contract on Etherscan and Sourcify, and check its address against `TacitV2.md`'s table.

**Check the creation transactions (anyone can, and the deployer must publish the hashes).** A CREATE3 address depends on the salt alone, so it commits to no
init code: a deployer who ran other code at a place (one that wrote a credit, a known root or a token allowance in its constructor) would pass every
check of the deployed code and slots. For each contract (`turns`, `sp1`, `zirenLeg`, `sp1Leg`, `hasher`, `chain`, `boxes`, `zap`, `calls`, `lens`, `gate`, and from the Ziren
build directory `zirenEntry`, `zirenTail`, `zirenClosing` and `zirenKernel0` to `zirenKernel35`) take the hash of the transaction that created it and run,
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
each creation itself, from the key of `create3.json`. `test/fixtures/createx-hasher-creation-{tx,receipt}.json` hold a real mainnet creation transaction and
receipt of a hasher (made through CreateX by that deployer) for `forge test`.

The Ziren entry is native generated code whose constructor takes only addresses. `deployZiren` checks its first 80 storage slots are empty (a balance is only warned of)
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
- **Prover setup.**
  - **SP1 on the GPU.** Build the host with `PINS_FEATURES=cuda programs/pins.sh sp1` (default `PINS_ROOT`) and set
    `SP1_PROVER=cuda` in the prover's `REMOTE_ENV` (no Docker). `prove-sp1-leg.sh` falls back to the CPU once if the GPU prover
    fails. Every path proves under the Praxis key only: the prover refuses to start without `SP1_GROTH16_VK` and circuit files
    whose `groth16_vk.bin` is that key, and checks the proof names it (selector `0x37a97008`).
  - **Ziren recursion leg** (`prove-ziren-rec-leg.sh`): run `zk_rec_leg --serve <spool>` beside the leg and set
    `ZK_REC_SERVE=<spool>`: the step-4 and step-5 proving keys are set up once and kept for every later block.
- **With CPU provers the leader's exclusive `WINDOW` (1,200 s) never applies.** `land` gives the leader the turn only until `WINDOW`
  has passed since the last landing, and a block takes longer than that to prove, so by the time it lands anyone may land. This is
  safe (the leader only loses its priority), but the turn means something only once a block proves well inside 1,200 s.

## 6. First block

Land the first block within days, never near the 30-day mark: until a block lands, one junk forced entry could freeze the chain.
Then announce.

## TAC switch (`switchTac`)

**What the switch mints.** `switchTac` mints new TAC equal to `inChain(TAC_ASSET) * UNIT + totalOwed(TAC_ASSET)`: every TAC note, and every TAC
credit not yet withdrawn (`land` pays each payout, an exit's, a move's total or a deposit's refund for what it paid above its shares' cost,
as the block lands, ETH with at most `PUSH_GAS`, 10,000 gas, in the receiver, and credits `owed` only when the payment fails). The TAC cap
holds the notes (`inChain`) only: a credit counts against no cap. TAC that a forger of the old token took into the chain before the switch is switched too: the chain cannot tell such a deposit from
any other once a block has taken it in, and the block program knows nothing of the switch. So the first step is to close TAC deposits at once,
then pay the credits in old TAC, then switch.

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
- [ ] 5. Pay every TAC credit in old TAC: call `withdraw(TAC_ASSET, to)` for each address that is credited (a payout `land` could not make). List the
  candidates from the `Published` logs since the deploy block, TAC entries only (asset 2): the addresses in each block's `exits` list (the exits' payees),
  its `refunds` list (a refund address is credited only when its deposit paid more than its shares' cost), and its `migrationTotals` list (the address
  a move goes to); `owed(TAC_ASSET, to)` is the amount for each. Read
  `totalOwed(TAC_ASSET)` after the last one. It reads zero, or only what is owed to the addresses `withdraw` refuses (this contract, old TAC,
  `SWITCHED_TAC`, DAI and wstETH: such a credit stays with the chain and is switched with it); any other remainder means an address was
  missed. Exits can still land after step 2 (they take notes out of `inChain`, and a payout that fails becomes a credit), so run this step again right
  before step 6 and send step 6 at once after it.
- [ ] 6. `switchTac()`, through a private relay.
- [ ] 7. Read `tacToken()`: it is `SWITCHED_TAC`. Then set the TAC cap to its new value.

Forged old TAC that a block took in before step 1 and that is still held in notes (or in a credit left in step 5) is switched: new TAC is minted for
it. Nothing in this sequence undoes that, and nothing in the contract can. Run step 1 on the first sign of a forgery: the time the multisig
takes to sign counts as time the deposits stay open.

A stranger can delay step 4 by `force`ing a poisoned TAC deposit of its own (`reclaim` reverts `DepositQueued` while that entry is ahead of the chain); the remedy is an atomic land-then-reclaim bundle, or waiting for the pass-over (7, 14 or 28 days) or the exodus freeze. This is an availability limit, not a loss of funds; minting for pending deposits was refused because it is unbacked supply.

`checkGenesis` (run by `deploy`) reads only the first 80 storage slots, the genesis getters, the caps and the balances; mapping entries are not checked, so outsiders must read the creation transaction.

The SP1 leg's code scan reads bytes and can fail closed on a verifier whose metadata holds 0x5b followed by 0xf2, 0xf4 or 0xff; the deploy rehearsal against the real verifier must pass.

## Operating notes from the outside review (status of its Low and Informational items)

- **The node's request slots (L-2, I-3).** The node reads at most `readers` (64) request bodies at once, 4 per client, and 16 more
  for the machine itself (the leader), counted apart. A slow-body flood needs 16 distinct client identities, each holding its
  slots for `body_time` (30 s) at most. Put an edge in front that buffers whole bodies before forwarding; no
  per-address connection cap is added behind a proxy, where every client comes from the proxy's own addresses and a cap would cap
  everyone at once.
- **The page's wallet wasm (FR-8).** `dapp/starfish/wallet/tacit_wallet_v2_bg.wasm` and its glue `dapp/starfish/wallet/tacit_wallet_v2.js` are built from
  `contracts/starfish/wallet`. A wasm built on another host or path differs in bytes, so check a rebuild by its exports and by the same calls through both
  builds, not by hash. The page calls only `exodusCommitCalls` and `exodusBindCall`; apart from the glue that defines them, nothing under `dapp/` calls
  `exodusExitCalls` or `exodusNullifiers`, so the page's exodus stops at `bind`.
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
- **A flood of queue entries (FR-7).** A landing must read every overdue queue entry or, if more wait, `MAX_FORCED` = 4 of them
  (it may read more; the leader reads up to `MAX_FORCED` a block), so an attacker who keeps the queue deeper than that per landing keeps the head
  unread. Each entry costs its poster its calldata, at the deployed `MIN_FORCED_LEN` of 65,536 bytes (up to `MAX_FORCED_LEN` = 126,976), and an ETH
  escrow of at least `forceFeeNow()` (0.001 ETH at launch, following the base fee up to 0.01 ETH), which goes to whoever lands the block that reads the
  entry and stays in the chain if a block passes the entry over. Anyone may call `freeze` (final: the exodus is then the users' way out, and no funds are
  lost) once the head entry has waited `FORCE_DELAY + EXODUS_AFTER` (3,600 s + 30 days) and one of these holds: its lag, the time the entries posted ahead of it
  take at one every `SERVICE_TIME` (450 s), at most `MAX_LAG` (335 days), has passed too; nothing has landed for `STUCK_AFTER` (8 days); or a pass-over run is on
  (`_exodusDue`). To watch: `queued() - queueDone()` (the queue's depth; it must fall back to zero between landings), and the head's age,
  `block.timestamp - queuedAt(queueDone())`, against 30 days 1 hour (`freeze` opens no earlier). The levers are to land more often (each landing
  takes up to 4 more off the head) and to have a second prover land too (anyone may land once `WINDOW` has passed since the last landing). Before the
  first block lands there is nothing to read the queue, so the 30 days run from the first entry: see "First block".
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
- **The WHIR base-case step (I-4).** The review's 107.58-bit figure is for the schedule it read; the fork at tag `starfish-beta` grinds
  before the last mix (`final_mix_pow_bits`) and asserts its budget (`ZkBudget::stage_violations`). The figures for its schedule are in
  `docs/QUANTUM-STATUS.md`.
