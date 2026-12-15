# PraxisLocks

Claims on Praxis locks, on Ethereum. A lock is a Bitcoin taproot output whose private key is witness-encrypted; here it is named by its output key.

1. `reserve(outputKey)`: take the lock. Only you can claim it, and the reservation never lapses (a pool uses `show` instead: any number of payments, each naming who it is for).
2. Pay the lock, once your reservation is final.
3. `claim(...)`: show the payment with its Merkle proof and block headers.
4. `transfer`, or `burn(outputKey, redeemKey)`: a burn records the Bitcoin key the lock is then to be opened for.

## Rules for payers and claim buyers

Whoever burns a lock's claim is to get the lock's key, and with it everything ever paid to the lock.

- Pay only a lock that a finalized block shows you reserved, and not once its claim has left you or been burned.
- Anyone can reserve any lock, so a lock you were about to take may be gone. Pick another.
- Check a claim on Bitcoin itself before relying on it: the payment is there and unspent.
- Claim soon after paying. A claim carries every header from the payment's block to the relay's tip.
- Check that your redeem key is yours before burning. A burn cannot be undone.

## PraxisPool

One token over many locks of one size: `size` satoshis' worth redeems against any lock the pool holds, not only the one it came from. Nothing is booked: a payment names who it mints to.

`txBTC2` is one of Tacit's canonical ERC-20s, issued by `CanonicalAssetFactory` with the pool as its only minter: 18 decimals, 1e10 units to a satoshi, as for `tacBTC`. The factory is `0x0000000042c2D57499Df64BAF81bfA2C6E100535` on mainnet and `0x00000000dF5b1e2237F59C52B9954467aCd5059c` on Sepolia: different addresses, the same code.

1. The makers, fixed at deploy, each `share` into a lock; the last share (or anyone) `list`s it: the pool reserves the lock.
2. Pay a listed lock exactly `size` satoshis (any other amount mints nothing), and in the same transaction one OP_RETURN naming the Ethereum account to mint to: `6a`, a push of 26 bytes, `PXMINT`, the 20-byte account (58 bytes with a 32-byte reference after it, which the pool stores for an integrator).
3. Anyone sends the payment's proof to `deposit`; the payment's value is minted to the account its OP_RETURN names, whoever sends the proof. A payment with no such OP_RETURN, or two, mints nothing.
4. `redeem(outputKey, redeemKey)` burns the one lockful the lock minted and records your Bitcoin key on it, no sooner than `REDEEM_WAIT` (3 days) after its deposit.

A lock takes one payment. A second payment to a lock that already minted (or to one that was redeemed) mints nothing: `deposit` reverts `AlreadyPaid`, and the coin goes to whoever redeems the lock. If two payments to one fresh lock race, the one shown first mints and the other is lost. So a wallet reads Bitcoin before paying and never pays a lock that already has a payment, in a block or in the mempool, and chooses among the free locks at random. See `../DESIGN-open-listing.md` and the design note on pay-first.

Limits:

- Redeeming records a key. No program opens a lock for it yet, and locks made before there is one are not tied to it.
- Pay before `listClose`, and show the payment as soon as it is deep enough, at latest `DEPOSIT_GRACE` after `listClose`. Past some 1,500 headers its proof no longer fits one transaction, and the payment then mints nothing.
- Pay only a lock nothing was paid to, and exactly `size`. A payment shown after the lock was redeemed mints nothing and goes to the redeemer.
- At most `perDay` deposits mint in any 24 hours, each exactly `size`, so at most `perDay * size` satoshis in a day. Whoever pays `size` to each of `perDay` different listed locks fills a day, at their own cost, and could shut out a late payer by keeping that up through `DEPOSIT_GRACE`: show a payment long before it ends.
- The makers are trusted as in `../DESIGN-open-listing.md` section 4: one forgot its share, and every ciphertext opens.
- The signet relay does not check signet's block signature. It is for testing.

```
node tools/praxis-gate.mjs pool-share   --pool 0x.. --seed .. --point .. --proof .. --uri .. --key <file>
node tools/praxis-gate.mjs pool-list    --pool 0x.. --seed .. --output-key .. --key <file>
node tools/praxis-signet.mjs fund <share> 10000 --pool 0x.. --account 0x.. --key <file> --send
node tools/praxis-gate.mjs pool-deposit --pool 0x.. --output-key .. --txid .. --key <file>
node tools/praxis-gate.mjs pool-redeem  --pool 0x.. --output-key .. --redeem .. --key <file>
```

## Sepolia

The addresses below are the earlier, booking pool (a curator listed locks, an account booked one and paid it). It runs the old code, not this contract, and the signet page still serves it; a pay-first pool is a new deploy.

| | |
|---|---|
| PraxisLocks | `0x000000000005fb0093b26898f37B09CB97F17Ab1` |
| Signet relay | `0xa6A1072527111133d3653CbA4738f66B6fC17dAE` |
| PraxisPool (booking) | `0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2` |
| txBTC | `0x595A87F1d67B0399DC5e11d8E1e6F16E53a620dB` |

That pool holds 10,000-satoshi locks and its curator is `0x6967e9196cFEdA6502d0910b66c528922411304F`; both are set at deployment and cannot change. Deploying it cost 9,346,518 gas, about seven times what a fork estimates, because Sepolia prices the token's code deposit as new storage. Estimate there, not on a fork. (Sepolia has since been repriced: see the deploy notes before a new pool.)

The relay starts at signet block 333593. Each header costs about 700k gas there, so one transaction takes about 20 and a day of signet about 100M gas.

## The signet relay

Payments are checked against a Bitcoin header relay (`ISignetRelay`). The signet relay checks proof of work and not signet's block signature, and signet's work is small. So on signet the account that reserved a lock can make up a payment to it, and anyone can push the relay onto a made-up branch and stall claims. It is for testing.

## For the program that opens a lock

- A lock's record starts at `keccak256(abi.encode(outputKey, uint256(0)))`. Offset 0 holds `holder` and `sats`, 1 `reserver`, 2 `deposit`, 3 `redeemKey`.
- Prove `redeemKey` against a finalized state root.
- Bind the statement to the chain id, this contract's address and the output key.
- Require a signature by `redeemKey` in the witness: the burn is public.
- Check on Bitcoin that the payment is there; the record says only what the relay was shown.
- Use a lock once, on one deployment.

`publish` lets a lock's maker put an encrypted share's header, point and proof of possession on chain. Nothing about it is checked there.

```
forge test
forge test --match-contract PraxisPoolTest --fork-url <mainnet rpc>   # against the deployed factory and token
```

The tests use a real signet transaction and its Merkle path, with a stand-in for the relay.
