**Stealth withdrawals (ERC-5564 / ERC-6538)**

A Tacit chain exit can go to a one-time address, so the wallet that receives it is not linked to the recipient's public address. This answers the tacit gov proposal "Stealth address withdrawals (ERC-5564) for tacit". Nothing on chain changes.

**Why no contract change.** An exit address is already part of the signed block body (`bodyBytes` in `dapp/tacit-chain-wallet.js`). TacitBlocks credits `owed[to]`, and anyone may call `withdraw(to)`, which the leader does after each landing. A one-time address is just another 20-byte address.

**Sender (wallet).** `dapp/stealth-withdraw.js`
1. The withdraw form takes an `0x` address with "Withdraw to a one-time address" on, or a `st:eth:0x…` meta-address.
2. For an address, the wallet reads ERC-6538 `stealthMetaAddressOf(address, 1)` at `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`. None registered: it says so and does not fall back silently.
3. It derives the one-time address (scheme 1, secp256k1, view tag) and sets it as the exit address (`prepareWithdraw(to, amount, { stealth })`, or `withdrawStealth(input, amount)`).
4. The spend carries `announce: { ephemeralPublicKey, viewTag }` on `POST /spend`. The wallet keeps the same fields, so anyone can send the announcement again.

**Node.** `serve.rs` checks `announce` (33-byte compressed key, 1-byte tag), takes it only with an exit to an address, keeps it with the spend, and hands it to the leader on `/pending` with `exitTo`.

**Leader.** `tacit-leader/announce.mjs`: before `withdraw(to)` for an exit that carried one, it sends `Announcer.announce(1, to, ephemeralPublicKey, metadata)` at `0x55649E01B5Df198D18D95b5cc5051630cfD45564`, metadata = view tag, `0xa9059cbb`, TAC, amount owed (the ERC-5564 ERC-20 convention). A failed announcement fails the payout, which the exit ledger retries; a payout retried later is not announced twice. `ANNOUNCE_EXITS=0` turns it off.

**Receiver.** `scanStealth(logs, { pView, pSpend }, { token: TAC })` over the announcer's scheme 1 logs finds the payment and its one-time key. There is no ETH at that address, so the key signs an ERC-2612 permit (`signPermit`) and the TAC moves on with `sweepWithPermit` (re-shield into the Tacit chain) or TacitGasRelay. Any ERC-5564 wallet or `@ephmoney/stealth-receive` finds it too.

**What it hides and what it does not.** It hides who receives. The amount and time of the exit stay public, so use round amounts and let time pass. The announcement is not bound to the block body: a leader that skips it costs the recipient finding the payment, never the TAC. Scheme 1 is not post-quantum: a future quantum computer could link announcements to a meta-address. ERC-8441 scheme 3 (hybrid ML-KEM-768 + secp256k1, the primitive Tacit already uses for memos) is the planned next step.

**Tests.** `node tests/tacit-stealth-withdraw.test.mjs` (offline; vectors cross-checked with `@ephmoney/stealth-receive` 0.2.0, an independent implementation).
