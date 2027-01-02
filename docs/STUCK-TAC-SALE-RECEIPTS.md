# Reconcile stuck TAC sales after a restart

This is the settlement check for an Option B rebalance loop. An operator lists whole stuck TAC notes on the Bitcoin preauth order book. Lots may sell separately or together. A partial batch means some of its whole notes sold and others did not move. The next step needs to know exactly which sats arrived and are still unspent. A transaction-wide search for a matching payout can assign the same output to multiple lots in a single take. An order disappearing from the book can also mean expiry or removal.

The report rebuilds from saved receipts and the operator's local Bitcoin node. It checks the spent outpoint, the original preauth signature's fingerprint and the seller's key in the witness. The preauth signature commits to the payout at the same index as the sold input, as in Tacit's single and batch take. Each receipt must meet the operator's floor. The report credits each qualifying payout at most once after the configured confirmations, checks its block against the current chain and excludes payouts already spent, including in the mempool. An inconsistent view aborts with a nonzero exit. The checker opens no wallet and uses read-only HTTP queries.

## Run it

Keep the exact full sale record returned by the existing order book. Use the `sale` object from a publish or full fetch response, rather than a slim market view. Keep one receipt per listed outpoint. The receipt retains the note amount and public Bitcoin identifiers but omits the presignature and blinding.

```sh
node tools/fastbridge-lp-stuck-sales.mjs receipt sale.json > receipt.json
node tools/fastbridge-lp-stuck-sales.mjs report manifest.json http://127.0.0.1:3000
```

The manifest has a top-level `config` object and a `receipts` array of receipt objects. Configure `genesis` as the node's genesis block hash, `sellerPub` as the seller's compressed Bitcoin pubkey, `payoutScript` as the exact provider-controlled payout script in hex, `floorSatsPerTac` as a positive integer string in sats per whole TAC, and `confirmations` as an integer from 1 to 144. Keep the original floor and trusted receipts together. Use a separate manifest for a new floor or wallet. The report accepts up to 256 lots per manifest.

`confirmedSats` counts all confirmed matches, and `unspentSats` counts the subset currently unspent. The per-lot entries give exact payout outpoints and distinguish pending confirmations, a different spend, and unspent source notes. An unspent source says only that the node has not seen a spend. Book cancellation alone does not revoke a published presignature. Any spending process must recheck and reserve its inputs independently. The report excludes funds still on Bitcoin from Ethereum capacity.

## Capacity example

All cases start with 10,000 lendable TAC. Each bridge takes 100 TAC and lends 99.70 TAC. Eight of the first 100 receipts are assumed stuck. Clean notes return in full. The model sells a settled stuck lot at 180 sats per TAC, budgets 400 sats for trading costs, buys verified bridgeable TAC at 200 sats per TAC and deducts 1 TAC for bridging. A completed recovery adds 87 lendable TAC. The recovery columns assume a separate buyer and bridge-home process actually complete those mints.

| Bridges | No recovery, lendable TAC | Up to four recovered, lendable TAC | Every stuck lot recovered, lendable TAC |
| ---: | ---: | ---: | ---: |
| 10 | 9,903.00 | 9,990.00 | 9,990.00 |
| 50 | 9,615.00 | 9,963.00 | 9,963.00 |
| 100 | 9,230.00 | 9,578.00 | 9,926.00 |

After 100 bridges, unrecovered stuck inventory is 800, 400 or 0 TAC in the three cases. Run `node tests/fastbridge-lp-stuck-sale-model.mjs` to reproduce the table. Prices, fill rate and fees are scenario assumptions.

## Risks and test coverage

The checker trusts the manifest and local Esplora view. Reorgs and mempool changes can invalidate a report after it is emitted. It handles preauth listings only and does not publish orders, price bids, buy replacement TAC, or sign a regular bridge transaction. It is a companion to a rebalance loop. Offline tests cover same-price batch outputs, partial batches across restart, unrelated spends, prior payout spends, confirmation and reorg checks, and the CLI against a local Esplora-shaped fixture. No Signet, fork, live trade or live mint was run.
