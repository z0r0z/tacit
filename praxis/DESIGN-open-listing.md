# Listing a Praxis lock without a curator

Status: implemented in `sol/src/PraxisPool.sol` and `sol/src/PraxisLocks.sol`; no mainnet pool is deployed. The gate
program it names exists in `praxis/gate`, built for Sepolia only (its chain constants, anchor and fork schedule are the
Sepolia ones): a mainnet build, with the mainnet anchor and schedule, is still to be made, and with it the pool's
`gateVkey`.

## 1. Why the pool has a curator today

txBTC is one token over many locks, so every holder is backed by every lock: one bad lock takes from all of them.
`PraxisPool.list` is open to the curator alone, because the contract checks nothing about a lock. The curator vouches
for four things:

| # | What the curator vouches for | Can a contract or a proof check it? |
|---|---|---|
| 1 | The lock is new and used nowhere else, and its ciphertexts open for a burn at this pool and nothing else | **Yes**, all but the ciphertexts' correctness (row 4) |
| 2 | Its key stays private until the listing is final | **Goes away** when row 3 holds: nobody knows the key |
| 3 | Its makers forgot their shares | **No.** A deleted secret cannot be shown. The trust can be spread: §3 |
| 4 | Its ciphertexts really open, to the shares' scalars | **No**, not at the ciphertexts' size today |

## 2. What a lock fixes, and the problem with the statement

A lock's header (`file::write_header`) is `"PXLOCK01" ‖ 9 u64 words ‖ seed ‖ 5 Fr`. The 9 words are the encoder's
sizes and parameters. The 5 Fr are SP1 v6.1.0's Groth16 public inputs: program vkey, public-values digest, exit code,
vk root, proof nonce. Every share is encrypted to "a valid proof exists for exactly these five inputs".

So the public values are fixed when the lock is made. Two consequences:

- **They cannot name the redeemer.** The burn comes later. If the gate program's public values only say "this lock
  was burned", anyone who can prove the burn can decrypt the key and race the redeemer for the coins. The gate
  program must take the redeem key as a **private** input and require a BIP-340 signature by it, so only the
  redeemer can produce the proof.
- **They cannot name the output key.** The output key comes from the shares, and the shares come after the header.
  The digest names the **seed** instead, and the pool ties each seed to one output key at listing time.

The statement follows `STATEMENT-v2.md`, fixed before the ceremony closed. The gate commits the
statement bytes

    S = "tacit-praxis-statement-v2" ‖ u32 kind ‖ u32 len ‖ params        (integers little-endian)

with kind 1 ("an Ethereum pool's burn", provisional until `praxis-gate` is published) and params
`u64 chainid ‖ pool (20 bytes) ‖ seed (32 bytes)`, 60 bytes. The five inputs are
`[gateVkey, sha256(S) with the top 3 bits cleared, 0, VK_ROOT, proofNonce(seed)]`:

- **The nonce** is STATEMENT-v2.md's: the first 16 bytes of `sha256("tacit-praxis-nonce-v2" ‖ ciphertext id)` as four
  u32 words read big-endian, so a proof that leaks opens only the ciphertext it was made for. SP1 packs the words
  into one input as `Σ (w mod p) · 2^(31·(3−i))`, p being its field (KoalaBear, 2³¹ − 2²⁴ + 1): a word at or above
  p is reduced in a release build and panics in a debug one, so a decryptor passes the reduced words. About half of
  all words are at or above p; the pool's test vector has one.
- **The ciphertext id** is `sha256` of the header without its public inputs (magic, the nine words, the seed): the
  header's "seed and parameters", fixed before any share is made. Every share of a lock has the same header, so one
  proof opens them all.
- **The key** is the ceremony's, not Succinct's: a proof made on Succinct's network never satisfies a lock. The last
  step, the Groth16 wrap, is made with the ceremony's proving key on the decryptor's machine.

**What the gate program must prove** is in `DESIGN-gate.md`. In short, from private inputs: a final Ethereum state,
the pool's `redeemKeyOf[seed] = K` in it, and a signature by `K`. Without the signature, anyone could open a
redeemed lock.

**Locks made today.** The locks listed on Sepolia were made before any gate program, so no gate program is tied to
them, as the pool's own comment says. None of them can move to an open-listed pool.

## 3. The change

**A maker set, fixed at deploy, instead of a curator.** The pool takes a list of maker accounts in its constructor
and never changes it. A lock is listed only when **every** maker has put a share into it. A lock's key is the sum of
the shares' scalars, so it stays unknown if any one maker forgot its share: 1-of-n honest, the model of the Praxis
ceremony itself.

**`share(seed, point, proof, uri)`**, by a maker, once per seed. The pool:
- builds the header itself from the pinned words, the seed and the five inputs above, so a share for some other
  statement, or for toy parameters, cannot be put in;
- checks the BIP-340 proof of possession over `sha256("tacit-praxis/share/v2" ‖ header ‖ maker ‖ point)` (`maker` the
  20-byte sender), the challenge `lock::Share::verify` uses, so no maker can pick its point to cancel the others', and
  no proof made for one maker's share is taken for another's;
- refuses a point whose x a maker already shared into this seed;
- stores the point, write-once.

**`list(seed, outputKey)`**, by anyone, or inside the last maker's `share` when it passes the output key. The pool:
- requires a share from every maker;
- adds the points, lifts the sum to its even-y internal key and checks that its BIP-341 tweak (no script tree) is
  `outputKey`;
- refuses a seed listed before, and reserves `outputKey` on `PraxisLocks`, which refuses a reserved key.

`deposit` and `redeem` change with pay-first (below): `book` is gone.

## 4. What holders trust after the change

- **One maker of every lock forgot its share** (row 3). Unchanged in kind, but spread over n makers instead of one
  curator, and the set is public and fixed for the life of the pool.
- **Every maker's ciphertext opens** (row 4). This is all n, not 1 of n: one bad ciphertext leaves a lock that cannot
  open, and its coins are stuck. That maker cannot spend the lock alone, so it steals nothing, but it knows the one
  scalar the lock cannot be opened without, and a redeemer who has already burned can be asked a price for it. Nothing
  on chain shows a ciphertext opens: the proof of possession covers the scalar, never the file. What would help, and
  is not built: a hash of each ciphertext file on chain (so a file cannot be swapped or withdrawn unseen), a check of
  every group element (the reader skips the subgroup test) and of the file's dimensions by whoever will redeem, and a
  second copy of each file kept by someone other than its maker. The curator could not check this either.
- The gate program (§2), the encryption, the ceremony behind the statement and the header relay, as before.

The deploy fixes: the maker set, the gate vkey, the 9 header words, the size. Anyone can read all of them once.

## 5. Costs and open points

- Every maker must be online for every lock, and each ciphertext is large.
- One maker who stops sharing stops new locks. Existing locks are unaffected.
- **Front-running the reservation** is closed on the pool's locks contract: `PraxisLocks.RESERVER` is the pool, and the
  pool's constructor refuses a locks contract that names anyone else, so nobody else can reserve a key there, whether or
  not it is public yet. Listing inside the last share still keeps the key from being public before it is the pool's.
- **A seed must fit the pinned words.** The pool pins the encoder's nine words once, and the unknown count is among
  them; but the encoder sizes some of its carry and quotient widths from the values of the statement's public inputs,
  which carry the seed's gate digest and proof nonce. So the encoding's size can differ from seed to seed (the code
  allows it; a count over many seeds at full size has not been taken). A seed that does not encode to the pinned words
  has a header the pool does not build, and its shares are refused. There is no margin in the pin to widen. The maker
  tools check before encrypting: `v2statement` and `praxis share` take the pool's header for the seed
  (`praxis-gate.mjs pool-header`) and stop with the word that differs; the remedy is another seed.
- Gas, 3 makers: about 110k per share and 123k to list.
- Tested (`sol/test/PraxisPool.t.sol`): shares and keys are made with Foundry's own secp256k1 (`vm.createWallet`),
  not with the pool's code: wrong seed, gate, pool or key, a point whose scalar the sender lacks, a sum that is not
  the key, a seed listed twice, a key reserved first, the header's byte layout.
- Cross-checked in Rust (`tests/pool_header.rs`): the crate's `read_header` reads the pool's header and writes it
  back byte for byte; its five inputs are the gate vkey, the digest of `S`, 0, `VK_ROOT` and the nonce computed by
  `file::proof_nonce`; and a share signed by the crate's maker (`lock::sign_share`) over it is taken by the pool
  (`test_a_share_made_in_rust`) and refused over another seed.
- `tools/praxis-gate.mjs` speaks open listing (`pool-deploy --makers`, `pool-header`, `pool-share`, `pool-list --seed`),
  run end to end on anvil: deploy, header, three shares with the last listing the lock. The curator's calls stay for
  the pool deployed on Sepolia, which the signet page still uses.
- Not done: the gate program for mainnet (the Sepolia build is in `praxis/gate`, its checks after the light client in
  `praxis/gate/core`); any mainnet deploy.

## 6. Pay-first: no booking

Booking let anyone hold every lock for free, so it is gone. A Bitcoin payment names who it mints to: the lock output
(`OP_1 PUSH32 <outputKey>`, exactly `size` satoshis) and, in the same transaction, one OP_RETURN: `6a`, a push of 26
bytes (58 with a reference), `PXMINT`, the 20-byte account, the optional 32-byte reference (`src/pay.rs` builds and
reads it; `sol/test/PraxisPool.t.sol` pins the bytes). `PraxisLocks.show` checks the payment's proof once for the pool
(relay, depth, `DELAY`, the lock output, exactly one mint OP_RETURN, a payment shown once) and `PraxisPool.deposit`
mints the payment's value to the account it names. Nobody can redirect or reuse a payment, or mint without paying.

A lock takes one payment, of exactly `size`: `deposit` refuses any other amount (`WrongAmount`) and a second payment to
a lock that already minted (`AlreadyPaid`). A payment is read from a raw 64-bit field, so anything looser would let
one payment mint far past `perDay`; and a second payment would add to `mintedOn`, move `REDEEM_WAIT` back, and break
an integrator that redeems exactly `size`. A refused deposit reverts whole, so it uses no place of the `perDay` cap.
The lock is redeemed by burning that one lockful, no sooner than `REDEEM_WAIT` after its deposit. The rolling
`perDay` cap stays, and with exact payments it bounds what mints in a day to `perDay * size` satoshis.

What remains, and what a payer must do:

- Pay only a lock with nothing minted on it and no payment to its address on Bitcoin, in a block or in the mempool.
  A second payment mints nothing and goes to whoever redeems the lock. If two payments to one fresh lock race, the
  one shown first mints and the other is lost: choose among the free locks at random, and show your payment as soon as
  it is deep enough.
- A payment shown after the lock was redeemed mints nothing either (`AlreadyRedeemed`).
- Anyone's real deposits can fill the cap: whoever pays `size` to each of `perDay` different listed locks fills a day,
  at the cost of Bitcoin fees and gas and with `perDay * size` satoshis tied up (they get it back by redeeming what they
  minted). Kept up through `DEPOSIT_GRACE`, that could shut out a late payer. Size `perDay` for real traffic, and show
  a payment long before `listClose + DEPOSIT_GRACE`.
