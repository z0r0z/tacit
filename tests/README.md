# tacit tests

Offline tests for the dapp, the worker and the JS mirrors of the settle and reflection guests, plus the
scripts that generate guest fixtures and drive live-network runs.


## Before a push: `node tools/check.mjs`

The full gate (`tools/run-js-suites.mjs`, about 380 suites) is CI's job: it takes an hour on a busy laptop, covers only suites that touch worker or relay source, and
re-tests code a change never touched. Before a push run the change checker instead. It asks the diff what to look at, and takes seconds to a few minutes:

1. **syntax** of every changed script;
2. **new undefined names**: a name that stopped resolving because the change removed its definition (checked with the TypeScript binder against the base; names already
   undefined at the base are ignored; 5-15 s on the 62,000-line wallet script);
3. **build drift** (`build/build.mjs --verify-only`) when anything under `dapp/` or `build/` changed;
4. **impacted tests**: each test's imports are followed through the repo; a test is impacted when a changed file is in its closure. A file most tests import (`tacit.js`)
   is narrowed by the top-level names the diff touched, and the tests that name them. They run through the gate's runner with a V8 compile cache and one retry;
5. a failing test is run again on a clean checkout of the base, and counts against the change only if it passes there.

Files whose only change is what the build writes (cache-bust tokens, CSP hashes) are not counted as changed. `--list` shows the plan, `--no-tests` is the static checks
alone, `--offline` cuts the network as CI does. What it cannot see is a behaviour change nothing names in a file everything imports: CI runs the full gate after the push.

## Starfish wallet journeys

Run each command from the repository root. The browser suites use installed Chrome and
the root Playwright Core dependency. The first four suites start with fresh browser storage
at 390 or 1280 px. The shared helper serves the dapp from disk, blocks service workers
and closes page WebSockets. Move uses its own offline fixture with multiple tabs sharing
one fresh context to test browser locks. The Node preload blocks external connections
from the test process.

| Suite under `tests/` | What it checks |
| --- | --- |
| `starfish-ui-browser.mjs` | Signed-out navigation, layout, recipient hints and wallet chooser |
| `starfish-deposit.browser.mjs` | Four assets, fee changes, reload and reconnect, mined versus landed, reversion |
| `starfish-send.browser.mjs` | Private ETH sends and withdrawals, cancellation, retry, refusal and the wallet scan after a leader receipt |
| `starfish-receive.browser.mjs` | Four assets, relay tips, wallet consent, refund destination and missing box indices |
| `starfish-move-recovery.browser.mjs` | V1 Move across competing tabs, reopening and reconciliation without resubmission |
| `starfish-eth-deposit.test.mjs` | ETH-funded deposits using shipped WASM terms before and after simulated proving |
| `starfish-move-recovery.test.mjs` | Reload during relay submission, proof retention after a leader receipt and live freeze state across reads |
| `starfish-move-relay.test.mjs` | Relay validation and concurrent submissions |
| `starfish-box-persistence.test.mjs` | Real wallet WASM with simulated storage failures, interrupted writes and legacy records |

```sh
npm ci --include=dev --ignore-scripts --no-audit --no-fund
node --require ./tools/noweb.cjs tests/starfish-ui-browser.mjs
node --require ./tools/noweb.cjs tests/starfish-deposit.browser.mjs
node --require ./tools/noweb.cjs tests/starfish-send.browser.mjs
node --require ./tools/noweb.cjs tests/starfish-receive.browser.mjs
node --require ./tools/noweb.cjs tests/starfish-move-recovery.browser.mjs
node --require ./tools/noweb.cjs tests/starfish-eth-deposit.test.mjs
node --require ./tools/noweb.cjs tests/starfish-move-recovery.test.mjs
node --require ./tools/noweb.cjs tests/starfish-move-relay.test.mjs
node --require ./tools/noweb.cjs tests/starfish-box-persistence.test.mjs
```

The browser workflow runs the first five suites. The Starfish JS workflow runs the
four Node suites. Browser fixtures simulate accounts, wallet actions, relays and chain
observations. The relay suite signs with a throwaway test key. No transactions are broadcast.
These fixtures do not generate proofs, verify live settlement or recover funds.
The gift stack and Move fork suites have separate setup requirements.


## Setup

```sh
npm install              # repo root: snarkjs, poseidon, noble
cd tests && npm install  # noble/scure pins + jsdom for the dapp-in-Node tests
```

Node 20+. The jsdom tests load jsdom through `tests/_jsdom.mjs`, which takes the first jsdom that works on the running Node: `$JSDOM_ROOT`
(a directory with `node_modules/jsdom`), then `tests/node_modules` or the repo's, then the main checkout's when this is a git worktree. The root
`package.json` jsdom (30) needs Node 22+; `tests/package.json` pins jsdom 24, which runs on Node 18+, so `cd tests && npm install` is what makes
Node 20 work. A new test that needs jsdom should `import { JSDOM } from './_jsdom.mjs'`, not from `'jsdom'`.

## Running

Every test file is self-running and exits non-zero on failure. Run one from the repo root or from `tests/`:

```sh
node tests/swap-route.test.mjs
cd tests && node swap-route.test.mjs
```

`cd tests && npm test` runs the core crypto, envelope, worker and dapp-parity set; `npm run test:fast` skips
the slow Bulletproofs+ fuzz suites; `npm run test:amm` and `npm run test:mixer` run those groups. Proving-heavy
suites (`bulletproofs*`, `composition`, `range-proof`, `swap-var`, `*-fuzz`) take minutes each.

## What's here

| Pattern | What it is |
| --- | --- |
| `*.test.mjs` | Unit, parity and property tests. Offline unless listed below. |
| `confidential-*.mjs`, `*-fold*.mjs`, `*-parity.mjs`, other plain `*.mjs` that print `ok`/`PASS` | Self-running round-trips of the confidential pool ops and the reflection folds against the dapp and worker. Offline. |
| `bulletproofs.mjs`, `composition.mjs`, `swap-route.mjs`, `swap-var.mjs`, `amm-*.mjs` (no `.test`), `range-proof.mjs`, `storage.mjs`, `indexer.mjs`, `stealth-primitives.mjs`, `btc-mini.mjs`, `cxfer-helpers.mjs`, `helpers/` | Reference implementations and helpers imported by the tests. |
| `gen-*.mjs` | Fixture generators for the Solidity and guest tests (most print JSON to stdout or write under `contracts/`). Run one only to regenerate its fixture on purpose. `confidential-bridge-burn.mjs` rewrites its two `bridge_burn.json` fixtures only with `WRITE_FIXTURES=1`. |
| `build-*.mjs`, `debug-*.mjs`, `_*.mjs`, `tools/` | Operator scripts for building or inspecting specific live transactions. Not tests. |
| `*.bench.mjs` | Benchmarks (`npm run bench`). |

## Needs a local anvil and a browser

`vault-page.mjs` drives dapp/vault/ in Chromium against TacVaults it deploys on its own anvil (`--silent`, random port). It needs `anvil` and `cast`
on PATH, playwright-core (`PLAYWRIGHT=<path>`; defaults to `/Users/z/zFi/node_modules/playwright-core` when that exists), and freshly compiled
contracts. `contracts/out` is git-ignored build output, so build it first (about 5 s; a git worktree has no `contracts/lib`, so symlink it from the
main checkout first):

```sh
ln -s <main checkout>/contracts/lib contracts/lib      # worktrees only
cd contracts && forge build src/TacVault.sol src/FixedFeed.sol test/TacVaultMocks.sol && cd ..
VAULT_OUT=$PWD/contracts/out node tests/vault-page.mjs
```

If the output is missing, or is left over from an older build and has no bytecode, the test prints `skipped:` with the reason and exits 0 instead of
crashing. `SHOTS=<dir>` saves screenshots.

`assoc-pool-fork.mjs` runs the association-set pool client (`dapp/assoc-pool*.js`) against the live contracts and the pool's pinned circuits on an anvil
fork of mainnet, and `assoc-pool-page.mjs` drives the pay page's "Through a pool" mode in Chromium on the same kind of fork. Both need `anvil`, network
access and `ASSOC_ARTIFACTS=<dir with the six circuit files>` (published at the pool's host; each file is checked against its pinned sha256); the page
test also takes `PLAYWRIGHT=<path>` and `SHOTS=<dir>`, and `RPC=<mainnet url>` for an upstream that serves old logs. Without `ASSOC_ARTIFACTS` they
print why and exit 2. See [`docs/ASSOC-POOL.md`](../docs/ASSOC-POOL.md).

## Network-gated

These need a live service, a funded wallet, or a Linux prover host, and are not part of an offline run:

- Anything named `*-sepolia*`, `*-testnet*`, `*broadcast*`, `live-evm-settle-sepolia.mjs`, `etch-asset.mjs`,
  `bridge-3a.mjs`, `bridge-3b.mjs`.
- Mainnet readers: `bridge-multigen.test.mjs`, `tac-bridge-bundle.mjs`, `tac-bridge-provenance-dag.mjs`.
- CLIs that need arguments or env: `amm-pool-init-cli.mjs` (`ASSET_A_HEX`, …), `e2e-confidential-settle.mjs`.
- `capacity-monitoring.test.mjs` has one live check against the reflection API; set `OFFLINE=1` to skip it.
- `evm-confidential-anvil-roundtrip.sh` (local anvil + forge build),
  `reflection-*.sh` (build and execute the reflection guest locally).

Some tests skip cases unless an env var points at a heavy artifact: `RUN_SWAPBATCH_GEN` with
`REFLECT_SWAPBATCH_ZKEY`, `AMM_CEREMONY_*`, `TEST_DATABASE_URL` (Postgres-backed store tests).

## Keeping mirrors in sync

The reference implementations here mirror production code byte-for-byte (`bulletproofs.mjs` ↔
`dapp/bulletproofs.js`, `swap-route.mjs` ↔ the dapp builder and the reflection guest's route fold, and so
on). When a wire format, message or fold rule changes in `dapp/`, `worker/` or the guest, update the mirror
and its tests in the same change.
