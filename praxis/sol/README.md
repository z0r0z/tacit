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

## Sepolia

| | |
|---|---|
| PraxisLocks | `0x000000000005fb0093b26898f37B09CB97F17Ab1` |
| Signet relay | `0xa6A1072527111133d3653CbA4738f66B6fC17dAE` |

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
```

The tests use a real signet transaction and its Merkle path, with a stand-in for the relay.
