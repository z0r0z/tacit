# Build a Tacit dapp

The smallest dapp that works against the live confidential pool, and the shape to grow it in. Nothing here
needs a build step, a framework or a backend. A starting skeleton is
[`dapp-template/index.html`](./dapp-template/index.html): open it in a browser and it runs.

The protocol itself is in [`SPEC.md`](../SPEC.md); addresses are in [`DEPLOYMENTS.md`](./DEPLOYMENTS.md). Every path on one page,
with its rules, the relay API, the addresses and the mainnet transactions behind each: [tacit.finance/build](https://tacit.finance/build/).

**Only want private ETH payments, on Ethereum, Base, Robinhood Chain, MegaETH and Fraxtal?** That is a separate, smaller pool —
one fixed Groth16 circuit, proved on the user's own device, no SP1, no relay witness — with its own guide:
[`EVM-POOL.md`](./EVM-POOL.md). This guide is for the confidential pool: multi-asset notes, DeFi (swap, LP,
lend, farm, OTC, bids) and the Bitcoin bridge, all through one SP1 program.

**Private TAC payments in blocks?** The Tacit chain is a zk-rollup for private TAC payments, settled on Ethereum by
`TacitBlocks` (`0x00000000000a9147ffd8d41d152d730ca5f84e6c`). Its wallet module is
[`dapp/tacit-chain-client.js`](../dapp/tacit-chain-client.js), the user guide is
[tacit.finance/docs/chain](https://tacit.finance/docs/chain/) and the spec is [`TACIT-BLOCKS.md`](./TACIT-BLOCKS.md).
Private TAC moves from this pool onto the chain through an unwrap to the chain's shield inbox, and back by a hop
(`OP_HOP`), which lands as a deposit in this pool.

---

## 1. The model, in six lines

- Your balance is a set of **notes**. A note is `(asset, value, blinding, owner)`; only its Pedersen
  commitment `C = value·H + blinding·G` is public.
- The pool stores **leaves** — `keccak(assetId ‖ Cx ‖ Cy ‖ owner)` — in an append-only Merkle tree.
- Spending a note publishes a **nullifier**, never the leaf. Spend twice and the second settle reverts.
- Every spend is one **SP1 proof** against the pool's immutable `PROGRAM_VKEY`. The pool verifies it and
  applies the effects. The pool has no proxy, no upgrade path, no pause switch and no key that can move
  escrow, freeze an exit or redirect a payout. Its **lineage steward** (the ops multisig) can, once, deploy a
  successor (`createNextGen`), which closes this pool to new value while every exit stays open (see
  [Lineage](./DEPLOYMENTS.md#lineage)). `pool.successor()` reads zero while the pool is active.
- A **memo** is emitted per created leaf: the note's opening, encrypted to its owner. It is the main way a
  wallet recovers its notes from a seed. Some notes also re-derive from the wallet key, so a wallet finds them
  without a memo: wrap deposits (by index), bridge-mint destinations and cBTC bearer notes. A cBTC mint, and a
  bridge mint built with a derived blinding, carry an empty memo. The notes a wallet mints for itself (change,
  LP shares, swap outputs, released collateral, claim and refund notes, farm rewards) also re-derive from the key and a public anchor of the settle, so they are found
  again even if a memo was lost; a note sent to someone else has only its memo.
- You do not need to prove anything yourself. The **relay** proves and settles for a fee carved from the op.
  It receives the witness of the op you hand it, but never your wallet key or any note's blinding, so it can
  prove the op you authorized and cannot build a different one (exactly what it sees is in §6).

Everything else is detail.

## 2. Four things that surprise everyone

**You cannot send a note directly to someone else.** A note's `owner` is `keccak(nk ‖ dom)` — a hash, not a
public key. Whoever can compute an output's owner necessarily knows its `nk`; spending needs `nk` together
with the note's blinding, and the sender who builds an output knows both.
So a sender either keeps the ability to spend, or mints a note nobody can ever spend. Third-party payments go
**stealth lock → claim**: the sender locks to a one-time pubkey derived from the recipient's static address,
and the recipient's claim mints a note under an `nk` only they choose. `OP_TRANSFER` is for self-sends —
merges and consolidation. `dapp/confidential-stealth.js` has the payment path.

**Values are `u64` in-system units, not wei.** Each asset has a `unitScale`; the in-system value is
`amount / unitScale`, and the amount must divide exactly. ETH is 18-dec with `unitScale = 1e10`, so the pool
sees 8 decimals. Get this wrong and the deposit is unconsumable — the guest never sees `unitScale` and
reproduces the deposit id from the value alone.

**Bitcoin value arrives two ways.** A bridge burn is re-minted as a note once, and a deployment-bound
Bitcoin note (`T_CXFER_BOUND`) can be spent directly in the fast lane
([SPEC §6.3](../SPEC.md#63-two-ways-bitcoin-value-reaches-ethereum)). Both wait on reflection. Only the
bridge flows (§5f) depend on either.

**A wrap is two steps.** `pool.wrap(...)` is a plain transaction that escrows funds and registers a *pending
deposit* — no proof. The deposit becomes a spendable note only when an `OP_WRAP` settle consumes it. The
first step works with nothing but an RPC; the second needs the relay.

## 3. What you are building against

Ethereum mainnet. The source of truth is
[`contracts/deployments/1-createx.json`](../contracts/deployments/1-createx.json); read addresses from it.
(The EVM pool, a separate Tacit pool on Ethereum, Base, Robinhood Chain, MegaETH and Fraxtal, has its own addresses;
see §5h.)

| | |
|---|---|
| ConfidentialPool | `0x000000000Ed1eabD231Be41d93b719056F7febFC` |
| ConfidentialRouter | `0x000000005dA3E3B73726af3c774Deeb9472D4992` |
| CollateralEngine | `0x000000003f608BDdF0ca45934003ffb9DbDF70DB` |
| Relay API | `https://api.tacit.finance` |
| Deploy block | `25998736` |

Asset ids (the pool keys by id, not by token address):

| asset | id | unitScale |
|---|---|---|
| ETH (cETH) | `0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34` | `1e10` |
| cBTC | `0x62a20d98fc1cd20289621d1315294cb8772f934d822e404b71e1f471cf0679c8` | `1e10` |
| cUSD | `0x8f4490dd3728b0ee904d7a67c11b37ffd463a5c7f08b79810006995ee8a9679d` | `1e10` |
| TAC | `0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b` | `1e10` |
| cUSDT (USDT, 6 decimals) | `0xc50e8dd9666f64a23e5457d686382901f08aaea3554328fc4ac25d2f9fac6c00` | `1` |

ETH is registered under its Bitcoin-side (tETH) link id, which keeps a bridged note and a wrapped note the
same confidential asset. cBTC's id is a protocol constant; cUSD's is `keccak("tacit-cdp-debt-v1" ‖ engine)`, so
it belongs to this engine ([SPEC §4.2](../SPEC.md#42-assets-and-units)). cUSDT is USDT held in the pool's escrow,
under the id every external ERC20 gets: `sha256("tacit-evm-token-v1" ‖ chainId ‖ token)`.

Beyond this set, `ConfidentialPool`'s asset registry is permissionless: anyone can register a new
ERC20 under its own id, and the checks are self-attested by the candidate token contract. Registration is
not a legitimacy or endorsement signal — resolve ids to token addresses only from the table above or from
[`contracts/deployments/1-createx.json`](../contracts/deployments/1-createx.json), and if you build an
asset picker or indexer over the pool's `AssetRegistered` events, do not present a registered asset as
vetted by Tacit.

## 4. Reuse the dapp modules — do not reimplement the crypto

`dapp/` is a set of plain ES modules with no build step and no framework. Import them directly.

```js
import { makeConfidentialPoolUx } from './dapp/confidential-pool-ux.js';
import * as secp from '@noble/secp256k1';
import { keccak_256 as keccak256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';

const tacit = makeConfidentialPoolUx({ secp, keccak256, sha256, network: 'mainnet' });
```

That one object gives you the read path, the op builders, and the relay client. The pieces underneath, if you
need them individually:

| module | what it owns |
|---|---|
| `confidential-pool.js` | leaves, nullifiers, commitments, the Merkle/IMT accumulators |
| `confidential-pool-ux.js` | account, balance, and the `wrap` / `transfer` / `unwrap` builders |
| `confidential-relay.js` | `/confidential/submit`, `status`, `waitForSettle` |
| `confidential-indexer.js` | seed-only note recovery from the pool's logs |
| `confidential-recovery-guard.js` | seals memos and refuses to submit an unrecoverable output |
| `bulletproofs-plus.js` | BP+ range proofs, `randomScalar` |
| `confidential-stealth.js` | the third-party payment path (lock → claim) |
| `confidential-deployments.js` | addresses, asset register, `relayBase` |

Keep the recovery guard on: `assertOutputsRecoverable` refuses an op whose outputs nobody could ever spend.

## 5. The four flows

One thing to know first: **Tacit derives its own EVM account from the wallet seed** (per network, via
`evm-account.js`). You fund that address once; after that every call below signs itself and needs no injected
wallet. `account(walletPriv)` is synchronous and returns `{ address, priv }`: the derived EVM address and its
key (`0x`-hex), which is a different key from the wallet's confidential identity. The confidential public key
(`pubHex`, the value `recipientPubHex` takes) comes from `identity(walletPriv)`, which returns
`{ priv, pubHex, owner, secret }`. If you would rather drive an injected wallet, use the `build*` variants — they return `{ to, calldata, amount }` and broadcast
nothing.

### Read a balance

```js
const acct  = tacit.account(walletPriv);          // { address, priv } — the derived EVM account, sync
const me    = tacit.identity(walletPriv);         // { priv, pubHex, owner, secret } — the confidential identity, sync
const funds = await tacit.balance(scanPriv);      // notes recovered from logs + memos, grouped by asset
```

`scanPriv` is the wallet key as `0x`-hex or bytes (the same value `identity` takes). `value` is a `BigInt`.
Each note carries `{ asset, value, blinding, secret, cx, cy, owner, leafIndex, path, root }` — `path`/`root` are the membership
witness a spend needs. The pool accepts every root its note tree has ever had, so a witness does not expire
when someone else settles; it stays valid for as long as the pool's tree does. Rescan before spending anyway,
so that every input's path is taken against one root (an op carries a single `spendRoot`), notes spent since
are dropped, and new notes are picked up.

### Recover everything from the key

`balance` lists spendable notes. To bring back a whole wallet from its key alone (notes made by wraps, bridge mints and
cBTC locks, farm positions, CDP positions, stealth locks) use `recover`:

```js
const r = await tacit.recover({ walletPriv });
// r.notes, r.cbtc, r.farmPositions, r.cdpPositions, r.sentLocks, r.receivedLocks
// r.diagnostics.coverage says what was scanned; r.diagnostics lists what could not be resolved
```

It reads chain state and public Bitcoin history only and sends nothing. What each operation needs, the positions that need
a saved record (`importFarmPosition`), and the cost are in [`RECOVERY.md`](./RECOVERY.md).

If you assemble ops yourself, mint every self-owned output from `tacit.deriveOutput(walletPriv, anchor, role, index)`
(`{ nk, blinding, blindingHex }`) instead of fresh randomness: `anchor` is the first spent note's nullifier (or the
consumed deposit id, receipt leaf, lock nullifier or closed position's nullifier for the ops that have no spent note),
`role` is one of the fixed names in `OUTPUT_ROLES` (`confidential-recovery.js`), and `index` counts outputs of that role. Keep outputs meant for
another party on fresh randomness. The anchors and roles each built-in op uses are listed in the recovery chapter.

### Wrap ETH in (step 1 — a plain tx, no proof)

```js
const w = await tacit.wrap({ walletPriv, amountWei: 10n ** 16n, ticker: 'cETH' });
// signs + broadcasts from the derived account; w.txHash is the deposit tx
```

Injected-wallet variant:

```js
const index = await tacit.nextWrapIndex({ walletPriv, ticker: 'cETH' });   // first index no deposit has used
const w = tacit.buildWrap({ walletPriv, amountWei: 10n ** 16n, ticker: 'cETH', index });
await provider.request({ method: 'eth_sendTransaction', params: [{
  to: w.to, from: myAddress, value: '0x' + BigInt(w.amount).toString(16), data: w.calldata,
}]});
```

Only `commit = keccak(Cx ‖ Cy ‖ owner)` goes on-chain. Keep `w.note` and `w.memo` — that is the note.

To pay the relay for step 2 in the same transaction, send the deposit through `WrapTipForwarder`
(`0x000000D218B03db5837943b0b05DeA2965AE956e`, cETH) instead of the pool: `wrapWithTip(bytes32 commit,
uint256 amount, address tipRecipient)` (`0xfc24c435`) with `value = amount + tip`. It makes the same `pool.wrap`
call with the same commit and forwards the tip in that call. Take `tip` and `tipRecipient` from
`GET /confidential/quote?asset=cETH&amountWei=<amount>`: `recommendedWrapTipWei`, and `recommendedTipRecipient` or
`tipSplitter` (when the quote names one); the relay counts a tip paid to either address. `WrapTokenTipForwarder`
(`0x0000007b1d93d72f698A861aA86Ac675D6AF7216`) does the same for a token wrap. In step 2, pass the deposit's
transaction hash, `submitWrapSettle({ built, depositTx })`: the relay reads the tip from that transaction.

To deposit and settle in one transaction, with no deposit left waiting, prove first:
`tacit.proveWrap({ walletPriv, amountWei, ticker })` returns `{ built, proven }` before any value moves, and
`tacit.wrapSettleCall({ built, proven })` returns the router call (`{ to, value, data, gasLimit }`) that deposits and
settles it, for any wallet to send. A token wrap also passes the holder's `permit` or `permit2` for the router.

`index` selects which deterministic note the wrap creates: `(nk, blinding)` are derived from your key, the
asset and `index`. The same asset, value and index produce the same deposit id, which the pool rejects
(`DepositExists`); reusing an index with a different value reuses the note's `nk` and blinding, which makes
the two notes linkable to anyone who can see both. `tacit.wrap`, `tacit.routerWrap` and `tacit.wrapAndSend`
take the next unused index themselves when you leave `index` out (it comes back on the result); pass one to pin
it. `tacit.buildWrap` and `tacit.buildWrapTransferOp` are synchronous and default to `index = 0`, so give them
the index from `tacit.nextWrapIndex(...)` and record it with the wrap.

### Turn the deposit into a note (step 2 — one proof)

```js
const res = await tacit.submitWrapSettle({ built: w });   // once the wrap tx is mined
```

The guest checks the deposit is registered, so this fails until the wrap tx has landed.

**If step 2 fails after the deposit already landed** — a dropped connection, a relay hiccup, a timeout — do
not call `wrap()` / `routerWrap()` again: that broadcasts a second deposit and pays twice. The escrow carries
no deadline, so a pending deposit is safe to leave exactly where it is and settle later. Recover by rebuilding
the same witness — `tacit.buildWrap({ walletPriv, amountWei, ticker, index })` with the **same** `index` as the
original attempt — and retrying `submitWrapSettle({ built })`. `buildWrap` is synchronous and deterministic:
the note, its commitment and the deposit id all come from `(walletPriv, asset, index, amountWei)` alone
(`buildWrap` and `_wrapOf` in `confidential-pool-ux.js`), so rebuilding reproduces the exact deposit already sitting in escrow
rather than a new one — only the memo's sealing ephemeral is fresh per call, and a wrap deposit's note never
depends on its memo to be recovered (it re-derives from the key and index instead, §1). This is the other
reason to record `index` alongside the collision-avoidance one above: it also doubles as your recovery key for
this deposit. The front page (`dapp/index.html`) finishes a waiting deposit this way: it rebuilds with
`buildWrap` at the recorded index and resubmits with `submitWrapSettle`.

### Wrap and split in one transaction (`wrapAndSend`)

`tacit.wrapAndSend` does steps 1 and 2 together for your own wallet. The wrap and the settle land in one transaction, the
deposit is consumed instead of ever becoming a note, and the proof splits it into the amount you choose plus change. Each output has its own
derived key, so the two are not linkable to each other. You skip the second proof and the separate transfer a plain wrap needs to split.

```js
const r = await tacit.wrapAndSend({ walletPriv, amountWei: 10n ** 16n, ticker: 'cETH', recipientPubHex: me.pubHex, amount: 500_000n });
```

`recipientPubHex` must be your own. The call refuses any other recipient: a native note's owner is `keccak(nk ‖ dom)`, so a note owned
by someone else's pubkey could never be spent, and the deposit would be lost. To pay another person, use the stealth path below. The name
describes the one-transaction shape, not a way to pay a third party.

**`wrapAndSend`'s recovery path is different from plain wrap's, and more restrictive.** Its outputs — the
amount you send plus change — re-derive from the key and the deposit id (`deriveOutput`, §1), so the notes
are found again either way. But calling `wrapAndSend` again after a failure does **not** replay the first
attempt: without a pinned `index` it takes the next unused one, so it builds a new deposit, a new
`depositCommit`, fresh memos and a new proof job. If the first attempt's proof was already generated (or its
transaction already sent) before it failed, a naive retry risks a second real wrap-and-send. Recover instead by
keeping what the first attempt already handed you, before it failed:

```js
let saved;
const r = await tacit.wrapAndSend({
  walletPriv, amountWei: 10n ** 16n, ticker: 'cETH', recipientPubHex: me.pubHex, amount: 500_000n,
  onBuilt: (b) => { saved = { memos: b.memos, depositCommit: b.depositCommit, wrapAmount: b.wrapAmount }; },  // before proving
  waitOpts: { onJob: (jobId) => { saved = { ...saved, jobId }; } },                                           // the instant the job is queued
});
```

`onBuilt` fires before proving starts, and `waitOpts.onJob` the moment the relay queues the job — both ahead of
the long prove wait, so persist `saved` (`localStorage`, not a JS variable) as soon as each fires. If
`wrapAndSend` then throws, do not call it again with the same arguments:

```js
const resumed = await tacit.resumeWrapAndSend({ jobId: saved.jobId, memos: saved.memos, depositCommit: saved.depositCommit, wrapAmount: saved.wrapAmount });
const sent = await tacit.sendPreparedTx({ walletPriv, to: resumed.to, value: resumed.value, calldata: resumed.calldata, gasLimit: resumed.gasLimit });
```

`resumeWrapAndSend` fetches the **already-proved** job by `jobId` and re-assembles the router calldata from the
exact memos and commit the first attempt sealed — it proves nothing new, so it cannot diverge into a different
op. It hands back the prepared call rather than sending it, so broadcast it yourself, e.g. with
`tacit.sendPreparedTx`. Two limits worth knowing: it only ever builds the native-ETH calldata
(`wrapAndSettleETHCalldata`), so an ERC20 `wrapAndSend` that fails after its job is queued has no resume path;
and all four of `jobId`, `memos`, `depositCommit` and `wrapAmount` are required, so losing any one of
them before it's persisted leaves nothing to resume — check the wallet's plain and shielded balances before
trying again from scratch rather than assume the first attempt never landed.

### Spend

```js
// self-send / merge — recipientPubHex must be your own; a relayed op's fee must clear the floor
const fee = await tacit.quoteOpFee('cETH', 'transfer');
await tacit.transfer({ walletPriv, notes, recipientPubHex: me.pubHex, amount: 5_000_000n, fee });

// exit to a public address
await tacit.unwrap({ note: notes[0], walletPriv, recipient: '0xabc…' });

// pay someone else (stealth lock; they claim it)
await tacit.stealthSend({ walletPriv, notes, recipientPubHex, amount: 5_000_000n });
```

To pay a plain 0x address an exact amount out of a larger note, with the rest kept as hidden change, use `tacit.sendUnwrap`; the pattern, fees and privacy limits are in [`PRIVATE-PAYOUT.md`](./PRIVATE-PAYOUT.md).

The pool has no `withdraw()` and no `receive()`: an exit is the `unwrap` op, a proof that `ConfidentialPool.settle` applies (the relay sends
it, or you do). A direct call to the pool, or a plain ETH transfer to its address, reverts and moves nothing.

**Paying someone else, and what the receiver needs.**
- **Address.** `recipientPubHex` is the receiver's static spend pubkey, the confidential account's public key. A 0x address does not work:
  it is a hash of a pubkey, so a sender cannot derive the pubkey from it, and the pool has no registry from a 0x address to a pubkey.
  The receiver's `tacit1…` address carries the key, and a name can stand in for that address (next item).
- **Names.** A receiver can publish their `tacit1…` address as the `finance.tacit` text record of a `.wei`, `.gwei` or `.eth` name
  (`.base.eth` is not read), and the send tab accepts the name in the recipient field. `dapp/confidential-names.js`
  (`makeConfidentialNames({ call, send, secp, keccak256 })`) is the same code for your own dapp:
  `resolveName(name)` returns `{ name, address, key, pool, source, node }` (`key` and `pool` when the record carries them), where `key` is the Ethereum-side key to pass as `recipientPubHex`;
  `primaryName(address)`, `planPublish` and `publish` cover the receiver's side. Behaviour to keep:
  - Lookups read Ethereum mainnet only, whatever network the page is on, and are never cached; look the name up at send time and pin the key for that send.
  - The record must decode strictly: bech32m prefix `tacit`, version `0x00`, and the length its flags fix (see *Tacit address format* below). A writer publishes it with an Ethereum-side key (flag `0x02` with its 33 bytes, or `0x80`, which makes it the spend key), as every address a Tacit app derives has. A reader can be more lenient: `resolveName` also takes a record whose only payable lane is the pool lane (`0x04`), which a pool payment needs and nothing more; a Tacit-pool private send needs the Ethereum-side key, a valid secp256k1 point, and refuses a record without it, with the reason.
- **Tacit address format.** `tacit1…` is bech32m over `[0x00][flags][lanes, in flag-bit order]`:
  - `0x01` Bitcoin: spend key ‖ silent-payment scan key (33 + 33, required).
  - `0x02` Ethereum side: the key a Tacit-pool private send pays (33).
  - `0x04` pool: view key (33, secp256k1) ‖ A ‖ N (32 + 32, BabyJub), the 97 bytes a `bp1…` address carries; a payment in the EVM pool (any chain it runs on) or the Bitcoin shielded pool pays these (`bp1` = bech32m(`bp`, the 97 bytes)).
  - `0x80`, no bytes: the Ethereum-side key is the Bitcoin spend key, as it is for every key a Tacit app derives. Never set with `0x02`; an address that sets both is refused.
  - Bits `0x08`–`0x40` are reserved for later lanes, each of a length its own definition fixes. They follow the known lanes, so a reader reads the lanes it knows and ignores the rest; with no unknown bit set the length is exact. A change beyond that takes a new version byte, which a reader refuses rather than misreads.
  - Offsets follow the flags: never read a lane at a fixed position. A reader from before `0x80` reads a `0x85` address as the Bitcoin and pool lanes with no Ethereum-side key, so it pays the pool and refuses a private send rather than paying a guessed key.
  - Tacit apps show and publish the address with the pool lane: flags `0x85` (276 characters), written by `encodeTacitAddress` whenever `poolKeys` is given and the Ethereum-side key is the spend key, and computed from a key by `dapp/tacit-unified.js`. Addresses without it (flags `0x03`, 174 characters, what apps published before) stay valid everywhere and pay the same keys, except that a pool payment needs the pool lane. Flags `0x07` (the same keys with the Ethereum-side key written out, 329 characters) decodes to the same lanes but no Tacit app produces it. `dapp/tacit-address.js` (`encodeTacitAddress({ …, poolKeys })`, `decodeTacitAddress` → `lanes.pool.poolAddress`, `poolKeysOf`, `poolAddressOf`) is the reference; `tests/tacit-address-pool.mjs` pins vectors, including a record published on mainnet.
  - An app outside this repo (a name service writing the record, a wallet showing its user's address) can vendor `https://tacit.finance/kit/tacit-address-kit.js`: one ES module with no imports, built from these same modules (`node build/build-tacit-address-kit.mjs`, which prints the SHA-256 to pin; `--check` fails if the committed file is stale). `identityMessage()`, `keyFromSignature(sig, { address })` (the key a wallet's signature of it derives, as every Tacit app derives it: v as 0/1 read as 27/28, high-s refused, the signer checked by recovery), `addressesFromKey(key)` → `{ address, poolAddress, flags }` (the address with the pool lane, flags `0x85`; `{ pool: false }` for flags `0x03`) and `decodeTacitAddress(address)` → `{ network, version, flags, lanes }` (mainnet unless `{ network }` names another; mixed case refused). The signature is the key: keep both in memory, never send or store them, zero them once the address is out. `tests/tacit-address-kit.mjs` checks the file against the apps' own derivation.
  - A missing or invalid record, or a name whose resolver answers with an off-chain lookup (no CCIP-read), is refused; a bare 0x account address is never accepted as a private-send recipient.
  - Show the sender `name → tacit1…` before anything is signed, so a changed record is visible.
  - `.eth` resolvers are read directly on the name's own node, or through a parent's wildcard resolver; the record can only be written from here when the resolver sits on the name's own node.
  - Publishing: the primary name is the first of `.wei`, `.gwei`, `.eth` whose reverse record names the wallet and whose forward record points back at it. `planPublish` returns the current and new values, `publish` skips the transaction when they are equal and otherwise simulates `setText` (`eth_call`) before asking the wallet to send. The record is public, so it links the name to the address for everyone.
- **Recovery.** The lock's memo is sealed to the receiver's key. From the key alone, `tacit.recover({ walletPriv })` lists it under
  `receivedLocks`, and the note the claim mints is derived, so it comes back too. The receiver needs no saved record.
- **Claim by the deadline.** A lock carries a deadline (about 90 days by default), after which the sender can refund. Show incoming locks
  with their claim-by date, and prompt the receiver to claim well before it.
- **Memos must open.** A lock whose memo cannot be opened cannot be found by the receiver. Run the memo check on the sender side before sending.
- **Sender side.** The refund key of a lock is fresh randomness. Keep what `onBuilt` returns; locks sent by a build without the sender tail cannot be refunded from the key alone.
- **Discovery cost.** A fresh restore walks the lock events from the pool's deploy block. `/confidential/index` speeds it up, and is not required.

Fees: by default the relay proves *and* submits, and the fee must clear its gas-priced floor
(`tacit.quoteOpFee(...)`, or `GET /confidential/quote?asset=cETH`). Ops queued at the same time may share one
proof and one settle transaction (the guest proves several ops against one set of roots); each op's fee legs
and memos are its own, and `GET /confidential/status?id=` reports the shared transaction for every member. `selfRelay: true` with `fee: 0n` has the
relay prove while **you** submit and pay gas. The relay still receives the witness; what you avoid is the fee
and the relay's address on the transaction. To keep the witness to yourself, prove the op yourself with its
harness in [`contracts/sp1/confidential/harnesses/`](../contracts/sp1/confidential/harnesses/)
(`exec-<op>.rs`; `MODE=groth16` requests the Groth16 proof from the SP1 prover network and writes
`public_values.hex` and `proof_bytes.hex`), then call `tacit.submitSettle`. See the
[trustless checklist](./INTEGRATOR-PLAYBOOK.md#4-trustless-checklist).

Each of these returns once the settle lands; pass `waitOpts` to tune the polling. A `selfRelay` settle is sent
from the wallet's derived account (`account(walletPriv)`), which must hold ETH for gas; `tacit.submitSettle` is
the same step for a proof you fetched yourself with `mode: 'prove'`.

Two checks worth keeping. After a relayed settle the client compares the memos the pool emitted with the ones
it sealed (`verifyEmittedMemos`) and throws, keeping the sealed memos locally, if they differ. And `unwrap` with
`wait: true` can report `settled` from the relay's acknowledgement or from the note leaving the wallet scan, so
confirm an exit by the recipient's balance (or the settle receipt) rather than by that status alone.

Which ops need a fee: an op that carries a fee leg (`transfer`, `unwrap`, LP ops, routes, a `bridgemint` with a
nonzero fee) must offer at least the floor from `GET /confidential/quote`, or the relay refuses it at submit. The
static cUSD floor is 30,000,000 units. A fee in an asset with no direct price feed is valued from a public AMM pool
that pairs it with cETH, a USD asset or cBTC, when that pool is deep enough; with no such pool the fee is relayed
as unpriced work. Ops with no fee (`wrap`, `cbtcmint`, `farmbond`, a zero-fee `bridgemint`, adaptor locks and
claims, stealth locks, `cdptopup`) relay for free within a daily budget. Pool founding cannot be relayed: it needs
`createPairAndSettle`, so use `selfRelay: true`.

### Bitcoin-backed cBTC and CDPs

Lock real BTC, mint a cBTC note, borrow cUSD against it, repay, and release the BTC. The mechanism is
[SPEC §5.7](../SPEC.md#57-cdp-cusd-and-cbtc).

**Lock → escrow → mint.**

1. Lock BTC in a self-custody output: a Bitcoin transaction whose output 1 carries the lock envelope
   (`dapp/cbtc-lock.js`). Keep the funding input explicit; the dapp's sats helpers pick the largest plain coin.
2. Post the wstETH escrow for it: `CbtcEscrowHelper.postEscrowWithETH(outpoint)` (about 320k gas). The
   outpoint key is `outpointKey(reverse(txid), vout)`. The escrow must reach the engine's `requiredEscrow(vBtc)`,
   1.5× the lock's value today, or the mint reverts.
3. Wait for reflection to fold the lock block. Reflection folds a block only once it is 24 blocks behind the
   header relay's tip, so allow several hours. `GET /reflection/status` shows `attestedHeight`; the mint works
   once `pool.cbtcLockVBtc(outpoint)` reads the locked amount.
4. Mint: `await tacit.mintCbtc({ walletPriv, outpoint, vBtc, blinding })`. It is fee-less and relayed. The
   note is a **bearer** note (owner 0): whoever holds its blinding can spend it, and the blinding is derived
   from your key plus the lock's funding anchor. A lock can be minted once. A second mint reverts
   `CbtcLockMismatch` (`0xafff2f20`).

**Open and close a CDP** (`tacit.defiActions(walletPriv).openCdp / closeCdp`):

- `rateSnapshot` must lie in `[RAY, rate()]`; pass the engine's live `rate()`. While the stability fee is
  dormant that is `1e27` (`0x33b2e3c9fd0803ce8000000`). Anything outside the range, zero included, reverts
  `BadSnapshot` (`0x610f890f`).
- A collateral leg is either a bearer note (`owner` and `nk` both zero) or an owned note
  (`owner = note.owner`, `nk = note.secret`). Its membership path comes from
  `tacit.indexer.buildTree(leaves).rootAndPath(index)`.
- cUSD has 8 decimals. Collateral must stay above 150% of debt, and liquidation starts at 130%.
- **Persist the position record before you submit.** The position owner key, the debt blinding and the debt
  note's `nk` exist nowhere else. Losing them strands the position.
- To close, burn debt notes worth at least the position's debt (an excess is burned, not refunded), pass the
  position's index and path from `tacit.cdpPositionTree()`, and give a fresh blinding and `nk` per released
  leg (persist them first). The released collateral comes back as an owned note.

Proven on mainnet: open
[`0x6da330c1…3229`](https://etherscan.io/tx/0x6da330c161f236030ef83ce5c9c77268c735a52e7f9789c7ebceaccb479b3229),
close
[`0x23851ea3…232e`](https://etherscan.io/tx/0x23851ea3ec4c0434940a1120505b0efe1878023e3d6faac9cea41ad14e44232e).

### Earn TAC: the launch farms

Bond an LP-share note into the FarmManager, harvest the reward as a wTAC note, unbond, and redeem the reward
to plain TAC. The full chapter (cards, flows, monitoring, governance bounds) is [`FARMS.md`](./FARMS.md); this
is the smallest working loop.

| | |
|---|---|
| FarmManager | `0x000031C47Cb61faB1CE2790a69625FABB71EDE24` |
| Reward | wTAC `0x2018139a8FDd3666855BE3315C7683b4D6aB7AEf` (1:1 ERC20 wrapper of TAC) |
| Pools | TAC/cETH 50, cETH/cUSD 30, cETH/cBTC 20 (weights; stake asset = the pair's LP-share id) |

```js
// 1. Read the program (dapp/confidential-farm-program.js; also GET /farm/program?network=mainnet)
const farm    = tacit.farmProgram();   // wraps makeConfidentialFarmProgram with the pool+farm config merged
const program = await farm.program();               // epoch (rate, periodFinish, treasury, outstanding) + pools[] (weight, totalShares)

// 2. Bond an LP note. The receipt IS the position; its owner key signs every later harvest and unbond.
const ownerPriv    = '0x' + hex(secp.utils.randomPrivateKey());     // fresh per position
const receiptOwner = '0x' + hex(secp.getPublicKey(ownerPriv.slice(2), true).subarray(1));
const nonce        = '0x' + hex(crypto.getRandomValues(new Uint8Array(32)));
await store.put({ controller, lpAsset, shares: note.value, receiptOwner, ownerPriv, nonce });   // BEFORE submit
await tacit.defiActions(walletPriv).bondFarm({ controller, nonce, lpAsset, legs: [leg(note)],   // leg(note): the {cx, cy, value, index, path, blinding, owner, nk} shape in FARMS.md
  spendRoot: note.root, receiptOwner });

// 3. Show pending, then harvest (see FARMS.md for the receipt witness); the reward lands as a wTAC note.
const pending = await farm.pending(receiptLeaf);    // { units, tac }: units is a decimal string in 1e-8 TAC

// 4. Unbond returns the LP note; harvest first, unharvested reward is forfeited. tacit.farmUnbond refuses
//    while more than 0.001 TAC is pending unless you pass forfeitPending: true.
// 5. Redeem: tacit.farmRedeem({ walletPriv, note }) unwraps the wTAC note and returns the
//    WrappedTac.withdraw(amount, to) call (in `next`) that turns the wTAC ERC20 into TAC.
```

Three things to get right:

- **The receipt key is the position.** A position is one LP note bonded whole, and only its receipt-owner key can
  harvest or unbond it. Persist it before you submit, and use a
  fresh key per position. A lost key strands the shares. The SDK's own path derives the key instead:
  `tacit.farmBond({ walletPriv, controller, lpNote })` (and `tacit.lpBond`) derive the receipt key from the wallet
  key and the note they spend, so `tacit.farmPositions({ walletPriv })` finds the position again from the chain and
  the key alone, and `tacit.farmHarvest` / `tacit.farmUnbond` sign with it.
- **Bond shares and harvest amounts are public** in the manager's events. Notes, receipts and payout destinations
  stay unlinked, until you unwrap to an address.
- **Harvest before you unbond, and claim close to `pending`.** A harvest re-stamps the position, so anything
  unclaimed in it is forfeited to the treasury surplus.

`tacit.lpBond` adds liquidity and bonds in one settle (enabled per pool by `farmControllers[poolId]`). It carries
no relay fee leg, so send its settle yourself: `selfRelay: true`, or a `selfSettle` callback, as the front page does.

**One key, many processes.** Every note sealed to a key shows up in that key's scan, including notes another
process created. Two scripts sharing a wallet key will pick each other's notes as inputs. Give each process its
own key, or keep an explicit leaf-ownership list and check a note's leaf and nullifier right before you submit.
Sign settles from a dedicated account, never from a key the relay or a keeper uses; two senders on one nonce
sequence make each other's transactions late or stuck.

## 5a. TAC airdrop

A one-shot merkle distributor on Ethereum mainnet, funded with 1,000,000 TAC, that pays 8,652 recipients 999,999 TAC
between them, one leaf each. A recipient claims public TAC, sends it to another address, or shields it into the confidential
pool in the same transaction. Roles, the guardian's powers and the runbook are in [`AIRDROP.md`](./AIRDROP.md); this chapter is how a dapp shows an
allocation and claims it.

| | |
|---|---|
| `TacAirdrop` | `0x4b4cb98D0C836c2783Ac46f0078b904dab533AE8` (Etherscan-verified) |
| Token | the public TAC ERC20 `0xA1313eb9f3A445606D9583bcAc3ebeB56a858279`, 18 decimals |
| Merkle root | `0x27451b320d5aa9631f7a3fd8adcfa537db8d792dd49aad9ab0951af0c2986a10` |
| Claim deadline | `1797803449` (2026-12-20 21:50:49 UTC): the last second a claim is accepted |
| Client | [`dapp/tac-airdrop.js`](../dapp/tac-airdrop.js); `tacit.tacAirdrop` on the pool ux (`tacit.airdrop` is the stealth airdrop, a different feature) |

**Proof files.** One JSON file per leading address byte: `<xx>.json`, `xx` being the first byte of the lowercase address without `0x`. It holds
`{ root, claims: { <lowercase address>: { index, amount, proof } } }`, with `amount` in wei as a decimal string and `proof` a list of bytes32.
`manifest.json` sits beside them. Every entry is checked against the root, not against the host it came from, so any copy is as good as another.

| Host | URL | For |
|---|---|---|
| the dapp's origin | `/airdrop/v1/proofs/<xx>.json` (`https://tacit.finance/airdrop/v1/proofs/<xx>.json`) | the tacit.finance dapp. It sends no CORS header, so a page on another origin cannot read it |
| jsDelivr, pinned to a commit | `https://cdn.jsdelivr.net/gh/src-company/tacit@1b2eedde8490801c9ef4406020530059162e6d47/dapp/airdrop/v1/proofs/<xx>.json` | any page: CORS-enabled and immutable |
| GitHub raw, same commit | `https://raw.githubusercontent.com/src-company/tacit/1b2eedde8490801c9ef4406020530059162e6d47/dapp/airdrop/v1/proofs/<xx>.json` | fallback for the same files, CORS-enabled |

The files are public and about 8.7 MB in all (18 to 64 KB each), so you can also serve your own copy from the same paths. A lookup tells the file's host one byte of the
address; the `eth_call` that follows carries the whole address to your RPC.

### Show "you can claim X TAC" without any Tacit code

One `GET`, one keccak and one `eth_call`. This runs as is as an ES module in Node 20 (keccak from any library, here `@noble/hashes`; in a page, import it from wherever you bundle it):

```js
import { keccak_256 } from '@noble/hashes/sha3';

const AIRDROP = '0x4b4cb98D0C836c2783Ac46f0078b904dab533AE8';
const ROOT    = '0x27451b320d5aa9631f7a3fd8adcfa537db8d792dd49aad9ab0951af0c2986a10';
const PROOFS  = 'https://cdn.jsdelivr.net/gh/src-company/tacit@1b2eedde8490801c9ef4406020530059162e6d47/dapp/airdrop/v1/proofs';
const RPC     = 'https://ethereum-rpc.publicnode.com';

const hex   = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const bytes = (h) => Uint8Array.from(h.replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
const word  = (n) => BigInt(n).toString(16).padStart(64, '0');
const cat   = (a, b) => Uint8Array.from([...a, ...b]);

// leaf = keccak(keccak(abi.encode(index, account, amount))); every node = keccak of its two children, smaller first
function recompute(index, account, amount, proof) {
  let h = keccak_256(keccak_256(bytes(word(index) + word(BigInt(account)) + word(amount))));
  for (const p of proof) {
    const s = bytes(p);
    h = keccak_256(hex(h) <= hex(s) ? cat(h, s) : cat(s, h));
  }
  return '0x' + hex(h);
}

const ethCall = async (to, data) => {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
};

const tac = (wei) => {                                            // wei -> decimal string, exactly
  const s = BigInt(wei).toString().padStart(19, '0');
  return `${s.slice(0, -18)}.${s.slice(-18)}`.replace(/\.?0+$/, '');
};

async function claimable(address) {
  const account = address.toLowerCase();
  const res = await fetch(`${PROOFS}/${account.slice(2, 4)}.json`);
  if (!res.ok) throw new Error(`proof file: HTTP ${res.status}`); // all 256 files exist: a 404 is a broken host, not "not in the airdrop"
  const e = (await res.json()).claims[account];                   // { index, amount, proof }
  if (!e) return null;                                            // not in the airdrop
  if (recompute(e.index, account, e.amount, e.proof) !== ROOT) throw new Error('the proof does not match the airdrop root');
  const claimed = BigInt(await ethCall(AIRDROP, '0x9e34070f' + word(e.index))) !== 0n;   // isClaimed(uint256)
  return { index: e.index, wei: e.amount, tac: tac(e.amount), claimed };
}

await claimable('0x1C0Aa8cCD568d90d61659F060D1bFb1e6f855A20');
// { index: 978, wei: '216176408192580000000000', tac: '216176.40819258', claimed: true }
```

The wire facts behind it, for any language:

| | |
|---|---|
| Leaf | `keccak256(keccak256(abi.encode(index, account, amount)))`: three 32-byte words (`index`, `account` left-padded, `amount`), hashed twice |
| Node | `keccak256(a ‖ b)` with the two 32-byte children in ascending order as big-endian numbers |
| Claimed? | `isClaimed(uint256)` `0x9e34070f` ‖ index word, returns a bool word |
| Paused? | `paused()` `0x5c975abb` |
| Open? | the latest block's timestamp is `<= 1797803449`; `CLAIM_DEADLINE()` is `0x42f81580` |
| Funded? | TAC `balanceOf(address)` `0x70a08231` of the airdrop is at least `amount` |
| Contract-side check | `verify(uint256,address,uint256,bytes32[])` `0x6cc1a533` returns whether the contract accepts the proof (a view; says nothing about claimed) |
| `claim` | `0x2e7ba6ef` ‖ `index` ‖ `account` ‖ `amount` ‖ `0x80` ‖ `proof.length` ‖ `proof…`. Anyone may send it; the TAC goes to `account` |
| `claimTo` | `0x4f54d47c` ‖ `index` ‖ `amount` ‖ `0x80` ‖ `to` ‖ `proof.length` ‖ `proof…`. The sender must be the recipient; `to` may not be zero, the airdrop, the TAC token or the pool |
| `claimAndShield` | `0xad8b9781` ‖ `index` ‖ `amount` ‖ `0x80` ‖ `commit` ‖ `proof.length` ‖ `proof…`. The sender must be the recipient; `amount` must be a multiple of `1e10` |
| Claimed event | `Claimed(uint256 indexed index, address indexed account, uint256 amount)`, topic0 `0x4ec90e965519d92681267467f775ada5bd214aa92c0dc93d90a5e880ce9ed026` |
| Errors | `Paused` `0x9e87fac8`, `ClaimWindowClosed` `0xf0f25a33`, `AlreadyClaimed` `0x646cf558`, `BadProof` `0x7ca55c77`, `BadRecipient` `0x67a2cc26`, `AmountNotAligned` `0x9c63840c`, `ZeroCommit` `0x09bf2e90` |

### With the module

`makeTacAirdrop` does the lookup, the local proof check, one batched state read (Multicall3, or one call per value where it is missing), the
calldata, and simulate-then-send for the claims. It has no dependencies of its own: give it a keccak-256 and an `eth_call`.

```js
import { keccak_256 } from '@noble/hashes/sha3';
import { makeTacAirdrop, makeRpcCall, PUBLIC_PROOF_HOSTS } from './dapp/tac-airdrop.js';

const air = makeTacAirdrop({
  call: makeRpcCall({ rpcs: ['https://ethereum-rpc.publicnode.com', 'https://1rpc.io/eth'] }),   // or any ({ to, data, from? }) => eth_call result that throws on a revert
  keccak256: keccak_256,
  proofsBase: PUBLIC_PROOF_HOSTS,      // a string or an ordered list; the default is the dapp's own '/airdrop/v1/proofs'
});
// in the dapp: const air = tacit.tacAirdrop   (from makeConfidentialPoolUx; same-origin proofs, its own RPC list)

const s = await air.status(address);   // never throws
```

`status` returns the allocation and the contract's state (`amountWei` is a decimal string, so the object survives `JSON.stringify`):

| field | |
|---|---|
| `eligible` | the airdrop lists this address, and its proof recomputed to the root and was accepted by the contract's own `verify` |
| `index`, `amountWei`, `amountTac` | the leaf; `amountTac` is the exact decimal, e.g. `'216176.40819258'` |
| `claimed`, `paused`, `open`, `funded` | `isClaimed`, `paused()`, the chain's clock is not past the deadline, the airdrop holds at least `amountWei` |
| `canShield` | `amountWei` is a multiple of `1e10`, so `claimAndShield` will not revert |
| `deadline`, `claimByISO`, `secondsLeft` | unix seconds, ISO 8601, and the time left by the chain's clock |
| `claimable`, `reason`, `message` | `claimable` is true when a claim can go through. `reason` is `null` or the first that applies of `not-deployed`, `not-listed`, `error`, `claimed`, `paused`, `closed`, `unfunded`; `message` is a sentence for it |
| `error` | `{ code, message }` when the read failed (`bad-address`, `shard-fetch`, `rpc`, `bad-response`, `chain-rejects-proof`). Show a retry, never "not eligible" |
| `proof` | the verified bytes32 path |

Claim it. `send` is yours: it takes `{ from?, to, data, value }` and returns the transaction hash. Each helper reads the status first, refuses a claim that cannot go
through, simulates it with `eth_call`, and only then calls `send`:

```js
const me = (await provider.request({ method: 'eth_requestAccounts' }))[0];
const send = ({ from, to, data, value }) => provider.request({ method: 'eth_sendTransaction', params: [{ from: from || me, to, data, value }] });

const r = await air.claim(s.address, { send });                        // public TAC to the recipient; anyone may send this
// or: await air.claimTo(s.address, '0x…', { send });                   // to another address; the wallet must be the recipient's account
await air.waitClaimed(s.address);                                       // polls isClaimed: { claimed: true } or { claimed: false, timedOut: true }
```

The results are `{ txHash, tx, index, amountWei }`. A helper that refuses throws an `AirdropError` whose `code` is the `reason` (`claimed`, `paused`, `closed`, `unfunded`,
`not-listed`, `not-deployed`), one of the read errors above, or one of `bad-address`, `bad-recipient`, `bad-proof`, `simulation-failed` (the contract would revert; `data` holds the revert data),
`no-sender`, `rpc`. The `build*` variants return `{ from?, to, data, value: '0x0' }`
and send nothing: `buildClaim(address)`, `buildClaimTo(address, to)`, `buildClaimAndShield(address, commit)`. `entryFor(address)` returns the verified
`{ account, index, amountWei, proof }`, and `formatTac(wei)` the exact decimal string. On any network without the airdrop (Sepolia, for one) `status` returns
`reason: 'not-deployed'` and reads nothing.

### Shield it (unproven)

`claimAndShield` deposits the whole allocation into the confidential pool as a wrap deposit under a `commit`, and the note is made later by settling that deposit with a proof.
That settle has not been run on mainnet for this contract, so offer `claim` and `claimTo` first; `shieldPlan` refuses unless you pass `allowUnproven: true`.

```js
const plan = await tacit.tacAirdrop.shieldPlan({ walletPriv, address: s.address, allowUnproven: true });
localStorage.setItem('tac-shield', JSON.stringify(plan.record));                       // no secret in it; persist before sending
await tacit.tacAirdrop.claimAndShield(plan, { send });                                  // sent from the recipient's account
// once the transaction is mined:
await tacit.tacAirdrop.settleShield({ walletPriv, record: plan.record });              // checks the deposit is pending on the pool, then submitWrapSettle
```

- **The commit must come from `shieldPlan`.** It is `buildWrap` for the recipient's own wallet key at the next unused wrap index (`nextWrapIndex`). A commit built any other way deposits the TAC
  where no key can spend it, and the pool has no cancel or refund for a pending deposit. Never write one by hand.
- **Keep `plan.record`, never `plan.built`.** `record` re-derives everything from the wallet key. `built` holds the note's secrets: keep it in memory only. Losing the wallet key loses the note.
- **Two keys.** The transaction is sent by the recipient's account (any wallet); the note belongs to the Tacit wallet key, which can be a different one.
- **It can lose a race.** Anyone may `claim` for the recipient at any time. If that lands first, `claimAndShield` refuses (`claimed`) and the recipient already holds plain TAC at their own address; they can wrap it themselves.
- **Only while the dapp's pool is the airdrop's pool.** The airdrop deposits into the pool it was deployed with. `shieldPlan` and `settleShield` refuse (`pool-mismatch`) if the ux is configured for another pool.
- **Dust cannot be shielded.** An amount that is not a multiple of `1e10` wei (`canShield: false`) can still be claimed.
- **Refusals** carry a `code`: `shield-unproven`, `no-ux`, `pool-mismatch`, `asset-mismatch`, `not-aligned`, `bad-commit`, `zero-commit`, `bad-plan`, `bad-record`,
  `wrong-key` (this wallet key does not derive the recorded commit) and `deposit-not-found` (the deposit is not pending on the pool yet; a deposit already consumed returns `{ alreadySettled: true }`).

### Cases to handle

| Case | What you see | Show |
|---|---|---|
| Not in the airdrop | `reason: 'not-listed'` | "This address has no allocation." |
| Already claimed | `claimed: true`, `reason: 'claimed'` | "Claimed." If the user did not do it, someone sent `claim` for them and the TAC is at their own address; if they did, it went to `to` (`claimTo`) or into the pool (`claimAndShield`). The transaction that emitted the `Claimed` event says which |
| Paused | `paused: true` | "Claims are paused." The guardian can pause; try again later |
| Closed | `open: false` | "The claim window closed on `claimByISO`." Nothing can be claimed from the next second |
| Unfunded | `funded: false` | The airdrop holds less than the allocation (the guardian swept it, or funding is short); a claim would revert. Do not offer it |
| Front-run | `claim` or `claimAndShield` refuses with `claimed`, or the wallet's transaction reverts `AlreadyClaimed` | The user has the TAC already. Show their balance |
| A tiny allocation | `amountWei` close to `1e10` | A claim costs the same gas whatever it pays. The smallest allocation is 0.00000001 TAC, 1,097 of the 8,652 are under 0.01 TAC and 4,089 under 1 TAC, so for the smallest ones the gas can exceed the value. Tell the user; a sponsor should set a minimum |
| Could not read | `error` | Retry; try another proof host or RPC. Never show "not eligible" for an `error`. A host that answers 404 for a proof file is not saying the address is unlisted (all 256 files exist), so that is an `error` too |
| Wrong network | `reason: 'not-deployed'`, or `error.code: 'bad-response'` | The airdrop is on Ethereum mainnet only |

- **Gas.** `eth_estimateGas` against the live contract for the largest allocation (13 proof words), where the claim is the first in its 256-index bitmap word and pays the 20k storage set:
  `claim` and `claimTo` about 91k, `claimAndShield` about 112k. Later claims in the same word cost about 17k less. Every claim costs about the same whatever its amount.
- **Deadline.** `CLAIM_DEADLINE` is the last second at which a claim is accepted; from the next second every path reverts. Show `claimByISO` and `secondsLeft`, and prompt well before it: a transaction still pending at the deadline reverts.
- **Confirm from the chain.** A claim has landed when `isClaimed(index)` reads true (`waitClaimed` polls it) and the `Claimed` event is in the transaction's receipt or `eth_getLogs` (`address` the airdrop, `topics: [topic0, '0x' + indexWord]`).
  A wallet's "sent" and a relay's "settled" are not that.
- **Check a proof yourself.** `node tools/airdrop-verify.mjs --contract 0x4b4cb98D0C836c2783Ac46f0078b904dab533AE8 --address 0x… --proofs https://tacit.finance/airdrop/v1/proofs` recomputes the proof
  locally, asks the contract to verify it, and reports whether it is claimable. It sends nothing. `--proofs` also takes a directory (`dapp/airdrop/v1/proofs`) or any host in the table above.

## 5b. Trading: swap, route and liquidity

The AMM is [SPEC §5.5](../SPEC.md#55-amm); the op table (`OP_SWAP`, `OP_LP_ADD`, `OP_LP_REMOVE`,
`OP_SWAP_ROUTE`, `OP_WRAP_LP`, `OP_WRAP_SWAP`) is [SPEC §5.3](../SPEC.md#53-op-table). A pool is identified
by `(assetA, assetB, feeBps)` with `assetA < assetB` as a `BigInt` comparison — every function below
canonicalizes the order itself, so pass either side first.

**Link to a swap.** The front page's Swap card opens on a swap named in its address, and the card's copy button
gives the same kind of link:

```
https://tacit.finance/?from=tETH&to=cBTC&amt=0.01             0.01 tETH → cBTC, both held privately: the tETH/cBTC pool
https://tacit.finance/?from=ETH&to=cBTC&amt=0.01&private      0.01 ETH from the wallet → private cBTC
https://tacit.finance/?from=tETH&to=USDC&amt=0.01             0.01 tETH out of the pool → USDC in the wallet
```

| Parameter | Meaning |
| --- | --- |
| `from`, `to` | A coin by symbol (`ETH`, `TAC`, `USDC`), by contract address, or by its private name (`tETH`, `cBTC`, `cUSD`, `cTAC`). Without them the card pays ETH for TAC. |
| `amt` | The amount to pay, in the From coin's units. It fills the card. A private swap's address bar does not keep it; the copy link does. |
| `private` | `to`, `from` or `both` makes those sides private. A bare `private` makes the Get side private, and the Pay side too unless it is ETH, which is made private on the way in. |

A coin named by a private name needs no `private`: `tETH`, `cETH` and `cTAC` are private on their own, and `cBTC` or
`cUSD` beside one of them is the pool's note. `cBTC` or `cUSD` alone, with no `private`, is the public tacBTC or tacUSD
token, because those were the tokens' names before and old links keep working. A link only fills the form; nothing is
sent until the visitor presses the button.

**Read reserves and quote before you build anything:**

```js
const poolId = tacit.routePoolId(assetA, assetB, feeBps);
const res    = await tacit.poolReserves(poolId);   // null if the pool has never been founded
// { init: true, assetA, assetB, reserveA, reserveB, feeBps, totalShares } — reserveA is the LOW asset's reserve
```

`quoteRoute` and `quoteLpAdd` size a trade or a deposit against those live reserves before you spend
anything:

```js
const q = await tacit.quoteRoute({ asset0: assetA, amountIn, path: [{ assetNext: assetB, feeBps }] });
// { amountOut, assetFinal, hops } — null if a hop's pool is uninitialized
```

**Swap.** There is one swap op, `route()`, walked over a `path` of one or more hops — a single-hop path
is a plain swap. This is what the front page's private swap calls:

```js
const r = await tacit.route({
  walletPriv, inNote, amountIn, path: [{ assetNext: assetB, feeBps }], minOut,
  fee: await tacit.quoteOpFee(ticker, 'route'),   // relayed: at least the floor, in the input asset; 0n with selfRelay: true
});
```

`amountIn` may be less than `inNote`'s value: the rest comes back as change in the input asset, one note by
default, or `split` into 1, 2, 4 or 8 notes (`split: [v1, v2, …]`, summing to the change). A route composes up to
four hops in one settle (`MAX_ROUTE_HOPS = 4`), and its relay type is `'route'`.

**Swap straight from a deposit.** `wrapSwap` skips the note entirely — it consumes a *pending* deposit
(same two-step wrap you already know) and mints the swapped output directly:

```js
await tacit.wrapSwap({ walletPriv, fromTicker: 'cETH', toTicker: 'cUSD', amountWei, feeBps, minOut, fee });
```

There is no membership proof to build (the deposit's value is already public and exact), so `fee` and
`minOut` are the only things worth sizing carefully. `amountWei`/`index` must match whatever the deposit
was actually wrapped with — this recomputes the deposit id, it does not read the deposit back from chain.
Fee-switch pools (a nonzero protocol fee) are not supported here; use `route` against a no-skim pool
instead.

**Add and remove liquidity.**

```js
const quote = await tacit.quoteLpAdd({ assetA, assetB, feeBps, amountA });   // { addA, amountB, fee, init }; init: true = this add founds the pool
await tacit.lpAdd({ walletPriv, aNote, bNote, feeBps, fee: quote.fee });
// or straight from two deposits, no note needed:
await tacit.wrapLp({ walletPriv, aTicker, bTicker, aAmountWei, bAmountWei, feeBps, fee });
// exit:
await tacit.lpRemove({ walletPriv, assetA, assetB, feeBps, shareNote, fee: null });   // null auto-quotes
```

- **Founding a pool** (the first add) needs `selfRelay: true` — the ordinary relay path has no
  `createPairAndSettle` handling, so a relayed first add reverts `PoolNotInit`. Anyone can found a pool;
  there is no permission gate. The first add locks `MINIMUM_LIQUIDITY = 1000` shares forever (SPEC §5.3)
  and must mint more than that or it reverts; `lpRemove` enforces the same floor on the way out, so a
  pool can never be fully drained.
- **Match the ratio.** After the first add, contributing off the pool's current price donates to existing
  LPs; `assertLpInRatio` refuses a contribution beyond a 0.5% donation. `quoteLpAdd`'s `amountB` is already
  rounded to match — use it rather than computing your own.
- **`lpRemove` burns the whole share note.** A partial withdrawal needs the share note split first; there
  is no change-share output for a partial burn. The share note needs its membership witness (`.path`,
  `.root`) — rescan before removing.
- **Size notes to the quote with `ensureExactNote`** rather than rounding by hand: it finds (or splits, via
  a relayed self-send) a note of exactly the amount `quoteLpAdd` asked for.

**Prover-blind batch swaps.** `swapBatched(intent)` queues an intent into `OP_SWAP` and settles it against
others at one uniform clearing price once enough intents arrive (or a short timeout passes) — hiding an
individual trade's size inside the batch. It is tested code (`swapBatched`, `swapBatchPending`,
`swapBatchFlush`), available to call; the front page's private swaps use `route`.

## 5c. OTC: a direct two-party trade

`OP_OTC` ([SPEC §5.3](../SPEC.md#53-op-table)) settles a fixed, agreed trade between two parties in one
proof — no pool, no slippage. `dapp/confidential-otc.js` (`makeConfidentialOtc({ keccak256, pool })`) is the
assembler, used as a three-message handshake with no coordinator:

```js
// 1. Maker proposes, from their own note
const maker = otc.buildLeg({ owner: n.owner, nk: n.secret, inAmount: n.value, inR: n.blinding,
                             inLeafIndex: n.leafIndex, inPath: n.path, give: vA, recvValue: vB, recvR, changeR });
const offer = { assetA: n.asset, assetB, vA, vB, chainBinding, spendRoot: n.root, deadline: 0, maker: publicLeg(maker) };
// publicLeg always strips _r (the note blinding — a discrete-log secret, never share it, signed or not).
// It also strips nk UNLESS the leg is already signed: an unsigned leg's nk protects nothing (there is no
// spend to authorize yet) but nobody else needs it either, so it stays local. Persist this `maker` object
// (with its secret _r/nk) between steps 1 and 3, encrypted: the maker's own device finalizes in step 3.

// 2. Taker countersigns, from their own note
const taker = otc.buildLeg({ owner: n.owner, nk: n.secret, inAmount: n.value, inR: n.blinding,
                             inLeafIndex: n.leafIndex, inPath: n.path, give: vB, recvValue: vA, recvR, changeR });
const ctx = otc.composeCtx({ assetA: offer.assetA, assetB: offer.assetB, chainBinding: offer.chainBinding,
                             vA, vB, maker: hydrateLeg(offer.maker), taker, deadline: offer.deadline });
otc.signLegs(taker, ctx, 'taker');
const countersign = { ...offer, taker: publicLeg(taker) }; // taker is now SIGNED, so publicLeg keeps its nk

// 3. Maker finalizes — the taker's nk rode in on step 2, no separate channel needed
const ctx2 = otc.composeCtx({ ...countersign, maker, taker: hydrateLeg(countersign.taker) });
otc.signLegs(maker, ctx2, 'maker');
const assembled = otc.assembleOtc({ ...countersign, maker, taker: hydrateLeg(countersign.taker) });
const result = otc.verifyOtc(assembled, { merkleRootFrom: tacit.pool.merkleRootFrom });   // same checks the guest re-runs
// result: { nullifiers, leaves, fees }; the wire op is otc.toWireOp(assembled)
```

(`publicLeg`/`hydrateLeg` are the two small helpers at the top of `confidential-otc-tab.js` — strip/restore
`amount`'s BigInt-vs-string shape and the secret fields on the way in and out of a shared message.) Each
side may carve its own relay fee out of what it receives (`feeA`/`feeB`), fixed once both legs sign.

The settle is `tacit.relay.settle({ type: 'otc', op: otc.toWireOp(assembled), leaves: result.leaves, outputs, ephRand })`.
Like every relayed op that creates leaves, it takes one recovery descriptor per leaf in `outputs` (a memo to seal,
or `{ seedDerived: true }`), or the recovery guard refuses it (§4). The OTC module returns the op and its leaves;
the caller supplies those descriptors for both parties' received and change notes.

**Finalizing genuinely works between two independent strangers — no matcher, no side channel.** The taker's
`nk` rides directly in step 2's countersignature; a signed leg's `nk` cannot forge an opening for any other
context (`cxfer-core::verify_opening_sigma` is a standard, unforgeable Schnorr check over the discrete log
of the note's blinding `r`, which `nk` plays no part in), so there is nothing left for withholding it to
protect once the leg is signed, and the finalizer needs it to complete this exact trade. `_r` is the one
field that must never appear in a shared message, signed or not — `publicLeg` never includes it.

## 5d. Buyer-offline bids

`OP_BID` ([SPEC §5.3](../SPEC.md#53-op-table)) lets a buyer pre-fund an order and go offline: `buildBid`
locks `maxFill · price` of the quote asset against a grid (`minFill`, `maxFill`, `increment`), the buyer
pre-signs every fill on the grid (`presignBidGrid`) and shares the bid without its secrets (`toShareableBid`),
and any seller can fill part or all of it later with `fillPresignedBid`, no buyer action required at fill time.
(`fillBid` takes the built bid itself, which holds the buyer's blindings, so it is for a buyer filling its own.)
`dapp/confidential-bid.js` has both sides, with no shipped UI tab; import it directly as in
[§4](#4-reuse-the-dapp-modules--do-not-reimplement-the-crypto):

```js
import { makeConfidentialBid } from './dapp/confidential-bid.js';
const bid = makeConfidentialBid({ keccak256, pool: tacit.pool });

// buyer, once, then offline: sign every fill on the grid, share the bid without its blindings
const built  = bid.buildBid({ assetA, assetB, minFill, maxFill, price, increment, chainBinding, spendRoot,
                              buyerOwner, nk, fundRSecp, fundLeafIndex, fundPath, bidSecret });
const shared = bid.toShareableBid(bid.presignBidGrid(built));

// any seller, any time before the buyer cancels
const filled = bid.fillPresignedBid(shared, { chosenF, sellerOwner, sellerNk, sellerInAmount, sellerInRSecp,
                                              sellerInLeafIndex, sellerInPath, sellerRecvRSecp, sellerChangeRSecp, fee });
const result = bid.verifyBid(filled, { merkleRootFrom: tacit.pool.merkleRootFrom });
// { seedDerived: true } per leaf: the buyer's outputs recover from bidSecret; the seller keeps its own blindings
await tacit.relay.settle({ type: 'bid', op: bid.toWireOp(filled), leaves: result.leaves, outputs: result.leaves.map(() => ({ seedDerived: true })), ephRand: () => 1n });
```

`bidSecret` is a dedicated 32-byte secret (not the wallet seed) that derives every per-fill output
blinding; keep it, or re-derive it from the seed and the funding note's commitment
(`tacit.pool.deriveBidSecret(seed, fund.cx, fund.cy)`). A partial fill mints the buyer a refund note for
the unfilled remainder in the same settle; a full fill mints none.

**Hand the bid to a seller yourself — there is no on-chain listing or discovery for it.** The dapp gives
you the cryptography to build, fill and verify a bid; publishing one so a seller can find it is the same
off-band exchange an OTC offer needs. **Recovering a filled bid's outputs also needs its own path**: the
seller never learns the buyer's output blindings, so the ordinary memo scan can't find them —
`recoverBidOutputs({ seed, bid, leafSet })` walks the grid and matches leaves directly. A multi-fill
resting order is the same primitive repeated (`buildRestingBid` / `fillRestingLot` /
`recoverRestingBidOutputs`), cancellable by spending its current head note.

## 5e. Adaptor swaps

`OP_ADAPTOR_LOCK` / `_CLAIM` / `_REFUND` ([SPEC §5.3](../SPEC.md#53-op-table)) lock a note under a
Schnorr adaptor point `T`, so claiming it reveals the discrete log the other leg of a cross-chain swap
needs. The fast bridge ([`FAST-BRIDGE.md`](./FAST-BRIDGE.md)) runs on them.

- `dapp/adaptor-signature.js` has the presign, complete and extract primitives for both an EVM-side kernel
  adaptor and a Bitcoin-side BIP-340 adaptor.
- `dapp/confidential-adaptor.js` (`makeConfidentialAdaptor({ keccak256, secp, signSchnorr, curveOrder, pool })`)
  assembles the Ethereum-side ops: `buildAdaptorLock`, `buildAdaptorClaim` and `buildAdaptorRefund` return the
  witnesses the `exec-adaptorlock.rs` / `exec-adaptorclaim.rs` / `exec-adaptorrefund.rs` harnesses read. The caller
  supplies the Merkle witnesses and seals the memos.
- `dapp/adaptor-xswap.js` sequences a swap between a Bitcoin Tacit note and a pool note: the terms each side
  checks before it locks, the deadline windows, and how the Bitcoin locker finds its lock again from its key
  (the Bitcoin lock itself is `dapp/adaptor-btc-lock.js`).
- `dapp/adaptor-swap.js` is the generic two-leg state machine: role assignment, the initiator-claims-first
  ordering, and the `farDeadline > nearDeadline` margin that keeps the second claimant from being left with an
  unclaimed leg. `dapp/cbtc-redemption.js` and `dapp/cross-chain-orderbook.js` build a cBTC redemption market on it.

## 5f. Bridging between chains

The normative description is [SPEC §6](../SPEC.md#6-reflection-and-the-bridge); this is the practical
shape of each direction, with a real, fully-settled TAC round trip
([`DEPLOYMENTS.md#tac`](./DEPLOYMENTS.md#tac)) as proof both directions actually work end to end.

**Ethereum → Bitcoin** is one call:

```js
const r = await tacit.crossOut({
  walletPriv, notes, amount, destOwner, destChain: 1,   // destOwner: the recipient's x-only Taproot key
});
```

`notes` must be one asset and sum to exactly `amount + fee` — a bridge burn has no change output, so
pre-split first if you're not sending a note's full value. `destOwner` has to be a real, non-zero x-only
key: an owner label here would mint a note nothing can spend. This settles `OP_BRIDGE_BURN` on the pool;
reflection then recognizes and folds the Bitcoin-side mint once one exists — building and broadcasting that
Bitcoin transaction is a separate step from `crossOut` itself, since it needs its own Bitcoin signing key and
funding UTXO, not something the Ethereum-side call has access to.

`crossOut`'s return carries everything the Bitcoin side needs: `crossOuts[].claimId` (verified against the
real `CrossOutRecorded` event, not just the client-side prediction), `cx`/`cy`, `destOwner`, and `ethBlock`
(the settle's own Ethereum block — see below for what it's for). Two ways to finish the Bitcoin side:

- **`makeCrossoutBroadcaster({ buildAndBroadcastEnvelope, workerBase })` (`dapp/crossout-broadcast.js`)**,
  dependency-injected on your own Bitcoin commit/reveal broadcast, with `workerBase` the relay API
  (`https://api.tacit.finance`): `broadcast.completeCrossOutOnBitcoin({ ...r, ...r.crossOuts[0], block: r.ethBlock, waitOpts })`
  waits until the crossOut is safely coverable (see below), then broadcasts. Spread the whole `crossOut()`
  result and pass its `ethBlock` as `block`: `block` **and** `claimIdVerified` are both checked. `waitOpts`
  matches this SDK's usual `{ intervalMs, timeoutMs, onUpdate }` convention.
- **`tools/build-crossout-mint.mjs`** — a CLI, build-only: takes the same fields plus a funding UTXO and
  writes the two signed transactions to a file for you to review and broadcast by hand.

**Confirmation depth is the same for both directions of the bridge.** A Bitcoin-side fold — this re-mint, or
a bridge burn's own onboarding — only happens once its block reaches the pool's `REFLECTION_CONFIRMATIONS`
depth (24 on the mainnet pool, roughly four hours of Bitcoin blocks). That's the normal latency either way,
not a sign anything is wrong.

**The two directions differ in what happens if you're early, and it comes down to who can guarantee
uniqueness.** A bridge burn spends a real Bitcoin UTXO, so Bitcoin's own consensus guarantees there is
exactly one valid burn for that coin — reflection can let an unmatched burn sit and complete in any later
batch once its provenance is registered, with no ambiguity about which transaction is the real one. A
crossOut's Bitcoin-side claim has no such built-in uniqueness — nothing on Bitcoin stops more than one
transaction from claiming the same crossOut — so the guest resolves it once, at scan time, against its
current view of Ethereum state, and whichever claim is a member at that moment wins; a later claim for the
same crossOut is a no-op, not a retry. `GET /reflection/eth-state/covers?block=N` answers the one question
that actually matters here — is Ethereum block `N` (a crossOut's own `ethBlock`) already covered by the
reflection worker's current view — so broadcast the reveal only once that says yes, not the instant the
crossOut itself settles. `completeCrossOutOnBitcoin` above checks this for you; building the reveal by hand
should check it too before broadcasting.

**Coverage is only half of "safe to broadcast". The other half is the claimId.** `fold_crossout` hashes
`claim_id` into its membership check, so a reveal built from a claimId that is merely *predicted* — rather
than the one the pool actually recorded — can never fold, and fails exactly as silently as broadcasting too
early. `crossOut()` corroborates its prediction against the real `CrossOutRecorded` event in the settle
receipt and reports the outcome as `claimIdVerified` (with `claimIdNote` saying why, when it could not).
`completeCrossOutOnBitcoin` refuses to broadcast unless that flag is `true`, before it spends so much as a
coverage poll. If you corroborate the claimId yourself, pass `claimIdVerified: true` explicitly. Note that
`ethBlock` is only populated alongside a corroborated claimId, since the two are read together.

### Bitcoin-lane AMM refunds need a fresh key

`T_SWAP_VAR`, `T_SWAP_ROUTE` and the swap-batch fold never skip an op they cannot execute — expired, below
`min_out`, stale reserves, a malformed proof. The vin scan has already nullified the input by then, so
skipping would destroy it. They refund instead, minting a note that commits **the input commitment verbatim**
under the refund output's x-only Taproot key.

A Bitcoin-homed note's nullifier is `keccak(leaf ‖ "spent")` over a leaf of `(asset, Cx, Cy, auth_key)` — with
**no outpoint in it**. That is deliberate: it is what lets the reflection and the settle guest agree on one
nullifier per note. It also means the refund's identity is fully determined by the commitment and the key. So
if the refund pays a key one of the spent inputs was homed at, the refund's nullifier is byte-identical to the
one the scan just spent. The note appends to the tree and reads as live, but it can never be spent. The input
is gone and the refund is unspendable.

Refunding to the address the input came from is the obvious thing to build, and the refund branch runs whenever
the swap does not clear: the pool's reserves moved so the proof is stale, an input was added, or the intent
expired. So:

- Derive a **fresh** key for every refund output. Never an input's key, never another intent's refund key in
  the same transaction (two refunds under one key collide with each other for the same reason).
- Call `assertFreshRefundKey({ refundSpk, inputAuthKeys, otherRefundSpks })` from `dapp/amm-refund-key.js`
  before you sign. It checks both cases and explains the failure.

**Why the shape is like this, and why the rule lives in your builder.** Two decisions meet here, and each is
right on its own.

The refund commits the input commitment *verbatim* because that makes conservation **syntactic** rather than
proven. The refunded note is the input note's commitment, so there is no arithmetic for a prover to get wrong
or to manipulate — no range proof, no kernel, no prover-chosen blinding. Minting a fresh commitment for "the
same" value would instead require the guest to verify a prover-supplied opening, reintroducing exactly the
class of error a refund exists to avoid.

The leaf omits the outpoint because that is what lets the reflection, which sees a Bitcoin output, and the
settle guest, which sees a spend request, compute the **same** leaf and therefore the same nullifier for the
same note. A note with two identities depending on which lane looked at it would break the cross-lane gate
that stops it being spent on both chains — a far worse property to give up.

Together they fix a note's identity as `(asset, commitment, key)`. A refund pins the asset and the
commitment, so the key is the single degree of freedom, and the protocol asks you to spend it.

And the guest genuinely cannot enforce this at fold time. By the time it folds a refund the Bitcoin
transaction has already confirmed and the input has already been nullified by the vin scan. Refusing would
either halt the lane or strand the very input the refund exists to return — both worse than minting a note
that cannot be spent. Before broadcast is the only moment the choice is still open, which is why the rule
lives in the builder rather than in the program.

### A Bitcoin swap batch of one is not confidential

The Bitcoin-lane batch publishes its net reserve deltas in the envelope, in the clear. That is deliberate and
load-bearing: it is what lets any indexer rebuild the pool's reserves from chain data alone, which is the
basis of the Bitcoin-side AMM. The consequence is that a batch with a single intent has no anonymity set —
the net delta *is* that trade, readable straight off the transaction, with no cryptographic work required.
Amounts are hidden by being mixed with other people's, and one trade mixes with nothing.

`assertBatchAnonymitySet({ nIntents, acknowledgeSingleIntent })` in `dapp/confidential-swapbatch.js` refuses a
single-intent batch unless you say explicitly that you want one; the EVM-lane batcher defaults to a minimum
of four. The fold accepts `n_intents == 1` and always will — it is consensus-valid — so this is a choice the
builder makes on the user's behalf, not something the protocol can decide.

The settle lane does not share this shape: `OP_SWAP_BLIND` proves the excess with a Schnorr proof of
knowledge rather than publishing a residue.

**Bitcoin → Ethereum** is two steps: a Bitcoin-side bridge burn, then a relayed mint on Ethereum. A
Bitcoin-side spend into a bridge-burn envelope (`0x2B`, [SPEC §3.7](../SPEC.md#37-bridge-and-cross-chain-ops))
is what reflection watches for; once it's confirmed and proven, the pool mints the note once via
`OP_BRIDGE_MINT`, keyed by the burn's own id. TAC is the one asset whose Bitcoin-side transfers reflect unbound
already ([SPEC §6.2](../SPEC.md#62-bitcoin--ethereum)), so a plain Bitcoin-side send needs no separate
onboarding step before it can bridge; other assets onboard through `T_CXFER_BOUND`, a bridge burn, or as
AMM/farm/bid outputs first.

The reflection reads every envelope from the burn transaction's first input, as a Taproot script-path spend
(`vin[0]`'s witness is `[signature, script, control block]`, with the envelope pushed inside the script). How
the burn is broadcast depends on where the burned note comes from:

- **A reflected note** (one the reflection already holds — the common case, and every note a Bitcoin wallet
  received through the pool) is found by its outpoint among *any* of the burn's inputs, and the burn must
  spend exactly one such note. The envelope therefore rides a separate commit output spent as `vin[0]`, with
  the note spent by a normal key-path input alongside it: an ordinary commit/reveal pair. Both transactions
  are policy-standard and broadcast through any node or explorer.
- **A burn-deposit** (a never-reflected note onboarded by the burn itself) is different: the guest takes the
  burned note to be the burn's first input, so the note's own input must carry the envelope. The envelope
  names that note, so it cannot sit in the note's pre-committed Taproot tree, and the witness item carrying it
  ends up over Bitcoin Core's 80-byte standardness limit. The transaction is consensus-valid but ordinary
  relay (mempool.space, blockstream.info) refuses it. This is a property of the current guest, not a
  badly-built transaction. [MARA Slipstream](https://slipstream.mara.com/docs/) accepts exactly this kind of
  transaction into a miner-side queue, which is how every burn-deposit that has landed was broadcast,
  including the round trip linked above.

`dapp/burndep-broadcast.js` (`makeBurnDepositBroadcaster`) wraps that path: `submitToSlipstream(txHex)` posts
the reveal to MARA's queue, `waitForBurnDepositMined({ txid, checkConfirmed, ... })` polls until an injected,
real chain check (an esplora lookup, or the relay API's own `/chain/tx` — MARA's own queue status is
progress-only, not proof of inclusion) reports it landed, and `registerBurnDeposit({ burnTxidDisplay, bundle })`
posts the provenance to `POST /reflection/burndep` (permissionless — the guest re-verifies everything
in-zkVM regardless, so this is a liveness convenience, not a trust boundary) so the reflection worker's
batch-builder finds it without blindly rescanning every block. `completeBurnDepositToEthereum({ ... })` runs
all three in order, registering only once real confirmation is observed.

**Minting on Ethereum, gasless.** The burn fixes the Ethereum destination note: its envelope carries
`destLeaf = leaf(asset, Cx, Cy, owner)`, and the mint proves `v_burn == v_out + fee`, paying `fee` in the burned
asset to whoever settles it. So the relay fee is chosen *when the burn is built*: commit the destination to
`destValueFor({ burnValue, fee })` (the burned value minus a fee on the two-significant-digit ladder, e.g.
`ladderFee(await tacit.quoteOpFee(ticker, 'bridgemint'))`, or the floor from `GET /confidential/quote`). A
destination committed to the full value mints with fee 0, which the relay settles within its free daily budget.
A holder with no ETH can therefore complete the whole direction through the hosted relay.

For a reflected note, `tacit.bridgeMint.buildBridgeBurnEnvelope({ asset, bitcoinPoolRoot, chainBinding, burned, fee, dest })`
returns the 161-byte `0x2B` payload with the destination already net of the fee, the burned note's nullifier
and the destination opening to keep for the mint. Pass a `deriveDestBlinding` built from
`makeBridgeMintRecovery({ hmac, sha256, curveOrder })` (`bridge-mint-recovery.js`) rather than a random
`dest.blinding`, so the minted note is recoverable from the seed:

```js
import { makeBridgeMintRecovery } from './bridge-mint-recovery.js';
const { deriveBridgeMintBlinding } = makeBridgeMintRecovery({ hmac, sha256, curveOrder: secp.CURVE.n });
```

with `dest.owner = nkToOwner(deriveNote(priv, asset, i).secret)` for a small index `i`. The seed walk finds a
minted note by trying round amounts and the values it is given, and a destination net of a fee is usually not round,
so also seal a memo at mint time (`recovery: { ownerPub, secret }` below) whenever the fee is nonzero.

**Burning it on Bitcoin.** `dapp/bridge-burn-broadcast.js` (`makeBridgeBurnBroadcaster`; `tacit.bridgeBurnToPool` is
the same thing aimed at the pool's own chain binding) wraps that payload into the transaction pair and broadcasts
it. The commit pays a Taproot output whose single leaf carries the envelope. The reveal spends that output by
script path as `vin[0]` and the note by key path as `vin[1]`, and returns the note's sats and the commit's value,
net of the fee, to the wallet. Both are ordinary transactions, relayed by any node or explorer, paid in BTC:

```js
import { makeBtcWallet } from './bitcoin-taproot-wallet.js';

const { prims } = makeBtcWallet({ priv: btcPriv, fetchUtxos, broadcastTx, fetchFeeRate }); // esplora-style I/O
const b = await tacit.bridgeBurnToPool({
  prims,
  note: { txid, vout, sats, asset, value, blinding }, // the wallet-held reflected note: display txid, its UTXO's sats
  notePriv,                                           // the key of the note's P2TR output (its auth key)
  fee: ladderFee(await tacit.quoteOpFee(ticker, 'bridgemint')), // or 0n to mint at no fee
  dest: { owner: destOwner },
  deriveDestBlinding: (nu) => deriveBridgeMintBlinding({ privkey: priv, nullifier: nu }),
  isSpendable: (u) => isPlainSats(u),                 // required (or pass fundingUtxos): which UTXOs are plain sats
});
// b.revealTxid, b.burnId, b.dest (the destination opening), b.mintArgs
```

Before signing anything it checks the note against the relay's reflected state (`GET /reflection/dump`) and
refuses what the reflection would not record as a bridge-out. A note that is not in the reflected live set yet (wait
for its block to fold), an opening, asset or key that differs from the reflected note, a class that differs from
the note's own (unbound class 1, bound class 2, read from the live set), and a bound note aimed at a deployment it is
not bound to are all refused. So are a fee off the ladder or a destination not net of it, and a fee rate under
1 sat/vB. That matters because the reflection nullifies any reflected note a transaction spends: a burn it cannot
record still spends the note. For the same reason coin selection for the commit never takes a reflected note, a cBTC
lock or a protected outpoint. Notes the reflection does not track (an unbound non-TAC note, a note whose block has
not folded) and inscription or rune sats are invisible to that check, so the caller must say which sats are plain:
pass `isSpendable`, a filter that excludes them (the dapp's safe sats selector), or an explicit `fundingUtxos` list.
Without either, the burn is refused rather than funded from a guess. Before broadcasting it reads the reveal back with the reflection's own parser: the
envelope must be at `vin[0]`, and the burned note must be the only reflected note spent. `buildBridgeBurnTxs` returns
the signed pair without broadcasting. If the reveal fails to broadcast after the commit went out, the error carries
`commitTxid` and the signed `revealHex` to retry.

So a holder with only Bitcoin enters the pool in three steps: burn with `bridgeBurnToPool`, paying BTC through
standard relay; wait until the reflection has folded the reveal's block (`REFLECTION_CONFIRMATIONS` deep, then
proven; `GET /reflection/status` shows the attested height); then `bridgeMint({ ...b.mintArgs, recovery })`, which
the relay settles and pays itself from the note. MARA is needed only for a burn-deposit of a never-reflected note
(above).

Once the reflection has folded the burn, `dapp/confidential-bridge-mint.js` builds and submits the mint
(`tacit.bridgeMint` is the same instance, wired to the dapp's relay):

```js
import { txidInternal } from './confidential-bridge-mint.js';

const r = await tacit.bridgeMint.bridgeMint({
  chainBinding: tacit.chainBindingHex(),        // the deployment the burn envelope targeted
  asset,                                        // the pool asset id of the burned note
  spentTxid: txidInternal(burnedNoteTxidDisplay), spentVout, // the burned note's outpoint
  burned: { value, blinding, owner: taprootXonly },          // the burned note's opening
  dest:   { value: destValue, blinding: destBlinding, owner: destOwner }, // the committed destination
  recovery: { ownerPub, secret: destNk },       // seal a memo; or { seedDerived: true } if destBlinding came
});                                             // from deriveBridgeMintBlinding (bridge-mint-recovery.js)
```

It reads the note tree and the bridge-burn set from the relay's public `GET /reflection/dump`, detects the
burned note's source class (reflected, reflected and bound, or burn-deposit), checks that the burn committed
to exactly the given destination, and signs the conservation kernel with the implied fee. It refuses a fee off
the ladder and a burn the reflection has not folded yet. The op is posted to `POST /confidential/submit` as
type `bridgemint`, with the same shape as `contracts/sp1/confidential/harnesses/exec-bridgemint.rs`;
`buildBridgeMintOp` returns it without submitting, for a caller that proves elsewhere. The mint proves against
the burn root the pool holds at settle time, so a mint built just before a newer reflection lands is stale.
The relay looks at the op before it takes it: the burn id, the destination leaf and the burn set's path must
reach a root, and that root must be the one the pool holds. `POST /confidential/submit` answers `stale_root`
(409) for a mint built on an older root, and `not_a_burn` (400) for one that is not the mint of a recorded burn
to the destination that burn pinned. A mint on an older root is first made current: the op has a holder's half (the two
commitments, the range proof, the kernel, which need the openings and name no root) and a public half (the burn set's
path under the burn root, the note tree's path), and the relay reads the public half again from the reflected state, when
that state is the one the pool's burn root was taken from; `stale_root` comes back only when it cannot (the saved state is
ahead of the chain, or the burn is not recorded). `bridgeMint` builds the mint again from a fresh dump on `stale_root`
(three tries); a caller that builds its own op does the same. A mint with no fee spends one of the day's free relayed
settles (`free_budget` when they are used up, after which it can be sent from the holder's own account), and one
burn takes at most four of them a day.

A one-step bridge can hand its mint to the relay when its burn is sent, so the mint finishes with the page closed.
`bridgeMintParts` builds the holder's half alone (no reflected state is read), and `armMint` posts it with the memo the mint
carries to `POST /confidential/arm` (`{ type: 'bridgemint', op, memos }`): the relay checks the range proof and the kernel,
keeps the half for two weeks, and once the burn is recorded on the root the pool holds it adds the public half and queues
the mint as an ordinary job (the same door, the same free settles). Nothing sent opens either note. `GET
/confidential/armed?dest=<destination leaf>` says where it is (`armed`, `queued` with its `jobId`, `minted`, `failed`,
`unknown`). An armed mint that the relay has not queued a quarter of an hour after the burn was recorded is built and sent
by the page, as before.

An op of a type the relay sponsors without a fee (`cbtcmint`, `cdpmint`, `cdptopup`) must carry the fields its prover reads;
one that does not is answered `bad_op` (400) before it takes a place in the queue or a free settle. The check is of shape
only: the chain is judged by the relay's own gates and the guest.

The relay's free settles are counted per day and per class (`GET /relay/economics`, `sponsorship`): bridge mints
(`bridge`), cBTC mints (`onboard`), cUSD loans, repayments and top-ups (`cusd`), farm upkeep, untipped wraps, private
sends and the rest. While gas is cheap (under `FREE_RELAY_CHEAP_GWEI`, 0.06 unless set, for as long as the relay holds
the prover credit it keeps for its Bitcoin attests) the allowances open: the bridge, cBTC and cUSD classes have no
daily limit, and every other limit and the day's total are multiplied by `FREE_RELAY_CHEAP_MULT` (4). `sponsorship.cheapGas`
says whether that is on, and the figures in `classes` and `total` are the ones in force. A job the relay declines to
prove (it says "not proved" or "nothing was spent"), or fails on its own account, gives its settle back.

The TAC round trip linked above is a real, fully independent-verified example of exactly this: an Ethereum
crossOut, its Bitcoin-side re-mint, a Bitcoin-side return burn, and the mint back on Ethereum — four
separate settled transactions, each hash checked against live chain state before being written down here.

## 5g. Cross-chain messages (EthCallOutbox / T_ETH_CALL)

Two value-free message channels run alongside the value lanes, in opposite directions. `T_BTC_CALL` (0x68) is
a Schnorr-signed Bitcoin transaction authorizing an Ethereum call, surfaced to the pool as a pending call and
fired by the off-pool `BtcCallExecutor`. `T_ETH_CALL` (0x69) is the mirror: `EthCallOutbox.send()` on
Ethereum, folded on the Bitcoin side into an honored-message set.

**They carry no value, by construction.** An outbox record commits `(destChain, ns, sender, payloadHash)` —
no amount, ever — so honoring one authorizes no mint, no note and no transfer. The effect of a fold *is* the
honored-set entry. That is what makes the channel safe to treat as data rather than as money, and it is worth
keeping in mind when deciding what to put behind it.

**The channel is at-least-once with sender-driven retry, not exactly-once.** Two things can cause a
particular Bitcoin transaction's 0x69 to be dropped:

- The prover supplies a bad membership witness for it. The fold is deliberately skip-not-panic — a fabricated
  0x69 costs anyone a Bitcoin transaction to broadcast, and aborting on one would let that person halt the
  lane for everybody. The same tolerance means a genuine message can be silently passed over.
- The batch scanning that block is a forward batch (no Ethereum-state bundle attached). A forward batch
  carries a zero message-set root, so every 0x69 in it fails membership.

Neither is a completeness gate, and that is also deliberate: requiring every message to fold would let one
unfoldable message brick the lane permanently. A Bitcoin transaction is scanned exactly once, so a dropped
message is dropped for that transaction — but **not for that intent**. `msgId` is
`keccak256(outbox ‖ chainId ‖ recordHash ‖ index)` over a monotone index, so calling `send()` again produces a
fresh `msgId` and a fresh fold attempt, even with a byte-identical payload.

**So, practically:** treat the outbox as a retryable channel. After sending, confirm the message landed in the
honored set rather than assuming it did, and re-send if it did not. Do not put a one-shot emergency action, a
governance execution that must fire exactly once, or anything whose timing you cannot control behind it
without a confirm-and-retry loop in front. Anything idempotent — an attestation, a pointer update, a data push
— fits the channel well as it stands.

**Which outbox is honored is fixed in the guest**, not configurable: the reflection program pins
`ETH_CALL_OUTBOX` as a build constant and asserts it on every cycle, so changing it requires a program rebuild
and a new deployment. That is the intended one-way door — it means no operator can redirect the channel at a
different contract — and it is why the outbox address is not surfaced as a settable parameter.

## 5h. The EVM pool: a separate, multichain private-ETH pool

`TacitEvmPool` is Tacit's other pool: the chain's native token only (ETH; FRAX on Fraxtal), one fixed Groth16
circuit proved on the user's own device, no SP1, no relay witness, and no state shared with the confidential pool
above. It is immutable and live, unchanged, at the same addresses on Ethereum mainnet, Base, Robinhood Chain, MegaETH
and Fraxtal:

| | |
|---|---|
| `TacitEvmPool` | `0x000000c2A20657CE25f2Ba99737933D031AFBEE9` |
| `TacitEvmPoolRouter` | `0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5` |
| Chain ids | Ethereum `1`, Base `8453`, Robinhood Chain `4663`, MegaETH `4326`, Fraxtal `252` |
| Deploy blocks, transactions | [`contracts/deployments/evm-pool.json`](../contracts/deployments/evm-pool.json) |

On Ethereum the same contracts also run token pools (USDC, USDT, TAC, and the TAC vaults' TACD and TACE) at
their own addresses ([`EVM-POOL.md`](./EVM-POOL.md#addresses)).

The full guide — the ceremony, the router's deposit/wrap/receive boxes, relaying mechanics, moving to an L2 —
is [`EVM-POOL.md`](./EVM-POOL.md). This is the smallest working loop.

### The standalone wallet

`dapp/evm-pool/tacit-evm-pool-wallet.js` is the whole client as one dependency-free ES module — key
derivation, note scanning, Groth16 proving (snarkjs, in a Worker started from a Blob) and submission — built
from `dapp/evm-pool-wallet.js` by `node build/build-evm-pool-wallet.mjs`. It is served at
`https://tacit.finance/evm-pool/tacit-evm-pool-wallet.js`. To pin the copy you vendor, take its SHA-256
yourself (`shasum -a 256`); it changes with the bundle or the ceremony artifacts.

```js
import { makeEvmPoolWallet } from './dapp/evm-pool/tacit-evm-pool-wallet.js';

const w = await makeEvmPoolWallet({
  provider,                       // EIP-1193, on chainId; signs, and reads unless `rpc` is given
  chainId: 1,
  identityKey,                    // the wallet's 32-byte Tacit identity key
  artifacts: { wasm, zkey, vk },  // transact.wasm, transact_final.zkey, transact_vk.json — or an async loader
  relay: 'https://tacit-evm-pool-keepers.onrender.com/1/evm-pool/keeper',  // optional; omit to prove + send from `provider` alone
});

await w.sync();                             // { balance, notes, leaves, block }
await w.deposit(10n ** 16n);                // from the connected wallet, into a private note
await w.depositTo('bp1…', 10n ** 16n);      // the same, into a private note for someone else
await w.send('bp1…', 5n * 10n ** 15n);      // private payment to another Secret Sats address
await w.withdraw('0x…', 10n ** 15n);        // out to a public address
```

`identityKey` seeds the same address the Bitcoin shielded pool uses
(`HMAC-SHA256(identityKey, "tacit-btc-pool-seed-v1")`), so one Secret Sats address (`bp1…`, `w.address`)
receives in both pools. Pass `artifacts` as an async loader (called only the first time an action proves)
rather than the files themselves, and opening, `sync`, `balance` and the address need no network fetch of the
proving files; opening never asks the wallet to connect either.

Full surface: `sync()`, `balance()`, `address`, `notes()`, `receive.address` / `receive.waiting()` /
`receive.sweep()`, `deposit(wei)`, `depositTo(bp1, wei)`, `send(bp1, wei)`, `withdraw(0x…, wei)`, `quote()`,
`bridgeOut(toChainId, wei, { l2Rpc })`, `toV1(wei, commit, { via })`, `held()`, `finishHeld(box)`, `backfill()`, `rescan()`,
`setArtifacts({ wasm, zkey, vk })`, `terminate()`. `deposit`/`depositTo`/`send`/`withdraw`/`toV1`/`receive.sweep` each
take a trailing `{ via: 'self' | 'relay', onStep(msg) }` (`bridgeOut`'s is `{ l2Rpc, onStep }`); with no `relay` configured,
every action is proved on-device and sent from `provider` (no fee beyond gas), and with one, spends go through
it unless called with `{ via: 'self' }`.

**For a quick first sync, pass `partial: true` and call `backfill()`.** A wallet with nothing stored then starts at the pool's newest
[catch-up point](./EVM-POOL.md#catch-up-points) instead of its first block. Until the history before the point is read, `sync()`
returns `behind` (the point, `{ size, block }`), and the balance and spends leave out any older notes, so show the balance as unfinished:

```js
const w = await makeEvmPoolWallet({ …, partial: true });
let s = await w.sync();                     // the notes since the point; s.behind is set
if (s.behind) s = await w.backfill();       // the rest; s.behind is null once the balance is whole, else call it again later
```

**To run it outside a browser, pass `prove`.** The built-in prover needs a browser's `Worker`, which Node does not have. `prove` takes the
circuit input and returns `{ proof, publicSignals }` in snarkjs's format. It can be snarkjs itself (install `snarkjs@0.7.6`, the version the
wallet is built with) or a native prover such as rapidsnark: make the witness file from the input and `transact.wasm`, run rapidsnark on it,
and `JSON.parse` the proof and public signals files that rapidsnark writes. With snarkjs:

```js
import { readFileSync } from 'node:fs';
import * as snarkjs from 'snarkjs';
import { makeEvmPoolWallet } from './dapp/evm-pool/tacit-evm-pool-wallet.js';

const vk = JSON.parse(readFileSync('transact_vk.json', 'utf8'));
const prove = async (input) => {
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, 'transact.wasm', 'transact_final.zkey');
  if (!(await snarkjs.groth16.verify(vk, publicSignals, proof))) throw new Error('the proof does not verify');
  return { proof, publicSignals };
};
const w = await makeEvmPoolWallet({ provider, chainId: 1, identityKey, prove });
```

- **Load it as an ES module.** If you copy the wallet file into a project of your own, set `"type": "module"` in that project's
  `package.json` or rename the file to `.mjs`. Older Node versions (20.11 and 22.3, for example) otherwise cannot import it.
- **`provider` has to sign and send.** A plain RPC URL is not enough. On a server, wrap your signer in `{ request({ method, params }) }` that
  answers `eth_chainId`, `eth_requestAccounts` (the signer's address) and `eth_sendTransaction`, and passes the reads on to a node, or
  give `rpc` for the reads.
- **Check the files and the proof yourself.** Leave `artifacts` out and compare the SHA-256 of the wasm, the zkey and the vk with
  `dapp/evm-pool/pin.json`. The wallet refuses an answer for any statement but the one it asked for, but it does not verify the proof:
  do that in `prove`, as above. Without it, a bad proof is caught only by the `eth_call` the wallet makes before your signer sends,
  which is as good as the node that answers it, and with a `relay` it is handed to the relay as it is.
- **Run the prover yourself, not as someone else's service.** Its input holds no key that can spend, but it names the notes a spend uses
  and creates, with their amounts: the link the pool hides. It also holds the nullifier key of each note spent. A prover who sent you one
  of those notes can work out the wallet's nullifier secret from it, and with that find all your private ETH addresses and see when any
  note they sent you is spent. A prover who knows or guesses the recipient can also submit a withdrawal that leaves no change after you
  decided not to send it.
- **Run one action at a time.** With snarkjs each proof in progress takes about 1 GB, and of two proved against the same state of the pool
  only one can land: the wallet proves the other again, but its first transaction may already have cost gas.
- **End the script.** The threads of snarkjs keep it from exiting: call `await globalThis.curve_bn128?.terminate()` after the last proof.
- **With a `relay`, pass `maxFee`.** Outside a browser the wallet does not check the relayer's address, only that the fee is below a
  fixed limit (0.05 ETH on Ethereum).

**Pass a `store` that lasts, and check `held()`.** `bridgeOut`, `toV1` and the lower-level `withdrawAndCall` pay a box that only
their intent opens. The wallet keeps that intent in `store` before anything is sent and throws an error with `escrow` set if the
box was paid but not run. `held()` lists such boxes and `finishHeld(box)` finishes or returns one from the user's wallet. Do
not send the payment again.

**Pass `once: true` for a payment a person pressed a button for.** A relay can send a payment while its answer is lost on the way
back. With `once`, `send`, `withdraw` and `bridgeOut` keep such a payment in `store` and throw an error with `again` set. Leave the
form as it is and let them press again: the same payment (the same call, recipient and amount) is then that one, found on the chain
or built from the same notes, so it goes out once. `unanswered(kind, to, wei)` gives the sentence for the form and
`lastPress(hash)` the one for the result.

**`bridgeOut` and `toV1` change shape if you drop to the lower-level module — don't mix the two up.** As shown
above, the standalone wallet's `bridgeOut`/`toV1` take their chain id/amount/commit positionally, with the
extras trailing in one object. `dapp/evm-pool-wallet.js` — the module underneath, useful on its own if you
bring your own prover — exposes the *same-named* methods with a different shape: single destructured objects,
`bridgeOut({ toChainId, amount, l2Rpc, onStep })` and `toV1({ amount, commit, via, onStep })`. A positional call
against the low-level module doesn't fail where you'd notice: the first argument destructures to `undefined`
fields and the trailing options object is dropped entirely, so it fails downstream with a confusing error (or
just the wrong chain) instead of pointing at the actual mistake. Match the call shape to the module you
actually imported.

`l2Rpc` is required only for Robinhood Chain: `bridgeOut` only reads it on the `arbitrum`-kind bridge, to price
the L1→L2 retryable ticket from the L2's own gas price. Base's OP-stack deposit needs no L2 RPC.

### Moving to V1

`toV1` withdraws from the EVM pool and wraps into the confidential pool (V1) in one on-chain transaction — but
that covers less ground than it sounds like. `TacitEvmPoolRouter.withdrawToV1` calls the pool's withdrawal and
`_completeWrap` in the same transaction, and `_completeWrap` calls `V1.wrap(assetId, amount, commit)` — the
same function any plain `pool.wrap()` deposit calls, which only escrows the funds and registers a pending
deposit, exactly as §1 describes. So `toV1` is atomic over the EVM-pool withdrawal and the V1-side deposit
registration, not over the full trip to a spendable V1 note: the V1 side still needs its own settle proof
afterward.

```js
const built = tacit.buildWrap({ walletPriv, amountWei: 10n ** 16n, ticker: 'cETH', index: await tacit.nextWrapIndex({ walletPriv, ticker: 'cETH' }) });
await w.toV1(10n ** 16n, built.commit);          // withdraws from the EVM pool, registers the V1 deposit — one tx
await tacit.submitWrapSettle({ built });         // separate: turns that pending deposit into a spendable V1 note
```

`commit` must be a V1 wrap commitment you already hold the opening for — only whoever built it can settle the
deposit `toV1` creates. If `submitWrapSettle` then fails transiently, recover it exactly as any wrap: rebuild
`buildWrap` at the same `index` and retry (above).

### Relaying

A keeper runs on each chain so a user never needs gas or a funded address; its fee comes out of the shielded
funds in the same call. The standalone wallet uses it automatically once `relay` is set. It is a
submission-based service, not a scanner — the client posts the intent (a deposit, a wrap, a receive box to
watch, or a proven transaction) rather than the keeper discovering one on its own. The routes are in §6, as an
addition to the confidential pool's relay: two unrelated services for two unrelated pools.

## 6. Relay API

Base `https://api.tacit.finance`. Everything below is public; nothing needs a key.

| endpoint | |
|---|---|
| `POST /confidential/submit` | `{ type, op, memos, mode?, feeAsset?, depositTx? }` → `{ jobId, relay }`. `mode: 'prove'` returns a proof for you to submit yourself; default `'settle'` has the relay submit it. `depositTx` is a tipped wrap's deposit transaction (§5), which makes the wrap paid work. `relay` is the relay's state when it took the job (as `GET /confidential/relay` reads it), so a job waiting on a held, paused or down relay is known at once |
| `GET /prover/board` | `{ queued, claimed, proved, failed, workers, lease }`: the relay's prover board (machines proving settle proofs for it before the prover network is asked; [OPEN-RELAYER.md](OPEN-RELAYER.md#proving-for-the-relay)). Cached for ten seconds |
| `GET /confidential/relay` | `{ state, proving, settling, board, failing, ageSeconds }` (`failing`: proofs the relay failed in the last hour, 0 when none): where the relay stands, read from its heartbeat. `state` is `ok`, `busy` (proving a job), `held` (proving, but not sending relayed settles; `board` when it puts them on the open board for any sender), `paused` (not proving for now; queued jobs keep their place) or `down` (no heartbeat for ten minutes). `proving` is true for ok, busy and held; `settling` for ok and busy. It carries no reason. Cached for ten seconds; `relay.state()` in `confidential-relay.js` reads it, and `relayCanProve(st)` is false only for paused and down |
| `GET /confidential/status?id=` | `pending` → `proving` → `settled` \| `failed` (a `failed` with a non-empty `broadcastHashes` is not final: the settle was broadcast and may still land, and the job is then corrected to `settled`); a `mode: 'prove'` job ends at `proven` and carries the proof (`publicValues`, `proof`) and the `memos` it commits to, which `settle()` must carry exactly: the same op submitted twice is proved once, with the first submit's memos. A prove job whose deposit was settled from elsewhere first reads `settled`, with that transaction. A settled job carries `lane`: where its proof was made, `board` (Tacit's own machine; the input never left Tacit), `network-private` (the prover network, input readable by the whitelisted prover only) or `network-public` (the prover network, input readable by anyone), or null for a proof made before this was recorded |
| `GET /confidential/open?limit=` | the open board: proofs waiting for any sender, oldest first, `{ pool, jobs: [{ jobId, type, status, posted, publicValues, proof, memos, openSince, expiresAt, feeUsd, feeAsset }] }`. A relayed (`'settle'`) job the relay has proved but is not sending yet reads `open` on `/confidential/status` too, with the same proof and memos (`sending` while a relay has taken it to send). `settle()` is open to any account and pays the fee legs the proof binds to whoever sends it, so the holder can send it at once and any relayer may send it for its fee. See [OPEN-RELAYER.md](./OPEN-RELAYER.md) |
| `POST /confidential/landed` | `{ jobId, txHash }` → `{ ok, status: 'settled', txHash }`: a settle sent outside the relay closes its job once the API sees that transaction succeed, reach the pool, carry the job's public values, and leave the same settle refused. Open, sending and proven jobs |
| `POST /confidential/submit` with `mode: 'sealed'` | `{ type, mode: 'sealed', sealed: { worker, epk, iv, ct }, memos }` → `{ jobId, relay }`: a relayed settle whose op you encrypted to one prover-board worker's `pubkey` (`GET /prover/board`; `dapp/sealed-input.js` seals the bytes `dapp/sp1-stdin.js` builds), so the relay and the API hold only the ciphertext. The op must pay its relay fee in tETH, TAC, cUSD or cBTC (read from the proof, held to this API's quoted floor) or carry none by design (a lock, metered on the free budgets), and the job is proved on that worker or not at all ([OPEN-RELAYER.md](OPEN-RELAYER.md#proving-for-the-relay)) |
| `POST /confidential/submit` with `mode: 'preproven'` | `{ type, mode: 'preproven', publicValues, proof, memos }` → `{ jobId, status: 'open' }`: a proof you made with your own prover account goes on the board. The API simulates its settle first and refuses one the pool would not take now |
| `GET /confidential/quote?asset=cETH&amountWei=` | `{ ticker, assetId, relayFeeEligible, staticFloorUnits, gasAwareFloorUnits }` — floors are in the asset's **in-system units**, not wei. `asset` takes a ticker or a `0x` asset id. `recommendedTipRecipient` is always there, and `tipSplitter` (null when there is none). `recommendedWrapTipWei` (the tip for a tipped wrap, §5) and `recommendedProveTipWei` come with every asset that has a gas-aware floor (not cTAC), in wei of ETH, and are left out when the gas price cannot be read. For cETH, `amountWei` caps `recommendedWrapTipWei` at 3% of the deposit; without it the tip is what settling costs. |
| `GET /confidential/index?from=&limit=` | the pool's event stream plus the stealth lock set, in chain order behind one cursor — recover a key's notes and locks without running a scanner |
| `GET /farm/program?network=mainnet`, `GET /farm/health` | the launch farms' emission schedule and a solvency verdict, read from the manager on chain |
| `GET /reflection/status?network=mainnet` | `{ attestedHeight, tipHeight, lagBlocks, confirmations, … }` — how far reflection has folded Bitcoin; a cBTC mint waits for its lock's block |
| `GET /points/:address`, `GET /claim/:address`, `GET /leaderboard` | the points program: an address's points and today's share, its claim (`cumulativeAmount` and `proof` for `PointsDistributor.claim`), and the ranking |
| `GET /health` | liveness |
| `POST /prover/upload`, `POST /prover/download` | for a page proving with its holder's own prover account: the Succinct network's artifact store sends no CORS headers, so the program input goes up (body: the bytes, header `X-Artifact-Url`: the presigned URL `CreateArtifact` returned, under `stdins/` or `private-stdins/`) and the finished proof comes back (body `{ "url" }`, under `proofs/`) through these. They reach only the store's own hosts and keep nothing. `dapp/succinct-net.js` uses them when given `proxyBase`; from Node, go straight to the store |

Submits are rate-limited per IP and the queue is bounded; a rejected submit is backpressure, not failure. Fee-less
relayed settles share a daily free budget (`429`, code `free_budget`) and prove-only jobs a daily prove budget (`429`,
code `prove_budget`); past either, attach a fee above the floor or prove and settle locally. A relayed settle of an op
that expires can be refused while the relay is catching up on settles (`429`, code `relay_held`): submit it with
`mode: 'prove'` and send the settle yourself. While the relay is paused or down, a `mode: 'prove'` job, and a relayed
settle of an op that expires, are refused (`503`, code `relay_paused`, with `Retry-After`): prove it with your own prover
account ([OPEN-RELAYER.md](./OPEN-RELAYER.md)), or try again later. Other relayed settles still wait in line. While the relay
keeps its prover credit for the bridge, a free `mode: 'prove'` job is refused (`503`, code `prove_reserved`, with a `hint`: `relay` to send it
as a relayed settle that carries a fee, `tip` to tip the wrap's deposit); the exits (`unwrap`, `sendunwrap`) are held last, at a lower
floor, and a relayed settle is not affected. While a machine on the relay's prover board is proving (a worker seen on
`GET /prover/board` in the last half minute), a free `mode: 'prove'` job spends no credit, so neither the reserve nor the credit
budgets apply to it: only the board's own allowance for the day does (`429`, code `prove_budget`, when that is used up). An op the
queue already holds is answered with its job before any of these gates (`deduped: true` and its `status`), so asking again for
a job that went through never meets a refusal. Refusals
carry `code` and `retryAfter` in the body; `confidential-relay.js` keeps them on the thrown error as `e.code`,
`e.retryAfter` and `e.httpStatus`.

**Request bodies are capped.** An unauthenticated call — every call this guide describes, including
`/confidential/submit` from a browser — is capped at 1 MiB (`DEFAULT_MAX_ANON_REQUEST_BYTES`); the 32 MiB
`MAX_REQUEST_BYTES` ceiling applies only to internal relay/prover traffic carrying the box token (`/prover/upload`
takes up to 2 MiB). Over the cap
you get a `413` — on the declared `Content-Length` before the body is read, or mid-stream for a chunked body.
Every real op is far below either number; if you hit one, you are almost certainly sending something you did
not mean to.

**What the relay sees.** It proves the op you hand it, so it receives that op's witness: for every spent note
its commitment, owner, leaf index, membership path and its per-note nullifier key `nk` (which lets it compute
that note's nullifier); the op's outputs (commitments, owners, range proof), public legs (recipient, value,
fee, deadline) and the authorization for them, which is an opening sigma or a transfer kernel; and the sealed
memos. It does not receive your wallet key, your seed or any note's blinding (the op builders return only the
sigma `(R, z)`). It asks the Succinct prover network for the proof with that witness as a private input
(`private_stdin`), sent only to Succinct's own prover: the network's executor and that prover read it, and it is not
published. If that prover does not prove it within three minutes, or the network refuses private inputs, the relay asks
once more with a public input, so a request is never held up waiting for it.
To keep it from the relay as well, prove with your own prover account ([OPEN-RELAYER.md](./OPEN-RELAYER.md)): in a
page, `relay.useProver(makeSelfProver({ … }).prove)` (`dapp/self-prover.js`) sends every proof the pool module asks
for to the network from the holder's Tacit account instead, and the page sends the settle.

**What the relay can do with it.** Spending a note takes `nk` and the note's blinding: the guest checks
`owner == keccak(nk ‖ dom)`, and a Schnorr proof of knowledge of the blinding over the op's context. That proof
commits to the exact recipient, value, fee and deadline (`OP_UNWRAP`), or to every input commitment, output
commitment and output leaf plus the fee (`OP_TRANSFER`'s kernel). So the relay can prove the op you
authorized, unchanged, and earn the fee you set on it; it cannot redirect an output, raise the fee or spend the
same note some other way, and it can decline to relay. Other ops bind their own sigma or kernel in the same way; this guide
traces `OP_TRANSFER` and `OP_UNWRAP` in detail.

**What the relay learns.** Your IP, which notes an op spends and creates and how they link (inputs to
outputs within one op), and the nullifier of each note it proves. For an `OP_SWAP` it also sees that swap's
amounts, because the guest computes the clearing and therefore must read them. It does not see notes an op does
not touch, and it is not given your wallet identity or balance. `selfRelay` does **not** change any of this —
the relay still proves, so it still sees the witness. Proving locally keeps the witness — the link between an
op's inputs and outputs, and any trade size — on your own device end to end.

`OP_SWAP_BLIND` keeps amounts out of the SP1 witness: clearing is proven by a Groth16 circuit that the
batch's coordinator produces and the guest verifies. It is enabled in the deployed guest but the relay
does not accept it, so relayed swaps are `OP_SWAP_ROUTE` or `OP_SWAP` and the paragraph above applies ([SPEC §5.6](../SPEC.md#56-prover-blind-swaps)).

**A separate keeper relays the EVM pool** (§5h), one deployment per chain — unrelated to the routes above. A
client submits the intent; the keeper does not scan for one on its own.

| endpoint | |
|---|---|
| `POST /evm-pool/keeper/deposit` | `{ intent, hint }` — completes a deposit box |
| `POST /evm-pool/keeper/wrap` | `{ intent }` — completes a wrap box into a V1 note |
| `POST /evm-pool/keeper/receive` | `{ chainId, npk, feeBps }` — registers a receive box to watch and sweep |
| `GET /evm-pool/keeper/quote` | `{ relayer, fee, sweepFee, receiveMin, … }` |
| `POST /evm-pool/keeper/reserve`, `POST /evm-pool/keeper/cancel` | a queue slot for a transaction about to be proven, so concurrent wallets don't race the pool's head |
| `GET /evm-pool/keeper/head` | the pool's current root/size plus what the queue holds ahead of it |
| `GET /evm-pool/keeper/events?from=<block>` | confirmed `Transact`/`Received` events, for syncing history without a log scanner. After an absence, ask from the start of a range of blocks (`feedStart` in `dapp/evm-pool-wallet.js`: a day on Ethereum, an hour on Base), not from your own place, and keep only the events after it; within ten minutes of the tip, ask from your own place |
| `POST /evm-pool/keeper/relay` | `{ tx, call?, wrap? }` — submits a proven transfer, withdrawal, `withdrawAndCall` or `withdrawToV1` |

Live at `https://tacit-evm-pool-keepers.onrender.com/<chainId>/evm-pool/keeper`, with `<chainId>` `1` (Ethereum),
`8453` (Base), `4663` (Robinhood Chain), `4326` (MegaETH) or `252` (Fraxtal); each chain's own keeper URL is `keeper` in
[`contracts/deployments/evm-pool.json`](../contracts/deployments/evm-pool.json).

**Funding a deposit box.** `depositBoxOf(intent)` takes a plain payment, and the keeper completes it from `{ intent, hint }`
once it holds `intent.amount`. The router's `fundDeposit(intent, hint)` makes the same payment as a call, but reverts if the box
already holds any of the pool asset. A contract or bridge message that cannot retry or recover from a revert should pay the box
directly and submit `{ intent, hint }` to the keeper itself.

## 7. Iterating on the design

The template is one file with no dependencies: the live pool and relay panels are plain `fetch`, and the
dapp-module imports are commented at the wiring point. You can replace its look without touching its logic.
Two conventions to keep:

- **Tokens on `:root`, nothing hardcoded.** The template ships cream `#f4eee3`, ink `#171717` and orange
  `#ff9818`, in monospace with dashed dividers. Swap the token values and the whole thing re-skins.
- **Keep the op builders and the renderer apart.** Every builder returns a plain `{ op, leaves, outputs,
  memos }`; the UI only ever renders that. It is what lets the pages be thin renderers over the same
  modules, and it is why a redesign never risks the crypto.

[`dapp/index.html`](../dapp/index.html), the front page at `https://tacit.finance/`, is the same idea
carried through the launch features in one file:

- the confidential pool: the tipped wrap above, private sends with their claims and take-backs, and exits;
- the EVM pool (§5h), proved in the browser: deposits, sends (to a `bp1…` pool address privately, or to an `0x…`
  address as a withdrawal), the deposit address and its sweep, and moves into the confidential pool or to Base and
  Robinhood Chain;
- Bitcoin: silent payments, shielded TAC sends and the payment links that let a recipient find them;
- TAC: the airdrop (§5a), buying and selling TAC through zRouter (a sale is one transaction: zRouter's own
  EIP-2612 `permit` leg rides first in the multicall), and one balance across Bitcoin, the ERC-20 and private notes;
- points claims and `.wei` names, the shielded farms, and the TAC/ETH Precision farm end to end: add from ETH, TAC
  or both (`zapETH`, `zapTokenWithPermit`, `addAndStakeWithPermit`), stake LP already held (`stakeWithPermit`), and
  withdraw part or all of a position as both assets or as either one (`withdrawAndRemove`, `withdrawTo`, `exitTo`);
- the cBTC lock, bond, mint and cUSD loan;
- the Tacit chain: shielding TAC, private payments, and moves to and from this pool.

Every sheet has a link: `#private`, `#device`, `#bitcoin`, `#buy` (or `#swap`), `#sell`, `#points`,
`#farm`, `#borrow` and `#wallet` open it directly (`#airdrop` opens the rewards page), and the link button in
each sheet's header copies the one for what it shows.

Public transactions come from a connected wallet or from the key's own Tacit account, which signs in the page.
Its one inline module is pinned by hash in its own CSP, and `npm run build` refreshes that pin with its `?cb=`
tokens, so it runs on the dapp's origin without `'unsafe-inline'`.

## 8. When something breaks

| symptom | cause |
|---|---|
| `AmountNotAligned` | amount not divisible by `unitScale` |
| `DepositNotPending` | the wrap tx is not mined yet, or the deposit was already consumed |
| `submitWrapSettle` fails after the deposit tx already confirmed | transient (dropped connection, relay hiccup, timeout) — rebuild with `buildWrap` at the same `index` and retry; the escrow has no deadline, and re-wrapping instead would double-deposit |
| `UnknownRoot` | the `spendRoot` is not a root this pool has ever had: a witness built from another pool or network, from an incomplete log fetch, or from a block that was since reorged out — rescan |
| `NullifierAlreadySpent` | the note was already spent |
| `DepositExists` | this asset, amount and wrap index is already a deposit the pool holds; take the next index (`nextWrapIndex`) |
| `MemoLeafMismatch` | memo count or order does not match `pv.leaves` |
| settle says `failed` with a guest assert | the witness is malformed; the assert text names the field |
| relay rejects the submit | fee below the floor, or the queue is full |
| `413 request body exceeds …` | body over the 1 MiB anonymous-request cap |
| farm `OverClaim` | harvest claimed more than the position's accrued reward; read `pending` at build time |
| farm `NoLivePosition` | the receipt is not bonded (wrong nonce, shares or owner, or already unbonded) |
| farm `WrongStakeAsset` | the note is not an LP-share asset the manager has a pool for |
| farm `Locked` | unbond before the position's `unlockAt` (the launch pools have no lock) |

A failed proof costs the relay, not you, and moves no state. A settle either applies completely or reverts.

## 9. Further

- [`INTEGRATOR-PLAYBOOK.md`](./INTEGRATOR-PLAYBOOK.md) — a trustless integration: farm zap, key-only recovery, self-settle checklist
- [`RECOVERY.md`](./RECOVERY.md) — what a wallet recovers from its key
- [`PRIVATE-PAYOUT.md`](./PRIVATE-PAYOUT.md) — paying a 0x address from a confidential balance
- [`FARMS.md`](./FARMS.md) — the TAC launch farms: cards, flows, monitoring and governance bounds
- [`AIRDROP.md`](./AIRDROP.md) — the TAC airdrop contract and its roles
- [`TACIT-BLOCKS.md`](./TACIT-BLOCKS.md) — the Tacit chain: private TAC in blocks, settled on Ethereum
- [`DEPLOYMENTS.md`](./DEPLOYMENTS.md) — every live address and vkey
- [`SPEC.md`](../SPEC.md) — the protocol specification: envelopes, pool ops, reflection
- [`audit/AUDITS.md`](../audit/AUDITS.md) — the audit reports
