# PraxisLocks

Claims on Praxis locks, on Ethereum. A lock is a Bitcoin taproot output whose private key is witness-encrypted; here it is named by its output key.

1. `reserve(outputKey)`: take the lock. Only you can claim it, and the reservation never lapses.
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

One token over many locks of one size: `size` satoshis' worth redeems against any lock the pool holds, not only the one it came from.

`txBTC` is one of Tacit's canonical ERC-20s, issued by `CanonicalAssetFactory` with the pool as its only minter: 18 decimals, 1e10 units to a satoshi, as for `tacBTC`. The factory is `0x0000000042c2D57499Df64BAF81bfA2C6E100535` on mainnet and `0x00000000dF5b1e2237F59C52B9954467aCd5059c` on Sepolia — different addresses, the same code.

1. The curator calls `list(outputKey)`: the pool reserves the lock.
2. `book(outputKey)`: take a listed lock to deposit into.
3. Pay the lock `size` satoshis, once your booking is final.
4. Anyone sends the payment's proof to `deposit`, and `size` satoshis' worth is minted to the account that booked.
5. `redeem(outputKey, redeemKey)` burns that much and records your Bitcoin key on a lock the pool holds.

A booking never lapses. A lock mints once: anything else paid to it goes to whoever redeems it.

Limits:

- Redeeming records a key. No program opens a lock for it yet, and locks made before there is one are not tied to it.
- Send the deposit as soon as you can. Past some 1,500 headers its proof no longer fits one transaction, and the payment then mints nothing.
- Anyone may book an open lock.
- The curator is trusted to list only new locks, used nowhere else, whose makers forgot their shares and whose files open for a redeem here and nothing else, and to keep each key private until its listing is final.
- The signet relay does not check signet's block signature. It is for testing.

```
node tools/praxis-gate.mjs pool-list    --pool 0x.. --output-key .. --key <file>
node tools/praxis-gate.mjs pool-book    --pool 0x.. --output-key .. --key <file>
node tools/praxis-signet.mjs fund <share> 10000 --pool 0x.. --account 0x.. --key <file> --send
node tools/praxis-gate.mjs pool-deposit --pool 0x.. --output-key .. --txid .. --key <file>
node tools/praxis-gate.mjs pool-redeem  --pool 0x.. --output-key .. --redeem .. --key <file>
```

## Sepolia

| | |
|---|---|
| PraxisLocks | `0x000000000005fb0093b26898f37B09CB97F17Ab1` |
| Signet relay | `0xa6A1072527111133d3653CbA4738f66B6fC17dAE` |
| PraxisPool | `0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2` |
| txBTC | `0x595A87F1d67B0399DC5e11d8E1e6F16E53a620dB` |

The pool holds 10,000-satoshi locks and its curator is `0x6967e9196cFEdA6502d0910b66c528922411304F`; both are set at deployment and cannot change. Deploying it cost 9,346,518 gas — about seven times what a fork estimates, because Sepolia prices the token's code deposit as new storage. Estimate there, not on a fork.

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
