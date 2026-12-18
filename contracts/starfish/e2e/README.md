# A block landed with both real proofs (local Osaka node)

The scripts here are the ones run on the rented box (layout under `/root/w3`) on 2026-12-07 to land one real block on
`TacitBlocksV2` with its two verifiers both real: Ziren's compact shrink checked by the Solidity verifier OPSuccinct's generator made
for the block program, and SP1's v6.1.0 Groth16 verifier. The keys in them are anvil's well-known test accounts (local only).

Prerequisites on the box: the Ziren toolchain (`zkmup`, release 20260917, linked into rustup as `zkm`), Ziren's nightly
(`nightly-2026-09-17`), SP1 6.10 (`sp1up`), Go (gnark), Python 3.11, solc 0.8.30, Foundry, and ProjectZKM/OPSuccinct `f7fcb14` at
`/root/opsuccinct` with its venv and `export_fixture` built (`--features machine`).

What ran, in order:

1. The Ziren proof of a one-deposit block built for the contract anvil account 1 deploys first (`0x8464135c…18bC`) at a fixed time:
   `ziren-block/host 1 --prove /root/w3/e2e-probe --lander 0x8464135c8F25Da09e49BC8782676a84730C318bC --time 1796609937 --block deposits`
   (compressed, CPU, 898 s).
2. `sp1-groth16.sh`: the same block proven by SP1 for Ethereum (Groth16, CPU, 1,392 s). Its public values equal the Ziren run's
   byte for byte: a block's words do not depend on the spend proofs' blinding.
3. `e2e-rest.sh /root/w3/e2e-probe`: the compact shrink (`export_fixture shrink ... --derived`), the machine compiled and the
   verifier built (`compile-machine.py`, `build-native.py`).
4. `land-both.sh`: a fresh anvil (`--hardfork osaka --enable-tx-gas-limit`) set to the block's time, the generated verifier deployed
   and checked (`measure.py`), then `script/LandBlock.s.sol` deploys the chain with `SP1_VKEY` set (SP1's verifier real) and lands the
   block.

Result: the land transaction succeeded with **14,334,295 gas** and 209,604 bytes of calldata (the raw packet; the zero-run transport
saves about 125K gas and 25 KB), and the contract's state is the one the block program computes. With SP1's leg a stand-in the same
block landed for 14,112,070 gas.

Memory: Ziren's CPU prover sizes its shards from the machine's whole memory (94 GB here: 2^22 shards, four at a time), but the
container allows 64 GiB, so blocks past one spend were killed for memory. With one shard batch at a time
(`ziren-block/host ... --shard-batch 1`) a two-deposit block (22M cycles) proved in 1,449 s at about 33 GB. Production proves on
Ziren's GPU prover. `ziren-host.sh` is the benchmark wrapper the hosts' cycle counts came from.

## On Ziren main (hash-based), 2026-12-07

The commit above (`d1932fd9`) still proves cross-shard memory with a septic-curve sum; Ziren main (`d991994c`, after PR #597)
replaces it with a hash chain under a global challenge and moves the challenge field to the quintic extension (X^5 + X^2 - 1), and
its zerocheck opens with a univariate skip. OPSuccinct's generator has no build for it, so `ziren-main-port.diff` ports it (against
OPSuccinct `f7fcb14`; `ziren-main-cargo.diff`, applied first, pins its `Cargo.toml` and `Cargo.lock` to Ziren main): the field
degree everywhere (Python, Yul, Solidity, the Rust
exporter) and the verification procedure (the key absorb, the single-shard path, LogUp-GKR, the skip zerocheck, the jagged step).

1. `zmain-setup.sh`: the guest and host on Ziren main; the same one-deposit block (identical words) proved compressed in 997 s.
2. `zshrink-main.rs` (with `zshrink-Cargo.toml`): main's compact shrink, 529 s at 7.4 GB, accepted by main's own
   `verify_shrink_with`, saved for `export_fixture replay`.
3. With the port applied: `export_fixture replay` (native verification again), `compile-machine.py` (29,792 operations),
   `build-native.py`.
4. `zmain-measure2.sh`: the honest proof verifies on a local Osaka node, **22,963,622 gas** (19.0M execution, 256 KB of calldata;
   22,776,097 with the zero-run transport). That is over Osaka's 16,777,216 per-transaction cap (`gas-profile.py`: kernels about
   10.2M, the WHIR tail with its closing about 7.3M, the entry 4.56M with the calldata), so it is split over two transactions.
5. `zmain-mutate.sh` with `mutate.py`: 601 of 602 single-field and single-bit mutants across every proof section are refused, as are
   another statement digest, a truncated packet and one byte appended; Ziren's native verifier gives the same verdict on every one
   sampled. The one accepted is a chip's opened local cumulative sum, which neither verifier reads (`probe-lcs.py`: all seven chips;
   OPSuccinct's README says so of these sums).

## Four assets, both legs real, on Ziren main, 2026-12-07

The four-asset program (each asset a share pool) proven twice and landed on the four-asset `TacitBlocksV2` on a local Osaka node
that enforces the 16,777,216-gas transaction cap:

1. `zmain2-shrink.sh` (first box): the one-deposit block on Ziren main (compressed in 1,068 s, 12.0M cycles), main's compact shrink
   (checked by main's own verifier), exported, compiled and built as a two-step verifier (`--two-step`; the generator with
   `ziren-main-port.diff` applied, which includes the two-step build).
2. `setup4.sh` then `sp1-praxis.sh` / `sp1-praxis2.sh` (second box, 64 cores, which reaches IPFS): SP1's v6.1.0 Groth16 files with
   the proving and verifying keys swapped for the Tacit Praxis ceremony's sealed ones (`SP1_GROTH16_CIRCUIT_PATH`), the same block
   proven in 229 s and checked against the Praxis verifying key (`SP1_GROTH16_VK`); the proof names the key's hash, `0x37a97008`.
   Its public values equal the Ziren run's byte for byte. The swapped folder must hold the marker file `.complete` (`sp1-praxis.sh`
   makes it): SP1 6.10 (`sp1-prover`'s `build.rs`, `circuit_artifacts_installed`) reads a circuit folder without it as an unfinished
   download, fetches Succinct's files and deletes the folder to move them in, so the proof would come out under Succinct's key.
   `setup4.sh` fetches both file sets by their pinned size and sha256, takes up a dropped transfer where the server allows it, and
   falls back from `ipfs.filebase.io` to `gateway.pinata.cloud` (`IPFS_GATEWAYS`).
3. `e2e-v2.sh` (first box): the two-step verifier deployed (37 kernels; 132.2M gas of deployment over many transactions),
   `begin` then `finish` settle the proof, the chain deployed with `SP1_KEY=praxis`, and the block landed with `ZIREN_TWO_STEP=true`.

| Transaction | Gas | Calldata | Under the cap by |
| --- | --- | --- | --- |
| `begin` (zero-run packet) | 15,529,649 | 222,596 bytes | 1,247,567 |
| `finish` (the recorded context) | 11,854,200 | 280,388 bytes | 4,923,016 |
| `land` (SP1 checked inside, no Ziren packet) | 403,218 | 2,884 bytes | |

The contract's state after the landing is the program's (`0xfae3d6ad…`). Under EIP-7976's 64 gas/byte calldata floor `finish`
would need 21,000 + 64 × 280,388 = 17.97M, over the cap: `finish` must carry less than the whole context before that fork.

## Streaming settlement under the mempool limit, 2026-12-07

`ziren-main-port.diff` now also holds (on top of the two-step build) a cheaper quintic multiply and a streaming settlement. The
multiply splits each operand into even and odd coefficients in radix 2^64, so five MULs give whole convolution rows, and reduces by
X^5 = 1 - X^2 on five sums before five MODs: about 580 gas a product in the kernels and 540 in the closing driver (from about 803
and 2,514), which brings one verification from 22,776,097 to 17,928,841 gas. The streaming build (`native/steps.py`) cuts the
generated WHIR tail at round boundaries so that every transaction carries at most about 115 KB of calldata (the public mempool
takes 128 KB in all, so no block builder is needed): `begin(packet, digest)` runs every kernel on the packet with its WHIR-only
values blank (transport mode 4 sends runs of zero hashes), and `step(k, state, chunk)` checks and clears the record for its state,
runs segment k on the bytes it reads, and records the next state, the last one setting `verified[digest]`. Measured on a local Osaka
node that enforces the cap:

| Transaction | Calldata | Gas | Under the cap by | EIP-7976 floor |
| --- | --- | --- | --- | --- |
| `begin` (kernels) | 61,124 bytes | 10,883,102 | 5,894,114 | 3,932,936 |
| `step(0)` (WHIR round 0) | 75,300 bytes | 2,999,190 | 13,778,026 | 4,840,200 |
| `step(1)` (rounds 1-4 and the closing) | 92,388 bytes | 5,558,835 | 11,218,381 | 5,933,832 |
| total | 228,812 bytes | 19,441,127 | | 21,657,134 under EIP-7976 |

This table is the earlier schedule. The latest measurement (Q6 compact proof with 30-round Poseidon2, `docs/V2-AUDIT-GUIDE.md`) is `begin` 11,641,140, `step(0)` 2,960,100, `step(1)` 5,350,041, 19,951,281 gas in all; it was not re-run from this README's fixtures.

The 602-mutant suite gives the same verdict through the three transactions as through one (302 refused at `begin`, 84 at `step(0)`,
216 at `step(1)`, the one unread field accepted by both and by Ziren's own verifier), and 34 attacks on the carried states and the
step order (a tampered byte in every state region, a state at another index, reordered or altered chunks, a step skipped, replays,
a step without `begin`, `begin` with another digest) are refused.

## The launch legs, and the Ziren each one builds against

Three Ziren pins sit in this folder. Only the last is the one V2 launched with (`docs/V2-README.md` section 5.4):

| Files | Ziren | What it is |
| --- | --- | --- |
| `ziren-main-cargo.diff`, `ziren-main-port.diff`, `zmain-setup.sh`, `zshrink-main.rs` with `zshrink-Cargo.toml`, `prove-ziren-leg.sh` | ProjectZKM main `d991994c` | the 2026-12-07 run on Ziren main, kept as the record of it (its Poseidon2 is the 30-round `RC_16_30`) |
| `zk/build-zk-fork.sh`, `prove-ziren-zk-leg.sh` | `z0r0z/Ziren` at `programs/pins.json` `ziren_zk.commit` (`9dad0989`) | the direct route, not used at launch |
| `prove-ziren-rec-leg.sh` | the same fork commit, for `ZK_P2_WRAP`, `ZK_REC_LEG` and `EXPORT_FIXTURE` | the recursion route; the leader's `PROVER_ZIREN` runs it |

The fork's Poseidon2 has 38 rounds (`RC_16_38` in `zkm-primitives`); main has `RC_16_30` and no `RC_16_38`.

**The generator for `prove-ziren-rec-leg.sh`** (`OPSUCCINCT`, and `EXPORT_FIXTURE` built from it) is `z0r0z/OPSuccinct`, tag
`starfish-beta` (the tree the beta prover runs; the older branch `tune-first-fold` is its ancestor). Its first commit, `874ae63`, is by its own message `f7fcb14` plus the Ziren-main port diffs, so `ziren-main-cargo.diff` and
`ziren-main-port.diff` are not applied again. Its `Cargo.toml` still names the six `zkm-*` crates at ProjectZKM main `d991994c`, and since `b7cf99d`
`crates/ziren-shrink-export/src/machine.rs` writes `zkm_primitives::RC_16_38`, which main does not have, so `export_fixture` does not
compile as checked out on that old branch; the `starfish-beta` tag already points them at the fork commit. On the old branch, point the six dependencies at the fork commit first (the pin is `programs/pins.json` `ziren_zk.commit`):

    sed -i 's#https://github.com/ProjectZKM/Ziren.git", rev = "d991994cb289fa335270f2b8f214132ddc1bc5f8"#https://github.com/z0r0z/Ziren.git", rev = "9dad0989406fb25943e8ffd2945a7abc8e5b321f"#' Cargo.toml
    cargo build --release -p ziren-shrink-export --features machine --example export_fixture    # toolchain nightly-2026-09-17

Checked on 2026-12-12 from `tune-first-fold` at `49c8fdf9d`, the commit the deployed entry's build record names: with those six lines
changed it builds in 1 m 47 s (`Cargo.lock` is rewritten for those packages) and `export_fixture` prints its usage; unchanged, the build
stops with `machine.rs:299: cannot find value RC_16_38 in crate zkm_primitives`. Not checked here: that the machine it exports is the
deployed verifier's (step 6 of the script checks that on every block).

## The leader's provers

At launch `PROVER_ZIREN` runs `prove-ziren-rec-leg.sh` (the section above); the Ziren command shown below is the 2026-12-07 plain leg.

The v2 leader (`starfish-leader/`) proves each block with two commands, one a leg, which it runs with `sh -c` and fills in with the
block's input file (`{input}`, the block program's `BlockIn` bytes), where to answer (`{out}`) and the block's public values
(`{publicValues}`, 0x hex). Each answers with the proof (0x hex) on the first line of `{out}` and the public values it commits on the
second; the hash leg also writes `{out}.calls`, the transactions that settle its proof on the streaming verifier, which the leader
sends itself before `land` (`ZIREN_LAND=builtin`). On the proving machine:

- `prove-ziren-leg.sh {input} {out} {publicValues}`: `ziren-block/host`'s `prove_input` proves the block compressed (refusing a block
  whose words are not the block's), `ZSHRINK` (`zshrink-main.rs`) shrinks it, OPSuccinct's `export_fixture replay` exports it,
  `compile-machine.py` compiles its machine, which must be the one the deployed verifier was built from (`source_program_hash` in the
  build's `native.json`), and `ziren-calls.py` writes the calls: `begin(packet, digest)` and then each `step`, every one of them one
  public-mempool transaction. Its settings (`ZSHRINK`, `EXPORT_FIXTURE`, `OPSUCCINCT`, `ZIREN_BUILD`, `PYTHON`) are in its header.
- `prove-sp1-leg.sh {input} {out} {publicValues}`: `sp1-block/host`'s `prove_input` proves the block for Ethereum (Groth16) under the
  Tacit Praxis ceremony's key (`SP1_GROTH16_CIRCUIT_PATH`: `setup4.sh` fetches the files and `sp1-praxis.sh` builds the folder, with its `.complete` marker), checks the proof against that key (`SP1_GROTH16_VK`)
  and writes it as the chain's SP1 verifier takes it.
- `remote-leg.sh <ssh destination> <leg script> {input} {out} {publicValues}` runs either from the leader's machine on a prover over
  SSH (`SSH_PORT`, `SSH_KEY`, and `REMOTE_ENV` for a settings file there to source first), copying the input there and the answer back.

Both hosts' `prove_input` also take `bench <n> <file>`, which writes the input of the bench block of n spends and prints its public
values, to try a leg without a leader:

    prove_input bench 1 /tmp/b.in > /tmp/b.pv
    prove-ziren-leg.sh /tmp/b.in /tmp/b.in.ziren "$(cat /tmp/b.pv)"

The leader runs the two legs at once, so each wants a machine of its own (the Ziren CPU prover and SP1's Groth16 wrap each take
tens of GB):

    PROVER_ZIREN='contracts/starfish/e2e/remote-leg.sh root@prover-a /root/starfish/e2e/prove-ziren-leg.sh {input} {out} {publicValues}'
    PROVER_SP1='contracts/starfish/e2e/remote-leg.sh root@prover-b /root/starfish/e2e/prove-sp1-leg.sh {input} {out} {publicValues}'
    ZIREN_LAND=builtin REMOTE_ENV=/root/legs.env node starfish-leader/leader.mjs

## A second leader: what to expect

How a seat holder's leader fits beside the house leader, from reading the code (`TacitBlocksV2.land`, `TacitSeatsV2`, `starfish-leader/leader.mjs`, `dapp/starfish-v2.js`). None of it was run as a two-leader test.

- **Where spends go.** The V2 wallet (`dapp/starfish-v2.js`) sends every spend to one node, `https://api.tacit.finance/v2`, a proxy (`server/v2-node.mjs`) in front of the house node. It does not read announced endpoints (`announce(url)` only emits an `Endpoint` event, and nothing on V2 reads it). A spend names no leader (its tip is shares, and the block's builder picks the address the tips go to), so any leader that holds a spend can include it. To give a second leader spends there are two ways, and the first covers every spend however it came (the wallet, the proxy, a script, the cover bot): the house leader's `PEER_NODES` (https origins on a DNS name, comma apart) makes it post each spend waiting in its node to those nodes too (`starfish-leader/mirror.mjs`, read from the node's mempool file every few seconds). The second is the proxy: it hands each spend the node accepted on to the nodes in `V2_PEER_NODES` (https origins on a DNS name, comma apart), after the caller has its answer. A peer that is down changes nothing, a spend the node refused is not handed on, and the proxy's secret is never sent to a peer. Both leaders then hold the spend, whichever leads the slot lands it, and the other drops it when the block lands. Neither the wallet nor the proxy is on `main` yet (they are in this branch), so no public page sends spends today.
- **A leader that takes no connection in can pull.** The house node (or any node) answers `GET /spends` with `{ spends: [ { payload, announce? } ] }` to a caller that holds `TACIT_NODE_PEER_TOKEN` (or the leader's own token), and to no one else; with the token unset the route answers 404. The peer token reads the waiting spends and nothing more (it builds and drops nothing). A leader that sets `PULL_NODE` (the other node's https origin) and `PULL_TOKEN` polls it outbound and hands what it finds to its own node, so it needs no public address (`starfish-leader/mirror.mjs`). Ids stay the leader's alone: the route returns spend bytes, not receipts.
- **A slot that has no spends costs at most WINDOW.** In a slot, only the seat that leads may land, unless `WINDOW` (600 s) has passed with no block. The house waits in another leader's slot, then lands once the window is over.
- **Endpoint form.** The v1 front accepts an https origin on a DNS name (no IP, no credentials, a path is dropped, at most 200 characters). The node answers with `Access-Control-Allow-Origin: *` and handles `OPTIONS`.
- **Forced entries are shared.** Before an entry is `FORCE_DELAY + WINDOW` (4,200 s) old, only the slot's leader may land a block that reaches it. After that, anyone may, and a leader that sees a due entry builds at once, so two leaders can prove the same block: the first to land wins and the other's proof and settlement gas are lost. Leaders cannot see each other's work in progress, so a short delay does not prevent it.
- **`FORCED_YIELD_SECS` (leader setting, default 0 = off).** A second leader that sets it (an hour is reasonable) leaves due entries to the house: with no spend of its own waiting and not leading, it builds only after nothing has landed for `WINDOW` plus that many seconds. The chain never waits on it, because after that time it builds as before.
- `SUBSIDY_BUDGET_WEI=0` does not stop a leader building a block for a due forced entry (the budget limits blocks that do not pay for themselves, but a forced one is built regardless, unless the leader is paused or below `MIN_BALANCE_WEI`).
