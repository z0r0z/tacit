# Stuck TAC, type A: a desk whose refunds stay tracked

The Bitcoin-to-Bitcoin swap desk (`btcswap-desk/`, `dapp/btcswap*.js`) swaps a holder's stuck TAC (a pool exit, a history over the limit) for TAC the
bridge's proof follows. It has one way to lose tracked TAC without losing any coins: when a holder stops after the desk has locked, the desk refunds
its lock by **script path** once `csvDesk` passes, and a script-path spend does not bind its outputs, so the proof stops following that TAC
(`unbound-destination`). Every desk entry so far lists this as an open risk. This change closes it without a new proof rule, verifying key or contract.

## The change

Before it broadcasts its lock, the desk builds its refund as a **key-path** spend of the joint lock. The lock input's `nSequence` is set to
`csvDesk`, a BIP68 relative timelock on the input instead of in the script. The holder co-signs it with MuSig2. The desk locks only once it
holds the whole signed refund.

- If the holder claims, as it normally does, the refund is never sent. Its input is spent, so it can never confirm.
- If the holder goes silent, the desk broadcasts the refund after `csvDesk`. It is a one-signature key-path spend, which binds every output
  (`cxfer-core bitcoin.rs note_spends_bind_outputs`), so the refunded TAC stays tracked.

Why the proof allows it today: the guest checks only the shape of the spend's witness (1 item, a 64-byte Schnorr signature, or SIGHASH_ALL). It
never reads `nSequence`. Bitcoin enforces BIP68 on every input of a version 2 transaction, key-path inputs included.

## Protocol

1. The holder's `/offer` carries `refund: "keypath"` (new, optional; `dapp/btcswap-holder.js` sends it by default).
2. The desk builds its lock but does not broadcast it (the reveal's txid is already final), builds the refund (`adaptor-btc-tx
   jointRefundTransfer`), and enters phase `presigning`. `GET /swap/<id>` then carries `refundAsk`: the unsigned refund, its prevouts, the
   desk's MuSig2 key, timelock and nonce.
3. The holder checks it (`btcswap.checkRefundAsk`): it spends only the joint lock these keys make, its lock input carries the timelock, and the
   message is that input's key-path sighash. The holder then posts its nonce and half to `POST /swap/<id>/refund-sign`, signed by its key like
   `/nonce` and `/sign`.
4. The desk verifies the half, completes and verifies the signature, stores the signed refund, wipes its nonce, and only then locks. The desk's
   half never leaves the desk. A holder that does not sign within `presignWaitSecs` costs nothing: the desk aborts with nothing locked.

## Safe by default

- **Fee fixed at signing.** The refund is signed at `refundFeeMultiplier` (default 2) times the day's rate. It pays an anchor output
  (`refundAnchorSats`, default 10,000 sats, back to the desk) that a child can spend to bump it (`childSats`).
- **Reserved coins.** The coins the refund's commit spends are held back from every other build until the swap ends (`freeSats`).
- **Fallback.** If no explorer takes the pre-signed refund within `keyPathRefundGraceBlocks` (default 6) of the timelock, the desk alerts and
  refunds by script path, as today.
- **Compatible both ways.** A holder that does not offer it, or a desk with `keyPathRefund: false`, runs the swap exactly as before. Quote
  and ad fields are unchanged. The new fields are optional.
- **Nothing new to steal.** The refund pays the desk its own TAC, after the same timelock as the leaf. The holder gives up nothing by signing it.

## Numbers

A model, printed by `node tests/btcswap-keypath-refund-numbers.mjs`. The desk starts with 100,000 tracked TAC; each swap is 1,000 TAC at the
example fee (30 bps + 1 TAC). The last column is the tracked TAC kept by key-path refunds.

| swaps | silent holders | key-path fallback | tracked left, script refund | tracked left, key-path refund | kept |
|---|---|---|---|---|---|
| 20 | 5% | 0% | 80,080 | 81,076 | 996 |
| 100 | 1% | 0% | 400 | 1,396 | 996 |
| 100 | 5% | 0% | 400 | 5,380 | 4,980 |
| 100 | 10% | 0% | 400 | 10,360 | 9,960 |
| 100 | 5% | 10% | 400 | 4,882 | 4,482 |

## Tests

- `tests/btcswap-keypath-refund.test.mjs`: 8 checks on the simulated chain:
  - a silent holder leads to a key-path refund that is timelocked, valid and anchored;
  - the whole swap, where the refund is never sent;
  - reserved coins;
  - an older holder, and an older desk;
  - a holder that never signs;
  - forged and second halves, and a tampered ask;
  - the fallback to the script path.
- `tests/btcswap-keypath-refund-reflect.test.mjs`: the reflection fold. A key-path refund stays live; a script refund does not; a claim first
  leaves the refund nothing.
- `tests/btcswap-keypath-refund-regtest.mjs`: local Bitcoin Core 29.1 regtest (`BITCOIN_BIN=...`).
  - The build's own commit/reveal transactions are accepted at 144 blocks, not 143. A claim first leaves the refund `missing-inputs`.
  - The confirmed bytes, folded, stay tracked.
- The existing `tests/btcswap-sim.test.mjs` (10) and `tests/btcswap-reflect.test.mjs` still pass. In the sim, the new flow is on by default.

## Not tested

- The pinned SP1 reflection guest ELF was not executed. What was run instead: the JS mirror of the fold, and the guest's own Rust rule
  (`note_spends_bind_outputs`) on the raw transactions, natively.
- Public signet: the public faucets were behind a Cloudflare bot challenge or down (signetfaucet.com HTTP 522) on 29 Nov 2026, so the chain part
  ran on local regtest.
- An automatic CPFP bump. The anchor output makes a bump possible, but the desk does not send one by itself yet.
- A desk running live, and real holders' pages, in a browser.
