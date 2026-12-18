# Tacit Starfish (V2): spec, draft 1

> **Superseded draft.** This early spec is kept for history: its proof options (sections 4.3 and 7) are not the design that
> was built. The current design is [`TACITBLOCKS-V2.md`](TACITBLOCKS-V2.md); auditors start with
> [`V2-AUDIT-GUIDE.md`](V2-AUDIT-GUIDE.md); every V2 document is listed in [`V2-START-HERE.md`](V2-START-HERE.md). Formal verification results: [below](#formal-verification) and
> [`contracts/starfish/fv/RESULTS.md`](../contracts/starfish/fv/RESULTS.md).

Draft for the core team, 2026-12-07. Not published. Facts in section 2 are checked against `origin/main` 629e26239 and mainnet;
everything after it is proposal.

## 1. What V2 is

A new chain that succeeds the live tacit chain, which users reach by moving their own notes with the migrate step the live chain
already has. Like every chain in the line it is immutable: no owner, no upgrade key, no admin. When a piece of its cryptography needs
replacing, the next chain launches with the new piece and users move again. That is the "chain of chains" the public Starfish page
describes.

Goals for the first V2 chain:

1. **No pairing-based proof anywhere.** Every proof that guards value is hash-based, on the client and on Ethereum.
2. **Privacy survives the move.** A migrated note keeps the old chain's anonymity set and its amount stays hidden.
3. **Post-quantum keys and memos.** The hybrid ML-KEM-768 + secp256k1 memos the live chain uses carry over. Spend authority is a hash
   preimage, not a curve key.
4. **Recoverable from keys alone.** A wallet rebuilds everything from its keys and public chain data. A move publishes no memo.

Not in the first chain: assets other than TAC, the Bitcoin bridge, the AMM, CDPs. They follow once the base holds ("many assets, one
crowd" on the public page).

## 2. What exists today

**The live tacit chain.** `TacitBlocks` `0x00000000000a9147ffd8d41d152d730ca5f84e6c` holds the chain's TAC (666,142 TAC on
2026-12-06) and lands blocks. Each block is one SP1 proof, wrapped in Groth16 on BN254, checked by the fixed verifier `0xb69f…f4e2`.
Inside the block program, each client spend is a Halo2 proof with KZG on BN254 over the Hermez powers-of-tau, and the program checks
them all with one pairing. Only the turn's leader may land until 600 s pass without a block; then anyone may.

**The migrate step.** A spend may use its exit slot as `Migrate { to, note }` (`OP_MIGRATE = 3`,
`contracts/sp1/confidential/tacit-block/common/src/ops.rs`):

- `to` is the successor's landing contract and `note` the commitment the successor will make the note with.
- The block publishes the move as `to ‖ item` (52 bytes), where `item = SHA-256("tacit-block-migrate-v1" ‖ to ‖ note ‖ value)` and
  `value` is 8 bytes, big-endian, in units of 1e-8 TAC. The item binds the value and hides it, because `note` carries randomness.
- The block also publishes, for each successor, its total for the block (64 bytes: the address as a word, then the value as a word).
- `TacitBlocks.land` sends each successor its total in TAC (`value × 1e10` wei) as the block lands. It stores the hash of the block's
  moves as `migrationsOf(height)` (list tag 8) and each successor's total as `migrated(height, to)`.

**What nothing does yet.** No wallet code builds a migrate op, so no one has moved. The pay pool (`TacitEvmPool`) and the v1
`ConfidentialPool` have no migrate op; their users leave by withdrawing.

## 3. What the move must guarantee

A forged proof on the old chain could forge a migration as easily as an exit. V2 therefore treats the old chain as a source of
claims, never of new value:

- **Bounded by what arrived.** From any old block, V2 makes at most `migrated(h, V2)` worth of notes: the TAC it actually received.
  The worst a broken old chain can do is take what moved in that block. It can never inflate V2.
- **Early is safer.** A move is only as trustworthy as the old chain's proofs on the day it lands. Users should move while forging is
  still out of reach.

The claim rules, from `docs/TACIT-BLOCKS.md` and the 12-04 design review:

| | Rule | Why |
|---|---|---|
| R1 | V2 checks each claim inside its own proof. The claim keeps `note` and `value` private, and V2 never uses `note` as the new leaf. | A known `note` plus the public item gives the value by brute force, and a reused leaf links the two chains. |
| R2 | Each (old height, position) is claimed once. | The item at that position is the only thing backing the note. |
| R3 | Per old block, the claims add up to at most `migrated(h, V2)`, enforced without publishing a running remainder. | A public remainder would reveal each claim's value. |
| R4 | The V2 note is derived from the user's key and a chain anchor. | Recovery from keys only; a move publishes no memo. |
| R5 | The wallet moves in blocks other users move in. | A block's total per successor is public. |

V2 reads `migrationsOf(h)` and `migrated(h, V2)` from `TacitBlocks` on-chain when it takes claims in, so the link needs no oracle.

## 4. V2 design (first chain: TAC)

### 4.1 Contracts

One landing contract with the live chain's shape: deposits, exits, hops, the forced-spend queue, leader turns, migrations out to its
own successor, and a migration intake (section 3) for claims from `TacitBlocks`. Nothing in it is upgradable. Its proof check is the
only part that changes (4.3).

### 4.2 Notes and keys

- **Note commitment:** a hash of (asset, value, owner key hash, randomness). No Pedersen commitment and no BabyJubJub. The proof
  checks value conservation directly, so nothing needs a homomorphic commitment.
- **Spend authority:** knowledge of a secret whose hash is in the note, proven inside the client's zero-knowledge proof. The proof
  binds the spend's body, so a copied proof cannot be pointed elsewhere. No curve signature is needed.
- **Nullifier:** a hash of the secret and the note's position.
- **Memos:** the live hybrid form (ML-KEM-768 + secp256k1, fixed length), unchanged.

### 4.3 Proofs

Two proofs, both hash-based.

- **Client spend proof:** zero-knowledge, proven on the user's own device in seconds. Candidates are a Plonky3-family circuit with
  zero-knowledge FRI, RISC Zero, or a custom AIR. Succinct's security-model docs, as read on 12-04, say SP1's own STARKs are not
  zero-knowledge, so they cannot carry a private spend on their own (recheck before deciding).
- **Block proof on Ethereum:** the block program checks every client proof and moves the state, and Ethereum checks one proof per
  block. The options:

| Option | Hash-based | Ready now | Cost / risk |
|---|---|---|---|
| A. STARK/FRI verifier in Solidity | yes | needs building or adopting | gas per block unknown, to measure |
| B. Groth16 on BLS12-381 via the EIP-2537 precompiles | no (pairing) | yes | new trusted setup; not post-quantum; a stopgap only |
| C. Enshrined proof verification (leanPCS, the Ethereum upgrade Justin Drake described on 12-06) | yes | no | timing outside our control |

Proposal: measure A first (T2). If its gas fits a block cadence, the first V2 chain ships on A. If it does not, B is the fallback,
and the next chain in the line moves to A or C, which is the Starfish model working as intended.

### 4.4 Entry for everyone else

- **Pay pool and v1 users** withdraw, then deposit into V2. A withdrawal followed by a same-size deposit is linkable, so the wallet
  should spread and delay them.
- **Bitcoin TAC** waits for the Bitcoin indexer rule (DAO) and a Bitcoin bridge built on V2's proofs (Praxis).

## 5. Phases

| Phase | What |
|---|---|
| 0 (now) | Deposit pause in the app. Bitcoin indexer rule through the DAO. User notice. |
| 1 | V2 for TAC: contract, block program, client prover, wallet migrate step. Signet/Sepolia, then mainnet. |
| 2 | More assets in the same pool (ETH, dollars). Pay pool users in. |
| 3 | Bitcoin through Praxis on V2's proofs. |

## 6. First tasks

- **T1. Prove the live migrate path.** On a mainnet fork, land a block that migrates to a stub successor, and check the TAC transfer,
  `migrationsOf` and `migrated`. This proves the old chain's half before anything depends on it.
  **Done 2026-12-07** (fork of block 26,572,376; the block proof check was bypassed, since a real SP1 proof cannot be made on a fork):
  one move of 1 TAC (100,000,000 units) to a stub successor landed for 190,630 gas. The successor received exactly 1 TAC,
  `migrationsOf(2423)` equalled the list hash, `migrated(2423, successor)` was 100,000,000, and `inChain` fell by exactly that.
  A successor-side check rebuilt the item from (to, note, value), found it at position 0 of the list whose hash it read, and
  rejected the same note with a larger value. Not covered: the block program's side (that an `OP_MIGRATE` spend produces these
  lists), which needs a native run of the program.
- **T2. Proof bake-off.** Build one toy spend (2 in, 2 out) in two or three candidate stacks. Measure client prove time on a laptop
  and a phone, proof size, cost to check inside the block program, and the on-chain verify gas for option A.
  Method (fixed before any numbers come in):
  - **Workload:** two Merkle membership proofs of depth 32 with Poseidon2, two nullifiers, two output commitments, value balance
    with u64 range checks, spend authority as a hash preimage, and the spend body bound as a public input.
  - **Client:** prove time native on a laptop, in a browser on the same laptop (WASM), and in a browser on a mid-range phone;
    peak memory; proof size; whether the proof is zero-knowledge.
  - **Block:** prove time to check 32 client proofs inside one block proof (recursion or aggregation).
  - **Ethereum:** gas to verify one block proof with an existing Solidity verifier for that stack. Where none exists, an estimate
    from the stack's FRI parameters (queries x Merkle depth x hash cost), marked as an estimate.
  - **Laptop limits:** one stack building at a time, at most two variants, three runs each. A Rust build of one stack needs several
    GB free; the laptop had 2.8 GiB free on 2026-12-07, so the local runs wait for disk space or move to a rented machine.
  - **Candidates:** picked from a research pass (published numbers and on-chain verifiers) before anything is built.
  - **leanPCS:** prefer a stack whose commitment scheme could move onto leanPCS without changing the circuits, once leanPCS's
    spec is public. This is a preference, not a gate: the choice goes ahead without it.
- **T3. Intake interface.** Write the Solidity interface of V2's migration intake and the exact claim statement (R1 to R4).
- **T4. Wallet migrate step.** Build the migrate op in the chain wallet behind a flag, for test networks only.

## Formal verification

First real run on 2026-12-08, against commit `461610874`. Full table and commands:
[`contracts/starfish/fv/RESULTS.md`](../contracts/starfish/fv/RESULTS.md).

- **Passed:** B5 (the decoders never panic), with Kani at fixed input sizes and a 10-minute fuzz run; the timing model's
  bookkeeping invariant (Apalache, 12 steps); Slither found nothing in the contracts.
- **Failed:** no property. Five bugs in the harnesses themselves were fixed so they run.
- **Not run:** S1, B1 to B4, B6 and C1 to C13. Most have no harness yet. Halmos cannot execute the test fixture's setup, and
  Certora needs a licence key. Solvency, only-proofs-move-notes, forced inclusion, the exodus, conservation, double spends and
  spend soundness are not formally checked yet.

## 7. Decisions for z

1. Ship on option B if A's gas does not fit, or wait for A?
2. Which client proof stack (after T2)?
3. Do leader seats and TAC-paid blocks carry over unchanged?
4. Name of the V2 contract, and a target date for phase 1.
