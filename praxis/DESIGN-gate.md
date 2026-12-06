# The gate program: opening a Praxis lock for its redeemer

Status: design. Nothing is built. It follows `DESIGN-open-listing.md`, whose pool fixes every lock's statement.

## 1. What is fixed, and what the gate must prove

Every share of a lock is encrypted to: a valid SP1 Groth16 proof, under the ceremony's key, exists for the public
inputs `[gateVkey, gateDigest(seed), 0, VK_ROOT, proofNonce(seed)]` (`DESIGN-open-listing.md` §2, from
`ceremony-phase2/STATEMENT.md` v1). So the gate program commits exactly the statement bytes

    S = "tacit-praxis-statement-v1" ‖ u32 1 ‖ u32 60 ‖ u64 chainid ‖ pool (20 bytes) ‖ seed (32 bytes)

and nothing else. Whoever holds an accepting proof for those values can decrypt every share and take the lock's
coins. The gate must therefore accept only when, from its private inputs:

1. **Ethereum, finalized:** a light client reaches a finalized execution state root of the chain `chainid` names,
   starting from an anchor pinned in the program (§3).
2. **The burn:** in that state, the pool's storage slot `redeemKeyOf[seed]` holds a nonzero key `K` (account proof
   of `pool`, then storage proof of the slot).
3. **The redeemer:** a BIP-340 signature by `K` over `sha256("tacit-praxis/open/v1" ‖ S)`.

STATEMENT.md makes `praxis-gate` one program for every kind, so this is its kind 1: it reads `S`, and for kind 1
runs these checks.

Without (3) anyone could build the proof from public data once the burn is final, and race the redeemer for the
coins. With (3) only the holder of `K` can.

**The witness is as secret as the lock's key.** Anyone holding the signature can run the gate and open the lock.
The redeemer proves the gate on its own machine, to the end: core, compress, and the Groth16 wrap with the
ceremony's key and the lock's nonce (`with_proof_nonce`). The signature never goes to a prover network. A network
could not finish the proof anyway: it wraps with Succinct's key, which no lock accepts. §4 keeps the gate small.

## 2. The pool change it needs

Today the burn's key is stored in `PraxisLocks.locks(outputKey).redeemKey`, and `PraxisLocks`' address sits in the
pool's code as an immutable, not in storage. Reading it would mean proving the pool's code. Instead the pool
records it itself, by seed:

- `seedOf[outputKey]`, written by `list`;
- `redeemKeyOf[seed]`, written by `redeem` (once: a lock burns once). `redeem` refuses a key that is not the
  x-coordinate of a point: no BIP-340 signature can be by it, so the gate could never open that lock, and about half
  of all 32-byte values are such keys.

The gate then reads one slot of one account: `pool`, the account named in its public values, at
`keccak256(seed ‖ uint256(7))` (mapping slot 7, pinned by `test_the_gate_slot`). The slot is a program constant.

This trusts the pool's code to write the slot only on a real burn. The makers checked that code before sharing:
the pool's address is in every lock's statement.

## 3. Trusting an Ethereum state

**Choice: the sync-committee light client**, the same audited code (`helios-consensus-core` 0.11.1, as in
`contracts/sp1/eth-reflection`) Tacit already runs. The program pins:

- `genesis_validators_root` of the chain, and asserts that `chainid` in the public values is that chain's id
  (one build per chain: a Sepolia gate and a mainnet gate have different vkeys);
- a weak-subjectivity anchor: one sync committee's root at a known period, as eth-reflection pins
  `ETH_GENESIS_SYNC_COMMITTEE`.

From the anchor, every sync-committee handoff (one per ~27 hours, ~320 a year) leads to the committee that signed
the finalized header at or after the burn.

**Trust this adds.** 2/3 of a 512-validator committee signing a false header could open every lock. Sync-committee
signatures are not slashable today, so that is a bribe, not a stake, and it is the same assumption eth-reflection
and the Bitcoin side already make for Mode B. The value it can reach is the whole pool.

## 4. Two programs, so the redeemer's part stays small

- **`eth-chain`** (public, any prover): walks committee handoffs from the anchor and verifies a finality update.
  It commits `(anchor, finalizedSlot, executionStateRoot, committeeRoot)`. Each proof verifies the previous one
  (recursion with its own vkey passed in and committed), so a proof for today costs one step, not every step since
  the anchor. Its inputs are all public, so anyone may produce and publish its proofs: a keeper, Tacit's prover box,
  the Succinct network.
- **`gate`** (the redeemer, locally): verifies one `eth-chain` proof whose vkey is pinned and whose anchor is the
  pinned anchor, then the account and storage proofs against its `executionStateRoot`, then the signature. A few
  hashes, two MPT proofs, one BIP-340 verify, one recursive verify.

`gateVkey` therefore pins `eth-chain`'s vkey too. Both freeze with the first lock.

A first prototype on Sepolia can skip the recursion and walk the handoffs inline from a recent anchor.

## 5. The hard problem: a frozen program against a changing Ethereum

A lock's statement cannot change, so its gate cannot be upgraded. Ethereum's consensus formats do change:

- fork versions enter every signing domain;
- the light-client header and the positions of `finalized_checkpoint` and `next_sync_committee` in `BeaconState`
  move when the state or the block body is restructured. ePBS (EIP-7732), planned for a coming fork, moves the
  execution payload out of the beacon block.

**What survives.** A frozen gate can prove any state from before the first fork it does not understand, forever:
the handoffs up to that state are all in formats it knows. So a lock stays openable after such a fork **as long as
it was burned before the fork**. Opening can come later.

**Rules that follow** (pool side, not yet drafted):

1. **Gate generations.** A pool takes locks of one gate. When a fork the gate does not understand is announced
   (months ahead), a new pool with a new gate starts taking deposits.
2. **Burn before the fork.** Every lock of the old gate must be burned before the fork activates. Holders do this
   by redeeming; a keeper can do it in cycles: burn one lock, open it, deposit the coins in the new pool, mint,
   burn the next. A lock still unburned at the fork is stuck for good.
3. **Fork versions as input.** eth-reflection already takes the fork schedule as a prover input and pins only
   `genesis_validators_root`. That covers forks that change only versions, so only format-changing forks force a
   new generation. Whether choosing the schedule can make the code read the wrong `BeaconState` position needs its
   own review before the gate relies on it.

**The alternative not taken:** prove the redemption on Bitcoin instead, whose header and merkle formats have not
changed since 2009. The burn happens on Ethereum, so this needs the burn carried to Bitcoin first. It is the more
durable design and a much larger one.

## 6. Fixed with the gate

- The SP1 release: any of v6.1.0 to v6.10.0 ends with the ceremony's circuit and `VK_ROOT` (STATEMENT.md).
  Checked for 6.2.3: four Groth16 proofs it made on the network carry `VK_ROOT` (and nonce 0, the network default).
- `gateVkey`, and with it `eth-chain`'s vkey and the anchor.
- The storage slot of `redeemKeyOf`.

## 7. Quantum

The redeem key `K` and the lock's taproot output are secp256k1, and Groth16 rests on BN254: Shor breaks all three.
Nothing here makes the path quantum-resistant.

## 8. Steps

1. Pool: `seedOf`, `redeemKeyOf`, a storage-layout test. Done (draft PR #236).
2. Measure. Done so far:
   - **Light client, from eth-reflection's CI** (run 40340478253, 2026-10-26, `EXECUTE_OK` lines): a real mainnet
     request with 1 sync-committee update, its finality update and storage proofs (`eth-request-9e732826.json`,
     update count read from its stdin) ran 48.9M cycles; a build with 35 updates ran 794.5M. So about **21.9M cycles
     per handoff** and about **27M fixed** (finality, storage proofs, and eth-reflection's own accumulator work, which
     the gate does not have). A gate walking handoffs inline grows ~7 billion cycles a year: `eth-chain`'s recursion
     (§4) is needed for anything that lives longer than a few weeks.
   - **The statement's SP1 release:** four Groth16 proofs SP1 6.2.3 made on the network carry `VK_ROOT`.
   - **Local Groth16 wrap, earlier measurements (MacBook Air M2, 8 GB, SP1 6.2.3 CPU, native gnark, a 165k-cycle
     program):** 41 min stock with a 27 GB footprint; 23.1 min with the lean Groth16 loaders and the `p3-bn254-fr`
     patch; 13.3 min with the Metal leaf-hash kernel. The ceremony's key is for the same circuit, so the wrap costs
     the same; only the key files differ. Not re-run with the ceremony's key.
   - **Local CPU proof of a 1-update light-client step** (2026-12-06, rented Intel Core Ultra 9 285K, 24 cores,
     188 GB; stock SP1 6.2.3 CPU prover, native gnark, no tuning). Input: the recorded mainnet request above
     (`eth-request-9e732826.json`, stdin checked against its sha256), the committed `eth_reflection` ELF. Execution
     ran 48,936,159 cycles and gave the fixture's public values byte for byte. Each stage from scratch:
     core **5.6 min**; compressed **8.2 min**; Groth16 **16.1 min** in all, of which the wrap after compress is about
     2 min including a one-time 7.9 GB circuit download (gnark proof itself 19 s, 16.0M constraints). The proof
     verified. **Peak memory 118 GB**, during compress (recursion); core stayed under ~96 GB. This is the shape of
     the Sepolia prototype (step 3): one handoff, finality, storage proofs, about the gate's size with inline
     handoffs. It says a redeemer needs a workstation-class machine for ~16 min, or a rented one, with the stock
     prover.
   - **The same proof with fewer workers** (same box, circuit fetched before the runs, `SP1_WORKER_*` settings of
     SP1 6.2.4's `worker/config.rs`; defaults are 4 core and 8 recursion-prover workers):

     | setting | core / recursion-prover / recursion-executor workers (buffers alike) | peak memory | Groth16, end to end |
     |---|---|---|---|
     | default | 4 / 8 / 4 | 118 GB | 16.1 min (with the circuit download) |
     | half | 2 / 4 / 2 | **63.4 GB** | **12.1 min** |
     | low | 1 / 2 / 1, and setup, deferred, prepare-reduce, splicing at 1 | **47.0 GB** | 15.4 min |

     Peak is the box's used memory (about 4.5 GB of it idle). Both proofs verified. So a 64 GB machine proves a
     one-handoff gate in about 12–15 minutes with stock SP1; a 32 GB one needs settings not tried here.
   - Not measured: the gate with recursion (§4) instead of inline handoffs; the wrap with the ceremony's key.
3. Prototype the gate on Sepolia, inline handoffs from a recent anchor, against the draft pool on a fork.
4. `eth-chain` with recursion.
5. Review §5.3 and the gate as a whole, then freeze.
