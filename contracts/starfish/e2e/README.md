# Proving and landing a block with both real proofs

The scripts here prove a `TacitBlocksV2` block with both of its legs and settle it with the real verifiers: Ziren's hash-based proof
(the hash leg), settled on the streaming Ziren verifier that `ZirenStreamGate` calls, and SP1's Groth16 proof under the Tacit Praxis
ceremony's key (`SP1VerifierPraxis`). The leader's `PROVER_ZIREN` and `PROVER_SP1` run them (section "The leader's provers").

To rebuild the proof program and the verifier entry, and to check the deployed contracts against `contracts/starfish/programs/pins.json`,
follow [`docs/REPRODUCE-BETA.md`](../../../docs/REPRODUCE-BETA.md)
([tacit.finance/starfish/docs/#researchers](https://tacit.finance/starfish/docs/#researchers)).

## A block on mainnet: height 141

The block at height 141 was landed on mainnet by the house leader in `TacitBlocksV2` `0x000000000000001a8f86d612db457d7c0252a282`. The
deployed Ziren entry (`0x000000000001a133bb85ca514d60ef5a62acbeea`) merges the first WHIR step into `begin` (`src/IZirenStream.sol`), so a
block settles in `begin` plus the steps from index 1:

| Transaction | Calldata | Gas | Block |
| --- | --- | --- | --- |
| `begin`, `0x0193329c145108bb310f9caaf3687f28f850ec81fdb0ec591963437c14bccf03` | 127,428 bytes | 12,798,521 | 26,658,415 |
| `step(1)`, `0x96b949751fcb28d9870072d1c0be82d2f56e81ec8d23cab9fa2e91771077372a` | 87,556 bytes | 5,134,250 | 26,658,431 |
| `land`, `0x128696a6ad660bfe03f1d290d382606a348b136b8b45dce0973a61586d92a2fd` | 4,484 bytes | 471,062 | 26,658,447 |

That is 18,403,833 gas in all. Each streaming call is under the 16,777,216-gas transaction cap, and the larger calldata is under the
public mempool's 128 KiB limit (131,072 bytes). Over the 145 blocks at heights 1 to 145, `land` took 449,123 to 1,057,380 gas; at heights
141, 143, 144 and 145, `begin` took 12.78 to 12.80 million gas and `step` 5.13 to 5.14 million.

## The hash leg: `prove-ziren-rec-leg.sh`

    prove-ziren-rec-leg.sh <input> <out> <public values>

The plain Keccak shrink that the chain checks is of a recursion program that verifies a zero-knowledge wrap of the block, never the
block's compress proof itself. The script's steps (its header lists them):

1. core and compress proof (`ziren-block/host`'s `prove_input`, which refuses a block whose words are not the public values, or a program
   whose key is not `ZIREN_VKEY`; or `ZIREN_COMPRESSED`, a saved proof directory);
2. the zero-knowledge wrap over Poseidon2-KoalaBear (`ZK_P2_WRAP`, the fork's `zk_p2_wrap` example);
3. the recursion program verifying that wrap, then the plain compact Keccak shrink over it (`ZK_REC_LEG`, the fork's `zk_rec_leg` example;
   `ZK_REC_SERVE` is the spool of a running `$ZK_REC_LEG --serve`, which keeps the proving keys across blocks);
4. the OPSuccinct export (`EXPORT_FIXTURE replay`), the machine compiled, and the check that it is the one the deployed verifier was built
   from (`source_program_hash` in `$ZIREN_BUILD/native.json`);
5. the settlement calls (`ziren-calls.py`): `begin`, then each `step`, every one a public-mempool transaction.

`<out>` holds the packet (0x hex) on the first line and the public values the proof commits on the second, and `<out>.calls` the
transactions that settle it, which the leader sends itself (`ZIREN_LAND=builtin`). Nothing is written to `<out>` or `<out>.calls` unless
every step passed. A search for a grinding nonce in the plain shrink finds none for about one proof in 120; the script then proves the wrap
again, up to `ZK_REC_ATTEMPTS` (default 4) times (`tests/starfish-rec-leg-retry.test.mjs`).

**Where its tools come from.** `ZK_P2_WRAP` and `ZK_REC_LEG` are built from the Ziren fork at `programs/pins.json` `ziren_zk.commit`
(`9dad0989`), with `nightly-2026-09-17`. `OPSUCCINCT` and `EXPORT_FIXTURE` are the generator, `z0r0z/OPSuccinct` at tag `starfish-beta`
(commit `1e2856b8`), whose `Cargo.toml` names the six `zkm-*` crates at that same fork commit. Build the exporter with:

    cargo build --release -p ziren-shrink-export --features machine --example export_fixture

A rebuild from this tag produces entry build files byte-identical to the deployed entry's (`docs/REPRODUCE-BETA.md`, step 5). `ZIREN_BUILD`
is that build, `ZIREN_VKEY` the pinned program key (`programs/pins.json` `ziren.program_vkey`).

## The SP1 leg: `prove-sp1-leg.sh`

    prove-sp1-leg.sh <input> <out> <public values>

`sp1-block/host`'s `prove_input` proves the block for Ethereum (Groth16) under the Tacit Praxis ceremony's key, checks the proof against
that key (`SP1_GROTH16_VK`) and writes it as the chain's SP1 verifier takes it. SP1's own Groth16 files hold Succinct's keys, so
`SP1_GROTH16_CIRCUIT_PATH` is a folder whose `v6.1.0/` holds those files with the Praxis ceremony's proving and verifying keys in their place:
`setup4.sh` fetches both sets by their pinned size and sha256 (it takes up a dropped transfer where the server allows it, and falls back from
`ipfs.filebase.io` to `gateway.pinata.cloud`, `IPFS_GATEWAYS`) and `sp1-praxis.sh` builds the folder. The folder must hold the marker file
`.complete`: SP1 6.10 (`sp1-prover`'s `build.rs`, `circuit_artifacts_installed`) reads a circuit folder without it as an unfinished download,
fetches Succinct's files and deletes the folder to move them in, so the proof would come out under Succinct's key.

## The leader's provers

The v2 leader (`starfish-leader/`) proves each block with two commands, one a leg, which it runs with `sh -c` and fills in with the
block's input file (`{input}`, the block program's `BlockIn` bytes), where to answer (`{out}`) and the block's public values
(`{publicValues}`, 0x hex). Each answers with the proof (0x hex) on the first line of `{out}` and the public values it commits on the
second; the hash leg also writes `{out}.calls`, the transactions that settle its proof on the streaming verifier, which the leader sends
itself before `land` (`ZIREN_LAND=builtin`). On the proving machine:

- `prove-ziren-rec-leg.sh {input} {out} {publicValues}` (above).
- `prove-sp1-leg.sh {input} {out} {publicValues}` (above).
- `remote-leg.sh <ssh destination> <leg script> {input} {out} {publicValues}` runs either from the leader's machine on a prover over
  SSH (`SSH_PORT`, `SSH_KEY`, and `REMOTE_ENV` for a settings file there to source first), copying the input there and the answer back.

Both hosts' `prove_input` also take `bench <n> <file>`, which writes the input of the bench block of n spends and prints its public
values, to try a leg without a leader:

    prove_input bench 1 /tmp/b.in > /tmp/b.pv
    prove-ziren-rec-leg.sh /tmp/b.in /tmp/b.in.ziren "$(cat /tmp/b.pv)"

The leader runs the two legs at once, so each wants a machine of its own (the Ziren CPU prover and SP1's Groth16 wrap each take
tens of GB):

    PROVER_ZIREN='contracts/starfish/e2e/remote-leg.sh root@prover-a /root/starfish/e2e/prove-ziren-rec-leg.sh {input} {out} {publicValues}'
    PROVER_SP1='contracts/starfish/e2e/remote-leg.sh root@prover-b /root/starfish/e2e/prove-sp1-leg.sh {input} {out} {publicValues}'
    ZIREN_LAND=builtin REMOTE_ENV=/root/legs.env node starfish-leader/leader.mjs

## A second leader: what to expect

How a seat holder's leader fits beside the house leader, from reading the code (`TacitBlocksV2.land`, `TacitSeatsV2`, `starfish-leader/leader.mjs`, `dapp/starfish/wallet/starfish-v2.js`). None of it was run as a two-leader test.

- **Where spends go.** The V2 wallet (`dapp/starfish/wallet/starfish-v2.js`) sends every spend to one node, `https://api.tacit.finance/v2-beta` (`V2_NODE_URL`), a proxy (`server/v2-node.mjs`) in front of the house node. It does not read announced endpoints (`announce(url)` only emits an `Endpoint` event, and nothing in the wallet, node, proxy or leader reads it). A spend names no leader (its tip is shares, and the block's builder picks the address the tips go to), so any leader that holds a spend can include it. To give a second leader spends there are two ways, and the first covers every spend however it came (the wallet, the proxy, a script, the cover bot): the house leader's `PEER_NODES` (https origins on a DNS name, comma apart) makes it post each spend waiting in its node to those nodes too (`starfish-leader/mirror.mjs`, read from the node's mempool file every few seconds). The second is the proxy: it hands each spend the node accepted on to the nodes in `V2_PEER_NODES` (https origins on a DNS name, comma apart), after the caller has its answer. A peer that is down changes nothing, a spend the node refused is not handed on, and the proxy's secret is never sent to a peer. Both leaders then hold the spend, whichever leads the slot lands it, and the other drops it when the block lands.
- **A leader that takes no connection in can pull.** The house node (or any node) answers `GET /spends` with `{ spends: [ { payload, announce? } ] }` to a caller that holds `TACIT_NODE_PEER_TOKEN` (or the leader's own token), and to no one else; with the token unset the route answers 404. The peer token reads the waiting spends and nothing more (it builds and drops nothing). A leader that sets `PULL_NODE` (the other node's https origin) and `PULL_TOKEN` polls it outbound and hands what it finds to its own node, so it needs no public address (`starfish-leader/mirror.mjs`). Ids stay the leader's alone: the route returns spend bytes, not receipts.
- **A slot that has no spends costs at most WINDOW.** In a slot, only the seat that leads may land, unless `WINDOW` (1,200 s) has passed with no block. The house waits in another leader's slot, then lands once the window is over.
- **Endpoint form.** The v1 front accepts an https origin on a DNS name (no IP, no credentials, a path is dropped, at most 200 characters). The node answers with `Access-Control-Allow-Origin: *` and handles `OPTIONS`.
- **Forced entries are shared.** Before an entry is `FORCE_DELAY + WINDOW` (4,800 s) old, only the slot's leader may land a block that reaches it. After that (and past `openUntil()`, a day after the last block that passed entries over), anyone may, and a leader that sees a due entry builds at once, so two leaders can prove the same block: the first to land wins and the other's proof and settlement gas are lost. Leaders cannot see each other's work in progress, so a short delay does not prevent it.
- **`FORCED_YIELD_SECS` (leader setting, default 0 = off).** A second leader that sets it (an hour is reasonable) leaves due entries to the house: with no spend of its own waiting and not leading, it builds only after nothing has landed for `WINDOW` plus that many seconds. The chain never waits on it, because after that time it builds as before.
- `SUBSIDY_BUDGET_WEI=0` does not stop a leader building a block for a due forced entry (the budget limits blocks that do not pay for themselves, but a forced one is built regardless, unless the leader is paused or below `MIN_BALANCE_WEI`).

## Other scripts in this folder

- **The direct zero-knowledge route.** `prove-ziren-zk-leg.sh`, `zk/` and `ziren-zk-calls.py` settle the zero-knowledge shrink of the block
  itself (the leader's `ZIREN_PROOF=zk`), in more transactions than the recursion route. `zk/build-zk-fork.sh` builds its shrink binary
  from the fork at `programs/pins.json` `ziren_zk.commit`, and `programs/pins.sh ziren-zk` checks that build.
- **The plain Ziren leg.** `prove-ziren-leg.sh`, with `zshrink-main.rs`, `zshrink-Cargo.toml`, `ziren-main-cargo.diff` and
  `ziren-main-port.diff`, shrinks the block's compress proof with the compact shrink of Ziren main `d991994c` and exports it with
  OPSuccinct's generator ported to that Ziren; its settings are in its header.
- **Local-node landings.** `e2e-rest.sh`, `land-both.sh`, `e2e-v2.sh`, `sp1-groth16.sh`, `sp1-praxis2.sh`, `zmain-setup.sh`,
  `zmain2-shrink.sh`, `zmain-measure2.sh`, `zmain-mutate.sh` and `ziren-host.sh` (with `mutate.py`, `probe-lcs.py` and `gas-profile.py`)
  were written for one rented box's layout (`/root/w3`); their headers say what each does and which paths and tools it expects, and their
  Ziren steps shrink with Ziren main's compact shrink, as the plain leg does. They land a block on a fresh local Osaka node (`anvil --hardfork osaka --enable-tx-gas-limit`), where
  the keys are anvil's well-known test accounts. `assert-landing.sh` is what the landing wrappers end with, so a landing that failed
  cannot exit 0 (`tests/e2e-landing-gate.test.mjs`); `assert-deployment.sh RPC CHAIN [PINS_JSON]` checks that a chain's two verifiers are
  the ones `programs/pins.json` names (`ziren.entry_codehash` and `sp1.vkey`).
