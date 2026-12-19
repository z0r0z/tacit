# Tacit V2 (Starfish, TacitBlocks v2): a complete guide

This guide explains Tacit V2 from the cryptography up: what it is for, how a payment moves through it, which primitive does which
job and why it was chosen, how a block is proven and checked on Ethereum, what the contracts enforce, and how to run and test it.
It is written for engineers, auditors and curious readers who know Ethereum and basic cryptography but are not zero-knowledge
specialists.

Paths are relative to the repository root (the `main` branch) unless stated otherwise. Each section ends with a "Where to read the
code" pointer. Every concrete number was checked against the code, a test or the chain, or is marked as taken from a document.
Where a document and the code disagree, the code wins.

For a map of every V2 document, start at [`V2-START-HERE.md`](V2-START-HERE.md).

**V2 is live on Ethereum mainnet as the Starfish beta.** Its core contract, TacitBlocksV2, is at
`0x000000000000001a8f86d612db457d7c0252a282` (deployed 16 December 2026, block 26,645,808). Every deployed address is in
[`contracts/starfish/script/create3.json`](../contracts/starfish/script/create3.json) (section 7.1), and every pinned hash and key is in
[`contracts/starfish/programs/pins.json`](../contracts/starfish/programs/pins.json). [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) shows how
to rebuild the proof programs and check them, and the deployed contracts, against those pins. Live state:
[tacit.finance/starfish](https://tacit.finance/starfish/).

**How to read the labels.** Passages marked "In plain terms" use an everyday picture, and the exact statement follows each one.
Statements about how SP1 and Ziren work inside that are not described in this repository's code or documents are marked
**general background, not verified in this repo**. They explain the idea; they are not claims about our build.

## The whole system in five minutes

**In plain terms.** Think of a vault that holds four kinds of money: ETH, TAC, DAI and wstETH. Each person's balance is a sealed
envelope. The vault keeps a public list of envelopes, but nobody can read what is inside or whose it is. To pay someone, you
destroy two of your envelopes and make two new ones, one for the recipient and one for your change. You attach a proof that you
did it honestly, and a note for the recipient that only they can open. A "leader" collects many such payments into one batch and
shows Ethereum a single proof that the whole batch followed the rules. Ethereum checks that proof and updates the vault. If the
leader ever refuses to include you, you can force your payment onto Ethereum yourself, and if forced payments then go unanswered for a
month, everyone can walk out with their money using nothing but simple hash checks.

**The exact statement.**

1. You deposit an asset on Ethereum. It becomes a **note**: a private claim on shares of that asset's pool.
2. Inside the system you **spend** notes. A spend consumes two notes and creates two. Your device makes a zero-knowledge proof that
   you own the inputs and value balances. Only a **nullifier** (a marker that says "this note is spent" without saying which note)
   and the new notes' **commitments** (sealed fingerprints) become public.
3. The recipient finds their note through a 1,152-byte **memo** that only they can open. It is protected by a post-quantum scheme
   (ML-KEM-768) together with an older curve-based one.
4. A **leader** batches spends into a **block** and proves the batch twice, with two different proof systems. Ethereum's contract
   `TacitBlocksV2` accepts the block only if both proofs check.
5. You **exit** by spending into an exit slot. The contract pays the Ethereum address you named; one that cannot take the
   payment is credited and pulls it with `withdraw`.
6. If the leader censors, you **force** the spend. If a forced spend stays unanswered for 30 days after it fell due (longer when a
   long queue stands ahead of it), anyone can **freeze** the chain and every note leaves by the **exodus** path with no proof system
   at all.

**What is public and what is not.** Public: deposits and exits (amounts and addresses), nullifiers, commitments, memos, the pools'
totals. Hidden: which commitment a nullifier belongs to, who owns which note, who paid whom, and note values (a note's value is
inside its commitment and its memo). The leader's prover sees each spend whole (which inputs, outputs and amounts go together) but
never any key.

**Which proof system is which, and where the design is heading.** The design intent is that the SP1 check is a **sidecar** that
carries the system from well-tested cryptography toward newer, sturdier cryptography. SP1's proof ends in Groth16 on the BN254
curve: the path V1 already runs, well tested, and not post-quantum. The Ziren leg is the newer, hash-based route with an on-chain
verifier that uses no elliptic curve at all. Section 5.2 states exactly how the code wires the two together.

## Contents

0. [The whole system in five minutes](#the-whole-system-in-five-minutes)
1. [What V2 is and why](#1-what-v2-is-and-why)
2. [The system at a glance](#2-the-system-at-a-glance)
2b. [The pieces in plain terms](#2b-the-pieces-in-plain-terms)
3. [The cryptography](#3-the-cryptography)
4. [Why each cryptographic piece](#4-why-each-cryptographic-piece)
5. [The proving stack](#5-the-proving-stack)
6. [The Ziren build](#6-the-ziren-build)
7. [The contracts](#7-the-contracts)
8. [How to run and test it](#8-how-to-run-and-test-it)
9. [Glossary](#9-glossary)
10. [Reading order](#10-reading-order)

---

## 1. What V2 is and why

### The problem

A privacy pool is only as private as its crowd. Each person who keeps money inside makes everyone else harder to pick out. But
money in a pool normally earns nothing, so people deposit, move what they need and leave, and the crowd stays thin. Separately,
most privacy pools on Ethereum rest on one elliptic curve (BN254) for their proofs. A large quantum computer breaks that curve,
and then anyone can forge proofs and take the pool's funds.

### What V2 is

Tacit V2 is a multi-asset private-notes system on Ethereum mainnet. Four assets are fixed in the contract and in the circuit: ETH
(asset 1), TAC (2), DAI (3) and wstETH (4). Users deposit into a per-asset pool, move value between private notes inside the
system, and exit to ordinary Ethereum addresses. Deposits and exits are public where they touch Ethereum. Nothing public links a
deposit to a later exit.

Four goals shaped the design:

| Goal | How V2 pursues it |
|---|---|
| Private payments | Each spend carries a zero-knowledge proof made on the user's device. Nothing secret leaves it. |
| Batched blocks | A leader gathers spends into a block. One block proof covers every spend, so the expensive on-chain check is shared. |
| Hash-based proofs and hybrid memos | Spends, nullifiers and commitments are hash-based. Memos use ML-KEM-768 together with a classical key. Each block needs a hash-based proof beside a classical one. This is not a proven quantum security level (section 3.10, `docs/QUANTUM-STATUS.md`). |
| Forced exits | If the operator stops or censors, users can force spends in, and after a long stall every note can leave with hashes alone (the exodus). |

### What changed from V1

V1 is the live Tacit chain. It stays as it is. V2 is a new chain that users move to when they choose. The differences that matter:

| | V1 | V2 |
|---|---|---|
| Client spend proof | Halo2 with KZG on BN254 | Plonky3 AIR over KoalaBear with a hiding FRI commitment (hash-based) |
| Block proof | One SP1 proof wrapped in Groth16 on BN254 | Two proofs, both required: Ziren (hash-based) and SP1 (Groth16 on BN254) |
| Note commitment | Pedersen on BabyJubJub (`docs/TACIT-BLOCKS.md`) | Poseidon2 hash |
| Assets | TAC | ETH, TAC, DAI, wstETH, each a share pool that earns |
| Memos | Hybrid ML-KEM-768 plus secp256k1 | The same hybrid scheme, with a new fixed layout (section 3.9) |
| Ownership | Curve key | A hash preimage proven inside the spend proof |

V1's chain stays live and V2 reads nothing from it except that a TAC deposit box collects the V1 chain's credit first
(`TacitV2Boxes`, section 7.3).

### Yield, in one paragraph

Each asset has a share pool, as V1's TAC pool does. A note counts shares of its asset's pool. Every spend pays a fee that stays in
the pool, and every exit leaves 0.1% behind (10 basis points). So each share is worth more over time and a share's price never
falls. Nothing is lent out: every note is backed one to one by tokens the contract holds, and the yield is only fees paid inside
the pool. Fee amounts are in section 3.7.

**Where to read the code:** `docs/TacitV2.md` (public overview), `docs/TACITBLOCKS-V2.md` (specification).

---

## 2. The system at a glance

```
 user's device                 leader's node                 Ethereum                  provers (off chain)
 ─────────────                 ─────────────                 ────────                  ───────────────────
 wallet                         node (serve.rs)               TacitBlocksV2
  keys from seed                 collects spends               holds all four assets
  scans memos                    keeps note tree +             verifies 2 proofs          SP1  prover   ─┐
  builds a spend:                nullifier tree                applies lists              Ziren prover  ─┤ same block program,
   proves it (Plonky3)  ──────►  /spend                        pays exits                              ─┘ two independent zkVMs
   seals 2 memos                 builds a block  ───────────►  land(words, proofs, lists)
                                 hands it to provers ◄─── proofs
                                                              TacitSeatsV2: whose turn
 anyone: force(spend) ───────────────────────────────────►    queue every block must serve
```

### A payment, step by step

1. **Wallet builds a spend.** The wallet picks input notes, derives the outputs (the payment and the change), seals a 1,152-byte
   memo for each output, and proves the spend relation with the spend key as a private witness. Every spend has exactly two inputs
   and two outputs of one asset, so the shape reveals nothing about which output is the payment.
2. **Wallet hands it to the leader's node** (`POST /spend`). Nothing secret goes with it. The node checks the proof and keeps it in
   its mempool.
3. **The leader builds a block.** The block program takes a batch of spends and checks every spend proof. It adds the nullifiers
   to the nullifier tree, appends the outputs to the note tree, takes in deposits, pays exits and tips, and produces 18 public
   words that describe the old and new state.
4. **The block is proven twice.** SP1 and Ziren each run the same block program and each produce a proof that "the program ran on
   this input and committed these 18 words". Section 5 covers how.
5. **The leader lands the block.** `TacitBlocksV2.land(publicValues, proofs, lists)` checks that the block sits on the current
   state, that the leader has the turn, that every verifier accepts, and that every list the block carries matches its hash in the
   words. Then it applies the effects: new state, new note root and the pools, and it pays the exits and refunds.
6. **The recipient scans.** The recipient's wallet reads each landed block's published lists, tries to open every memo with its
   keys, and for each memo that opens, recomputes the note and records it.
7. **Later, an exit.** A spend can set its exit slot. `land` then pays the Ethereum address the spend names, as the block lands;
   an address that cannot take the payment is credited and pulls it with `withdraw`.

If the leader ignores a spend, the owner posts it to the contract with `force`, with a small ETH escrow that goes to whoever lands the
block that takes it. After the forced-entry delay (one hour) every block must read the overdue entries: all of them, or at least four.
So a longer queue takes more blocks.

**What the leader sees.** The leader's prover sees each spend whole: which nullifiers, outputs, deposit and exit belong to the
same spend, and the spend's public deposit, exit and fee values. Values inside private notes stay in the proof (the spend's public
values are the root, body hash, asset, nullifiers, output leaves and those three values: `PV_DEP`, `PV_EXIT`, `PV_FEE` in
`spend/src/lib.rs`). It never sees keys or note secrets. A forced spend is posted on Ethereum in full, so its inputs,
outputs, memos and values are all public and linked to the posting address (`force`'s comment in `src/TacitBlocksV2.sol` says so).
The sorted lists in a landed block hide the within-block links from everyone else.

**Where to read the code:** `contracts/starfish/node/src/serve.rs` (HTTP routes), `contracts/starfish/wallet/src/wallet.rs`
(building and scanning), `contracts/starfish/block/src/lib.rs` (`run`, `apply`), `contracts/starfish/src/TacitBlocksV2.sol` (`land`).

---

## 2b. The pieces in plain terms

Each item gives a picture first, then the precise statement. Later sections go deeper.

### Zero-knowledge proofs, and "proving a program ran correctly"

**In plain terms.** Imagine proving you know the combination to a safe without telling anyone the combination: you open the safe on
camera, and the watchers learn only that you can. A proof is a short certificate that a claim is true, and a *zero-knowledge* proof
is one that leaks nothing beyond the claim.

**Exactly.** A proof system lets a prover convince a verifier that a statement holds ("I know secrets such that these public values
follow"), where checking is much cheaper than redoing the work. It is zero-knowledge when the proof reveals nothing about the
secrets beyond the statement. In V2 the spend proof is designed to be zero-knowledge (its commitment is hiding). What a machine
has checked about that, and what it has not, is on the [privacy page](https://tacit.finance/starfish/docs/privacy/) and in the
[Lean package README](../contracts/starfish/fv/privacy/README.md). The block proofs are about
correct *execution*: "the block program, run on this input, committed these 18 words".

### zkVM

**In plain terms.** A normal proof system needs a hand-built circuit for each task. A zkVM is a computer that writes its own
receipt: you run an ordinary program, and the machine produces a proof that the run was honest. You write the block rules once as
a normal Rust program and get proofs for free.

**Exactly.** A zkVM proves that a given program, run on given input, produced given outputs. SP1 and Ziren are zkVMs. V2's block
program (`contracts/starfish/block`) runs in each through a thin guest (`sp1-block`, `ziren-block`). The verifier is fixed to one
program by its **program key**, so a proof of any other program is refused.

### Merkle trees

**In plain terms.** A Merkle tree is a fingerprint of a long list. Hash neighbouring pairs, then hash the results, and so on until
one fingerprint remains. To show an item is in the list, you show the item and the few fingerprints along its path.

**Exactly.** V2 has two. The note tree has depth 32, with Poseidon2 as its node hash, so it holds up to 2^32 notes and a path is
32 hashes. The nullifier tree is also depth 32 but uses SHA-256, and is a sorted list so that "not present" can be proven
(section 3.3).

### Notes and commitments

**In plain terms.** A note is like a banknote locked in an opaque sealed envelope. The vault keeps a public shelf of envelopes.
You can prove "I own one of the envelopes on this shelf and its contents are fine" without saying which one.

**Exactly.** A note holds an owner key, six random elements (rho), an asset and a value. Its **commitment** is a Poseidon2 hash
of those fields, stored as a leaf in the note tree. The commitment hides the owner, the value and the asset (the randomness
stops guessing). It reveals that a note exists, and its position in the tree. Section 3.2 has the formulas.

### Nullifiers

**In plain terms.** When you spend an envelope you cannot take it off the shelf, because that would show which one it was.
Instead you stamp a unique mark in a public "spent" book. Spending the same envelope again would need the same mark, so the book
refuses it. The mark does not say which envelope it belongs to.

**Exactly.** The nullifier is a Poseidon2 hash of the owner's nullifier key and the note's position. Only the owner can compute it.
The contract and block program keep a sorted tree of every nullifier and refuse a repeat (section 3.3).

### Memos and how a recipient finds theirs

**In plain terms.** The sender drops a locked message beside each new envelope. Everyone sees all the messages, but only the
intended recipient has a key that opens one. The recipient tries their key on every message and keeps the ones that open.

**Exactly.** A memo is 1,152 bytes posted beside each output. It carries the value and a shared secret from which the note's
randomness is derived. The recipient's wallet tries to open every memo in every landed block. For each that opens, it recomputes
the commitment for each of the four assets and checks it against the output on the tree (section 3.9). The asset is not in the memo.
The cost is that a wallet does work for every memo, and each memo is 1,152 bytes of calldata.

### ML-KEM, and why it is paired with the older curve

**In plain terms.** ML-KEM is a way for a sender to lock a secret so only the holder of a private key can unlock it, built on
maths a quantum computer is not known to break. The older curve method (secp256k1) is older and heavily studied but a large quantum
computer would break it. Using both means a message stays private unless both fail.

**Exactly.** ML-KEM-768 is NIST's post-quantum key-encapsulation standard (FIPS 203). It is newer than the curve, so a flaw in it
is more plausible than in a well-worn scheme, and the curve alone would not survive a quantum computer. The memo's shared secret
hashes both exchanges together, so reading a memo takes breaking both (`wallet/src/memo.rs`).

### Hash-based proofs, and why they are the route with the best quantum outlook

**In plain terms.** A hash function scrambles data in a way nobody can undo. Some proof systems lean on special maths that a quantum
computer solves easily (curves and pairings). Others lean only on hash functions. A quantum computer weakens hashes only modestly.

**Exactly.** Pairing-based proofs (Groth16 on BN254) rely on the hardness of curve problems, which Shor's algorithm breaks on a
large quantum computer. Hash-based proofs (FRI and WHIR over Merkle commitments) rely on collision and preimage resistance, which
a quantum computer attacks only with Grover-style search, roughly halving the exponent. That is why V2's spend proofs, the Ziren leg and
the exodus are hash-based, and why the SP1 leg is the part that is not post-quantum (section 3.10).

**What this does and does not claim.** No one can currently state a proven quantum security level for a whole proof stack, and this
guide states none for V2's. Its claim is the usual one: block validity on the Ziren leg rests on hash-based proofs with no elliptic-curve
or pairing assumption, and no known quantum attack beats generic search against them. It is a statement about the kind of assumption,
not a stated number of quantum bits for the system. The open proof obligations are listed in `docs/QUANTUM-STATUS.md`.

### FRI and WHIR

**In plain terms.** Suppose someone claims a huge table of numbers follows a clean pattern (a low-degree polynomial). You cannot
read the whole table. So you spot-check random positions, and a table that is far from the pattern fails a check with high
probability. FRI repeatedly "folds" the table into a smaller one and spot-checks each fold. WHIR is a newer variant that reaches the
same confidence with fewer spot checks, which makes its verifier cheaper.

**Exactly.** Both are *proximity tests* for Reed-Solomon codes, used as the core of polynomial commitments in hash-based proof
systems. The prover commits to the table with a Merkle tree; the verifier checks queried positions against it. The security level
depends on the number of queries, the code rate, the folding schedule and "grinding" (a proof-of-work step), which is why V2 records
bit counts for each (spend proof: section 3.5; Ziren's WHIR schedule: section 6.3).

### Recursion, shrink and wrap

**In plain terms.** Recursion is a proof that checks another proof, like an auditor who certifies an earlier auditor's report. Stack
them and a hundred reports reduce to one small certificate. *Shrink* means making that final certificate small. *Wrap* means
translating it into a different format that is cheaper for Ethereum to read.

**Exactly.** A zkVM splits a long run into **shards** and proves each. Recursion combines the shard proofs into one. A shrink
produces a small final proof. A wrap converts it to another proof system (SP1's Groth16 wrap). All exist because on-chain
verification is expensive: the chain should check one small proof, not hundreds. In V2, the repo's own scripts name the stages
(core, compress, a zero-knowledge wrap, two recursion steps and a plain Keccak shrink, section 5.4).

### SP1

**In plain terms.** SP1 is a machine that runs a program and writes a receipt, then crushes the receipt down into something tiny
that Ethereum checks cheaply.

**Exactly, from this repo.** SP1 (Succinct) proves the block program. Its last step is a **Groth16** proof over **BN254**, here keyed
by Tacit's own ceremony (Praxis). `SP1BlockVerifier` pins the block program's key. Checking costs 221,781 gas on a real mainnet
proof (the landing at height 142, transaction `0x0bc1e56345ce857f3a213de280ebf52bbedaa2dfbc7006d0f05de439470556b1`). That wrap is pairing-based and not post-quantum.
**General background, not verified in this repo:** SP1 runs programs compiled to the RISC-V instruction set; it proves execution
with STARK proofs, one per shard of the run; it combines them by recursion; and wraps the result in Groth16 to make on-chain
checking cheap.

### Ziren

**In plain terms.** Ziren does the same job with a different machine and a different final format: it never leaves hash-based
maths, and Ethereum checks it with a contract that uses no curve.

**Exactly, from this repo.** Ziren (ZKM) proves the same block program. Its final proof here is a plain *compact shrink* checked
by a Solidity/Yul verifier generated by OPSuccinct's generator. That proof uses WHIR with Keccak, with no pairing. The verifier is
**streaming**: it settles the proof over two transactions (`begin`, then one `step`) so each fits under Ethereum's
16,777,216-gas per-transaction cap. Because the compact shrink is not zero-knowledge by itself, V2 posts a plain shrink of a
recursion program that checked a zero-knowledge proof of the block (section 5.4).
**General background, not verified in this repo:** Ziren is a zkVM for a MIPS-based instruction set and has its own recursion
and shrink pipeline. Our fork is public: tag `starfish-beta` of `z0r0z/Ziren` (section 6).

### The leader, and why users can still exit

**In plain terms.** The leader is a clerk who bundles everyone's payments into one batch and pays Ethereum's fee to file it. If
the clerk refuses you, you can file your payment yourself. If the clerk disappears, a clerk-free exit opens after about a month.

**Exactly.** The leader (whose turn is set by `TacitSeatsV2`) builds blocks, runs the provers, pays gas, and keeps the tips. It cannot
steal, because every block is checked on chain. It can delay or decline spends. The remedies: `force` (an hour later every block must
read the overdue entries in order, four of them at least or all of them: section 7.5), anyone may land once a 20-minute window has passed
with no block, and once a forced spend has gone unanswered for 30 days after it fell due (longer when a long queue stands ahead of it)
the **exodus** opens (section 7.6).

---

## 3. The cryptography

### 3.1 The field and the hash

All the arithmetic inside a spend proof is over **KoalaBear**, a 31-bit prime field with modulus 2^31 - 2^24 + 1 (0x7f000001). It
is small so that a proof system can use cheap 32-bit arithmetic. Challenges are drawn from a degree-5 extension of this field
(`X^5 + X^2 - 1`) so that random challenges are large enough to be secure.

**Poseidon2** is a hash designed for use inside proofs: it uses few multiplications, so proving it is cheap. V2's spend relation
uses Poseidon2 with width 16 over KoalaBear. `compress(a, b)` takes two 8-element digests, runs the permutation over their
16 elements, adds the first digest back lane by lane and keeps the first 8 (`prefix8(P(x) + x)`). A digest is eight field elements, 32 bytes on the wire, each canonical below the modulus.

The same Poseidon2 (standard parameters from Plonky3's `default_koalabear_poseidon2_16`: 8 full and 20 partial rounds) is implemented in Solidity in
`TacitV2Hasher.sol` so that the exodus can recompute it on chain. Where the Ziren prover uses its own Poseidon2 instance, see
section 6.1.

### 3.2 Notes and commitments

A **note** is a private claim on some shares of one asset's pool. The chain stores only a **commitment** to each note: a hash that
fixes the note's contents without revealing them. The note tree holds the commitments as leaves.

A note's contents are: the owner key, six random field elements called rho (about 186 bits of randomness), the asset, and the value
as four 16-bit limbs. The leaf is computed in two hashes:

```
salted = compress(owner, [rho3, rho4, rho5, 5, 0, 0, 0, 0])
leaf   = compress(salted, [rho0, rho1, rho2, asset, v0, v1, v2, v3])
```

The note tree is a Merkle tree of depth 32 with Poseidon2 as its node hash. Its **root** summarizes every note ever created. The
block program appends a block's new notes sorted by value, so a note's position does not say which spend made it.

### 3.3 Nullifiers, and the indexed nullifier set

A **nullifier** marks a note as spent without saying which note. It is `compress(nullifier_key, [2, position_lo, position_hi, 0...])`:
a hash of the owner's nullifier key and the note's position in the tree. Spending reveals the nullifier. A second spend of the same
note would reveal the same nullifier, so the chain can refuse it. Nobody can link a nullifier to a leaf without the nullifier key.

The chain keeps all nullifiers in a **sparse, indexed nullifier tree** (`block/src/lib.rs`, `nf_tree.rs`):

- It is a depth-32 Merkle tree using SHA-256 as the node hash (same genesis root as V1's tree), so the contract can check it with
  the SHA-256 precompile.
- Its leaves are records `(value, next)` forming a sorted linked list of every nullifier so far. The genesis record is `(0, 0)`.
- To **insert** nullifier `n`, the block program gets a witness: the existing record `low` with `low.value < n` and
  `n < low.next` (or `low.next = 0` for the last). Showing that `low` is in the tree and points past `n` proves `n` is absent.
  Then it rewrites `low` to point to `n` and appends `(n, old next)`.
- Because the list is sorted and each insertion proves absence, a double spend cannot be inserted. The tree is also the same for
  whoever builds it from the published nullifiers.

The block program carries only the tree's root and its record count in the state. The full tree lives in the node
(`NfTree`), which makes the witnesses.

A **deposit** has a nullifier too: `SHA-256("tacit-v2-deposit-nf" ‖ body hash)`, so a deposit's spend can be taken in only once.

### 3.4 Anchors

A spend proves its input notes are in the note tree under some root. That root is the spend's **anchor**. The block program
remembers the last `RECENT = 32` note roots in its state. A spend anchored to one of those is accepted with nothing more. A spend
anchored to an older root has the anchor listed in the block's anchors list (public word 6), and the contract checks each against
`knownRoot`, the set of roots it has seen from landed blocks. This lets a slow wallet spend against an old root without the
block program having to remember every root.

### 3.5 What one spend proves (the spend program)

`contracts/starfish/spend/` is one Plonky3 AIR (an algebraic constraint system) over KoalaBear. In plain terms, a spend proof says
that the prover knows secrets such that:

- Each of the two input notes is in the note tree under the stated anchor.
- The prover owns each input note: it knows the spend key whose hash is part of the owner key.
- Each input's nullifier is correct for its note and position.
- Each of the two output leaves is correctly formed.
- Value is conserved over the integers: inputs + deposit = outputs + exit + fee.
- The spend's **body hash** is bound as a public input, so the proof cannot be copied and pointed at different outputs or a
  different exit.

How the trace is laid out: every row is one Poseidon2 permutation. Each input takes 37 rows (the nullifier key from the spend key,
the owner key, the salted owner, the leaf, 32 Merkle steps, the nullifier). Each output takes one row. The rest of the 128-row
trace just has to be permutations. Fixed columns pin what each row does.

Value balance is checked over the integers, not just in the field. Each value is split into four 16-bit limbs. Limb sums are
carried limb by limb, and no sum approaches the field size, so a balance that holds in the field holds as integers.

The proof is built to be **zero-knowledge**: its FRI commitment is a hiding one (random codewords are mixed in) and its trace and
quotient openings are masked, so a proof is meant to reveal nothing about the notes. Plonky3's own source notes that this hiding
mode is only statistically zero-knowledge, not perfectly. What a machine has checked, in a stated model, and what it has not, is on
the [privacy page](https://tacit.finance/starfish/docs/privacy/) and in the
[Lean package README](../contracts/starfish/fv/privacy/README.md). The proof's public values are ten items (61 field elements, `NUM_PUBLIC`): the anchor, the body hash, the asset, two nullifiers, two output
leaves, and the deposit, exit and fee amounts.

Proof parameters (`spend/src/lib.rs`): blowup 64 (`LOG_BLOWUP` 6), folding by 8 (`MAX_LOG_ARITY` 3), 32 queries (`NUM_QUERIES`), 20 bits of
query grinding (`QUERY_POW_BITS`). The comment above them records, as Plonky3's calculator counts them for this AIR (the ignored test
`security_bits` in `spend/src/tests.rs` prints them), 113 bits proven under the 2026 proximity-gap bound (DKT26, with the grinding
counted as work credit), 96.6 under the older BCIKS20 bound and 128 conjectured. It adds that more grinding buys little (24 bits at 30
queries: 112 proven) and costs a wallet 16 times the hashing.

A proof is about 120 KB. The forced entry posted at block 26,650,116 (a spend of no input notes that takes a deposit in) carries a
117,812-byte proof, and the two one-input spends that `cargo run --release --example prove_timing --features bench` proves in `spend/` come to 120,308
and 121,396 bytes. That is why a forced spend, with its public words and its two memos, fits the one mempool transaction that
`MAX_FORCED_LEN` allows.

`spend/src/shape.rs` accepts a proof only in its one shape and one encoding, because a zkVM guest cannot catch a panic and a
malformed proof must be refused, not crash the block program.

### 3.6 What a block proves (the block program)

`contracts/starfish/block/` takes the old state and a batch of inputs, and commits **18 public words** (all 32 bytes) that the
contract checks. The program:

1. Checks every spend proof, and that each spend's body hash matches what the block applies (outputs, memo hashes, values,
   exit destination, chain binding, salt).
2. Checks every anchor against the remembered roots, or lists it.
3. Inserts every nullifier into the nullifier tree with its witness.
4. Appends the outputs to the note tree.
5. Takes in **deposits**: for each queued or builder-listed deposit, buys shares at the pool's rate, enforces the cap, and
   publishes a deposit record (asset, shares, body hash, amount) for the contract to match against its pending deposits.
6. Pays **exits** as records (asset, amount, address) and **tips**: the part of a spend's fee above the least fee is a tip,
   paid as an exit to the address the block names.
7. Records **moves**: exits that go to another chain's address (`Dest::Move`), published as one item per move and one total per destination
   and asset (section 7.8).
8. Reads the **forced queue** in order up to the position it commits (words 10 and 11), or passes entries over unread when the contract
   allows it (word 12). The block program does not decide whether that is enough: `land` checks that the block reached the overdue
   entries (section 7.5).
9. Updates each asset's pool and share counts, and the state digest.

The 18 words (`docs/TACITBLOCKS-V2.md`, "Public words", checked against `TacitBlocksV2.land`):

| Word | Meaning |
|---|---|
| 0, 1 | State digest before and after |
| 2, 3 | Note root before and after |
| 4 | Outputs list hash (each leaf with its memo hash) |
| 5 | Nullifiers list hash |
| 6 | Anchors list hash (roots older than the recent 32) |
| 7 | Deposits list hash (128 bytes each) |
| 8 | Exits list hash (96 bytes each, tips included) |
| 9 | The spend relation's id |
| 10, 11 | Queue position after, and the queue hash there |
| 12 | Entries passed over unread (u32), tip recipient (20 bytes), block time (u64): the last two are the prover's free choice |
| 13, 14 | The four pools and share counts, two assets a word, u64 each |
| 15 | Moves list hash |
| 16 | Move totals (per destination and asset) list hash |
| 17 | The deposit caps the block took deposits in under |

A **list** (outputs, nullifiers, deposits and so on) is posted in calldata, and `land` recomputes its hash and compares it with
the word. So the proof commits to the lists without the proof itself carrying them.

Memos are in the outputs list. The block program does not read memos. It checks each memo's hash (`SHA-256("tacit-v2-memo" ‖ memo)`)
against the hash the spend's body committed, and the contract (`_checkOutputs`) recomputes them from the posted memos. So a leader
cannot swap a memo after the user signed off on the spend.

**Where to read the code:** `contracts/starfish/spend/src/lib.rs` (`eval`, `leaf`, `nullifier`, `owner_of`), `spend/src/shape.rs`,
`spend/src/relation.rs` (relation id `ID_DESCRIPTION`), `block/src/lib.rs` (`run`, `apply`, `body_bytes`, `Pool`),
`block/src/nf_tree.rs`.

### 3.7 Pools, fees and the share price

Each asset's pool holds a value (in units of 1e-8 of a token) and a share count. A deposit buys shares at the rate
`(pool + VIRTUAL) / (shares + VIRTUAL)`. `VIRTUAL` is a small constant amount of phantom pool and shares (0.001 ETH or wstETH,
1 TAC or DAI) so that no single deposit or burn can set the price. An exit pays at the rate less 10 basis points. A spend of notes
pays a fee in shares worth at least the asset's least fee, which stays in the pool.

| | ETH | TAC | DAI | wstETH |
|---|---|---|---|---|
| Least fee per spend (`MIN_FEE`, checked in `block/src/lib.rs`) | 0.00001 | 0.01 | 0.02 | 0.00001 |
| Deposit fee | none | none | none | none |
| Exit fee | 0.1% | 0.1% | 0.1% | 0.1% |

Anything a spender pays above the least is a tip for the leader. A tip paid back to oneself is never cheaper than exiting, because
the tip is paid as an exit and the exit fee applies. The fee constants live in the block program, and `land` compares each
block's pool words with what the contract itself counts (`_cost` repeats `Pool::cost`), so a block that priced shares differently
could not land.

### 3.8 Keys, the key split and the address

All of a wallet's keys come from one 32-byte **seed**, using HMAC-SHA256 with a label (`wallet/src/keys.rs`). Keys are per
deployment, a deployment being a chain id and a landing contract, named by the block program's
`chain_binding = SHA-256("tacit-v2-chain" ‖ chain id as a 32-byte word ‖ landing contract)`. They are worked out from the
deployment's seed, `prf(seed, "tacit-v2-deployment-seed" ‖ chain_binding)`, in the seed's place:

| Key | Derived as | Used for |
|---|---|---|
| Spend secret (8 field elements) | `prf(deployment seed, "tacit-v2-spend-key")` | Proving ownership. Never leaves the wallet except as a private witness in a proof. |
| Bind key (8 field elements) | `prf(deployment seed, "tacit-v2-bind-key")` | Revealed only by the exodus `bind`. |
| Scan key (secp256k1 scalar) | `prf(deployment seed, "tacit-v2-scan")` | The classical half of memo decryption. |
| ML-KEM-768 key pair | FIPS 203 keygen from `prf(deployment seed, "tacit-v2-kem")` | The post-quantum half of memo decryption. |
| Spend randomness | `prf(deployment seed, "tacit-v2-spend-rand")` | Every spend's salt and memo entropy. |
| Boxes root | `prf(seed, "tacit-v2-box")`, the seed's own on every deployment | Owner keys of deposit boxes (a box's signatures and address already carry its chain and boxes contract). |

The seed itself comes from the person's sign-in: `prf(root, "tacit-v2-seed")`, where the root is a passkey's post-quantum
identity root, or, for a wallet-signature sign-in, `prf(signature, "tacit-v2-identity-root")`. The code is explicit that the root
must be a secret no public key reveals, and that the V1 Tacit key must never be used, because every V1 address shows its public
key.

**The key split.** The owner key is not a single key. The spend secret has a hash, the **nullifier key**
`nk = compress(spend, [3, 0...])`. The bind key has a hash `bind_hash = compress(bind, [4, 0...])`. A note's owner key is

```
owner = compress(bind_hash, nk)
```

So the owner key names both halves, but a spend proof demonstrates knowledge of the spend secret alone. This split exists for the
exodus: when the chain has frozen, a user must reveal something on chain to claim notes, and that something must not be able to
spend. `bind` reveals the bind key and the nullifier key, never the spend secret. A revealed bind key and nullifier key spend
nothing (tested in `a_revealed_bind_key_spends_nothing`, in `spend` and `wallet`), but they let anyone compute the owner's
nullifiers on that deployment, which links the wallet's spends there. Keys are per deployment, so what a `bind` reveals on one
deployment is no key of another.

**The address.** An address is 1,254 bytes: version (1, the value 2) ‖ owner key (32) ‖ scan key, compressed (33) ‖ ML-KEM-768
encapsulation key (1,184) ‖ checksum (4). The checksum is the first four bytes of
`SHA-256("tacit-v2-address" ‖ chain_binding ‖ version ‖ the 1,249 bytes before it)`, so it covers the deployment: a wallet reads only
the addresses of its own deployment and never pays a note to another deployment's owner key. As text it is `tacit2:` followed by the
bytes in hex. The ML-KEM key makes it about 1.25 KB whatever the encoding. The short form is `tacit2:` plus a 64-hex-character
fingerprint (`SHA-256("tacit-v2-address-id" ‖ the 1,254 bytes)`). A sender fetches the full address from anyone and accepts it only
if its fingerprint matches, so the lookup needs no trust. Every address is validated on construction: canonical field elements,
a real curve point, a key that passes FIPS 203's modulus check.

**Where to read the code:** `wallet/src/keys.rs`, `spend/src/lib.rs` (`nullifier_key`, `bind_hash`, `owner_of`).

### 3.9 Memos: how a recipient finds and opens a note

An output's note must reach its recipient without the chain learning who they are. The sender posts a **memo** beside each output.
A memo is exactly **1,152 bytes**:

```
memo = ML-KEM-768 ciphertext (1,088) ‖ ephemeral secp256k1 key, compressed (33)
       ‖ value ciphertext (8) ‖ tag (16) ‖ pad (7)
```

(1,088 + 33 + 8 + 16 + 7 = 1,152; the code asserts `PAD == 7`.)

**How the shared secret is made.** The sender runs two key exchanges with the recipient's address: an ML-KEM-768 encapsulation to
the recipient's KEM key, and an ECDH between a fresh ephemeral secp256k1 key and the recipient's scan key. The secret is

```
s = SHA-256("tacit-v2-shared-secret" ‖ ML-KEM shared secret ‖ ECDH point ‖ ephemeral key ‖ recipient scan key ‖ ciphertext)
```

Because `s` depends on both exchanges, reading a memo takes breaking both ML-KEM-768 and secp256k1.

**What `s` gives.** With `prf(k, label ‖ x) = HMAC-SHA256`:

- The value is XORed with `prf(s, "tacit-v2-memo-value")[0..8]` (8 bytes).
- The tag is `prf(s, "tacit-v2-memo-tag" ‖ every other byte of the memo)[0..16]`, checked in constant time. It covers all memo bytes.
  A memo for someone else and a tampered memo fail it alike (ML-KEM's implicit rejection returns a pseudorandom secret for a
  wrong key, not an error).
- **rho**, the note's randomness, is derived from `s`: six 8-byte big-endian values, each reduced modulo the field. So the sender
  and recipient both know rho, and nobody else does.

**What the recipient scans.** For every memo in every landed block, the wallet tries to open it with its scan and KEM keys. If the
tag verifies, it has the value and `s`, hence rho. It then recomputes the leaf `compress(...)` for **each of the four assets** using
its owner key, the value and rho. If one matches the output leaf at that position, that is a note of that asset. The **asset is not
in the memo**: the recipient tries all four and the leaf decides. This keeps the memo identical in shape for every asset, so
it reveals nothing about which asset was sent. The note's position is the tree length before the block plus the output's index.

A spend always has two outputs, each with a memo sealed the same way, change and zero-value notes included, so no output announces
what it is. The memo randomness is a 32-byte entropy derived from the spend key and everything the spend does, so building the same
spend twice gives the same bytes, and two different spends never share randomness.

**Cost.** The memo is posted as calldata, 1,152 bytes each, on chain. Memo bytes are ciphertext, so nearly all are nonzero: at 16 gas per
nonzero byte a memo costs at most 18,432 gas of calldata, and under EIP-7623's floor of 40 gas per nonzero byte at most 46,080. A
transaction pays the larger of its standard cost (calldata and execution) and its floor, so a calldata-heavy landing is governed by the
floor. The proof check is separate and is not in these figures.

**Where to read the code:** `wallet/src/memo.rs` (`seal`, `open`, `rho`), `wallet/src/wallet.rs` (`scan`).

### 3.10 The honest post-quantum story

**Hash-based, with no known quantum attack (under the stated hash assumptions; not a proven quantum level):**
- Spend proofs: hash-based (FRI with SHA-256 commitments).
- Commitments, nullifiers, owner keys: Poseidon2 hashes. Note and nullifier derivation involve no curve.
- The nullifier tree: SHA-256.
- The Ziren leg of each block proof: hash-based, checked on chain by a verifier with no pairing. It has no proven quantum security level (below).
- Memo confidentiality: needs both ML-KEM-768 and secp256k1 to be broken.
- The exodus: hashes only, no proof system.

**Not covered by any post-quantum statement:**
- The SP1 leg: Groth16 over the BN254 curve. A quantum computer, or the toxic waste of its setup ceremony (Tacit's Praxis
  ceremony), forges this leg.
- Wallet-signature sign-in: the seed is derived from a signature, so it is as safe as the wallet's own ECDSA key (the code comment
  says so). A passkey's post-quantum identity root does not have this weakness. Accounts must come from a passkey or a 24-word
  phrase to be in scope.
- Reused deposit boxes: deposits are in scope only through fresh boxes or directly.
- The governance multisig and transport: both classical. Network observers are outside the claim unless the transport is hybrid.
- A Ziren proof that is not the zero-knowledge fork: the recursion route is the one in scope (section 5.4).
- Everything public on Ethereum: transaction signatures, the addresses that receive exits, and the deposit boxes' EIP-712
  signatures are classical.
- The classical half of a memo: if secp256k1 falls, memos still need ML-KEM, but the scan key's secp256k1 half gives no protection.

**What we can and cannot claim.** We can say: hash-based proofs with no known quantum attack, with parameters chosen for a stated
target under named assumptions, and memos that are hybrid ML-KEM-768 and secp256k1. We do not say: "proven post-quantum", a NIST
category, or "as secure as ML-KEM-768". Open obligations are tabulated in `docs/QUANTUM-STATUS.md`.

**What this adds up to.** Every block needs both legs. A forger must break the SP1 leg and also find a flaw in the Ziren leg, so while
both legs are required a quantum computer alone forges nothing. The post-quantum statement is about the Ziren leg alone and
excludes the SP1 leg: it assumes the SP1 leg is dropped, which governance (a classical multisig) does with `scheduleDrop(1)` and,
7 days later, `drop()` (section 7.7).

Exact limits:
- Collision resistance of the 8-element Poseidon2 digest, as a generic benchmark for an ideal 8-element hash: about 124 bits
  against a classical attacker (eight elements of about 31 bits each, 247.9 bits, halved by the birthday bound), and about 83 bits by
  the textbook count against quantum collision search (a third of 247.9). This is a benchmark, not a proven level for the fixed
  Poseidon2, and it is not the security of the proof system.
- **The Ziren leg has no proven quantum security level** (details in `docs/QUANTUM-STATUS.md`). Its challenge field is a degree-5
  extension of KoalaBear, about 154.94 bits.
- The spend proofs: 113 proven (DKT26, grinding counted), 96.6 proven (BCIKS20), 128 conjectured, as recorded in `spend/src/lib.rs`.
  These are classical figures from Plonky3's calculator. A quantum figure for the spend proof was not recorded.

**Where to read the code:** `contracts/starfish/SOUNDNESS.md` ("Post-quantum standing"), `docs/V2-AUDIT-GUIDE.md` (section 4,
"Cryptographic parameters in one place").

---

## 4. Why each cryptographic piece

Each row says what the piece is, how it stands against a quantum computer, why it was chosen and its known limits. "Yes" in the
quantum column means hash-based with no known quantum attack, or hybrid with a post-quantum half; it is not a proven quantum security
level (`docs/QUANTUM-STATUS.md`). "Partly" means some of what depends on it survives.

| Piece | Role | Quantum standing | Why chosen | Known limits |
|---|---|---|---|---|
| Poseidon2 over KoalaBear (width 16, standard constants) | Note commitments, owner keys, nullifiers, note-tree nodes, inside the spend proof | Yes (hash) | Cheap to prove: one permutation per AIR row. Plonky3 ships an AIR for it. | 124-bit classical collision; about 83-bit textbook quantum collision. Standard 8 full + 20 partial rounds in the spend relation and `TacitV2Hasher`. |
| SHA-256 | Nullifier tree nodes, body hash, memo hash, deposit nullifier, address checksum, spend FRI commitments and challenger | Yes | The EVM has a precompile, so the contract checks it cheaply. Same tree and genesis root as V1. | The precompile cannot hash 64 bytes with no padding, so `TacitV2Hasher` implements SHA-256's compression itself. |
| Keccak-256 | Ziren's final proof transcript and Merkle commitments; deposit keys and exodus commitments on chain | Yes | Native on Ethereum. | None specific. |
| Plonky3 AIR with hiding FRI (spend proof) | One spend's validity, zero-knowledge, proven on the user's device | Yes (hash-based) | No pairing and no trusted setup. Hiding FRI is what is meant to make it zero-knowledge (statistically, not perfectly; see the [privacy page](https://tacit.finance/starfish/docs/privacy/)). | 113 proven bits (DKT26, grinding counted), 96.6 (BCIKS20), 128 conjectured, as recorded in `spend/src/lib.rs`. About 120 KB per proof (section 3.5). |
| SP1 zkVM, with a Groth16 wrap on BN254 | Leg 2 of the block proof | No | The sidecar: the well-tested path V1 already runs, a bridge to the hash-based route, so V2 is never weaker than V1. Groth16 is small and costs about 222,000 gas to check (221,781 in a mainnet landing). Zero-knowledge. | Pairing-based: falls to a quantum computer. Trusts the Praxis ceremony. Can be dropped on seven days' notice. |
| Ziren zkVM, WHIR, Keccak | Leg 1 of the block proof | Hash-based; no proven end-to-end quantum level | The hash-based leg. Verified on chain by a generated verifier with no pairing. | Costs about 18M gas over two transactions (section 5.5). The proof it ships is not zero-knowledge on its own, so V2 posts a plain proof of a recursion program instead (section 5.4). The verifier is generated code: its generator and fork are public (section 6) and its code hash is pinned. |
| Both legs required | Block validity | Partly | A forged block needs a flaw in each leg at once. | The weaker leg (SP1) is classical. See section 3.10. |
| ML-KEM-768 plus secp256k1 hybrid | Memo confidentiality and note discovery | Yes (needs both broken) | ML-KEM-768 is NIST's post-quantum standard (FIPS 203). secp256k1 is kept beside it because ML-KEM is newer, so reading a memo needs both to fail. | 1,152 bytes per memo of calldata. The address is 1,254 bytes. The tag authenticates the memo to the recipient but there is no sender signature. |
| HMAC-SHA256 key derivation from one seed | All wallet keys | Yes | Domain-separated labels give independent keys from one secret. | Wallet-signature sign-in is as safe as the wallet's ECDSA key. |
| Key split (spend, bind, nullifier) | Ownership, and exodus claims | Yes | The exodus must reveal something that cannot spend. | `bind` reveals the nullifier key, which links the wallet's spends on that deployment. |
| Indexed nullifier tree (sorted linked list, depth 32, SHA-256) | No double spends | Yes | Absence proofs make insertion cheap, and the tree is canonical. | The wallet and node need the full tree to build witnesses. Bounds on tree depth: 2^32 records. |
| Note tree (depth 32, Poseidon2) and 32 recent anchors | Membership of inputs | Yes | Spends can anchor to a recent root without the block remembering all roots. | A wallet that stays offline long enough must use an older anchor, which the block lists. |
| Exodus (`freeze`, `commit`, `bind`, `exit`) | Last-resort exit with no leader and no proof | Yes (hashes only) | A forced entry that stays unserved for 30 days after it fell due (longer behind a long queue, section 7.6) opens it, so users can leave without the provers. | Costs over 2.7M gas per note (section 7.6); reveals the nullifier key. |
| Deposit boxes (EIP-712) | Moving funds in on the owner's signature | No | Standard Ethereum signing. | Classical signature. The zap and the boxes contract hold nothing between calls; a box holds what was paid to it until its owner completes or reclaims. |

Notes on selected rows:

**Hash-based commitments and nullifiers.** Poseidon2 is used inside the circuit because proving a SHA-256 would cost far more rows.
SHA-256 and Keccak are used where Ethereum can check them natively. Spend authority is a hash preimage, not a curve key (section 3.8).

**Hash-based STARK-style systems versus pairing-based.** A pairing-based proof (Groth16, KZG) is small and cheap to verify but
depends on elliptic-curve assumptions a quantum computer breaks. A hash-based proof (FRI, WHIR) depends only on hashes. Its cost is
size: it is larger and more expensive to verify on Ethereum. V2 pays that cost on the Ziren leg and keeps a Groth16 leg beside it.

**The Groth16 wrap, honestly.** SP1 proves a block with a STARK internally, then wraps it in a Groth16 proof so Ethereum can check
it in a few hundred thousand gas. That on-chain check uses the BN254 pairing precompile. It is not post-quantum. V2 keeps it as
the second leg, for the reason above, and says so plainly.

**What the Ziren streaming WHIR verifier changes.** On Ethereum the Ziren leg is a verifier contract that OPSuccinct's generator
produces: pure Solidity and Yul, no pairing, no curve. It checks a WHIR proof (a hash-based proximity test, in the same family as
FRI, with a cheaper verifier) in two transactions (`begin`, then one `step`) that each fit under Ethereum's 16,777,216-gas
transaction cap. So the hash-based check runs on mainnet today, at about 18M gas a block, shared by every spend in it.

**Exodus.** It is the one place a user's funds must be recoverable with nothing but hashes: the contract's `TacitV2Hasher` replays
Poseidon2 and SHA-256 for the Merkle paths and the nullifier absence proof. There is no zkVM and no verifier in that path.

---

## 5. The proving stack

### 5.1 Terms

- **zkVM**: a virtual machine whose execution can be proven. You write an ordinary Rust program (the block program), and the zkVM
  proves "this program, run on this input, committed these outputs". SP1 (Succinct) and Ziren (ZKM) are zkVMs. Both run the same
  block program (`contracts/starfish/block`), through thin guests (`sp1-block`, `ziren-block`).
- **Shard**: a zkVM splits a long execution into fixed-size pieces, each proven separately.
- **Recursion**: a proof that verifies another proof. It lets many proofs be combined into one.
- **Shrink**: the last, small proof of a block that the chain's verifier checks.
- **Wrap**: converting a proof to a different proof system, for a smaller or cheaper-to-verify result (SP1's Groth16 wrap).
- **FRI** and **WHIR**: hash-based protocols that check a committed polynomial is close to low degree. They are the core of
  STARK-style proof systems. WHIR needs fewer queries than FRI for the same security, so its verifier is cheaper.
- **Leg**: one zkVM's proof and its on-chain check. The contract has a fixed set of verifiers (one per leg) and every one must
  accept.

### 5.2 Two legs: a sidecar and the route the system is moving to

**The design intent.** The SP1 check is a *sidecar*, there to carry the system from known, tested cryptography to newer, more
robust cryptography. SP1 with Groth16 over BN254 is the proven route (it is the path V1 runs today) and a bridge. The Ziren leg
with the streaming WHIR verifier is the newer, hash-based route the system is moving to. The contract is built for that move:
the SP1 leg keeps a block no weaker than the proven route while the hash leg is new, and governance can drop it with 7 days'
notice, which leaves a hash-only chain (below; `docs/TACITBLOCKS-V2.md`, "The block verifiers").

**What the code does, exactly** (`TacitBlocksV2.sol`):

- **Both legs must accept.** `land` takes one proof per verifier and loops over every verifier not dropped; each must return true
  or the block is refused (`BadProof(i)`). Neither leg alone is enough to land a block. There is no "either one" mode, no
  fallback, and no choice between legs per block. So today the sidecar is an extra requirement, not a substitute.
- **The set is fixed at deployment**: one to four verifiers. The deployed chain has two: the hash leg (Ziren) at index 0 and
  SP1 at index 1 (`verifierAt(0)`, `verifierAt(1)`). The set can never grow and one verifier always stays.
- **Retiring SP1**: `scheduleDrop(1)` by the ops multisig, effective after `DROP_DELAY` (7 days) by anyone's `drop()` call. After
  that, only the Ziren leg is checked, and the chain rests on hashes alone for block validity. A drop can be cancelled (`cancelDrop`), and one nobody makes within 30 days (`DROP_GRACE`) of its time lapses.
- **Retiring Ziren is deliberately hard**: the index-0 leg drops only from a chain that has been retired (`retire`, section 7.7) and is
  `stuck`: its queue is not empty, nothing has landed for `skipWait` plus one day (8 days on a first stall), and the oldest queued
  entry has been overdue throughout. A landing cancels a scheduled drop of it. This is a way out for a stalled chain, not a quiet
  downgrade.

**Which legs are live.** Both legs are live on mainnet: every V2 block lands only when both verify (`disabled()`, the bitmask of
dropped verifiers, is 0).

**What is not post-quantum until the sidecar is retired.** Because both legs are required, V2 blocks stay forgeable by anyone who
can break BN254 *and* find a flaw in the Ziren leg. A quantum computer alone does not forge a block, because the Ziren leg still
stands. But the SP1 leg itself is not post-quantum, and until it is dropped, the chain's block validity does not rest on hashes
alone. Memos, spends and the exodus are hash-based or hybrid regardless (section 3.10).

| | Ziren leg (the route the system is moving to) | SP1 leg (the sidecar) |
|---|---|---|
| Proof system | Hash-based (WHIR, Keccak) | STARK wrapped in Groth16 on BN254 |
| On-chain check | Generated streaming verifier, two transactions, about 18M gas | `SP1VerifierPraxis`, one call, about 222,000 gas |
| Quantum standing | Hash-based; no proven end-to-end level | Not post-quantum |
| Trusts | Hash assumptions and Ziren's code | The Praxis ceremony, BN254 |
| Retire it | Only from a retired, stuck chain | `scheduleDrop(1)`, 7 days' notice |

Both legs prove the same block program, so a bug in the block program or spend relation is proven faithfully by both. That is why
soundness rests on those two programs (`contracts/starfish/SOUNDNESS.md`).

### 5.3 The SP1 leg

SP1 proves the block, shrinks it, and wraps it in Groth16. The wrap is keyed by **Tacit's own setup ceremony (Praxis)**, so the
verifier is `SP1VerifierPraxis`, not Succinct's. `SP1BlockVerifier` pins the block program's verifying key and insists on a
version-specific SP1 verifier (one that exposes `VERIFIER_HASH`), never SP1's gateway, because the gateway owner could route to
verifiers added later. The prover script (`e2e/prove-sp1-leg.sh`) refuses to run without the Praxis key files.

The SP1 check on chain costs 221,781 gas in the landing at height 142 (section 2b). `SP1BlockVerifier` records the program key
(`PROGRAM_VKEY`, equal to `sp1.vkey` in `pins.json`) and the `VERIFIER_HASH` and code hash of the SP1 verifier it calls.

### 5.4 The Ziren leg: recursion, shrink and the zero-knowledge problem

Ziren's compact shrink proof (the small proof its generated verifier checks) is **not zero-knowledge**. Posted directly, it opens
values of the block program's trace, which could show how a block's own spends fit together: which deposit funded which outputs,
which spend paid which exit, and their amounts. It never reveals keys, note secrets or memos, because each spend proof is built to
be zero-knowledge on its own.

V2 uses a **recursion route**, "zero knowledge inside, plain outside". The steps (`e2e/prove-ziren-rec-leg.sh`):

```
1-2  Ziren core + compress: prove the block program          (ordinary Ziren proof, not zero-knowledge)
3    zk wrap over Poseidon2-KoalaBear                         (a zero-knowledge proof of the above)
4    a recursion program verifies the zk proof in full
5    plain compact Keccak shrink of step 4's program          (this is what goes on chain)
6    export to OPSuccinct's generator; compile the machine; check it is the deployed verifier's machine
7    settlement calls: begin, step
```

So what is posted on chain is a plain proof that a recursion program ran, and that program checked the block's zero-knowledge proof.
It says nothing about the block beyond its result. It is the same kind of proof the contract already checks, at about the same gas,
so `ZirenBlockVerifier` and `TacitBlocksV2` are the same either way.

The recursion code lives in our fork of Ziren (`github.com/z0r0z/Ziren`, tag `starfish-beta`, commit
`9dad0989406fb25943e8ffd2945a7abc8e5b321f`), on top of upstream commit `d991994cb289fa335270f2b8f214132ddc1bc5f8`. Section 6 lists what
the pinned build contains.

A Ziren proof of a one-spend test block, made from the public beta tags, is in `programs/ziren-beta-proof/` with the time and memory
each step took (its `README.md`); step 4 of [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) has the commands.

### 5.5 The on-chain verifier for the Ziren leg

`ZirenBlockVerifier` wraps a **shrink entry**: a contract generated by OPSuccinct's `contracts/ziren-shrink-verifier` for one program
(it fixes the program's key). It records the entry's code hash (`SHRINK_CODEHASH`, equal to `ziren.entry_codehash` in `pins.json`) and
refuses an entry whose code can run `DELEGATECALL`, `CALLCODE` or `SELFDESTRUCT`, or that is an EIP-7702 delegation, so no proxy can
swap what it runs. The entry bakes in the block program's key and the fork's recursion root; `programs/check-binding.py`, run by
`pins.sh ziren-entry`, recomputes both and compares them with the pins (section 6.2).

The verifier is **streaming**: it settles a proof in two transactions. `begin(wire, digest, chunk)` takes the packet, runs every kernel
on it and also takes the first WHIR step's chunk; then one `step(index, state, chunk)` (the first one sent is index 1) runs the rest of
the WHIR tail. `verify` reads only what they recorded. On mainnet (the 143 settlements made for the landings up to height 142) `begin`
carried 125,572 to 128,708 bytes of calldata and cost 12.75M to 12.84M gas, and `step` carried 86,020 to 88,676 bytes and cost 5.11M to
5.16M, so each fits under the 16,777,216-gas transaction cap and under the public mempool's limit of 131,072 bytes (`ZirenStreamGate`). The last
transaction in the block's sequence is `land`, which calls `verify` on both legs.

`ZirenStreamGate` is how a leader sends the two calls: before each it runs the checks `land` makes ahead of any proof (through
`TacitV2Lens.check`), so a leader that lost a race pays one cheap reverted call and not the rest of the stream, and it reverts
`AlreadyVerified` when the entry already holds the digest. The entry takes the same calls from anyone, so the gate can neither block a
leader that skips it nor help a forger.

### 5.6 Program keys and pins

A **program key** identifies a compiled program: the verifier accepts only proofs of exactly that program. The **pins**
(`contracts/starfish/programs/pins.json`) record, for each leg, the SHA-256 of the compiled program (the ELF) and its key, plus the
creation-code hashes of the Solidity contracts (`code`). The deploy script reads the pins from this file, never the environment,
checks them before it deploys anything, and checks the deployed contracts against them again (`check()`).

`programs/pins.sh sp1|ziren` rebuilds a leg's block program from scratch and compares it with the pins. The build must be reproducible:
the sources are staged at a fixed path (`/tmp/tacit-v2-guests`, built into the program, so `pins.sh` refuses any other root),
dependencies and toolchains are locked, and no Docker is needed. `script/verify-pins.sh` compiles the contracts with the pinned
compiler and compares their creation-code hashes, the hasher, the Ziren program key, the entry's code hash and the kernels' hash with
`pins.json` and with the bytecode on mainnet. [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) walks an outside reviewer through both. Any
change to `block/`, `spend/`, `vendor/`, `sp1-block/` or `ziren-block/` changes the keys.

The pins of the deployed beta, which the chain holds (`pins.json`):

| Pin | Value |
|---|---|
| Spend relation id (`sp1.relation_id`, `ziren.relation_id`; `SPEND_VK` on chain) | `0x43f9d81777712d01fb2f81e718e7633476c3de291f1c563e112e8bd23907519d` |
| SP1 program key (`sp1.vkey`; `SP1BlockVerifier.PROGRAM_VKEY`) | `0x003051534433e158c5c285d671a3584e2eeed9a1cc2479b0dcbb7eab4bd4dcee` |
| SP1 guest ELF SHA-256 (`sp1.elf_sha256`) | `69cc3d69667d03e2da257700864cad35716ddfadc40a4d83bc4d9f7cb134f3bb` |
| Ziren program key (`ziren.program_vkey`, baked into the entry) | `0x00f874bec98d06bcadc18db0b98f7f82fc618cab7302705a6b830fe8fc903b28` |
| Ziren guest ELF SHA-256 (`ziren.elf_sha256`) | `cd3dcae9f47f90de19c5b32f79dcc369c0d8cbd98e51ed0120d743235f30204c` |
| Ziren entry code hash (`ziren.entry_codehash`; `ZirenBlockVerifier.SHRINK_CODEHASH`) | `0x1d831543c2e89f721e87e93e5c22a50377c7b40db86c7c1e19812c3abf1322de` |
| Ziren recursion root (`ziren.entry_recursion_root`, `ziren_zk.vk_root`) | `0x0086542dd97950bad8088e3a64111074a855a2c7b2697f771204df7a46168052` |
| Ziren kernels hash (`code.ziren_kernels_hash`) | `0x5bf1d0649598b8587c1782e670b180e75567dbee05f93dc8c9ac1c3f03d00528` |
| Hasher code hash (`exodus.hasher_codehash`) | `0x52abd731f9f0ed8f4569d52cf06edcc722fcc79f05d5fbf4ac6d331472f981ef` |
| Empty note root (`exodus.empty_note_root`; `EMPTY_NOTE_ROOT` on chain) | `0x22b9a0ca0ab64bc716cc0d725d4a01805724e64e08c28ee65c1bd5364be067fd` |

**Where to read the code:** `contracts/starfish/src/SP1BlockVerifier.sol`, `ZirenBlockVerifier.sol`, `ZirenStreamGate.sol`,
`IZirenStream.sol`, `programs/pins.sh`, `programs/pins.json`, `programs/ziren-entry.sh`, `script/verify-pins.sh`,
`e2e/prove-ziren-rec-leg.sh`, [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md).

---

## 6. The Ziren build

What the pinned Ziren leg is made of, all of it public: our Ziren fork at tag `starfish-beta` of `github.com/z0r0z/Ziren` (commit
`9dad0989406fb25943e8ffd2945a7abc8e5b321f`, on top of upstream commit `d991994cb289fa335270f2b8f214132ddc1bc5f8`; Rust toolchain
`nightly-2026-09-17`), and the verifier generator at tag `starfish-beta` of `github.com/z0r0z/OPSuccinct` (commit
`1e2856b8f7470f6d719f186c670dd1006ed6bbcf`). `programs/pins.json` records the fork commit (`ziren_zk.commit`, `ziren.guest_runtime_commit`)
and [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) rebuilds each part.

### 6.1 Poseidon2 in the Ziren proof stack

Ziren's recursion circuit and prover use a Poseidon2 over KoalaBear of width 16 with 8 full and 30 partial rounds. Its round constants,
`RC_16_38_U32` in the fork's `crates/primitives/src/lib.rs`, are generated by Plonky3's Grain-based script
(`poseidon2/generate_constants.py` in the Plonky3 repository) for those counts, and the fork's source names every place that uses them: the host hasher, the core
machine's Poseidon2 operation and precompile, the recursion `Poseidon2Wide` chip, its C++ trace generator and the gnark circuit. The
Merkle compression of the proof system's inner trees is `prefix8(P(x) + x)` (`FeedForwardCompress` in `crates/pcs/src/kb31_poseidon2.rs`).
The spend proofs and `TacitV2Hasher.sol` are separate instances of Plonky3's standard Poseidon2, with 8 full and 20 partial rounds
(section 3.1).

### 6.2 The recursion root and the baked keys

The entry bakes in two keys: the block program's key (`ziren.entry_application`, equal to `ziren.program_vkey`) and the fork's recursion
root (`ziren.entry_recursion_root`, equal to `ziren_zk.vk_root` and to the 32 bytes of `crates/verifier/bn254-vk/vk_root.bin` in the
fork). `programs/ziren-entry.sh` builds the entry twice from clean directories and requires the two builds to be byte-identical, and
`pins.sh ziren-entry` (`programs/check-binding.py`) checks both baked keys against the pins.

### 6.3 The WHIR schedule

The security level of the Ziren verifier's final stage is set by a schedule: how many rounds of folding, at what rates, with how many
queries. The fork's compact shrink schedule is `CompactWhirParameters::default` in `crates/pcs/src/whir/compact_params.rs`, whose test
`default_is_schedule_q6` asserts the query counts:

| Parameter | Value |
|---|---|
| Fold per round | 3, 4, 4, 3, 3 |
| Queried rates (log) | 6, 7, 9, 10, 11 |
| Johnson `m` | 1 |
| Component target | 145 bits |
| Grinding (query, folding, batching) | 28 bits each |
| Out-of-domain samples | 2 |
| Final polynomial | 2^4 |
| Queries per round | 49, 41, 30, 27, 24 |

`fv/ziren/params.py` recomputes the per-component bit counts from the generated verifier's WHIR tail and checks that the tail matches
this schedule.

### 6.4 The verifier generator (OPSuccinct, tag `starfish-beta`)

The on-chain verifier is generated code: `scripts/build-native.py` and `contracts/ziren-shrink-verifier/native/compile.py` in the
generator turn the exported shrink proof into the entry, the WHIR tail, the closing module and the kernels. The beta's entry is built
with `--two-step --dfs-merkle --merge-first-step` (`ENTRY_FLAGS` in `programs/ziren-entry.sh`, `src/IZirenStream.sol`): `--two-step`
settles a proof in two transactions, `--dfs-merkle` makes each WHIR step carry one depth-first Merkle multiproof per tree of its rounds,
and `--merge-first-step` has `begin` also take the first WHIR step's chunk, so the steps after it are numbered from 1. The deployed
pieces are the entry, `ZirenWhirTail`, `ZirenClosing` and 36 kernels (`ZirenKernel00` to `ZirenKernel35`; `kernelCount()` on the entry
reads 36), at the addresses in `script/create3.json`.

---

## 7. The contracts

All in `contracts/starfish/src/`, solc 0.8.39, via-IR, optimizer 200 runs, EVM `prague` (`contracts/starfish/foundry.toml`). The beta
was deployed through CreateX by CREATE3, so each address follows from its salt in
[`script/create3.json`](../contracts/starfish/script/create3.json) alone.

### 7.1 The pieces

| Contract | Address | Role |
|---|---|---|
| `TacitBlocksV2` | `0x000000000000001a8f86d612db457d7c0252a282` | The chain. Holds all four assets. Deposits, `land`, forced queue, withdrawals, governance, exodus. Contains `SwitchedTac`. |
| `ZirenBlockVerifier` | `0x0000000000005e0ddc8e5d477bcda62e21b5f1fc` | Verifier 0, the hash-based leg (section 5). |
| `SP1BlockVerifier` | `0x000000000000d3a9d3c6ca12d444d32e4e42681b` | Verifier 1, the SP1 leg (section 5). |
| `SP1VerifierPraxis` | `0x000000000000fa120efbce808fb2e21a1fba21f6` | The Groth16 check under the Praxis key. It inherits the ceremony's `Verifier` (`sp1-praxis/Groth16Verifier.sol`). |
| `TacitV2Hasher` | `0x000000000000d60948f04bae9eef705346924947` | Poseidon2 and SHA-256 compression for the exodus. Pure code, no storage. |
| `TacitSeatsV2` | `0x000000000001c30175a9c8d3f72cd1b756fcd312` | Whose turn it is to land. Holds staked TAC. (`create3.json` names its place `FixedTurns`.) |
| `TacitV2Boxes` | `0x0000000000004a589ba6e2eda4b4f4909bba600c` | CREATE2 deposit boxes. |
| `TacitV2Zap` | `0x0000000000005d6d505cda49ff6c6b2fa23c3632` | One-transaction deposits. |
| `TacitV2Calls` | `0x000000000001d6c63b3b5a3013ab50215c407afb` | Exit and call: a spend exits to an intent's escrow, and anyone may run the intent's calls with what the exit paid. |
| `TacitV2Lens` | `0x0000000000013d13b17f26ed92c1a145c047ef05` | `check(lander, publicValues)`: whether a block's words could land now, up to its proofs and lists. Advisory: the core does not use it and no landing depends on it. |
| `ZirenStreamGate` | `0x0000000000015049bb296f7709d3994b1ec5cd17` | Runs `TacitV2Lens.check` before each streaming call of the Ziren leg (section 5.5). |
| Ziren entry (`ZirenShrinkVerifier` in `create3.json`) | `0x000000000001a133bb85ca514d60ef5a62acbeea` | The generated streaming verifier that `ZirenBlockVerifier` wraps (sections 5.5 and 6.4). The generator makes it: it is not in `src/`. |
| `ZirenWhirTail`, `ZirenClosing` | `0x957bd8bba24a7deaccdfeed898a5eef299e909e4`, `0xb94e9fa560a219b0d607c5dcd8eb6927c879fc99` | The entry's WHIR tail and closing module. |
| `ZirenKernel00` to `ZirenKernel35` | in `create3.json` | The entry's 36 kernels. |

`TacitV2Calls` is a periphery contract: the core has no hook for it and knows nothing of it. What it runs is public: this is
composability, not privacy. `src/` also holds contracts the beta does not deploy: `FixedTurns` (one fixed leader), `StarfishPool`,
`StarfishPoolFactory`, `StarfishBoxes` and the `zk/` folder.

### 7.2 `land`: what it takes and what it checks

`land(bytes publicValues, bytes[] proofs, Lists lists)`:

- `publicValues`: the 18 words, 576 bytes exactly.
- `proofs`: one per verifier of the fixed set, in set order. A dropped verifier's proof is ignored.
- `lists`: leaves, memos, nullifiers, anchors, deposits, refunds (the refund address of each deposit taken), exits, moves and move
  totals.

Checks, in order, from the code:

1. The chain is not frozen.
2. **Turn**: while less than `WINDOW` (1,200 s) has passed since the last landing, only the address `TURNS.turn()` names may land
   (when it names one), unless the queue is `backlogged` (section 7.5): then anyone may, and the block must read at least one entry.
3. One proof per verifier, and at most `MAX_SPENDS` (45) keys in the nullifier list (a spend carries one to three).
4. The words, before any proof is checked:
   - the block sits on top: word 0 equals `state`, word 2 equals `noteRoot`;
   - **time** (the low eight bytes of word 12): not in the future, at most `TIME_WINDOW` (1 hour) in the past, and not before the
     last block's;
   - the tip recipient (the twenty bytes above the time) is not a dead end (this contract, or a token it holds);
   - the relation id (word 9) equals the contract's `SPEND_VK`;
   - the queue position and hash (words 10, 11) match `queueHash`;
   - **skips** (the top four bytes of word 12): entries passed over unread are allowed only once the chain is stuck (section 7.5);
   - the caps (word 17) equal those in force at the block's time (`capsAt`);
   - **forced inclusion**: if the first entry the block leaves unread is overdue, the block must have read `MAX_FORCED` (4) entries,
     not counting those it passed over, so a landing reaches every overdue entry or reads four. Nothing is owed during the day after
     a block that passed entries over (`openUntil`).
5. **The proofs**: every enabled verifier must return true.
6. The lists: outputs and memos (recomputing the memo hashes), nullifiers, anchors (each must be in `knownRoot`), deposits (each
   must match a pending deposit and its refund address; the pool takes in what the shares cost at the rate before the block, and
   what the deposit paid above that goes back to its refund address; a deposit that would take what the chain holds for its asset
   past the caps the block named is refused), exits (each address valid, amount at most what the chain holds for the asset),
   moves.
7. **Solvency**: each asset's pool in words 13 and 14 must equal the contract's own count of what it holds for that asset's notes.
8. Effects: new state, note root and `knownRoot`, queue position, height, timestamps, the escrow of the forced entries read (section
   7.5). A landing cancels a scheduled drop of the first verifier. `Landed` and `Published` log the words and lists.
9. **Payouts**, last, with every book settled: each exit, each deposit's overage, each move total and the forced-entry escrow is
   paid as the block lands. ETH goes out with at most `PUSH_GAS` (10,000) gas in the receiver, tokens by a transfer that reports
   failure instead of reverting. A payout that cannot be made (a receiver that refuses or needs more gas, a token that refuses, a
   dead end) is credited to `owed` instead.

The proofs run late on purpose: a block that fails the cheap checks costs no verification.

### 7.3 Deposits and withdrawals

`deposit(asset, shareCount, amount, body, refund)` holds a deposit as pending, keyed by its record and refund address. ETH comes as
value. TAC (the chain's current TAC token), DAI and wstETH are pulled by transfer and all of the amount must arrive (a token that
keeps part is refused). `body` is the body hash of the one spend that will take the deposit in. `refund` is where it goes back: not
zero, and not this contract or a token it holds. A deposit is refused if the chain is frozen or retired, if its amount no longer buys
its shares at the pool's rate (`stale`), or if it would pass the asset's cap.

The deposit sits until a block takes it in (the block lists it and `land` deletes the pending entry) or it is reclaimed. Anyone may
call `reclaim`, which sends it to its refund address after 7 days (`RECLAIM_AFTER`), or at once if it is stale, if it no longer fits the
caps, or once the chain is frozen. A deposit that a queued forced entry names stays until a block has read or passed over that entry
(`DepositQueued`).

A landing pays each exit as it lands (section 7.2). What cannot be paid that way is credited to `owed`, and anyone may call
`withdraw(asset, to)` to pay it out; the exodus's payouts and `refundForced` also credit `owed`. Payouts and refunds never go to the
contract itself or to a token it holds.

**Zaps and boxes.** `TacitV2Zap` deposits in one transaction using EIP-2612 (TAC and wstETH), DAI's own permit, Permit2, or ETH
staked into wstETH, and holds nothing between calls. `TacitV2Boxes` deploys a CREATE2 box whose address fixes the owner and asset,
so anyone can pay it by plain transfer. The owner's EIP-712 signature then completes the deposit at the rate of the moment
(`Complete`, with an optional tip for whoever sends it) or sends what the box holds anywhere (`Reclaim`). A wallet derives each
owner key from its seed and the box's index. A TAC box first collects what the live V1 chain's exits have credited it.

### 7.4 Caps and `setCaps`

Each asset has a cap on what the chain holds for its notes. The caps at deployment were 10 ETH, 100,000 TAC, 25,000 DAI and 10
wstETH (the `CapsSet` event of the deployment transaction `0xaff8e47436aab6b9ad5e588fe37a0a67ea8f8db72aedf2cbc828547d41df4cd2`);
`capOf(asset)` is the live value. Caps limit **deposits only**, never exits, moves or reclaims.

The ops multisig changes them with `setCaps`, at most once per `TIME_WINDOW` (1 hour). Each block names the caps it took deposits
under (word 17), and the contract holds it to those in force at the block's time, so a block proven just before a change still
lands (`capsBefore`). A pending deposit that no longer fits can be reclaimed early.

### 7.5 Forced entries, the escape and liveness

**Forcing.** `force(payload)` posts a spend to a queue every block must serve in order. The payload must be between `MIN_FORCED_LEN`
(65,536 bytes) and `MAX_FORCED_LEN` (126,976 bytes, 124 KiB, so that it is one transaction the public mempool takes). A
deposit-taking entry must come from the deposit's refund address.

`force` is payable. The caller escrows at least `forceFeeNow()` in ETH, a whole number of value units (multiples of 10^10 wei): the
price of 4,500,000 gas (`FORCE_FEE_GAS`) at the block's base fee, rounded up, but never less than `FORCE_FEE` (0.001 ETH) nor more
than `FORCE_FEE_CAP` (0.01 ETH). So the least escrow is 0.001 ETH up to a base fee of about 0.222 gwei, rises in step with the base
fee, and is 0.01 ETH from about 2.222 gwei. The escrow is paid when a block that reads the entry lands: to the tip address the
block names (word 12), or to the lander if it names none. An entry a block passes over unread pays no one, and its escrow stays in
the chain. After a freeze, `refundForced(i)` credits the escrow of an entry no block reached to its poster.

An entry **falls due** `FORCE_DELAY` (1 hour) after it was posted. It is **overdue** for a block whose own time is past that, and for
every block once `OVERDUE_SLACK` (10 minutes) more has passed by the clock. From then, every landing must reach every overdue entry or
read at least `MAX_FORCED` (4) of them, so a deeper queue is read over several landings.

**Who may land.** The leader `TURNS.turn()` names, for `WINDOW` (20 minutes) after the last landing; after that, anyone. And while
the first unread entry has waited `FORCE_DELAY + WINDOW` (`backlogged`; not in the day after a block that passed entries over),
anyone may land, and only a block that reads at least that entry. So a leader can delay blocks but cannot stop them.

**The escape.** Suppose an entry is one the provers cannot read (it would stop the program, or one zkVM refuses and the other
takes). A block may pass the next entries over unread, giving only their payload hashes, but only once the chain is stuck: by the
block's time nothing landed for `skipWait`, the first unreached entry has been overdue for all of `skipWait`, and every entry passed
is overdue. `skipWait` is 7, then 14, then 28 days across successive such blocks (`SKIP_AFTER << run`, run capped at 3); a stall
continues the run when its first entry fell due less than 30 days after the last such landing. A fourth wait would be 56 days, past
the exodus, so a leader that holds an entry out gets three passes before the exodus opens. For the day after a pass-over no entry
is owed (`openUntil`), so notes can exit or move even while another entry no block can read is queued.

**The leader and node.** The node (`contracts/starfish/node/`) is a Rust HTTP service holding the mempool, both trees and the
address book. The leader (`starfish-leader/`, JavaScript) follows the chain, asks the node for a block, runs the provers, sends the
Ziren leg's settlement calls and `land`. Both are liveness-only: every block is checked on chain, so they can delay but never make
the chain accept a bad block.

**TacitSeatsV2** picks the leader. A seat is `SEAT` of TAC locked in the contract (1,000 TAC). Time runs in slots of `SLOT_BLOCKS`
(50) Ethereum blocks; an epoch is `EPOCH_SLOTS` (16) slots. Each slot, one seat leads, drawn from the slot number and an epoch seed
(`block.prevrandao`, kept by the first call of `turn` in the epoch's blocks 1 to `SEED_BLOCKS` (4)). A seat taken or left counts
from the next epoch, so no holder can choose its turns. `house`, the protocol's own leader, holds `HOUSE_SEATS` (10) standing
seats and leads any epoch whose seed nobody kept; it can retire those seats for good (`retire`), after which those cases have no
leader and anyone may land. The house changes hands only by its own proposal that the proposed address accepts (`proposeHouse`,
`acceptHouse`, `cancelHouseProposal`). A seat is staked in the chain's TAC (`CHAIN.tacToken()`: TAC until `switchTac`), and its
TAC returns `EXIT_DELAY` (7 days) after the seat is left. A seat holder or the house says where it takes spends with
`announce(url)`. There is no owner, and `turn` never reverts. It affects liveness only.

### 7.6 The exodus

If the chain stops, notes must be able to leave with no leader, no proof system and no operator.

1. **`freeze(state, i)`**: anyone may call it once entry `i` of the forced queue (or the oldest unreached entry, if `i` has been
   reached already) fell due at least 30 days ago (`EXODUS_AFTER`), and one of three things holds:
   - the entry has also waited its **lag**: the time a server reading one entry every 450 seconds (`SERVICE_TIME`, 192 a day) would
     still need for the entries it was posted behind. It is fixed when the entry is posted (`_lag`): the lesser of what remains of
     the previous entry's lag plus 450 seconds (none if that is used up) and 450 seconds for each unread entry ahead, at most 335
     days (`MAX_LAG`); the first entry has none. So a flood of entries does not freeze a chain whose provers keep up, and no queue
     holds the exodus back beyond `EXODUS_AFTER + MAX_LAG` (365 days) after the entry fell due;
   - nothing has landed for 8 days (`STUCK_AFTER`);
   - a run of pass-overs is on (section 7.5): every entry queued before the run has been reached, and the entry fell due
     less than 30 days after the last block that passed entries over.

   An idle chain with an empty queue never freezes. `freeze` takes the full state bytes (`STATE_LEN`, 2,264 bytes, checked against
   the state digest) and records the note root, note count and nullifier tree root and size, plus what the contract holds per asset:
   for each asset it sets aside the pool's worth, or what the chain holds beyond its pending deposits, its credits and (for ETH)
   the escrow of the forced entries where that is less (`exodusHeld`). From then on `land`, `force` and `deposit` are closed for good, and `switchTac` is refused. `reclaim`,
   `withdraw` and `refundForced` still work.
2. **`commit(c)`**: at any time, anyone records a hash commitment
   `keccak256(abi.encode(block.chainid, chain, bindKey, nullifierKey, to))` (`chain` is this contract's address). It reveals
   nothing, and only the first time a commitment is made counts.
3. **`bind(bindKey, nullifierKey, to)`**: after the freeze and once the commitment is `REVEAL_DELAY` (1 hour) old, anyone may
   reveal it. This ties the owner key those keys give to the address `to`. The earliest commitment revealed holds the binding. A
   copier who sees the revealed keys can only commit later, so cannot bind over the owner.
4. **`exit(owner, notes)`**: once a binding is `BIND_SETTLE` (1 day) old, each note is proven: its opening is in the frozen note
   tree at its position, and its nullifier is absent from the frozen nullifier tree (the record just below it points past it) and
   has not exited. It pays shares at the frozen pool's rate, with no fee, scaled by `exodusHeld`, and credits the amount to `owed`
   for `withdraw`. The wallet sends at most 5 notes per call (`EXITS_PER_CALL`): each note takes a little over 2.7 million gas of
   hashing (32 steps up the note tree and 32 up the nullifier tree), and one transaction may use at most 2^24 = 16,777,216 gas.

What `bind` reveals: the bind key and the nullifier key, which are this deployment's own (section 3.8). The spend secret is never
revealed. Anyone can then work out the nullifiers of that wallet's notes on this deployment.

### 7.7 Governance: who can do what

The ops multisig (`GOVERNANCE`, `0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2`) has exactly four powers (`TacitBlocksV2.sol`, header
comment):

| Power | Limits |
|---|---|
| `setCaps` | At most once per hour. Deposits only. |
| `scheduleDrop` / `cancelDrop` / `drop` | Anyone may make a scheduled drop once `DROP_DELAY` (7 days) has passed, and it lapses `DROP_GRACE` (30 days) after that. The verifier set never grows and one verifier always stays. The first (hash) leg can be dropped only from a retired chain that is `stuck` (no landing for `skipWait + 1 day`, 8 days on a first stall, with the oldest unreached entry overdue throughout). A landing cancels a scheduled drop of that leg. |
| `retire(next)` | Once. `next` must have code and must be no dead end and no EIP-7702 delegation. Stops deposits. Blocks, exits and moves go on. |
| `switchTac` | Once, with no delay, and never after a freeze. Replaces TAC in the chain: `SwitchedTac`, made by CREATE2 at `SWITCHED_TAC` (an address fixed at deployment), is minted once to the chain with a supply equal to what the chain owes in TAC (its TAC notes and its unwithdrawn TAC credits). From then on every TAC deposit, exit, credit and reclaim is in the new token, and the old TAC stays in the chain. Refused while a TAC deposit is pending (`PendingTac`). |

It **cannot** add a verifier, change what a block may do, or change a binding or an exit. Apart from the token switch, no governance
call moves funds.

**The roles in one table:**

| Actor | Can | Cannot |
|---|---|---|
| Leader | Pick which spends go in a block; delay blocks by up to the window; earn tips | Steal funds, forge a block, read keys or secrets, hold a forced entry past its delay (except by the three-pass escape) |
| Anyone | Land a block after the window or when an entry is overdue; `force`; `reclaim`; `withdraw`; `drop` after a schedule; run the exodus | |
| Owner of a note | Spend, force, reclaim, exit | Move another's notes |
| Ops multisig | The four powers above | Everything else |
| Prover (any) | Build a block | Land one the verifiers reject |

**Can a leader censor?** In the short run, a leader can decline to include a spend. The remedy is `force`: after `FORCE_DELAY`
every landing must reach each overdue entry, or read at least four of them (section 7.5). A leader can avoid it only by halting the
chain, and the contract bounds that: three escapes (7, 14 and 28 days), each in public, then the exodus opens. So censorship costs
the leader a halted chain, it does not silently exclude a user. Landing a block still needs both legs' provers, so "anyone may
land" is only as real as access to provers.

### 7.8 Moves to another chain

A spend's exit slot may be a **move** to another chain (`Dest::Move`). The block publishes only each move's **item**
(`SHA-256("tacit-v2-migrate" ‖ destination ‖ asset ‖ note ‖ value)`, 52 bytes with the destination's address) and each destination's
total per asset (96 bytes). As the block lands, the contract pays each destination its total (`PUSH_GAS`-limited, else credited in
`owed`, section 7.2) and records `migrationsOf(height)` and `migrated(height, to, asset)`. The destination can later make notes up
to that total from that block, once shown a list with the recorded hash. After `retire`, the chain records the address it was
retired to, so wallets can name it. A deposit box at that chain is the alternative route.

### 7.9 Calldata and gas, in one place

| Item | Figure | How measured |
|---|---|---|
| Memo | 1,152 bytes of calldata each: at most 18,432 gas, 46,080 at the EIP-7623 floor | Constant `MEMO_LEN` and the calldata prices (section 3.9) |
| `land` on mainnet | 449,123 to 1,057,380 gas, median 552,349 | Gas used by each of the 142 landing transactions, heights 1 to 142 |
| `land` at height 142 | 466,960 gas, 4,484 bytes of calldata | Receipt and calldata of transaction `0x0bc1e56345ce857f3a213de280ebf52bbedaa2dfbc7006d0f05de439470556b1` |
| SP1 Groth16 check | 221,781 gas | `SP1BlockVerifier.verify` inside that landing, from its call trace |
| `ZirenBlockVerifier.verify` | 6,735 gas | The same trace |
| Ziren `begin` | 12,752,056 to 12,839,677 gas, 125,572 to 128,708 bytes of calldata | Gas used and input of each of the 143 `begin` transactions to the entry made for the landings up to height 142 |
| Ziren `step` | 5,106,676 to 5,157,866 gas, 86,020 to 88,676 bytes of calldata | The 143 `step` transactions |
| Ziren settlement in all | 17.9M to 18.0M gas (`begin` plus `step`) | The sums of the lowest and of the highest figures of the two rows above |

**Where to read the code:** `src/TacitBlocksV2.sol`, `src/TacitSeatsV2.sol`, `src/TacitV2Boxes.sol`, `src/TacitV2Zap.sol`,
`src/TacitV2Calls.sol`, `src/TacitV2Lens.sol`, `src/TacitV2Hasher.sol`, `script/DeployTacitBlocksV2.s.sol` (checks every code hash
and every immutable after deploy; `check()` reruns those checks against the deployed contracts), `docs/V2-AUDIT-GUIDE.md` section 4
(the invariants).

---

## 8. How to run and test it

Toolchains: Foundry v1.5.1 with solc 0.8.39, and forge-std v1.16.1 and solady v0.1.26 at the commits in
`contracts/starfish/programs/toolchain.json` (`programs/install-forge-deps.sh` installs them), Rust stable, Node 20 or later. The zkVM
legs need SP1 6.10 and Ziren's toolchain (release 20260917, nightly-2026-09-17) on Linux x86-64; [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md)
has the versions and the commands.

### Contracts

```sh
cd contracts/starfish
forge build
forge test --no-match-path '*Fork*'           # offline
forge test --match-path '*Fork*' --fork-url <mainnet archive RPC>
```

The suites: unit and flows (`TacitBlocksV2.t.sol`, `TacitBlocksV2Flows.t.sol`), fuzz and invariant (`TacitBlocksV2Fuzz.t.sol`,
`TacitBlocksV2Invariant.t.sol`), exodus (`TacitBlocksV2Exodus*.t.sol`), a replay of random blocks from the block program
(`TacitBlocksV2Replay.t.sol`), a fixture of blocks the block program built (`TacitBlocksV2Fixture.t.sol`), gas, the verifiers, and
the periphery (seats, boxes, zap, calls, hasher). Larger runs: `FOUNDRY_FUZZ_RUNS`, `FOUNDRY_INVARIANT_RUNS`,
`FOUNDRY_INVARIANT_DEPTH`.

### Rust crates

```sh
(cd contracts/starfish/spend  && cargo test --release)
(cd contracts/starfish/block  && cargo test --release --features testing)
(cd contracts/starfish/wallet && cargo test --release)
(cd contracts/starfish/node   && cargo test --release)
```

Long `spend` tests are `#[ignore]`: the malformed-proof fuzz, writing the malformed corpus that each zkVM's `verify` guest replays
(3,004 entries by default: four fixed ones and `CORPUS_LEN` = 3,000 mutants), and `security_bits`. The block crate's `fixture` test
checks that `test/fixtures/tacit-blocks-v2.json` is what the block program makes (`TACIT_V2_WRITE_FIXTURE=1` writes it after a
change), and the forge fixture suite lands the blocks in it, so a drift on either side breaks one of them.

### The fuzz and invariant campaign

`fv/adversarial/` holds a handler that lets the caller choose every verifier answer, every block word and list, the exodus state
bytes and the hash checks. `fv/adversarial/run.sh` runs it as stateful fuzzing (not a proof), then the mutants that show each check
can fail; `FV_RUNS` and `FV_DEPTH` set the invariant runs and the calls per run.

### Formal verification

Start with [`fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md), which explains in plain words what each kind of check shows and
what it does not. The recorded runs are in `fv/RESULTS.md` and the Lean work is in `fv/lean/` (premises in `fv/lean/AXIOMS.md`, limits
in `fv/lean/LIMITATIONS.md`). Each result is tied to the source revision its report names.

| Tool | What it covers |
|---|---|
| Lean 4 (`fv/lean/`) | Theorems about hand-transcribed models of the block program and the contract. The models are checked against the code by differential tests, not by a refinement proof. |
| Halmos (`fv/halmos/`) | Symbolic checks over the compiled contract, for the functions they call. |
| Fuzz and invariants (`fv/adversarial/`) | Stateful fuzzing of the chain, the boxes, the zap and both legs, with mutants. |
| Kani, proptest, cargo-fuzz (`fv/kani/`, `fv/kani-block/`, `fv/s1/`, `fv/s1-spend/`, `fv/fuzz/`) | Bounded proofs, property tests and a fuzz target on the Rust programs: the spend relation's value constraints, the block program, the decoders. |
| Apalache (`fv/apalache/`) | A bounded timing model of forced inclusion and the escape. |
| Ziren verifier (`fv/ziren/`) | Differential tests against the native verifier, wire scan, mutants, fuzz, parameter recomputation (section 6.3). |

None of it proves privacy, quantum security or the soundness of the proof systems themselves (Ziren, SP1, Plonky3).

### End to end

```sh
node tests/starfish-leader-units.test.mjs
(cd contracts/starfish/node && cargo build --features sham --bins --examples) && (cd contracts/starfish && forge build)
node tests/starfish-leader-anvil.mjs        # local anvil, stand-in proofs
```

`contracts/starfish/e2e/` holds the scripts that prove a block on each leg (`prove-ziren-rec-leg.sh`, `prove-sp1-leg.sh`) and land one
with both real verifiers on a local node that enforces the 16,777,216-gas transaction cap (`land-both.sh`). They need the zkVM
toolchains, OPSuccinct and a large CPU or GPU prover. [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) is the path an outside reviewer can
follow.

### Pins

```sh
contracts/starfish/programs/pins.sh sp1      # rebuild and compare against pins.json
contracts/starfish/programs/pins.sh ziren
forge script script/DeployTacitBlocksV2.s.sol --sig 'codePins()'
bash script/verify-pins.sh https://ethereum-rpc.publicnode.com   # the contracts on mainnet against the pins
```

`pins.sh` reads `pins.json` and never writes it unless given `--write`.

---

## 9. Glossary

| Term | Meaning |
|---|---|
| Anchor | The note-tree root a spend proves its inputs against. |
| Block | A batch of spends and deposits applied together, proven by one proof per leg. |
| Bind key | A secret revealed only by the exodus. It cannot spend. |
| Commitment | A hash that fixes a value without revealing it. A note's leaf is a commitment. |
| Dead end | An address that could never pass a payout on: the landing contract itself, or a token it holds. |
| Exodus | The last-resort exit when a forced entry stays unserved: freeze, commit, bind, exit, using hashes only (section 7.6). |
| FRI | A hash-based protocol that checks a committed polynomial is close to low degree. |
| Forced entry | A spend posted on Ethereum by its owner that every block must include once overdue. |
| Groth16 | A small pairing-based proof system. Cheap on Ethereum, not post-quantum. |
| Johnson `m` | A parameter in WHIR's soundness analysis; higher gives more security per query. |
| KoalaBear | A 31-bit prime field (2^31 - 2^24 + 1) used for the proofs. |
| Leg | One zkVM's proof and its on-chain check. |
| Leader | The party whose turn it is to land blocks. It builds and pays for the block and keeps tips. |
| ML-KEM-768 | NIST's post-quantum key-encapsulation standard (FIPS 203). |
| Move | An exit slot that sends a note to another chain: the block publishes only its item hash and each destination's total (section 7.8). |
| Note | A private claim on shares of one asset's pool. |
| Nullifier | A value revealed when a note is spent, so the chain can refuse a second spend. |
| Nullifier key | The hash of the spend secret. Names a wallet's nullifiers. |
| Overdue | A forced entry that has waited `FORCE_DELAY` (1 hour) by the block's time, or an hour and 10 minutes by the clock: every landing must then reach it or read four entries (section 7.5). |
| Pins | The recorded hashes and keys of the compiled programs and contracts, checked at deploy. |
| Poseidon2 | A hash designed to be cheap inside proofs. |
| Praxis | Tacit's multi-party trusted setup for the SP1 leg's Groth16 wrapper. |
| Program key | The identity of a compiled zkVM program, which a verifier is fixed to. |
| Recursion | A proof that verifies another proof. |
| Rho | A note's randomness, six field elements, derived from the memo's shared secret. |
| Shard | One fixed-size piece of a zkVM's execution, proven separately. |
| Shrink | The last, small proof of a block that the chain's verifier checks. |
| SP1 | Succinct's zkVM. |
| Spend key | The secret that proves ownership. Never leaves the wallet. |
| Starfish | The project's codename for V2. Directories and the live beta use it. |
| Streaming verifier | A verifier whose work is spread over several transactions to fit the gas cap. |
| Tip | The part of a spend's fee above the least fee, paid to the leader. |
| WHIR | A hash-based proximity test in the FRI family with fewer queries and a cheaper verifier. |
| Wrap | Converting a proof to a different proof system (SP1's Groth16 wrap). |
| zkVM | A virtual machine whose execution can be proven. |
| Ziren | ZKM's zkVM, the hash-based leg. |

---

## 10. Reading order

The five files to read first:

1. `docs/TacitV2.md`: the public overview, short.
2. `contracts/starfish/SOUNDNESS.md`: what breaks if each part alone is wrong.
3. `contracts/starfish/spend/src/lib.rs`: the spend relation, with its top-of-file comment.
4. `contracts/starfish/block/src/lib.rs`: the block program and the 18 words.
5. `contracts/starfish/src/TacitBlocksV2.sol`: `land`, `force`, the exodus and governance.

Then, to go deep:

- `docs/REPRODUCE-BETA.md`: rebuild the proof programs, and check them and the deployed contracts against the pins.
- `docs/V2-AUDIT-GUIDE.md`: scope, invariants, attacker models, known issues.
- `docs/TACITBLOCKS-V2.md`: the full specification (long).
- `contracts/starfish/wallet/src/keys.rs`, `memo.rs`, `wallet.rs`, `exodus.rs`: keys, memos, scanning, the exodus calls.
- `contracts/starfish/src/ZirenBlockVerifier.sol`, `SP1BlockVerifier.sol`, `programs/pins.sh`, `programs/pins.json`: the verifier set and pins.
- `contracts/starfish/e2e/prove-ziren-rec-leg.sh`, `prove-sp1-leg.sh` and `programs/ziren-beta-proof/README.md`: the two provers, and a real proof of the pinned Ziren program.
- `contracts/starfish/script/DeployTacitBlocksV2.s.sol`: the deployment and its checks.
- `contracts/starfish/fv/OVERVIEW.md`, then `fv/RESULTS.md` and `fv/ziren/params.py`: the verification package.
- `docs/EVM-POOL.md` and `docs/STEALTH-WITHDRAW.md`: V1's pay pool and stealth exits, background only.
