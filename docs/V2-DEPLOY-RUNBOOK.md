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
| `CAP_*` | defaults (10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH) |
| `WINDOW`, `FORCE_DELAY` | defaults (600 s, 3,600 s) |
| `HOUSE`, `LEADER`, `TURNS` | unset: TacitSeatsV2 with the house leader and the live seats' terms |
| `TAC_SALT` | the mined salt for `SWITCHED_TAC` |

```
forge script script/DeployTacitBlocksV2.s.sol --rpc-url $RPC --broadcast --verify
```

Then verify every contract on Etherscan and Sourcify, and check its address against `TacitV2.md`'s table.

## 5. Leader

Create the Render service from `starfish-leader/Dockerfile` at the freeze tag, with `docs/V2-LAUNCH-SETTINGS.md`'s values, the
house leader key, and `FROM_BLOCK` = the deploy block.

- **Build the prover hosts the `pins.sh` way.** Take `prove_input` from `/tmp/tacit-v2-guests/target-<leg>/release` after `pins.sh <leg>`
  passes. A plain `cargo build` of the same commit embeds a different program key, and the leg's `--vkey` check refuses it (or, without
  `--vkey`, the chain refuses the proof).
- **Give the provers their own hardware.** On a box shared with other work the two legs ran out of memory when run together, and run
  one after the other they only just fit in `TIME_WINDOW` (1 hour): SP1 about 14 minutes, Ziren about 40 when contended, on 64 CPU
  cores. Each leg needs its own memory headroom (Ziren's recursion step peaks near 47 GiB); run them in parallel on one machine only
  with enough RAM for both peaks at once, or on two machines.
- **With CPU provers the leader's exclusive `WINDOW` (600 s) never applies.** `land` gives the leader the turn only until `WINDOW`
  has passed since the last landing, and a block takes longer than that to prove, so by the time it lands anyone may land. This is
  safe (the leader only loses its priority), but the turn means something only once a block proves well inside 600 s.

## 6. First block

Land the first block within days, never near the 30-day mark: until a block lands, one junk forced entry could freeze the chain.
Then announce.
