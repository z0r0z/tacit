# Stuck TAC rebalance loop for `fastbridge-lp/` (Option B)

## What it does

A fast-bridge TAC provider (`fastbridge-lp/server.mjs`) lends private TAC on Ethereum and receives Bitcoin TAC in return. Notes that exited the Bitcoin shielded pool (opcode `0x6d`) or carry more than 255 transfers (`ncx > 256`) cannot cross back over the regular reflection bridge: without a rebalance loop, Ethereum-side lendable capacity drains monotonically.

This entry adds an automated, floor-protected rebalance loop to `fastbridge-lp/`:

- **`fastbridge-lp/lib/stuck-rebalance.mjs`** — note classification, exact `BigInt` discount-floor checks, deterministic venue planner, crash-safe persistent state machine, operational alerts, and an offline N-bridge simulator.
- **`fastbridge-lp/lib/stuck-rebalance-wire.mjs`** — daemon wiring for TAC providers (`!PAIR && !TETH`) using the existing reflection live-set reader (`dapp/btcswap-notes.js`), trustless MuSig2 + adaptor swap holder (`dapp/btcswap-holder.js` + `deskClient`), derived reverse address (`lib/reverse.mjs`), and explorer fee-rate quorum (`agreedFeeRate` in `lib/recycle.mjs`).
- **`fastbridge-lp/server.mjs`** — wires the loop for TAC providers when enabled (`FB_LP_STUCK_REBALANCE=dry|on` or `config.stuckRebalance.mode`), and adds an optional `stuckRebalance` summary object to `GET /info` only when active.
- **`fastbridge-lp/sim-stuck-rebalance.mjs`** & **`tests/fastbridge-stuck-rebalance.test.mjs`** — reproducible N-bridge inventory simulator and offline test suite (`node:test`).

Only confirmed, unspent notes whose reflection status is `'untracked'` (block height `<= reflectionHeight` and absent from `liveTriples`) and that are not referenced by any open forward/reverse swap (`busyOutpoints`) or active rebalance are touched. `'new'` notes are never treated as stuck.

Eligible stuck notes route through three bounded venues, never exceeding `maxDiscountBps` (default `150` bps all-in, rounded up against the provider):

1. **Reverse self-recycle (`0` bps haircut):** when `reverse.enabled` is on and reverse inventory is below `maxReverseTac`, transfers stuck TAC notes directly to the provider's own derived reverse address (`reverseKeyOf(key)`). Reverse (`ETH -> BTC`) users pay private pool TAC back into the provider's forward pool account while taking spendable Bitcoin TAC.
2. **Atomic `btcswap-desk` swap:** queries configured `https://` desks, verifies asset, amount, expiry, `csvHolder <= maxCsvBlocks`, and `haircutBps <= maxDiscountBps`, and drives `makeBtcSwapHolder` (`dapp/btcswap-holder.js`) to receive tracked TAC ready for the regular reflection bridge.
3. **Floor-bounded order-book hook:** optional fallback accepting bids only at or above `10000 - maxDiscountBps`.

## Safe defaults and assumptions

- **Safe by default:** `mode` is `'off'` unless explicitly enabled (`FB_LP_STUCK_REBALANCE=dry` or `on`). `--dry-run` forces `'dry'` (plans and logs without signing or broadcasting). Invalid limits, non-HTTPS desk URLs, or out-of-range floors fail closed at startup.
- **No single-key custody & no silent floor breach:** reverse moves only target the provider's own derived reverse address (`!== main`); desk swaps are atomic MuSig2+adaptor locks with CSV refund; pending state is written to disk before broadcast so restarts resume without double-sending. `confirmLooks` (default `2`) prevents reacting to a single transient read.
- **Backward compatibility:** live pool, verifying keys, deployed contracts, ads, quotes, offers, and boards are unchanged. Zero new dependencies, zero remote resources, zero minified code.
- **Assumptions:** `1 TAC = 10^8` base units; reflection `/reflection/live` height accurately marks confirmed untracked notes; `btcswap-desk` (when used) holds tracked TAC; reverse demand consumes recycled Bitcoin TAC at the configured reverse spread.

## Provider inventory after N bridges (with and without rebalance)

Reproducible via `node fastbridge-lp/sim-stuck-rebalance.mjs` (`startEth = 10,000 TAC`, `100 TAC` per bridge, forward fee `30 bps`, stuck share `8.06%` = `5.06%` long-history per the 2026-11-22 count + `3.0%` pool exits, desk fee `30 bps + 1 TAC`, reverse flow `25%` of forward volume at `30 bps`, floor `150 bps`, daily cap `2,000 TAC`):

| Run | Scenario | End ETH TAC | ETH Delta | Stuck Held (BTC) | Reverse Queue | Rebalanced | Haircut Paid | Floor Refusals |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 100 bridges | Baseline (no rebalance) | 9,230.0 | -770.0 | 800 | 0 | 0 | 0 | 0 |
| 100 bridges | Desk-only (`btcswap-desk`) | 10,019.6 | +19.6 | 0 | 0 | 800 | 10.4 | 0 |
| 100 bridges | Reverse-first + desk | 9,932.1 | -67.9 | 0 | 100 | 800 | 0.0 | 0 |
| 100 bridges | Floor breach (500 bps desk) | 9,230.0 | -770.0 | 800 | 0 | 0 | 0 | 88 |
| 250 bridges | Baseline (no rebalance) | 8,075.0 | -1,925.0 | 2,000 | 0 | 0 | 0 | 0 |
| 250 bridges | Desk-only (`btcswap-desk`) | 10,049.0 | +49.0 | 0 | 0 | 2,000 | 26.0 | 0 |
| 250 bridges | Reverse-first + desk | 10,005.775 | +5.775 | 0 | 75 | 2,000 | 0.0 | 0 |
| 500 bridges | Baseline (no rebalance) | 6,150.0 | -3,850.0 | 4,000 | 0 | 0 | 0 | 0 |
| 500 bridges | Desk-only (`btcswap-desk`) | 10,098.0 | +98.0 | 0 | 0 | 4,000 | 52.0 | 0 |
| 500 bridges | Reverse-first + desk | 10,136.925 | +136.925 | 0 | 25 | 4,000 | 0.0 | 0 |
| 250 (20% stuck stress) | Baseline (no rebalance) | 5,075.0 | -4,925.0 | 5,000 | 0 | 0 | 0 | 0 |
| 250 (20% stuck stress) | Desk-only (`btcswap-desk`) | 10,010.0 | +10.0 | 0 | 0 | 5,000 | 65.0 | 0 |
| 250 (20% stuck stress) | Reverse-first + desk | 9,989.7 | -10.3 | 0 | 100 | 5,000 | 0.0 | 0 |

## Risks

- **Reverse demand drought:** if `ETH -> BTC` demand pauses, stuck TAC sits in the reverse queue up to `maxReverseTac`, after which overflow automatically routes to configured `btcswap-desk` venues (or triggers the high-stuck alert).
- **Desk liveness / griefing:** a desk that stops after our lock ties up the note until `csvHolder` (`<= maxCsvBlocks`, default 288 blocks / ~2 days) before `makeBtcSwapHolder` refunds it; per-swap and per-day caps bound the maximum temporarily locked TAC.
- **Reflection API lag:** if `/reflection/live` lags behind the chain tip, fresh notes stay `'new'` and wait safely rather than being misclassified as stuck; an outage pauses classification without broadcasting anything.
- **Main-address explorer limits:** as noted in `lib/reverse.mjs`, a heavily used main Bitcoin address can hit public explorer pagination limits; operators should configure a self-hosted or keyed Esplora base in `btcBases`.

## What was not tested

- Live Bitcoin mainnet or signet broadcast of `sendToReverse` (`btc.tx.transfer`) and live end-to-end HTTP swaps against a running `btcswap-desk/server.mjs` process.
- Full `makeOwnNotes` + `makeReflectionTracking` network calls against `api.tacit.finance`.
- All config validation, classification, floor math, dry-run, confirmation hysteresis, crash recovery, refund handling, daily cap rollover, alerting, and N-bridge simulation paths were verified offline via `node --test tests/fastbridge-stuck-rebalance.test.mjs`.
