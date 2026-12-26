# Stuck TAC: a rebalance loop with two ways home (option B)

**What it does.** A provider that takes any TAC ends up with notes the regular bridge cannot carry. This loop runs inside `fastbridge-lp`, sells those notes on the order
book at or above a floor, and brings the proceeds back as private TAC the provider can lend again, by whichever way is cheaper now:

1. it buys a lot the bridge's own check says it can carry, and bridges it home; or
2. it swaps the bitcoin for private ETH with a Bitcoin-for-ETH provider on the boards, and that ETH for private TAC in the pool.

**Why two.** On 2026-12-18 every lot under 5,000 sats on the book was itself stuck (49 asks read, the source transactions of the cheap ones traced: all pool exits), so a
loop that can only buy on the book sells and then holds bitcoin. The second way needs no lot and no bridge. Read from the contracts the same day, 1,000,000 sats came to
339.5 TAC, 2,945 sats each with the provider's and the pool's fees in. Asked again on 2026-12-19 (live quotes, see "Tested on live networks"), 1,000,000 sats came to
332.6 TAC, 3,006 sats each.

**Where it is.** `lib/stuck.mjs` (the decisions; no chain, key or network), `lib/stuck-live.mjs` (notes, order book, bridge), `lib/stuck-eth.mjs` (the way through ETH), `lib/page-imports.mjs`
(lets the wallet's private route load in Node; without it every purchase is refused), a few lines of `server.mjs`. It uses the pages' own code for every signature: `tacit.js`, `bridge-in.js`, `fastbridge-pair.js`, `ux.route`. No new dependency, contract, message or ad field.

**It refuses no bridger, and traces nothing it took.** The daemon still takes any TAC, as its ad says. The loop tells what a held note is by itself: from the bridge's public list of the notes its
proof follows (`/reflection/dump`, read whole, so no note is named), and from the transactions the daemon already read when it took the lock (did the lock spend a pool exit?). The bridge's own
check (`checkNote` in `dapp/bridge-in.js`, which reads a history) is asked only about lots others have for sale, and about a lot once bought, to bridge it home.

**What it does not sell.** Those two sources cannot tell a history over the limit, or an exit further back, from an old note the bridge could still carry. Such a note is kept, with one alert,
unless the config says `"sellUntracked": true`.

**What others can see.** A sale is public and names its note and the provider's key. When the loop lists or buys, the wallet module also reads the provider's address and listed notes through the
Tacit API, which sees the host's IP. Until then the loop names no held note to it.

## Limits it keeps

- Off unless `stuck` says so; `floor` and `ceiling` must be set. No sale is signed under the floor; neither way home goes over the ceiling, fees counted, and the pool
  enforces that for the private swap (`minOut`).
- It spends only what its confirmed sales brought in, at most `maxBuySats` a time and `maxBuyPerDaySats` a day, one way at a time. Sold, offered and in-flight sats together
  stay under `maxHeldSats`.
- Each send is written down first and read back from the chain, so a restart neither repeats nor loses one.

## Numbers

`node tests/fastbridge-lp-stuck-numbers.mjs`: 5,000 TAC to start, 100 TAC a bridge every two hours, 60% of takes stuck, sales at about 1,800 sats.

| After 100 bridges | Served | TAC it can lend | Stuck TAC | Sats held |
|---|---|---|---|---|
| without the loop | 97 | 0 | 5,000 | 0 |
| today's book, buying lots only | 97 | 0 | 3,900 | 1,978,900 |
| today's book, both ways | 100 | 2,815 | 0 | 0 |
| the same, sales five times slower | 100 | 669 | 3,700 | 0 |
| bridgeable lots at 2,100 to 2,250 sats | 100 | 4,000 | 0 | 464,800 |

The stuck notes here are all ones the loop sells: pool exits, or any with `sellUntracked` on. How fast stuck TAC sells is an assumption, and it decides the result. The book and bridge in this model are stand-ins.

## Risks

- The haircut: sold at 1,800 and home at about 3,000 is about 60% back. The loop keeps a provider lending; it does not make stuck TAC worth more. A provider should charge for it.
- A signed sale cannot be taken back, only hidden, until its note moves.
- The way through ETH needs a Bitcoin-for-ETH provider online. If it does not lock, the sats come back after the timelock (144 blocks, about a day), less fees.
- A provider on the board can quote far under the market. On 2026-12-19 one did (about 97% under). The swap page's client marks any quote more than 3% under the
  market as blocked (`maxWorseBps`), and the loop then starts nothing.
- If TAC passes the ceiling mid-swap, the ETH waits in the private balance.
- `tacit.js` reads the key's whole history before a purchase on the book and gives up past about 1,000 transactions. Such an address can still use the way through ETH.
- A purchase needs the wallet's private route (Tacit's forwarders) to answer. While it does not, nothing is bought, an alert says so, and it is tried again.
- It cannot run beside the reverse side, which puts the wallet module on another key.

## Tested on live networks

**Signet, 2026-12-19** (`tests/fastbridge-lp-stuck-signet.mjs`). Real sales on signet's real order book, bought by a second throwaway key, and a real purchase by the loop.
All six checks passed:

- every note sold paid the provider its floor or more (two notes, 1,260 sats each, floor 1,080; sales `541e7bbf…7b36` and `59b82a72…61fb`)
- the loop counted what the chain paid, and no more (2,520 sats both)
- the provider holds the lot it bought (`b2fc9c87…6566`, 18 TAC)
- the trader was paid the price that was asked (1,350 sats)
- it was paid for from sales only (1,350 sats out of 2,520, with the 1,000 sat fee reserve untouched)
- the cheaper lot the bridge "cannot carry" was never touched

It then offered the lot it bought again. The test token was made in block 335813 (`37902b67…6fa2`). The bridge keeps no state for signet, so which notes are stuck and the
bridge home were stand-ins, and the way through ETH was not part of this run.

**Mainnet quotes, 2026-12-19** (read only: no key, nothing reserved, locked or signed). The swap page's own clients were used to read the board, ask each Bitcoin-for-ETH provider
for a quote, and price the ETH into TAC at the pool now, the relay's fee counted. Three providers offered Bitcoin for ETH. Against the market (29.99 ETH per BTC, three
sources):

| Provider | Sats | ETH quoted | vs market | TAC after the pool | Sats per TAC |
|---|---|---|---|---|---|
| `028bfd49…` (25,000 to 1,000,000 sats) | 100,000 | 0.02981 | −0.6% | 33.0 | 3,029 |
| `028bfd49…` | 1,000,000 | 0.29916 | −0.2% | 332.6 | 3,006 |
| `0339aa4d…` (50,000 to 150,000 sats) | 100,000 | 0.02951 | −1.6% | 32.7 | 3,057 |
| `034bc299…` (300,000 to 2,000,000 sats) | 300,000 | 0.00279 | −96.9% | (past the client's 3% limit) | |

Sats per TAC is before the lock's Bitcoin fee (1 to 2 sat/vB that day). Every quote asked a 144-block timelock.

## Not tested

- Nothing has run on mainnet. The way through ETH has been quoted live (above) but never locked, claimed or swapped: those steps are tested only against simulated parts.
- On signet, which notes are stuck and the bridge home are stand-ins (the bridge keeps no state for signet).
- After the signet run, how the daemon tells what a held note is and how it asks about a lot were changed, and a listing without the data that check needs is now passed over. All tested offline only.
- How many of a real provider's notes would be kept as unclear was not measured.
- Simulated: Bitcoin and the order book's service (every signature is checked), the pool's private swap and relay, and the Ethereum side of the bridge (a recorded burn counts as minted).
- The buyer's check of a lot's whole history is skipped in the full-cycle test.
