# State machines in the app

A map of every flow in `dapp/` that has states: where the state is kept, which module moves it, and which other places read it
again. It was made by reading the code on 2026-11-27 (main at `e6889cef6`; the branch has since taken main to `ab3b2948e`, and only the flows the test holds were read again; the front page's code, where this map says "the front page", is `dapp/front/main.js` since 2026-11-28).
On 2026-12-23 Starfish, the new front page and the flows added since were read and added, and the findings below were checked. Names are given as identifiers, not line numbers, so
the map survives edits; search for the identifier.

Read this before changing a flow, whether you are a person or an agent. Then run:

```
node tests/flow-states.test.mjs
```

## The one rule

**A flow's states are said once, by the module that writes them. Every other place takes them from there, or is held to them by
a test.**

Almost none of the flows below is declared as a state machine. The state is a word in a record (`phase`, `stage`, `state`,
`status`), and the machine is the set of places that write and compare that word. That works while one module does both. It
breaks where the app repeats the words somewhere else: the table of what to say for each state, the list of states that are
over, the step a state stands on, the count in the header. There are about 40 such copies for the bridge and fast-bridge flows
alone, and nothing told a copy when the owner gained a state.

What that costs was live on main: `aborted` was added to the Bitcoin locker on 2026-11-24 (a lock that is not sent once its
quote has run out). The BTC and ETH page was taught it. The TAC fast bridge was not, so a stopped bridge showed the bare word
"aborted", and was counted as not finished for ever.

Three ways to keep the rule, best first:

1. **Import it.** The owner exports the list and the reader imports it. The front page already does this for `IN_DONE` and
   `IN_HELD` (from `dapp/bridge-tick.js`). A copy that is imported cannot drift.
2. **Hold it.** Where a copy has to stay (a page that must not load the owner, a table with its own words), name it in
   `tests/flow-states.mjs`. `tests/flow-states.test.mjs` reads the source and fails when the copy and the owner stop agreeing,
   and says which state and which file. A copy that leaves a state out on purpose says why there; a reason that no longer
   holds fails too.
3. **Never show a bare state.** A table of words has an entry for every state, so the fallback `|| rec.phase` is never what a
   holder reads.

Nothing in this rule changes how a flow runs. It is safe to apply one flow at a time.

## Flows held by the test today

| Flow | Owner | States | Copies held |
| --- | --- | --- | --- |
| Fast swap, Bitcoin-locker side | `dapp/fastbridge-bl.js` `phase` | built, broadcast, offered, claiming, claimed, refund-wait; over: done, refunded, counter-took, aborted | `BL_ENDED` is said once and imported by the client and the pair. Held: client `SAYS`, pair `FWD_SAYS`, fast page `DONE_PHASES`, two lists on the front page, `FAST_ENDED`, reverse provider `TERMINAL` |
| Fast swap, Ethereum-locker side | `dapp/fastbridge-el.js` `phase` | accepted, locking, locked, offered, taking, refunding; over: done, refunded, aborted, lost | `EL_ENDED` is said once and imported by the reverse client, the pair and the provider. Held: reverse client `SAYS`, pair `REV_SAYS`, `fast/wire.js` `TERMINAL`, `fast/app.js` `ENDED` |
| Bridge, Bitcoin to Ethereum | `dapp/burndep-ux.js` `stage` | 20 stages on two paths; held: not-recorded, stopped, recovered; over: minted, reclaimed | 7 (`IN_DONE`, `IN_HELD`, `BR_AT` and `IN_AT`, `WAITS` and `BR_WAIT`, classic `_BURNDEP_STAGE_LABEL`) |
| Bridge, Ethereum to Bitcoin | `dapp/crossout-ux.js` `stage` | settling, settled, covered, mint-signed, mint-submitted, mint-confirmed, mint-rejected; over: minted | 1 (`OUT_AT`, said once in `bridge/track.js`) |
| Swap that finishes later | `dapp/swap/later.js` `state` | depositing, waiting, swapping, unsure, shielding; held: held; over: done, stopped | `LATER_OVER`, `LATER_CHIP` |
| BTC payment from the pool | `dapp/pay/index.html` `state` | posting, out, ready, listed; held: unsold; over: paid, gone | `POOL_SAY` and two lists in the page |
| Starfish row | `dapp/starfish/wallet/activity.js` `state`, and `standing` in the wallet | open, sent, waiting, restarting, resending, stalled, unanswered; held: held, reclaimable; over: landed, refused, failed, superseded, notmade, returned, gone, unsent | `OPEN`, and `KEPT_ROWS`, `ENDED`, `CALM` in the card |
| Activity list | `dapp/activity.js` `status` | pending, proving, open, sending; over, by kind: proven, settled, confirmed, failed, unknown, stale | `RANK`, `statuses`, the vault's `JOB_SAYS` |
| Storage keys written out in several files | | `tacit-lite-bridge-plan-v1` (3 files), `tacit-burndep-bridge-v1` (4), `tacit-swap-later-v1` (2), `tacit-lite-activity-v1` (2), `tacit-stage-recipes-v1` (2) | each file still has the key |

Differences the test knows and lets stand, each with its reason in `tests/flow-states.mjs`: the reverse provider's `TERMINAL`
has no `aborted` (its lock has no quote expiry); two lists for the Ethereum locker carry `rejected`, which no module writes;
the front page's `BR_WAIT` has no `traced`; the classic app's label table has no words for a bridge that is over.

## Every flow, by area

Each line: **flow** — where the state is, its values, what moves it. "Twice" means the same thing is worked out in two places.

### Fast bridge and the BTC and ETH pair

1. **Bitcoin-locker swap record** — `rec.phase` in `fastbridge-bl.js` (see table). Moved only by `advance()`, stepped every 15 s by `run()` in `fastbridge-client.js`. Held by the test.
2. **Ethereum-locker swap record** — `rec.phase` in `fastbridge-el.js` (see table). Moved by `advance`, `step`, `poke`, and outside them by `receive` and `unchecked`. Held by the test.
3. **Pair lane view** — `describeFwd` / `describeRev` in `fastbridge-pair.js` give `state` working, done, returned, stopped, plus `checking` and `stuck`; step chips todo, active, done. `STEP_TITLES` there and `E2B_STEPS` / `B2E_STEPS` in `swap/atomic.js` say the same steps twice.
4. **Quote before a swap exists** — a quote record `started` → `settled` (+ `gaveUp`) in `fastbridge-reverse-client.js`, shown as the made-up phase `asked`. Drawn twice (`fast/wire.js`, `fastbridge-pair.js`).
5. **Stuck watchdog** — `moved` / `forcedAt` and the `WATCH` budgets per phase in `fastbridge-pair.js`; `makeWatchdog` with `WATCH_EL` / `WATCH_BL` on the provider side. Memory only.
6. **Lane press** — `C.phase` adding, paused, starting, started, ended in `swap/atomic.js`, with `sent`, `mined`, `landed`, `cancelled` and `L.adding`, `L.busy`, `L.sticky`. Changed from seven places.
7. **ETH payout after a BTC to ETH swap** — `state` waiting, sending, sent, failed in localStorage `tacit-btc-payout-v1:` (`btc/payout.js`, `payDue` in `swap/atomic.js`). Its guard reads the drawn step chips.
8. **Provider session** — booleans `running`, `starting`, `accepting` in `fast/wire.js` make taking, listed, adError; `S.busy`, `S.sess`, `S.loading` in `fast/provide.js`.
9. **Swap found again from the key** — flags `recovered`, `claimFromKey`, `checking`, `offerSeen`, `toldBy` override the words for the phase (`fastbridge-client.js`, `fastbridge-pair.js`).
10. **Bitcoin to Bitcoin desk** (off: `DESK = null`) — holder phases in `btcswap-holder.js`, desk phases in `btcswap-desk.js`. No test imports either.
11. **Two-press confirm** — `S.sure {key, at}`, 180 s, in `fast/ui.js` (twice) and `fast/reverse.js`.
12. **Waiting for a provider** — a want with `until` in localStorage `tacit-fastbridge-want-v1:` (`fast/want.js`); `S.want`, `S.told`, `S.watch` on the page.
13. **Which tab tends the swaps** — a Web Lock plus `tending` (`fast/wire.js`, `fast/pair-wire.js`).
14. **BTC page summary** — DOM classes `wait`, `ok`, `warn` (`btc/app.js`).

Also: `ctx.state` OPEN, LOCKED, CLAIMED, SETTLED in `adaptor-swap.js`; the mailbox cursor in `fastbridge-mailbox.js`; sweep part results; the lane's `payTo` mode.

### Regular bridge and notes

1. **Bridge in record** — `rec.stage` in `burndep-ux.js` (see table). Mostly through the table `STAGE_ADVANCE` and `advance()`, with direct `putRecord({ stage })` writes in `recheckBurn`, `cancelSigned`, the discover and recover paths, `reclaim`, `recover`, `verify`. Sets beside it: `SPENDS_NOTHING`, `BEFORE_BURN`, `ARMABLE`, `WAITS`, `SLOW_COUNT`, `CANCELABLE_STAGES`. Held by the test.
2. **Bridge in row** — stage to step, "your turn" and buttons, twice: the front page (`BR_STEPS`, `BR_AT`, `brDue`, `brWhere`, `brRow`) and /bridge/ (`IN_AT`, `inDue`, `inActs`, `inRow` in `bridge/track.js`). A third reading, `waits` in `chrome.js`, counts bridges that need you for the header. What the front page shares with /bridge/ and with the pass that steps both (`IN_SIGNED`, `MINER_WAIT` and the storage keys from `bridge/track.js`; `IN_DONE`, `IN_HELD`, `IN_BURN_SENT` from `bridge-tick.js`) is said once and imported.
3. **Bridge out record** — `rec.stage` in `crossout-ux.js` (see table) plus `rec.relay.status` (declined, rejected, expired, failed; signing, sent, minted, elsewhere). Table `STAGE_ADVANCE` plus direct writes in `mintedElsewhere`, `checkCredited`, `cancelIntent`, `resign`, `retryRejected`. Held by the test.
4. **Bridge out row** — twice: `xoDue`, `xoRow` on the front page; `outDue`, `outActs`, `outRow` on /bridge/. The steps, the step each stage stands on (`OUT_AT`) and when a rejected send may go again (`outCanRetry`) are said once, in `bridge/track.js`.
5. **Waiting before the burn** — fields of a `traced` record: `checkWait {at, go, fund, busy, progress}`, `feeWait`, `arm`, `mintJob`. Whether the burn sends itself is worked out in two places (`stepIn` in `bridge-tick.js`, `inDue` in `bridge/track.js`).
6. **The timers** — `BR.auto` / `brTick` / `xoTick` on the front page; `busy`, `pressing`, `timer` in `bridge/mover.js`. Both run `stepIn` / `stepOut` from `bridge-tick.js`. Presses are handled twice (`brAct`, `pressIn` / `pressOut`).
7. **After-mint plan** — localStorage `tacit-lite-bridge-plan-v1`: `publicTo`, `publicTries`, `publicDone`, `publicNote` (gone, small), `chain`, `chainTries`, `chainDone`. Written by `brPlanSet` (front page) and `planSet` (`bridge-in.js`).
8. **Merge and split being made ready** — localStorage `tacit-lite-bridge-prep-v1`; `brPrepState` gives sent, proof, ready; `autoHold` gone, check, untracked, sats, fee. Read by `brPreps` and `preps`.
9. **Can this note be bridged** — `n.reason` (codes and sentences mixed), `n.tracking` bound, tracked, untracked, new, `n.form`, and `lineage` tracked, traced, long, unprovable, unread (`burndep-ux.js`). The words are derived twice (`tnState`, `whyText`).
10. **Notes sheet and bridge sheet** — `TN {open, picks, step}` in `front/tac.js`; `BR.pick`, `BR.act`, `BR.acked`, `BR.starting`, `BR.publishing` across the front page and `front/tac.js`.
11. **Two-press confirm** — `BR.drop` / `brArmed` on the front page; `drop`, `armed`, `confirmed` in `bridge/mover.js`, with a different rule.
12. **BTC to cUSD autopilot** — intent in localStorage `tacit-lockmint-auto-v1:<pub>`; `autoNext` in `lockmint-auto.js` is a pure decision (already a machine).

Also: the broadcast poll labels in `burndep-broadcast.js` and `crossout-broadcast.js`; `held.why` in `auto-claim.js`; `BSW.phase`; /bridge/ DOM `data-state`, `data-at`, `data-side`; `BRM.mode`.

### Swap, trade pages and order books

1. **Swap that finishes later** — `plan.state` depositing, waiting, swapping, unsure, stopped, shielding, held, done in localStorage `tacit-swap-later-v1` (`swap/later.js`). `swap/card.js` reads the store with its own `plans()` and writes it directly in two places.
2. **Bitcoin market order steps** — a local `steps[]`, `status` queued, working, waiting, done, failed, skipped; one run at a time by `S.busy` (`btc-market.js`). The same words and glyphs are in `evm-trade-tile.js`.
3. **Sell offer** — `sale.state` posted, claimed, confirmed, settled, closed, gone in localStorage `tacit-btc-market-sells-v1:<asset>` (`btc-market.js`, `trackSells`).
4. **Does the bridge track this lot** — tracked, untracked, new, twice: `S.track` in `btc-market.js` (by outpoint, from the wallet library's `_lotTracking`) and `lots.state` in `trade/app.js` (by book row). Both draw the Bitcoin book, and both mark a lot nothing certain is known of "not checked". A new lot is asked about with the bridge's trace by `lot-history.js`, which both share (one pace and one kept list of verdicts for the browser).
5. **Private ETH deposit** — `S.steps` is one of `STEPS`, `OWN_STEPS`, `HELD_STEPS`, `SELF_STEPS` in `teth/app.js`, with `S.busy`, `S.stuck`, `S.kept`. Four maps from an event to a step key.
6. **Relay health** — `STATES` ok, busy, held, paused, down in `teth/wrap.js` (declared).
7. **Swap card press** — `S.busy` (set and cleared in about 55 places), `S.q`, `S.hold`, `S.pick`, `S.ack`, `PENDING` in `swap/card.js`. `button()` is one ordered list of conditions.
8. **Card mode** — `S.btc`, `S.atomic` and `FLOW` shield, withdraw (`ROOT.dataset.flow`). The landing opens the card on the Bitcoin and ETH lane before the boards have answered (`H.atomicFirst`, `ATOM.guess` in the card; `SWC.promo` shown, then off for good in `tacit-hx-promo-off-v1`, on the front page), and `unguess()` takes it back when no provider is online. The card's height is held from the first paint (`data-hx-first` on `<html>`) until the visitor's first press in the card.
9. **Bitcoin lane send** — `s.state` waiting, filled, refunded in localStorage `tacit-swap-btc-sent-v1` (`swap/bitcoin.js`); `gate()` decides the button; `STAGES` is the progress table.
10. **Trade page tabs** — `S.lane` eth, btc, cmp and `S.book` eth, btc, trades, mine (`trade/app.js`).
11. **Trade tile steps** — as 2, in `evm-trade-tile.js`.
12. **Pending private swaps** — proving, settling, failed in `confidential-pending-swaps.js` (only a test imports it).
13. **Cross-venue job** — `job.status` in `cross-venue-execution.js` (only a test imports it).

Also: `trade/btc-session.js` lock and unlock; the relay `activation` poll in `swap/private.js`; the swap coordinator's batch queue; `LATER.on/auto/offers`; the prover sheet `O.f.mode`; `S.quote`; the card's `ATOM` probe.

### Front page and shell

1. **Which view is shown** — `SECV`, `PFP`, `TACP`, the open `dialog.sheet`, `TAB`, and three attributes on `<html>`: `data-sec` (written by `chrome.js`), `data-view`, `data-page`. Kept in the address only. Tables `SHEETS`, `ALIAS`, `VIEW`, `SUBLINK`, `SEC`; nothing joins them into one state.
2. **Activity journal** — items with `kind` job, op, tx, btc, chain, fast and `status` pending, proving, open, sending, proven, settled, confirmed, failed, unknown, stale, in localStorage `tacit-lite-activity-v1`. `ENDS` and `ahead()` in `activity.js` are declared; `actPut` has about 45 call sites.
3. **Bridge in, on the front page** — see Regular bridge 2.
4. **Bridge out, on the front page** — see Regular bridge 4.
5. **Wallet and sign-in** — `S` (`wallet`, `provider`, `key`, `pay`, `acct`), `signing`, `signStep`; `S.key.mode` eth, btc, ext, passkey, local, key. `signing = true` is set in three places.
6. **Hero card** — `HX.tab` swap, bridge, send, earn, borrow; `HX.flow`; `HX.mode` from the table `HX_WAY`. `hxNorm` is the single writer of `mode`; `HX.tab` is assigned in 16 places.
7. **Borrow: lock, bond, mint, loan** — `LOCK.state`, `HX.bwFace`, `AUTO`; the step index is worked out two ways (`hxBwDue`, `hxBwView`).
8. **Proving progress** — a job's `stage` uploading, requested, assigned, proved, queued, device and `phase` (`DEV_PHASES` core, shrink, wrap, groth16).
9. **Private balance scan** — `P`: `scan`, `scanning`, `err`, `full`, `coming`. "Scan if none yet" is repeated with different guards.
10. **TAC page card steps** — `TCARD.flow = {way, done, tab}`, tables `TCD_FLOW`, `TCD_STEP` (`front/tac.js`).
11. **Section head** — `shown`, `head`, `head.dataset.of`, `aria-current` in `chrome.js`; tables `SEC`, `ELSE`; `at()` reads the address.
12. **Boot guard** — `reloaded`, `dead` in `front-guard.js`.

Also: WalletConnect pairing; the fast-bridge want; the PQ ID setup (`TPQ.step`); the notes picker; the farm-back link; each sheet's sub-mode (`V1`, `DEV`, `BTC`, `WAL`, `US`, `BRM`).

### Classic app and the shared pool modules

1. **ETH to tETH pipeline** — `_bridgePipeline.stage` eth_confirm, minting, btc_confirm, withdrawing, done, error (`tacit.js`), memory only, rebuilt from two localStorage records. Updated from 17 places.
2. **Bridge step labels** — `_MINT_STAGES`, `_MINT_STEPS`, `_BURN_STAGES`, `_WITHDRAW_STAGES`, `_DEPOSIT_STAGES`, `_BRIDGE_WITHDRAW_STEPS`, `_QUICK_STAGES`: tables keyed by the free-text progress strings the builders emit.
3. **Bridge in rows in Holdings** — `_BURNDEP_STAGE_LABEL`, `_BURNDEP_BUSY_LABEL`, `_BURNDEP_NOTE` over `rec.stage` (see table). Three different lists of which stages are finished.
4. **Relay job** — `st.status` pending, claimed, proving, proven, open, settled, failed, unknown in `confidential-relay.js`; each change is the event `tacit:job`. No table; each reader maps the statuses again.
5. **Activity journal** — see Front page 2.
6. **Proof progress widget** — `_PROVE_PHASES` and `_provePhaseIndex` in `confidential-deployments.js`.
7. **Tabs** — DOM classes `.tab-panel.active`, `.tab.active[data-tab]` and `#tab=`; `_activateTab`.
8. **Wallet session** — `wallet.mode` passkey, eth, btc with `wallet.priv` (null is locked), written in about 20 places.
9. **Progress strip** — classes done, active, error on `.progress-step[data-step]`; 75 call sites with step numbers; the failed step is read back from the DOM.
10. **Commit and reveal waiting** — localStorage `tacit-pending-reveal-v1:<net>:<commit>`; `_settlePendingReveal` returns none, malformed, commit-unseen, retry, pending, spent, sent.
11. **cBTC pending lock** — a record with no stage; the stage is derived from the chain each read and the next action kept in `btn.dataset.step`.
12. **Bridge out records in the pool tab** — the stages of Regular bridge 3, polled every 75 s.
13. **Staged deposit** — `onStep('prove' | 'settle' | 'activate')` then a poll of `activation` (`confidential-stage.js`).
14. **Proof request on the Succinct network** — phase requested, assigned, proved, failed from numbers, beside the declared `FULFILLMENT_STATUS` and `EXECUTION_STATUS` (`succinct-net.js`).
15. **Pool transaction retry** — `reserveSlot` returns queued, spent, stale, tail, a slot or null (`evm-pool-wallet.js`).
16. **Deposit approval** — `S.phase` idle, loading, ready, error and `STATUS` per note (`assoc-pool-ui.js`), mostly declared.

Also: the mixer's pending records; the send tab's `_pendingSend`; the govern tab's `_view.mode`; `fixed-pool-flow` steps; the holdings scan flags; `rescan-gate.js`; scan-health flags.

### Other pages

1. **Payment request link (/pay/eth/)** — `REQ.v.state` confirm, proving, mining, pending, missing, moving, in, later, started, before, with `paid`, `lost`, `err`, `held`, `paying`. Drawn by `drawReq` and, with a smaller set, `drawTokReq`.
2. **BTC paid out through the pool (/pay/)** — records in localStorage `tacit-pay-poolpay-v1:<pub>`: posting, out, ready, listed, unsold, paid, gone; `poolTick` every 60 s; words in `POOL_SAY`.
3. **Routers and tabs, one per pay page** — `S.tab`, `S.sendMode`, `S.depMode` with `writeHash` / `applyHash` on /pay/eth/; `S.mode`, `S.tab[mode]` on /pay/. Two parsers, two shapes of paid-request record.
4. **Busy flags** — `S.busy`, `GIFT.busy`, `REQ.v.paying`, `PROVER.testing` on /pay/eth/; `S.sending`, `S.paying` and `aria-busy` on /pay/.
5. **Gift links** — `made[]` records with `pending`, `mined`; `GIFT {v, busy, step, err, done}`.
6. **Proving on this device (/pay/eth/)** — `PROVER.state` idle, loading, ready.
7. **How the wallet was opened** — `k.mode` eth, btc, ext, local, key, passkey; the same switch in /pay/, /pay/eth/ and /sats/.
8. **cBTC lock** — `lockStep` in `cbtc/read.js` derives the step from the chain (one reducer); its values are display sentences that `vault/mine.js` compares against.
9. **Transactions written from pages** — journal items pending, confirmed, failed, stale, settled; each page re-checks "the earlier pending one" its own way (`vault/mine.js`, `rewards/farms.js`, `farm/app.js`).
10. **Vault views and market status** — `dataset.side` from `#btc`; `S.t` borrow, deposit, withdraw, repay (while `TAC_PAUSED` in `vault/pause.js` the TAC side offers repay, add TAC to an existing vault, withdraw and close, and opens on repay); `status.state` open, wait, paused, thin; `vault/quote.js` works out "open" a second way.
11. **Farm deposit steps** — `say()` in `farm/zap.js` emits prepare, proving, check, confirm, sent, landed, bonding, waiting, own, done; `onStep` in `farm/app.js`.
12. **Prover node (/prove/)** — `localState` none, old, paused, proving, waiting (one reducer); `data-s` on `#state` and `#net-say`.
13. **Proof job updates** — `{status, stage}`; `stage` means one thing in `device-prover.js` and another in `self-prover.js`.
14. **Ceremony contribution** — phases queue, prepare, work, check, done (`praxis/browser/flow.js`); coordinator `state` claim, active.
15. **Task claims (/tasks/)** — `S.hashes[h].state` pending, done, void; `settle` every 20 s.
16. **Fixed-pool progress** — `onStep({ step })` find, probe, sign, send, sent, read, tree, prove, quote, reprice, price, estimate, wait; mapped in `fixed-pool-pay.js` and `STEP_WORDS` on /pay/eth/.

Also: relay stake rows (`STATE_TEXT`); `PENDING` in `prove/ops.js`; `planRedeem`; etch and shop tabs; rewards claim states; airdrop status; the recover slot `shape`; `P.mode` in `relay/prove.js`; node state on /nodes/; the service worker's install and activate.

### Starfish (`dapp/starfish/`)

`W` is `wallet/starfish-v2-wallet.js`, `V2` is `wallet/starfish-v2.js`. Nothing outside this folder reads these records.

1. **Row in the card's list**: `state` in localStorage `tacit-v2-activity:<address>` (see table). Stored by `addRow`, `settleRows`, `markNotMade`; `standing` in `W` lays restarting, resending, stalled, held over it as it is drawn. Held by the test.
2. **Kept spend**: `status` queued, pending, waiting, unsent, refused, landed in `tacit-v2-pending:<address>`, with `leader`, `onChain`, `reclaimAt`, `forced`. Moved by `announce`, `waitReceipt`, `reconcilePending`, `resendRow`, `force`, `reclaim`.
3. **Progress on the wallet page**: `ui.progress.stage` sending, accepted, retrying, restarting, forced, landed, refused (`V2`); words in `progressPanel`. Memory only.
4. **Swap on the way out**: `status` saved, announced, done in `tacit-v2-intents:<address>`; what is shown (waiting, short, ready, refundable, done) is worked out by `intentStatus`.
5. **Gift link**: sending, sent, failed in `tacit-starfish-gifts-v1:<address>` (`wallet/gift.js`); the claimer's `S.phase` bad, pin, opening, looking, open.
6. **TAC and Tornado moves**: no state word; `steps()` in `wallet/move.js` and `wallet/tornado.js` works the step out from the record and the chain.
7. **Emergency exit**: worked out by `exodusStatus`: open, frozen, committed, bound, elsewhere, payable; words in `exodusStage`.
8. **Is the chain alive**: `liveness` in `tracker-core.js`: idle, ok, slow, stalled.

### The front page's opening

1. **Where the menu is**: `data-menu="top"` on `<html>` while the page is at its top; without it the side menu shows (`front/menu.js`, from the scroll position). The picture's soft edge follows it (`--ld-from`, `--ld-to`).
2. **Opening words or the card**: `.hx-on` (the card is up) and `.hx-turn` (the coins are turning into it) on `<html>`. Set by `front-route.js` before the first paint and by `front/main.js`; `lander/lander.js` takes them off.
3. **The scroll story**: one number, the scroll position, drawn by `lander/scene.js`. It keeps nothing, so it cannot be left half way.

### Added since the first reading

- **Bitcoin pool add and remove** (switched off): `state` waiting, added, removed, refunded, passed in `tacit-btc-pool-adds-v1` (`swap/bitcoin-pool.js`).
- **cBTC redeem**: `planRedeem().step` unknown, buy, bridge, arriving, ready, toobig, done, gone, unminted, worked out each time (`cbtc-redeem.js`); worded twice, `redeemPanel` and `hxRdPaint`.
- **Limit orders**: `tacit-trade-limit-v1` (`trade/limit.js`) and `tacit-eth-limit-v1` (`evm-trade-tile.js`).
- **Private swap payout**: `tries`, `run`, `why` in `tacit-swap-payouts-v1` (`swap/card.js`, `payoutTick`).
- **PQ backup**: `S.phase` in `pq/app.js`; one file, no copies.
- **Signet mint**: `mintState` in `praxis/signet/mint.js`: open, booking, pay, seen, ready, taken, minted.
- **Shop orders and collection requests**: `C.chain.state` (`cards-private.js`), `REQUEST_STATES` (`shop/collection-requests.js`, declared).
- **USDT round trip**: `trace().state` in `tasks/inspect.js`; each state carries its own words, a good pattern.
- **Pool v2 relay job** (behind `?poolv2=1`): queued, signed, sent, landed, failed, refused, unknown (`pool-v2/relay.js`).

Not read again on 2026-12-23: `fast/*`, `govern/app.js`, `recover/*`, `prove/phase1.js`, `tacit-chain-*`. `farm/zap.js`, named under Other pages 11, is gone; where its steps went was not traced.

## Findings

### Fixed here

- **A TAC fast bridge whose lock was never sent** (`aborted`) showed the bare word, never ended, showed every step as done and a link to a transaction that was never sent, and made the front page load the fast route on every visit. `fastbridge-client.js` (`TERMINAL`, `SAYS`, `describe` now gives `stopped`), `fast/ui.js` (`DONE_PHASES`), the front page's list, and the Activity line. Its note is still kept out of a new fast bridge in that browser, as before: a swap is named by its first note and the record stays, so a second swap of that note is refused (`start` in `fastbridge-client.js`), and the row now says so. Tests in `tests/fastbridge-client.test.mjs` and `tests/activity.test.mjs`.

### Said once now

No behaviour changes; the same values, from one place.

- The front page imports from `bridge/track.js` what it used to repeat: `OUT_AT` (as `XO_AT`), the steps of a bridge to Bitcoin, `outCanRetry`, `IN_SIGNED`, `MINER_WAIT`, the plan key and the two record prefixes; and `PREP_KEY` from `bridge-in.js`.
- `bridge/mover.js` imports `IN_BURN_SENT` from `bridge-tick.js`, and the plan key and record prefix from `bridge/track.js`.
- `bridge/track.js` no longer has an `IN_DONE` of its own that nothing read.

### One rule now: when a bridge from Bitcoin is the holder's turn

The front page's `brDue` is `inDue` from `bridge/track.js`, the rule /bridge/ and the header's count already used, so a bridge the header counts as waiting is one whose row on the front page says "Your turn". Of 377 kinds of record tried against the old rule, 358 read the same and 19 changed, in four cases:

- ready to mint (`folded`, `rfolded`), no error, no relay armed: now the holder's turn (Mint now);
- ready to mint, the last try timed out, no relay armed: now the holder's turn (Mint now);
- ready to mint with an error while the relay is armed: no longer the holder's turn (the relay has the mint), until the page's own tries have run out. From the fourth counted error neither the relay nor the page tries again (`mintRetryDue`), and the arm is never taken back, so `inDue` and the header's `waits` now call that the holder's turn too (`MINT_TRIES`); before, such a bridge was nobody's turn on /bridge/ and in the header;
- moved and its check has failed three times (`migrate-confirmed`): now the holder's turn (Move it back).

A fifth case came with main's `reclaim-sent` change (a move back Bitcoin has not taken after three tries is the holder's turn: Move it back again). `inDue` says it, so the front page has it with no change of its own; the header's `waits` did not, and its dot missed such a bridge on main. `waits` now counts it (`tests/chrome-bridge-count.mjs`).

The row's buttons did not change: each of these already had its button. The same rule feeds the count on the Bridge tab and the line on the dashboard. Held by `tests/bridge-track.test.mjs`.

### Checked in the code, left as they are

- **A bridge to Bitcoin is not "your turn" in the same cases on the two pages** (`xoDue` on the front page, `outDue` on /bridge/ and `waits` in the header). A `covered` bridge is the holder's turn on /bridge/, where "Send to Bitcoin" is a button; the front page sends it by itself and has no such button, so following /bridge/ there would ask for a press the page does not offer. Left as it is.

- The stage-to-step maps of the front page and /bridge/ put five bridge-in stages on different steps (`BR_AT` against `IN_AT`: `rburn-sent`, `migrate-confirmed`, `traced`, `burn-signed`, `burn-submitted`). Their step names differ too, so this may be meant.
- A stage neither map knows draws no step list on the front page (`held = at == null`) and the first step on /bridge/ (`?? 0`); for bridge out, the second step on the front page (`?? 1`) and the first on /bridge/.
- The classic app's toast after a bridge step shows the bare stage when the step ends the bridge (`_BURNDEP_STAGE_LABEL[after.stage] || after.stage`).
- `rejected` is in three lists of ended phases for the Ethereum locker and is written nowhere.

### Fixed on 2026-12-23

Words, lists and one double press. Nothing here changes what is signed or sent.

- **Swap later**: "Check it" said "It did not go through" for a swap that had gone through and only had to be made private. A swap whose last step failed wore no word; it says "Needs a look".
- **Starfish**: a send or withdrawal was told "Your deposit is safe" while the leader restarted. The amount on its way vanished from the balance meanwhile. "Take it back" could be pressed twice while Ethereum was still taking the first. A refusal was said twice on the wallet page.
- **/tasks/**: a hash the service had turned down, or one pasted with the wrong chain, was ignored when pasted again. It is asked about again.
- **Vault**: the line stayed on "The relay is proving it" while the relay was already sending it.

### Confirmed, and waiting for a decision

These touch when money may be sent, taken back or asked for again.

- **Starfish, no leader for 7 days**: a deposit may be taken back, and neither page offers it: `standing` says stalled, `progressPanel` says restarting, and both show only Resend.
- **Starfish, frozen chain with the leader down**: the wallet page says "take it back below" and draws no button. The card never learns the chain is frozen (`reconcilePending` returns it, `view` drops it).
- **Starfish, a swap out whose withdrawal never left**: it says it waits for its block for up to six hours (`exitAndCall` keeps the row before `spendTo`).
- **Starfish, an unsent spend**: the message says "send it again" and there is no button for it.
- **Starfish gift**: one left at `sending` by a closed tab keeps saying "Not finished".
- **Activity**: an operation proved but not sent before the page closed stays "In progress" for ever (`opSync` has no answer for `proven`). Ending it too early invites a second try while another tab may still send the first.
- **Bridge in**: a deposit-path bridge at `not-recorded` offers no Recover on the front page. The classic app does.

### Looked at, not faults

- A `waiting` send on the Bitcoin lane is kept on purpose, and has a way out once the transaction is lost.
- An `unsold` pool payment cannot be dismissed because its TAC sits at the sale key. A plain Done would lose the way to it.
- The classic bridge's old step names and its `btc_confirm` poll cannot be reached while `live` is false.
- `LOCKED` in `pair-keep.js` leaves out `locked`; such a swap is found again from its sealed memo, and adding it would stop that.
- `VALIDATION_FAILED` in `succinct-net.js`: not settled. The wait ends at the request's deadline either way.

## What is worth doing next

1. Decide the list above, the two Starfish take-backs first.
2. Sell offer (`btc-market.js`) and payment request (`/pay/eth/`): give each one declared table of words, then hold it in `tests/flow-states.mjs`.

Left as it is on purpose: when a bridge to Bitcoin is the holder's turn, on the front page (see Findings).
