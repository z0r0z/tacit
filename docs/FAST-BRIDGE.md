# Fast bridge

A liquidity provider (LP) swaps the same asset across Bitcoin and Ethereum with an adaptor-signature atomic swap, so a
holder of TAC on Bitcoin has TAC in the Ethereum pool in about the time of one Bitcoin block and one Ethereum settle,
instead of waiting for the reflection. The reflection bridge is unchanged: the LP rebalances over it, off the user's
clock.

Neither party holds the other's funds at any point. Each leg is enforced by its own chain: a Taproot script on
Bitcoin, the pool's lock set on Ethereum. The only thing that links them is a secret `t`.

## A swap, Bitcoin to Ethereum

1. The LP publishes its Bitcoin claim key and a quote (amount in, amount out, windows, and `takeSats`, the fee of its take:
   `546 + 750 vB × 2 × the fee rate`, which the user's client accepts up to 30,000 sats).
2. The user picks a note, derives `t` and `T = t·G` from its key and the note's outpoint, and moves the amount into a
   Taproot output keyed `P_LP + T` with a refund leaf `<csv> OP_CHECKSEQUENCEVERIFY OP_DROP <user> OP_CHECKSIG`. A
   sealed OP_RETURN in the same transaction lets the user find the lock again from its key, and an output of `takeSats`
   pays for the take, so a provider needs no Bitcoin of its own: by the time it takes, that output is confirmed with the
   lock. The LP refuses a lock that does not pay it. The output is one of two kinds. A provider that says `takeInLock` in its
   quote (`FB_LP_TAKE_IN_LOCK=on`) is paid by a second output of the lock's own script: only its key with `t` opens it (it
   sweeps it to its own address first and takes the note with that coin), and the user's refund leaf opens it too, so the
   take is the provider's when the swap is done and the user's when it is not. Any other provider is paid by a plain output
   to its own address, which it keeps if the user refunds; a page uses the first kind only when the quote asks for it, and a
   provider answers either kind.
3. The user sends the LP its lock offer. The LP reads the lock from the chain: the transaction and the notes it
   spends, the note the validator derives, its asset and commitment, its confirmations, and whether a spent note is
   already consumed on Ethereum.
4. After the confirmations its policy asks for, the LP moves a pool note of exactly the amount into the pool's lock
   set under `(T, deadline, recipient = the user's claim key)` and sends the user the lock terms and a
   pre-signature of the claim kernel, adapted to `T`.
5. The user finds the lock in the pool, checks the pre-signature, and claims: the kernel completes with `t`, and the
   claim's public values carry the completed signature `z`.
6. The LP reads `z` from the settle, computes `t = z − s̃` and spends the Bitcoin lock by key path with `d_LP + t`.

If a party stops, each side refunds on its own: the LP's lock after the Ethereum deadline, the user's lock after the
Bitcoin timelock. Ethereum to Bitcoin is the same swap with the roles exchanged: the LP holds `t` and locks Bitcoin
first, the user locks the pool note.

## What each side reads from the chain

Nothing in an offer stands in for a chain read. The Ethereum locker takes the swap id from the outpoint the lock
transaction spends, the note and its asset from the validator, the confirmations from the chain, the lock output's
script from the transaction, and whether the spent notes are consumed on Ethereum from the pool. The Bitcoin locker
accepts an Ethereum offer only when the lock leaf is in the pool's lock set, the leaf recomputes from the stated
terms, and the pre-signature verifies against the output it chose. A pre-signature over `(L − O)` exists only if the
locked note holds exactly the quoted amount.

## Anyone can be the provider

Nothing in the pool or the swap is specific to one provider: a provider is a Tacit key with private TAC that answers a user's requests and takes the Bitcoin. Providers find users, and users find them, without a server of
the provider's own:

- **An ad.** A provider signs an ad with its claim key: its terms (fee, limits, timelock), what it can take now, and the gateway
  key requests are sealed to. An ad stands for a few minutes and is posted again every minute. A user's page checks each
  ad's signature itself, whoever delivered it. An ad has the members `AD_MEMBERS` lists (`dapp/fastbridge-board.js`) and no
  others, and a name of plain text (no `<` or `>`, no control characters): the board and every page refuse one that does not, so
  a program that reads the board's `/ads` can rely on that, though it should still escape what it shows. A new member goes in
  that list first, and a provider posts it once the board and the pages know it.
- **A board.** The ads are posted to a small board, which also carries requests and answers: a request is sealed to the
  provider's gateway key and an answer to the request's one-time key (the private route's sealing, `dapp/sealed-request.js`),
  and only the provider the request was for can post its answer. The board can drop or delay a message and can read, change
  or answer none. The requests are the ones of the HTTP API, so a provider in a browser tab, which cannot serve a request,
  answers what a daemon does. A provider that serves HTTP can be listed directly as well.
- **A choice.** The page asks every provider that can take the amount for a quote, shows the best, and asks the next best
  when the first cannot hold the payout.
- **A split.** When no one provider takes the amount whole but the providers that take any TAC hold it between them, the fast page splits
  it (`dapp/fast/sweep.js`, `sweepOffer` and `startSweep` in `dapp/fast/wire.js`, `sweep` in `dapp/fastbridge-client.js`): at most four parts,
  planned for the least fee kept (each provider gives its least and the cheapest rate is filled first; a part costs a small fixed amount in the
  ranking, so a plan with fewer parts wins when it costs almost the same). Each part is a whole swap of its own, quoted by its own provider for its own
  amount, locked from notes of its own with its own refund, so one that stops costs the others nothing. Every part's payout is held by its
  provider before the first lock is built, so a provider that cannot hold its share is found out while the TAC is still in hand and nothing has
  been sent; the page then plans the split again without it. The parts are then locked one at a time, each leaving alone the fee coins the parts
  before it spent (`feeInputs` on each swap's record). A part that cannot be started after another has been leaves that one under way, and the page
  says how much was not. Each part is listed as "Part n of m" (`sweep` on the record). A lock spends notes whole and what is left of one comes back
  unconfirmed, so a split needs a note for each part (the page says so when the key's TAC is in too few) and a confirmed fee coin for each lock.
- **A wait.** When no provider online takes the amount, and it cannot be split either, the page keeps a want for the key in the browser and posts it to the
  boards, signed by a key made for it alone, for up to a day. Providers see what is waiting (the provider panel, and an alert in
  the daemon); the holder is told on `/fast/`, and on the front page once, when a provider can take it. A want moves nothing.
  A want may also name the most its holder will pay, `maxFeeBps` (what the provider keeps, its rate and its flat part together, as hundredths of a percent
  of the amount; whole numbers from 0 to 10000, the page asks for 0 to 90%). The field is optional and is signed with the rest, so no one on the way can
  change it; a want that names none is the want it was before prices, byte for byte, and any fee the page quotes will do. The price is the demand a
  provider sees: the panel shows it beside the size and counts a want as one this key can take only when the fee it would keep is within it ("N more at a lower
  fee" says how many it would take at a lower one), and the daemon's alert says what they pay at most and how many its own fee meets. The holder is told
  only of a provider that keeps no more than the price (`meetsPrice`, `dapp/fastbridge-board.js`, the one judgement every page and the daemon use; it
  is the provider's own sum, `feeOf`, so a want is judged as the quote will be), and the page says when every provider that could take it asks more.
  A board needs no change for prices: it keeps a want as it came, and a reader that does not know the field leaves it out.
- **Depth.** `/fast/` has a section, closed until opened and needing no key, that lays the providers out as a ladder (`dapp/fast/ladder.js`): what each
  size costs, from the least any provider takes through round sizes (10, 30, 100, 300, 1,000 TAC and on) to the most that can be had now, as the page would
  bridge it. A provider's fee is a rate and a flat part, so the cost of a size is a curve and the cheapest provider changes with it; a size one provider
  takes whole goes to the cheapest of those that do, and a size none takes whole is split (the row says across whom), so the ladder shows what the page
  will do and not a cheaper split it would not. Below it, what is waiting for a provider, grouped by the price it will pay (those that name none first, then
  the highest price down), read from the boards when the section opens and each minute while it stays open. It is a view of what the quotes will say, not a
  book that matches anything: a bridge still runs by asking a provider for a quote.

A provider in a page is for modest amounts: it answers requests and takes the Bitcoin while the page is open, and swaps that
are open when the page closes are tended again the next time the key is opened. A provider that is a process (`fastbridge-lp/`)
keeps them tended without a page.

**Which notes a provider can take.** A lock's notes need only be valid Tacit notes, the validator's verdict, and that includes a
note made by an exit from the Bitcoin shielded pool (`T_BTC_SPEND`, opcode 0x6d). Such a note cannot be bridged home by burning
it: the burn's proof follows transfers back to the etch and does not follow a history through the pool. TAC a provider takes this
way stays on Bitcoin, where it can be traded. A provider that rebalances by bridging home screens locks with the regular
bridge's own trace (`POST /reflection/burndep/trace` answers a note like this with "opcode 0x6d") and refuses such a lock after it is
on Bitcoin, when its fees are spent and its TAC waits out the timelock. The reference provider takes any TAC the validator accepts, and says so:
its `/info` and its signed ad carry `anyTac: true`. A provider that says nothing of it is taken to screen. A provider run from the
`/fast/` page has a switch for it ("Take TAC that came out of the shielded pool", on by default): switched off, it leaves `anyTac` out
of its terms and refuses a lock that spends a note the bridge's proof cannot follow, before it takes the lock (`policy.screen` in
`dapp/fastbridge-el.js`, built from the same check the page uses). The LP daemon has no such switch: it takes any TAC and says so.

The holder never picks a kind of TAC. The page sends each lock to the best provider that takes what it must spend (`begin` in
`dapp/fast/wire.js`). Notes the proof follows go to any provider; a provider that screens is given only such notes, looked at before
the lock is built with the trace (`lineage` in `dapp/burndep-ux.js`; a note the reflection tracks needs no trace, and a trace that
cannot be read stops the lock rather than guess). Notes it cannot follow (a pool or farm trade, an exit from the shielded pool, TAC
that came over from Ethereum) go only to a provider that takes any TAC, and the page passes over a better quote from a provider that
screens for one that does. When no provider online takes what must be spent, the page says so and locks nothing. A history longer
than the proof folds (255 transfers) is not looked at this way: the trace's verdict on it is a limit and not a refusal, and whether a
provider takes it is the provider's rule. The Bridge tab offers the fast bridge for a note the regular bridge cannot follow when a
provider online takes any TAC.

## On the front page

The Bridge tab's way in for TAC from Bitcoin prefers the fast bridge: when a note is picked, the tab asks the providers there are
(`dapp/fast/lp.json`, the boards) whether one takes that amount now. If one does, the tab quotes the bridge through the best of them
(`dapp/fast/route.js`): what arrives, the provider's fee, the Bitcoin cost (the lock is built and signed as a dry run, so an address that
cannot pay for it is told before the press), about how long it takes, and what happens if the provider stops. The first press says that and
locks nothing; the same press again begins the bridge with exactly the note picked. The regular bridge (a burn and the reflection, a few
hours, no provider fee) stays one press away under the receipt, and is the way when no provider takes the size, with the reason in its
receipt. The steps of a bridge through a provider are taken while any page of the site is open with the key (one tab at a time holds the
lock), and a bridge that ends is said once. `?fast=0` turns the preference off in a browser (`?fast=1` on again).

## Rules that keep a swap whole

- The counterparty's Bitcoin claim key is fixed before `t` exists, and the lock is built to that key.
- Each swap has exactly one Ethereum lock, and no two locks share an `L`: the claim kernel is over `(L, O)`. The
  Ethereum locker derives the blinding of `L` from its seed, the swap id and the whole adaptor point. It computes the
  Ethereum deadline once, from the block time at which the Bitcoin lock reached its confirmations, and stores it with the
  swap. A lock that is stored is sent from its stored bytes; a lock that may already be in the pool is looked up by its
  leaf before anything new is built; a lock that is found too late to answer is still watched and refunded. The record
  of an open swap is the safety state of the Ethereum locker and is kept durably and backed up. An offer that reaches
  the Ethereum locker long after its lock confirmed is not answered, which bounds what a lost record can lead to.
- The Ethereum locker takes only what it can lock. A quote checks its inventory and holds nothing; a reservation holds the
  payout when the user commits, before it locks any Bitcoin, and is extended once the lock is on the network and held
  through its confirmation. An offer whose payout is not held is held at that moment or declined. A provider that is out of
  inventory is therefore found out while the user's TAC is still in hand.
- Steps of one swap run one at a time, so overlapping ticks never build the same transaction twice.
- The Ethereum locker answers an offer only for a lock with a confirmation (a lock in the mempool can be replaced), checks the outpoint's
  shape and the amounts against the quote before it asks any explorer, and ends a swap whose lock does not reach its confirmations in time.
- A lock that is built again (the relay lost the job, or said it failed) is built from the note the first try used, so that if the first lands
  after all the second cannot: two locks of one swap would insert one leaf twice and strand a note. A note no longer held is waited for, not
  replaced, since the pool then shows the first lock by its leaf.
- What a settle did is read only from a settle the pool or its relayer was called with. Bytes that look like a settle inside the calldata of
  another contract's call are whatever their sender wrote.
- A stored take or refund whose funding coin was spent elsewhere is built again once it has had time to spread.
- A provider holds a payout for a swap, not for a quote: an offer is held at its arrival, under the lock that checks capacity, so two offers
  arriving together cannot both be given what is left for one. A reservation is extended once, by a transaction that pays the take, and one
  transaction stands for one quote.
- A lock is made from a pool note of exactly the amount. When there is none, one is cut from a larger note, once, and
  the tries that follow are spaced by growing waits, since each reads the wallet's notes.
- No claim is built with less than `minClaimSecs` left before the deadline: a claim that is sent and misses the
  deadline still publishes `t`.
- Time on Ethereum is the latest block's timestamp. The Ethereum locker refunds only after the deadline plus a margin,
  and looks for a claim again before every refund step, so a claim that lands near the deadline still opens the
  Bitcoin lock.
- Once the Bitcoin timelock has run, the Bitcoin locker takes its note back from any waiting phase, so a claim job
  that never answers or an offer that cannot be read does not hold it.
- The Ethereum locker signs its take over the sats value the lock output really carries, read from the transaction.
- Every field of an offer is checked for shape before it is used; a field that does not parse is refused with a reason.
- The pre-signature nonce binds the excess, `(L, O)`, the full compressed `T` and the lock leaf.
- Every record is stored before the step that sends it, and the step is resumed from the stored bytes.

## Windows

| | default |
|---|---|
| Bitcoin refund timelock | 144 blocks |
| Ethereum lock window | 4 h from the block that confirmed the Bitcoin lock, rounded up to 10 min |
| Minimum time left to claim | 1 h |
| Offers answered | up to 1 h after the lock's first confirmation (`maxOfferAgeSecs`); the reference provider allows 2 h, since a lock needing three confirmations can have its third after an hour when blocks are slow |
| Slack between the Ethereum deadline and the opening of the Bitcoin refund | 2 h |
| Confirmations before the LP locks | policy by amount (1 for small, more for large) |

`checkEvmDeadline` and `btcRefundOpensAt` in `dapp/adaptor-xswap.js` hold the arithmetic: the Bitcoin refund must open
at least the slack after the Ethereum deadline, and the Ethereum locker needs time to see `z` and get its Bitcoin
claim mined before then.

## Proving the claim

The claim's proof is made by someone who sees `z` before the claim lands. The claimer therefore chooses its prover:
its own machine, its own credit on a prover network, or a relay that is not the LP. Adaptor jobs are not offered to the
open proof board for the same reason. `adaptorlock` and `adaptorclaim` are expiring job types in the relay, so a relay
that is paused or held skips a job whose deadline has passed instead of sending it.

## Without a provider: TAC made ready

A holder can also skip the provider. One Bitcoin transaction binds TAC to the pool (`T_CXFER_BOUND`, 0x39): the notes it makes
sit at the key's Taproot address, keyed to it, with blindings from the key's own change channel, so the key alone finds and
opens them again. Once the reflection has folded that transaction (24 blocks, then its proof), each bound note moves into the
pool by the fast lane (SPEC §6.3) in one settle: a transfer whose input is proven in the reflected Bitcoin root and absent from
the reflected spent set, signed by the note's Taproot key. The relay settles it for a fee taken from the note, so no ETH is
needed. The wait is paid once, when the TAC is made ready, not when it moves.

- `dapp/btc-bind.js`: the bind (`bindTransfer`, at most 8 notes of chosen sizes), `openBoundNote`, and `fastLaneNote`, which asks
  `POST /reflection/note-witness` (leaves and nullifiers) and checks its roots against the pool's (`knownBitcoinRoot`, slot 78,
  and `knownBitcoinSpentRoot`, slot 79) before anything is proven; a settle against any other spent root reverts.
- `dapp/fast/wire.js` `openBound` and `dapp/fast/bound.js`: the "Ready for Ethereum" panel on `/fast/`, unlisted while it is
  new (only `/fast/#ready` shows it), 10 to 1,000 TAC a bind. A bind spends the key's tracked TAC at its trading address and,
  where they are, the TAC that came back from Ethereum (cross-out mints at its Taproot address, spent by key path).
- Rules that keep it whole: a bound note is never a lot (a purchase refuses it), since its holder could still move it to Ethereum
  and void the buyer's side until the reflection passes the spend; a note bound to a pool the wallet cannot read is pending; the
  Bitcoin shielded pool's replay refuses any input whose history holds a bound note. A transfer out of a bound note is pending
  until the reflection passes its block, so a provider's lock check already refuses a lock that spends one too early.
- A bridge to Bitcoin can arrive ready (`crossout-ux.js` `start({ ready })`, the front page's "Arrive ready to come back fast",
  offered and ticked by default in a browser that has opened `/fast/#ready`, unless the holder last unticked it). It arrives when
  its mint is credited, like any bridge; then, under the open key, the page's bridge tick binds what it minted where it landed
  (`bindNow`, key path at the Taproot address, a failure kept as `bindError` and rested), so the TAC is ready about four hours
  later with no step of the holder's. The pool and guests are unchanged: a cross-out still mints an ordinary note.
- "Use on Bitcoin" turns a bound note back into ordinary TAC at the trading address (`unbindTransfer`, a plain transfer by key
  path, opened by the wallet's own change channel), usable on Bitcoin once the reflection passes it.
- Limits that stay, the pool and guests being kept as they are: the fast lane's signature has no deadline, a bound note names one
  pool deployment, and a fast-lane spend made while a reflection proof is out makes that proof stale (it is proven again). Binds
  are kept small (10 to 1,000 TAC) for that reason.

## Code

| | |
|---|---|
| `dapp/adaptor-signature.js` | pre-signature, completion and extraction of the claim kernel |
| `dapp/adaptor-btc-lock.js` | the Taproot lock, its key-path secret and refund leaf |
| `dapp/adaptor-xswap.js` | swap secrets, offers and their checks, windows, recovery hint |
| `dapp/adaptor-btc-tx.js` | the lock, claim and refund transactions as signed commit/reveal pairs |
| `dapp/confidential-adaptor.js` | the `OP_ADAPTOR_LOCK` / `_CLAIM` / `_REFUND` witnesses |
| `dapp/confidential-lock-scan.js` | `decodePublicValuesAdaptorFields`: what a settle locked, spent and revealed |
| `dapp/fastbridge-bl.js` | the Bitcoin locker's state machine |
| `dapp/fastbridge-el.js` | the Ethereum locker's state machine |
| `dapp/fastbridge-evm.js` | the pool side of both machines on the pool wallet module: time, the lock set, who claimed, the lock, claim and refund ops, sending them through the relay |
| `dapp/fastbridge-http.js` | the user's side of a provider's API: the terms, a quote, a reservation, the offer, the pool lock's offer, over HTTP or any other transport |
| `dapp/fastbridge-provider.js` | a provider's engine: its quotes, what it can take, reservations and the handler of a user's requests, over the Ethereum-locker machine; one module for a page and a process |
| `dapp/fastbridge-reverse-provider.js` | a provider's reverse side (Ethereum to Bitcoin): its quotes and routes (`/reverse/...`) over the Bitcoin-locker machine, from a Bitcoin address of its own, with the sends at once and the TAC out at once bounded |
| `dapp/fastbridge-reverse-client.js` | the user's side of the reverse direction: the quote checked before it is shown, the Ethereum-locker machine, and the passes that fetch the provider's lock offer and post the pool offer back |
| `dapp/fastbridge-board.js` | the board's rules: signed ads, sealed requests and answers, bounded queues |
| `dapp/fastbridge-board-client.js` | a board reached over HTTP |
| `dapp/fastbridge-mailbox.js` | requests sealed to a provider and carried by a board: the user's counter, the provider's mailbox, its ad |
| `dapp/fastbridge-btc.js` | the Bitcoin side of either machine on esplora explorers, shared by the page and the LP |
| `dapp/fastbridge-client.js` | the user's side as a whole: terms and quote checked before they are shown, the notes to lock, the machine over a store, the words for each phase, a lock found again from the key |
| `dapp/fast/route.js` | the front page's way in: whether a provider takes a note's size, the quote, the lock's cost, the bridge, and the words |
| `dapp/fast/` | the bridge page at `/fast/`: the wiring to a Tacit key and tacit.js (`wire.js`), the page's logic for bridging (`ui.js`) and for providing (`provide.js`), the providers and boards it knows (`lp.json`) |
| `fastbridge-lp/` | the LP as a process: the HTTP API, the Ethereum locker over a durable store, the explorer adapter (see its README) |

Each machine takes its chain access as arguments (`ctx`, documented in its header), keeps one JSON record per swap,
and advances with `step(record)`.

## A price for a history the proof cannot follow (prototype, not live)

A provider that screens refuses a note whose history the bridge's proof cannot follow (a pool or farm trade, an exit from the shielded pool), because it
rebalances by bridging home and could not bridge that note back. It may still take such a note for a price: `lineageBps` in its terms, a rate on the amount
kept on top of its fee. A provider that takes any TAC (`anyTac`) needs none, and says nothing of it.

There are two classes of stuck TAC, and the price is by class (`dapp/fastbridge-stuck.js`):

| class | the note | extra fee |
|---|---|---|
| clean | tracked, or traced within 255 transfers | none |
| long | more than 255 transfers behind it, splits included | 7.50% with the default model |
| exit | out of the shielded pool (`0x6d`), or a history the tracer could not follow home | 25.00% with the default model |

A lock is priced by its worst note. The default rates are the expected haircut plus a 25% margin: a long history is sold rather than bridged half the
time at 12% off, and an exit 80% of the time at 25% off. A provider may ask for more, in its own config (`longBps`, or a `stuck.model` of its own). It may
not ask for less: a price under the floor is no price, and the class is refused. The `lineageBps` in the signed ad is read as the exit rate, so no new ad
member is needed; the long rate is the floor unless the provider raises it. The extra fee is rounded up.

A quote names the class it pays for in a sealed version byte: `03` for long, `04` for exit, `02` for the older generic price. The byte is under the MAC,
so a long price cannot be passed off as an exit price, or the reverse. An exit price covers a long history; a long price does not cover a pool exit.
A note whose history could not be read is still refused at any price.

A provider that screens also keeps its own exposure limit: `stuckCapBps`, 10% of its lendable inventory by default, configurable from 0.01% to 90%.
The amount it already holds in class-priced open swaps is read from its own store before each new take. A lock that would cross the cap is declined;
a cap with no readable inventory is declined with `retry`. The front page judges a class-priced quote on the fee without the haircut part, so the price
shows as "Why more" instead of being hidden behind the tab's 5% warning.

- **Terms and ad.** `lineageBps` (an integer, 1 to 10000) is in the signed ad and `/info` of a provider that screens and names a price; `termsOf` reads it
  as `terms.lineageBps` (null otherwise). It is an ad member (`AD_MEMBERS`), so a page that does not know it does not list that provider: see Rollout.
- **Quote.** `POST /quote { amount, lineage: true }` answers a quote priced with the rate on top, sealed as version `02` (the version byte is under the MAC,
  so a plain quote cannot be turned into one that passes the screen). A provider with no rate refuses to quote it.
- **Screen.** A lock for a version-02 quote is let through for a note the proof cannot follow (`lineageScreen(inputs, { lineage })`); a note that could not
  be read still asks again, so a price never buys a guess.
- **Page.** When every provider turns a history away, the page asks those that name a price for it (`quoteAll(..., { lineage: true })`), shows the quote with
  a line saying why it costs more, and locks as for any quote (`takesAny` is true for a lineage quote). The press asks again at the same kind of price.
- **Rollout.** Ads with an unknown member are hidden from a page that does not know it, so the order is: ship the page and the board's `AD_MEMBERS` first, let
  the cached pages age out (the service worker updates within a visit or two), and only then let providers advertise `lineageBps`. Nothing advertises it yet.
- **Provider setting.** In the `/fast/` provider panel, with "Take TAC that came out of the shielded pool" switched off, an "Extra fee for them, %" field appears (0.01 to 50, two places; blank keeps refusing). It is kept for the key and sent with the start, and the ad and `/info` then carry `lineageBps`. The LP daemon takes any TAC and has no such switch, so it needs none.
- **Not done.** What a provider does with the notes it then holds (they can only be traded on Bitcoin: the notes buyer, or its own book), and the daemon's
  own rebalance of them. A provider that takes them still has to sell them somewhere; this rule prices and limits the take, it does not create a buyer.

## Known limits

- A split goes only to providers that take any TAC (`anyTac`), because a part is not looked at note by note for a history the bridge's proof follows;
  a provider that screens takes whole bridges only. It is on the fast page: the front page's Bridge tab says the fast page can try splitting
  an amount that no one provider takes, and leaves the rest to it. The parts are taken from the largest providers' room as advertised, then quoted
  for real, so a provider that has less than it said is left out and the split planned again (three tries).
- A provider prices as it likes. A bridger's client quotes a fee up to 90% of the amount and flags one over 5% (`highFee`): the fast page
  says so in the receipt and at the first press, and the front page's Bridge tab keeps the regular bridge as its choice and says the fast
  page can still do it (`dapp/fast/fmt.js`, `route.js`). A fee over 90% is not quoted.

- A board is a memory-only relay: it can be filled with junk requests (64 for each provider for ten minutes) and its ad slots with
  throwaway keys. An ad is signed by the claim key only, so a provider whose ad has lapsed can have its gateway key named in an ad of
  someone else's until that one lapses. Both need a change to the ad's format (a gateway signature) and a deploy of the board and the pages
  together; the board's runs now carry an id, so a provider reads again from the start after a board restart.
- The quotes of a provider are kept until two days after they ran out; the file store reads every record for each capacity check.
- The pre-signature is served to anyone who asks after the pool lock is made; a lock that is reorganised away after the provider's
  confirmations (one for the smaller amounts) can be double-spent by its maker. The confirmations policy is the defence.
- The claim's proof is made by the claimer's chosen prover; see "Proving the claim".
- Wants cost nothing to make up: the board takes 30 an hour from one address (`fastbridge-lp/board.mjs`, which needs
  `FB_BOARD_TRUST_PROXY` behind a reverse proxy to tell addresses apart), and a provider's panel lists each by size with how many it can take.
- When the relay is held (it proves but does not send), the pages send each settle from the
  connected Ethereum wallet after 45 s (`fastbridge-evm.js` jobStatus, `fast/wire.js` walletSettle): an open-board job with its proof, and
  an adaptor lock, claim or refund (which never go on the open board) proved again prove-only. The sender's address is public on
  Ethereum, so a bridger who sends its own claim links that address to the claim; the wallet asks first. `tests/fastbridge-fork.mjs` C
  runs a whole swap this way through the settle guest on a fork.
- The device prover does not take the adaptor ops yet (`device-prover.js` DEVICE_TYPES). Nothing in them goes stale while a laptop
  proves (the pool accepts any lock-set root it has known), so adding them is a matter of wiring and a guest run on the device.

## Tests

```
# Node 22
node tests/adaptor-signature.mjs; node tests/adaptor-swap.mjs
node tests/adaptor-xswap.test.mjs          # offers, checks, windows, secrets
node tests/adaptor-btc-lock.test.mjs       # the Bitcoin lock under the real note validator
node tests/adaptor-btc-tx.test.mjs         # the transaction builder: funding, fees, signatures
node tests/fastbridge-sim.test.mjs         # both machines against a simulated Bitcoin and pool: restarts, timeouts, refusals
node tests/fastbridge-lp.test.mjs          # the LP process: API on a socket, quotes, store, explorer adapter, a swap through all of it
node tests/fastbridge-client.test.mjs      # the page's client against the LP service: quotes, a swap, a swap carried on, the refund, recovery from the key
node tests/fastbridge-board.test.mjs       # the board and the mailbox: ads, sealed requests and answers, a whole swap over a board
node tests/fastbridge-ui.test.mjs          # the page's bridging logic on a DOM
node tests/fastbridge-route.test.mjs       # the front page's way in: the rule for a provider, the receipt and the words
node tests/fastbridge-evm-notes.test.mjs   # the pool adapter's choice of note, and the claim read only from the pool's own settles
node tests/fastbridge-provide.test.mjs     # the page's provider panel on a DOM
node tests/fastbridge-wire.test.mjs        # the page's wiring on the real tacit.js
PLAYWRIGHT=<path> node tests/fastbridge-page.mjs   # the page in a browser, under its content-security policy
FORK=<rpc> EXEC=<exec-stdin> node tests/fastbridge-fork.mjs   # the Ethereum side on a mainnet fork of the live pool
HARNESS=contracts/sp1/confidential/harnesses/target/release node tests/fast-lane-e2e.test.mjs   # the real settle guest
```

`HARNESS` is a directory holding `exec-adaptor{lock,claim,refund}` built from `contracts/sp1/confidential/harnesses`
with `cargo build --release --bin exec-adaptorlock --bin exec-adaptorclaim --bin exec-adaptorrefund`. They embed the
pinned `elf/cxfer-guest`, whose verifying key is the one inside the deployed pool, and write the public values to
`PV_OUT`.

## Status

Live on mainnet: the bridge page (`/fast/`) and the front page's Bridge tab, with providers found through the board named in
`dapp/fast/lp.json`.

Built and tested: the protocol (its messages in both directions, `tests/adaptor-xswap.test.mjs`), the transaction builders,
both role machines, a simulated chain, the full swap Bitcoin to Ethereum against the real settle guest and the real note
validator (`tests/fastbridge-fork.mjs`), the pool adapter, the LP process with its HTTP API, store and explorer adapter,
the board and the mailbox over it, and the bridge page (`/fast/`) with its client, recovery from the key, a choice
among providers, a provider mode for any key, and a browser check. The page reads its board from `dapp/fast/lp.json`.

Ethereum to Bitcoin: the two machines, unchanged and with the roles swapped (the LP the Bitcoin locker, the user the
Ethereum locker), complete a whole swap in the simulated chain, and the LP takes its Bitcoin note back by the timelock when
the user never locks (`tests/fastbridge-reverse.test.mjs`; that chain mirrors the pool's checks in JS). A provider's reverse
service and the user's client over those machines (`tests/fastbridge-reverse-service.test.mjs`, same chain) complete a swap whose
two amounts differ by the provider's fee, refuse what they should (a key that is not a key, an amount out of range or with no TAC
behind it, a quote that is not for the user, a lock by another key), keep a stranger's offer out, survive a provider restart, and
bound what a stream of requests can tie up. Not run for this direction: the real settle guest, and most of the failure cases the
other direction has (a user silent after the provider locks is covered; slow confirmations, a claim that fails to land, a pool lock
refunded after the provider claimed late, dishonest offers are not).

The provider process can run the reverse service (`FB_LP_REVERSE=on`, off by default; `fastbridge-lp/README.md`, "Selling the other way"): it
derives a Bitcoin address of its own from the provider's key, reads the confirmed TAC at that address, bounds the sends at once and the TAC out at once,
answers `/reverse/...` next to the forward routes, and, started with a throwaway key and nothing funded, answers `/reverse/info` (`available: 0`) from that
address, a different one from its main address. It has not been run against a funded address, a real swap, or the real settle guest.

A provider that runs it says so in its ad (a `reverse` member with that direction's terms, signed with the rest, read from `/reverse/info`), and the /fast/ page
(`fast/reverse.js`, wired by `openReverse` in `fast/wire.js`) shows a "Send TAC to Bitcoin" panel only when a listed provider's ad has one: it quotes the cheapest
provider with room, shows what is sent and what arrives on Bitcoin, starts the swap, and tends every provider it has asked (the providers are remembered in this
browser, so a swap that outlasts the page is tended again when it opens). Until a provider is switched on and funded, nothing on the page changes.

Not built: the claim prover's options (the relay that is not the provider, the user's device, a prover network).
