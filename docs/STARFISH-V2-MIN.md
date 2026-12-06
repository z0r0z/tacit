# Starfish V2-min: a TAC + ETH successor to the tacit chain (scope, draft 1)

Draft for the core team, 2026-12-07. Facts are checked against `origin/main` and mainnet as marked; everything else is proposal.
Companion to `STARFISH-V2.md`.

## Goal

The smallest successor to `TacitBlocks` that:

1. holds TAC and ETH as private notes;
2. charges every fee in TAC;
3. takes users in from the tacit chain (the migrate step), the pay pool and v1 (one transaction each), and plain wallets;
4. uses no BN254 anywhere.

## Kept from the live chain

- **Landing:** a block lands only on top of the current state digest; leader turns with a window, after which anyone may land; the
  forced-spend queue (`FORCE_DELAY`, `MAX_FORCED`); deposits a depositor can reclaim after `RECLAIM_AFTER`; exits credit `owed`
  and `withdraw` pays out.
- **Data:** every list a block publishes is in calldata (or blobs) and checked against the list hashes in the proof's public words,
  so anyone can rebuild the state from them.
- **Notes and memos:** sorted leaves, the nullifier tree, fixed-length hybrid ML-KEM-768 + secp256k1 memos, and a chain binding
  derived from the chain id and the contract's address.
- **No owner, no upgrade key, no pause,** and `OP_MIGRATE` out to V2's own successor.

## What changes

1. **Two assets.** A note carries its asset, TAC or ETH. TAC keeps the share model, so fees raise every TAC share's worth. ETH
   notes hold plain values: no yield on ETH, which is the simplest version.
2. **Fees in TAC.** Every spend pays its fee from a TAC input (the fee leg): an ETH payment is ETH in and out, plus one TAC input
   and TAC change. An ETH-only user therefore needs some TAC before their first private ETH payment (decision 1).
3. **Proofs.** Client spends are proven with a hash-based zero-knowledge proof, and the block proof is checked on Ethereum without
   BN254 (`STARFISH-V2.md` 4.3 and T2).
4. **Ways in.**
   - **From the tacit chain:** claims of `OP_MIGRATE` moves under rules R1 to R5. Amounts stay hidden.
   - **From the pay pool:** the deployed router's `withdrawAndCall` withdraws into a one-time escrow and calls V2's deposit in the
     same transaction (its selector `0x108c875c` is in the mainnet router's code, checked 12-07). The pool hides which note left;
     the amount is public.
   - **From v1:** the deployed `ConfidentialRouter`'s exit recipes run calls from a one-time escrow, and V2's deposit is an allowed
     target (`activateExit`, selector `0x1699fd5b`, is in the mainnet router's code, checked 12-07). Same privacy as the pay pool.
   - **From a wallet:** ETH and TAC deposits, as today.
   - A deposit names a refund address, because an escrow cannot reclaim a deposit that is never taken in.
5. **Ways out.** Exits to an address for both assets, and `OP_MIGRATE` to V2's successor.

## Cut from V2-min

Hops into v1 (v1 is being retired), locks and adaptor swaps (the fast bridge), anything on Bitcoin, swaps between ETH and TAC,
CDPs and other tokens. Each can come back in a later chain.

## Ethereum limits the design must fit

From the comments in src-company's `PQExecutor.sol`, still to verify against the EIPs:

- **Gas per transaction is capped at 2^24 = 16,777,216 (EIP-7825).** A block's proof check, plus everything else `land` does,
  must fit in one transaction or be split across several.
- **About 128 KB per transaction for public mempool relay.** A block's proof and lists must fit, or move to blobs or a private
  relay.

## Post-quantum co-signatures: optional defence in depth

`PQExecutor.sol` authorizes wallet actions with hash-based signatures (SLH-DSA, WOTS/XMSS) through pinned verifier contracts. Its
comments put an SLH-DSA-SHA2-128s signature at about 1.1M gas with its calldata.

- **It cannot check that a block is valid.** A signature says who approved a block, not that its spends are sound, so it does not
  replace the proof.
- **It can add a second, independent requirement:** a block lands only with a valid proof and k-of-n post-quantum co-signatures
  from block checkers. A broken proof system alone could not land a forged block, and neither could the signers alone.
- **Cost:** k signatures per block in gas; landing depends on the signers being online; and the "no one else holds a key" claim
  weakens. A timeout after which the proof alone suffices restores liveness but brings the single point back (decision 3).

## Work, in order

| | What | Can start |
|---|---|---|
| W1 | Contract: a fork of `TacitBlocks` with an asset field, the fee leg, the ways in, and a deposit refund address | now, against a stub verifier |
| W2 | Block program: a fork of tacit-block with two assets, the fee leg, migration claims with per-block caps, no hops or locks | now |
| W3 | Client spend circuit in the T2 stack, and the wallet's prover | after T2 |
| W4 | On-chain verifier (the T2 option) | after T2 |
| W5 | Wallets: the migrate step on the live chain (T4); the V2 wallet (deposit, send, exit, claim); "move to V2" for pay pool and v1 through the existing routers | now |
| W6 | Block builder and leader service for V2 | after W2 |
| W7 | Audit, verifier first | before mainnet |

## Risks

- The verifier: its gas and its audit are the largest risk.
- Client prove time on phones.
- Fee-in-TAC friction for ETH-only users.
- Pool-to-V2 moves show their amounts; standard sizes help.
- A move out of a BN254 system is only as trustworthy as that system on the day it lands, so users should move early.

## Decisions for z

1. The fee leg: a TAC input in every spend (simplest), or a prepaid TAC fee balance?
2. ETH notes: plain values (simplest), or shares that earn?
3. Post-quantum co-signatures: yes or no, and if yes, who signs?
4. Leader seats: keep them as they are?
5. A target date for the testnet.
