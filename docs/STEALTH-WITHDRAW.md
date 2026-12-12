**Stealth withdrawals (ERC-5564 / ERC-6538)**

A Tacit chain exit can go to a one-time address, so the wallet that receives it is not linked to the recipient's public address. This answers the tacit gov proposal "Stealth address withdrawals (ERC-5564) for tacit". Nothing on chain changes.

**Why no contract change.** An exit address is already part of the signed block body (`bodyBytes` in `dapp/tacit-chain-wallet.js`). TacitBlocks credits `owed[to]`, and anyone may call `withdraw(to)`, which the leader does after each landing. A one-time address is just another 20-byte address.

**Sender (wallet).** `dapp/stealth-withdraw.js`
1. The withdraw form takes an `0x` address with "Withdraw to a one-time address" on, or a `st:eth:0x…` meta-address.
2. For an address, the wallet reads ERC-6538 `stealthMetaAddressOf(address, 1)` at `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`. None registered: it says so and does not fall back silently.
3. It derives the one-time address (scheme 1, secp256k1, view tag) and sets it as the exit address (`prepareWithdraw(to, amount, { stealth })`, or `withdrawStealth(input, amount)`).
4. The spend carries `announce: { ephemeralPublicKey, viewTag }` on `POST /spend`. The wallet keeps the same fields, so anyone can send the announcement again.

**Node.** `serve.rs` checks `announce` (a 33-byte compressed key that is a point on the curve, and a 1-byte tag), takes it only with an exit to an address, keeps it with the spend (so a restart admits it again with it), and hands it to the leader on `/pending` with `exitTo`. A key off the curve is refused: it would send the exit to an address no recipient could ever find.

**Leader.** `tacit-leader/announce.mjs`: before `withdraw(to)` for an exit that carried one, it sends `Announcer.announce(1, to, ephemeralPublicKey, metadata)` at `0x55649E01B5Df198D18D95b5cc5051630cfD45564`, metadata = view tag, `0xa9059cbb`, TAC, amount owed (the ERC-5564 ERC-20 convention). A failed announcement fails the payout, which the exit ledger retries; a payout retried later is not announced twice. `ANNOUNCE_EXITS=0` turns it off.
- The book of announcements is kept in `announce-book.json` next to the archive, written on each change. A restart between a landing and its payout still announces it, and the `sent` mark is written before the payout, so a restart between the two does not announce twice.
- The amount the metadata names is the landed exit's own (read from the block's exit list, for blocks this leader lands and blocks it syncs), not whatever else the address is owed.
- An exit that another leader, or the holder, paid out first is announced on its own (`announceLeft`) once `ANNOUNCE_GRACE_SECS` (120) have passed since its landing, at most three a pass. With `PAY_OUT_EXITS=0` this is how exits are announced at all.
- An entry whose spend never lands is let go after `ANNOUNCE_KEEP_HOURS` (168). Two leaders that both announce the same exit cost a duplicate log, which scanners skip; they never cost TAC.

**Receiver.** `scanStealth(logs, { pView, pSpend }, { token: TAC })` over the announcer's scheme 1 logs finds the payment and its one-time key. Any ERC-5564 wallet finds it too. `dapp/stealth-receive.js` is the receive side the page uses:
- Keys: `stealthKeys(walletPriv)` derives the spending and viewing keys from the Tacit key (HMAC-SHA256 under two fixed labels), so the wallet's one backup covers them. `registerCalldata(meta)` is ERC-6538 `registerKeys(1, meta)`.
- Scan: `scanAnnouncements` reads the Announcer in bounded ranges (halved when a node refuses one) from a cursor the caller keeps, and throws with what it read and where to go on when a node fails.
- TAC with no ETH: `reshieldStealth` builds a shield for the recipient's own Tacit chain notes, and the one-time key signs an ERC-2612 permit for that shield's inbox of exactly the amount plus the leader's sweep fee, under the token's own `DOMAIN_SEPARATOR()`. The shield goes to the leader with `permit` on `POST /spend`, and the leader sends `TacitBlocks.sweepWithPermit` and takes the fee, as for any permit shield. The amount is whole chain units after the fee, with a fifth of the fee held back in case it rises before the leader sends.
- ETH (a Pay pool stealth withdrawal): `sweepEthTx` signs a transaction from the one-time key sending all it holds less its own gas, estimated (a first payment to an empty address can cost far more than 21,000).
- What is kept on the device is the cursor and the payments found, never a private key: `oneTimeKey` derives a one-time key again when it is used.

**Front.** The Send form shows a privacy note while a stealth withdrawal applies (what stays public, and that an 0x address with no registered meta-address gets nothing), with a link to Private receive. Private receive (`dapp/stealth-inbox.js`, loaded only when opened; a link to the page with the hash `private-receive` opens it too) shows the wallet's meta-address with Copy, registers it from the paying address, scans, and lists each payment with what its one-time address holds: TAC has "Move into my Tacit chain balance" (no ETH needed), ETH has a send to an address typed, with a note that this links the two addresses.

**Post-quantum receive.** Where the node says it takes scheme 3 exits (`pqExits` on /state), Private receive also loads `dapp/stealth-receive-pq.js`. It derives the wallet's ERC-8441 keys from the same Tacit key under labels of their own (`tacit/stealth/v1/pq/spend`, `/pq/view`, `/pq/kem-d`, `/pq/kem-z`; the last two are the ML-KEM-768 seed), shows the 1,250-byte scheme 3 meta-address with Copy, registers it with `registerKeys(3, meta)`, scans scheme 3 announcements over the same block range as scheme 1, and moves what they paid the same two ways. A scheme 3 payment is kept with `scheme: 3` and no key; its one-time key is derived again (decapsulation plus the secp256k1 half) when it is used. With scheme 3 off nothing post-quantum is loaded.

**What it hides and what it does not.** It hides who receives. The amount and time of the exit stay public, so use round amounts and let time pass. The announcement is not bound to the block body: a leader that skips it costs the recipient finding the payment, never the TAC. Scheme 1 is not post-quantum: a future quantum computer could link announcements to a meta-address. ERC-8441 scheme 3 (below) is the post-quantum option.

**ETH pools.** `api.withdrawStealth({ to, amount, pq? })` in `dapp/evm-pool-wallet.js` is one withdraw-and-call (router section 7). The call intent (`stealthCallIntent`) pays `amount` wei to the one-time address, then calls `Announcer.announce` with ETH metadata (view tag, `0xeeeeeeee`, `0xee` x 20, amount). Both run from the escrow box in the same transaction, so the announcement's caller is the escrow, not a wallet of the sender's, and the ETH is never at the one-time address unannounced. Relayed by default, or `via: 'self'`. ETH pools only; a token pool refuses it.

**Post-quantum exits (ERC-8441 scheme 3), behind flags.** `dapp/stealth-pq.js`: hybrid ML-KEM-768 + secp256k1, the same ML-KEM-768 the pools' post-quantum memos use (`vendor/tacit-pq.min.js`). Meta-address 1,250 bytes (spending key, viewing key, ML-KEM key), announcement key 1,121 bytes (ephemeral key, ML-KEM ciphertext), shared secret `SHA3-256("pq-stealth/hybrid-payment/v1" || ss_ec || ss_pq || epk || ct || viewing_pk_ec || ek)` (`dapp/sha3.js`, since the bundle has only Keccak). A recorder who later breaks secp256k1 still cannot link the announcement to the meta-address without breaking ML-KEM-768 as well.
- Wallet: `withdrawStealth(input, amount, { pq: true })` on the chain client, or `api.withdrawStealth({ ..., pq: true })` on a pool (and on the standalone bundle `dapp/evm-pool/tacit-evm-pool-wallet.js`). With `pq` an address's ERC-6538 scheme 3 entry is preferred to its scheme 1 entry; without it a scheme 3 meta-address is refused rather than read as something else.
- Front: a "Use a post-quantum one-time address (ERC-8441 scheme 3)" toggle on the Send form, off by default. It is hidden unless the node advertises `pqExits` on GET `/state`. It passes `{ pq: true }` to `withdrawStealth`.
- Node: takes `announce: { scheme: 3, ephemeralPublicKey, viewTag }` only when run with `TACIT_PQ_EXITS=1`; otherwise "post-quantum exits are off on this node". GET `/state` includes `pqExits: true` when that flag is on, so the wallet can hide the toggle otherwise.
- Leader: `ANNOUNCE_PQ=1` sends them as `announce(3, ...)`; without it they are left alone.
- Receiver: `pqScanner(trackingKey, spendingPk)` and `scanStealthPq(logs, scanner, spendingSk)`.
- Vectors: `tests/vectors/erc8441-scheme3-exit.json`, made with the erc8441-ts reference.
- Official vectors: `tests/erc8441-official-vectors.test.mjs` runs `dapp/stealth-pq.js` against the ERC's own `section-1.json` and `section-2.json` (ethereum/ERCs, `assets/erc-8441/vectors`, copied to `tests/vectors/erc8441-official/`): 25 of 29 rows run, the 4 keygen rows (V3-01, V3-02, V3-02a, V3-10) do not apply because the wallet derives its own keys.

**Tests.**
- `node tests/tacit-stealth-withdraw.test.mjs` (offline; vectors cross-checked with ScopeLift stealth-address-sdk 1.0.0-beta.5, an independent implementation).
- `node tests/tacit-leader-announce.test.mjs` (offline: the book on disk across a restart, landed amounts, `announceLeft`, expiry, a whole pass).
- `node tests/stealth-receive.test.mjs` (offline: keys, registration, scan ranges and failures, the permit, the re-shield, and the ETH sweep on a bare anvil).
- `node tests/stealth-inbox.test.mjs` (jsdom: Private receive end to end with the page's calls stood in) and `node tests/front-stealth-withdraw.test.mjs` (the Send form).
- `node tests/stealth-receive-pq.test.mjs` (scheme 3 keys, registration, scan, one-time key, and the sheet with scheme 3 on and off).
- `node tests/stealth-pq.test.mjs` (offline: SHA3-256, the ERC-8441 reference vector, skips, leader gating, the ETH pool call intent).
- `node tests/tacit-stealth-withdraw-node.test.mjs` and `node tests/tacit-stealth-withdraw-pq-node.test.mjs` (the real node with Halo2 proofs; `cargo build --release` first). The first also re-shields from the one-time address by permit and checks the node holds the permit for the leader.
