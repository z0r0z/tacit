# Tacit V2 (Starfish, TacitBlocks v2): a complete guide

This guide explains Tacit V2 from the cryptography up: what it is for, how a payment moves through it, which primitive does which
job and why it was chosen, how a block is proven and checked on Ethereum, what the contracts enforce, how to run and test it, and
what is still unfinished. It is written for engineers, auditors and curious readers who know Ethereum and basic cryptography but
are not zero-knowledge specialists.

Paths are relative to the repository root (the `starfish-spec` branch) unless stated otherwise. Each section ends with a "Where to
read the code" pointer. Every concrete number was checked against the code or a test in this repository, or is marked as taken from
a document or a measurement recorded outside it. Where a document and the code disagree, the code wins and the disagreement is
listed in section 10.

**Last updated 2026-12-12.** For a map of every V2 document, start at [`V2-START-HERE.md`](V2-START-HERE.md).

**V2 is live on Ethereum mainnet.** It was deployed on 10 December 2026 (TacitBlocksV2
`0x0000000000000c9e1d42cbd694a1dd3715e22d83`, deploy block 26,599,069) and landed its first block that day at 16:41 UTC. The
deployed pins are in [`contracts/starfish/programs/pins.json`](../contracts/starfish/programs/pins.json); where a pin or figure
quoted in this guide differs from that file, it describes the build before deployment and the file wins. Live state:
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
leader ever refuses to include you, you can force your payment onto Ethereum yourself, and if the whole operation stops for a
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
5. You **exit** by spending into an exit slot. The contract credits an Ethereum address, which withdraws.
6. If the leader censors, you **force** the spend. If nothing lands for 30 days while a forced spend waits, anyone can **freeze**
   the chain and every note leaves by the **exodus** path with no proof system at all.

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
6. [Hardening](#6-hardening)
7. [The contracts](#7-the-contracts)
8. [How to run and test it](#8-how-to-run-and-test-it)
9. [Status and open items](#9-status-and-open-items)
10. [Where the documents and the code disagree](#10-where-the-documents-and-the-code-disagree)
11. [Glossary](#11-glossary)
12. [Reading order](#12-reading-order)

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
| Note commitment | Pedersen on BabyJubJub (per the early draft, `docs/STARFISH-V2.md` section 4.2) | Poseidon2 hash |
| Assets | TAC | ETH, TAC, DAI, wstETH, each a share pool that earns |
| Memos | Hybrid ML-KEM-768 plus secp256k1 | The same hybrid scheme, with a new fixed layout (section 3.8) |
| Ownership | Curve key | A hash preimage proven inside the spend proof |

V1's chain stays live and V2 reads nothing from it except that a TAC deposit box collects the V1 chain's credit first
(`TacitV2Boxes`, section 7.9).

### Yield, in one paragraph

Each asset has a share pool, as V1's TAC pool does. A note counts shares of its asset's pool. Every spend pays a fee that stays in
the pool, and every exit leaves 0.1% behind (10 basis points). So each share is worth more over time and a share's price never
falls. Nothing is lent out: every note is backed one to one by tokens the contract holds, and the yield is only fees paid inside
the pool. Fee amounts are in section 3.7.

**Where to read the code:** `docs/TacitV2.md` (public overview), `docs/TACITBLOCKS-V2.md` (specification), `docs/STARFISH-V2.md`
(superseded early draft, kept for its goals and the options it weighed).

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
   words. Then it applies the effects: new state, new note root, credits for exits, and the pools.
6. **The recipient scans.** The recipient's wallet reads each landed block's published lists, tries to open every memo with its
   keys, and for each memo that opens, recomputes the note and records it.
7. **Later, an exit.** A spend can set its exit slot. The block then credits an Ethereum address, which calls `withdraw` to be
   paid in the asset.

If the leader ignores a spend, the owner posts it to the contract with `force`. After a delay every block must reach it (a block reads at most 16 overdue entries, so a longer backlog takes more blocks).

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
secrets beyond the statement. In V2 the spend proof is zero-knowledge (its commitment is hiding). The block proofs are about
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

**What this does and does not claim.** No one can currently state a proven quantum security level for a whole proof stack. Upstream Ziren says
the same of its own system: it claims post-quantum security for no configuration, because its composition theorem has no quantum statement and
the transcript and proof-of-work steps are modelling steps. Two independent external reviews (9 December 2026) reached the same conclusion for
V2's Ziren leg: the arithmetic reproduces, local lemmas are proved, but neither certifies a quantum bound for the whole stack. V2's claim is
therefore the usual one: block validity on the Ziren leg rests on hash-based proofs with no elliptic-curve or pairing assumption, and no
known quantum attack beats generic search against them. It is a statement about the kind of assumption, not a stated number of quantum
bits for the system. The open proof obligations are listed in `docs/QUANTUM-STATUS.md`.

### FRI and WHIR

**In plain terms.** Suppose someone claims a huge table of numbers follows a clean pattern (a low-degree polynomial). You cannot
read the whole table. So you spot-check random positions, and a table that is far from the pattern fails a check with high
probability. FRI repeatedly "folds" the table into a smaller one and spot-checks each fold. WHIR is a newer variant that reaches the
same confidence with fewer spot checks, which makes its verifier cheaper.

**Exactly.** Both are *proximity tests* for Reed-Solomon codes, used as the core of polynomial commitments in hash-based proof
systems. The prover commits to the table with a Merkle tree; the verifier checks queried positions against it. The security level
depends on the number of queries, the code rate, the folding schedule and "grinding" (a proof-of-work step), which is why V2 records
bit counts for each (spend proof: sections 3.5; Ziren's WHIR schedule: section 6.3).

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
by Tacit's own ceremony (Praxis). `SP1BlockVerifier` pins the block program's key. Checking costs 258,489 gas on a real proof
(runbook). That wrap is pairing-based and not post-quantum.
**General background, not verified in this repo:** SP1 runs programs compiled to the RISC-V instruction set; it proves execution
with STARK proofs, one per shard of the run; it combines them by recursion; and wraps the result in Groth16 to make on-chain
checking cheap.

### Ziren

**In plain terms.** Ziren does the same job with a different machine and a different final format: it never leaves hash-based
maths, and Ethereum checks it with a contract that uses no curve.

**Exactly, from this repo.** Ziren (ZKM) proves the same block program. Its final proof here is a plain *compact shrink* checked
by a Solidity/Yul verifier generated by OPSuccinct's generator. That proof uses WHIR with Keccak, with no pairing. The verifier is
**streaming**: it settles the proof over three transactions (`begin`, then two `step` calls) so each fits under Ethereum's
16,777,216-gas per-transaction cap. Because the compact shrink is not zero-knowledge by itself, V2 posts a plain shrink of a
recursion program that checked a zero-knowledge proof of the block (section 5.4).
**General background, not verified in this repo:** Ziren is a zkVM for a MIPS-based instruction set and has its own recursion
and shrink pipeline. Our fork's recursion code is not in this repository.

### The leader, and why users can still exit

**In plain terms.** The leader is a clerk who bundles everyone's payments into one batch and pays Ethereum's fee to file it. If
the clerk refuses you, you can file your payment yourself. If the clerk disappears, a clerk-free exit opens after a month.

**Exactly.** The leader (whose turn is set by `TacitSeatsV2`) builds blocks, runs the provers, pays gas, and keeps the tips. It cannot
steal, because every block is checked on chain. It can delay or decline spends. The remedies: `force` (an hour later every block must
include it), anyone may land after a 10-minute window, and after 30 days of stall with a waiting forced spend the **exodus**
opens (section 7.6).

---

## 3. The cryptography

### 3.1 The field and the hash

All the arithmetic inside a spend proof is over **KoalaBear**, a 31-bit prime field with modulus 2^31 - 2^24 + 1 (0x7f000001). It
is small so that a proof system can use cheap 32-bit arithmetic. Challenges are drawn from a degree-5 extension of this field
(`X^5 + X^2 - 1`) so that random challenges are large enough to be secure.

**Poseidon2** is a hash designed for use inside proofs: it uses few multiplications, so proving it is cheap. V2's spend relation
uses Poseidon2 with width 16 over KoalaBear. `compress(a, b)` takes two 8-element digests, runs the permutation over their
16 elements and keeps the first 8. A digest is eight field elements, 32 bytes on the wire, each canonical below the modulus.

The same Poseidon2 (standard parameters, from Plonky3's `default_koalabear_poseidon2_16`) is implemented in Solidity in
`TacitV2Hasher.sol` so that the exodus can recompute it on chain. Where the Ziren prover uses its own Poseidon2 instance, see
section 6.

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
trace just has to be permutations. Fixed columns pin what each row does. Every row carries 371 constraints (148 for the Poseidon2
permutation, 223 for the spend's own rules; counts from `fv/RESULTS.md`).

Value balance is checked over the integers, not just in the field. Each value is split into four 16-bit limbs. Limb sums are
carried limb by limb, and no sum approaches the field size, so a balance that holds in the field holds as integers. Kani proves this
step for all values (section 8).

The proof is **zero-knowledge** because the FRI commitment is a hiding one (random codewords are mixed in), so a proof reveals
nothing about the notes. Its public values are ten words: the anchor, the body hash, the asset, two nullifiers, two output
leaves, and the deposit, exit and fee amounts.

Proof parameters (`spend/src/lib.rs`, `NUM_QUERIES`): blowup 64, folding by 8, 32 queries, 20 bits of query grinding. The code comment records
113 bits proven under the 2026 proximity-gap bound (DKT26, grinding counted), 96.6 under the older BCIKS20 bound, and 128 conjectured. The audit guide
repeats these. A proof is about 120.5 KB (the audit guide says 119 to 123 KB), which is why a forced spend must fit one
mempool transaction. More grinding buys little (24 bits at 30 queries gives 112 proven) and costs the wallet 16 times the hashing.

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
7. Records **moves** to a successor chain (section 7.8).
8. Reads the **forced queue** in order: it must reach every entry that is overdue, or read 16.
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
| 16 | Successor totals list hash |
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
the tip is paid as an exit and the exit fee applies. These constants live in one place in the block program, so the contract and
the proofs cannot disagree.

### 3.8 Keys, the key split and the address

All of a wallet's keys come from one 32-byte **seed**, using HMAC-SHA256 with a label (`wallet/src/keys.rs`):

| Key | Derived as | Used for |
|---|---|---|
| Spend secret (8 field elements) | `prf(seed, "tacit-v2-spend-key")` | Proving ownership. Never leaves the wallet except as a private witness in a proof. |
| Bind key (8 field elements) | `prf(seed, "tacit-v2-bind-key")` | Revealed only by the exodus `bind`. |
| Scan key (secp256k1 scalar) | `prf(seed, "tacit-v2-scan")` | The classical half of memo decryption. |
| ML-KEM-768 key pair | FIPS 203 keygen from `prf(seed, "tacit-v2-kem")` | The post-quantum half of memo decryption. |
| Spend randomness | `prf(seed, "tacit-v2-spend-rand")` | Every spend's salt and memo entropy. |
| Boxes root | `prf(seed, "tacit-v2-box")` | Owner keys of deposit boxes. |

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
nullifiers on every deployment, which links that seed's spends. A wallet that used the exodus should move to a new seed.

This also means one address serves every V2 deployment (every chain id and landing contract).

**The address.** An address is 1,254 bytes: version (1) ‖ owner key (32) ‖ scan key, compressed (33) ‖ ML-KEM-768 encapsulation key
(1,184) ‖ checksum (4, the first four bytes of `SHA-256("tacit-v2-address" ‖ the rest)`). As text it is `tacit2:` followed by the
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

**Cost.** The memo is posted as calldata, 1,152 bytes each, on chain. In the 16-spend landing test
(`test_aLandingOfSixteenHeavyForcedEntriesFitsOneTransaction`, `forge test`), the landing calldata is 45,924 bytes and costs
678,156 gas by the calldata formula, of which the 32 memos are about 590K (the memos are 36,864 of the bytes). The same test
logs an EIP-7623 floor of 1,716,390 gas for that calldata; the transaction pays the larger of the two, so the floor is what
governs a calldata-heavy landing. The proof check is separate and is not in these figures.

**Where to read the code:** `wallet/src/memo.rs` (`seal`, `open`, `rho`), `wallet/src/wallet.rs` (`scan`).

### 3.10 The honest post-quantum story

**Hash-based, with no known quantum attack (under the stated hash assumptions; not a proven quantum level):**
- Spend proofs: hash-based (FRI with SHA-256 commitments).
- Commitments, nullifiers, owner keys: Poseidon2 hashes. Note and nullifier derivation involve no curve.
- The nullifier tree: SHA-256.
- The Ziren leg of each block proof: hash-based, checked on chain by a verifier with no pairing. The proof that it is secure against a quantum adversary is incomplete (below).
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

**What this adds up to.** Every block needs both legs. A forger must break the SP1 leg and also find a flaw in the Ziren leg, so a
quantum computer alone forges nothing, and V2 is never weaker than V1. The post-quantum statement is about the Ziren leg alone and
excludes the SP1 leg: it assumes the SP1 leg is dropped, which governance (a classical multisig) does with `scheduleDrop(1)` and,
7 days later, `drop()` (section 7.7). Until then the Ziren leg's soundness against a classical attacker is the part a
quantum-capable attacker would have to attack by other means.

Exact limits:
- Collision resistance of the 8-element Poseidon2 digest, as a generic benchmark for an ideal 8-element hash: about 124 bits
  against a classical attacker, and about 83 bits by the textbook count against quantum collision search. Counting a realistic
  quantum machine's memory cost brings that back near the classical figure (audit guide, section 4). This is a benchmark, not a proven
  level for the fixed Poseidon2, and it is not the security of the proof system: the proof's needs are in the next block.
- **The Ziren leg has no proven quantum security level.** Two independent external reviews (9 December 2026) and our follow-up
  agree on these points (details and evidence in `docs/QUANTUM-STATUS.md`):
  - The challenge field is a degree-5 extension of KoalaBear (`X^5 + X^2 - 1`, about 154.94 bits), never degree 4.
  - The earlier "about 2^45.6 quantum queries" figure is a reproduction of a ledger's arithmetic under unproven assumptions. Neither
    review certifies it, and this document does not use it as a security level.
  - The "2^72.4 hash limit" was misattributed: the row also held a randomness term. The nominal hash term alone reaches probability 1/2
    at log2 Q = 79.89.
  - The hash assumption (A1) is whole-tree quantum extractability of the complete prehashed Merkle tree plus the shared duplex. It is
    not collision resistance of the raw compressor: `prefix8(P(L || R))` has chosen-output preimages and collisions for anyone with
    inverse-permutation access. That is not a Merkle forgery, because a node's children must be reachable subtree roots. Both the proof-system Merkle compressor and Tacit's application hash (owner, leaf, nullifier, note tree, exodus hasher) now use the feed-forward form `prefix8(P(x)+x)` with `x = L || R`; the raw form discussed here is the earlier design, kept to explain the choice.
  - Quantum recursive composition exists (CDHZ26, Theorem 10.6) but charges query shifts, factors of two and commutativity errors;
    the claim that recursion depth adds no growth is unsupported (A2).
- The Q6 final stage, corrected: union 128.01 / 127.01 bits (weakest / union) with grinding at half credit, and 142.01 / 141.01 at
  full credit; the earlier scripts' 131.00 / 128.02 and 145.00 / 142.02 are superseded. The Jo26 form of the batching row is 117.01
  raw. In the pinned build every query phase and folding step of the compact schedule is solved to at least 112 raw bits with no
  grinding credit (b = 48 in the reviewers' `T = 2b + 16` convention); an earlier build's weakest component was about 101.5 raw bits.
  Half credit for grinding is a convention, not a theorem.
- Privacy of the private wrapper: local masking lemmas are proved, but the real prover expands 256-bit RNG seeds, so a quantum
  pseudorandom-generator assumption and a commitment and programmed-oracle simulation argument remain.
- Two soundness findings (a power-of-two auxiliary-table blind direction, and the last mixing challenge's budget) are fixed in the
  pinned build (a power-of-two pad row; a 14-bit grind before the last challenge, with the final mix itself at 119.52 raw bits).
- The spend proofs: 113 proven (DKT26, grinding counted), 96.6 proven (BCIKS20), 128 conjectured. These are classical figures from Plonky3's
  calculator. A quantum figure for the spend proof was not recorded.
- Poseidon2 has no known attack at the standard round counts.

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
| Keccak-256 | Ziren's final proof transcript, queue/commitment keys on chain | Yes | Native on Ethereum. | None specific. |
| Plonky3 AIR with hiding FRI (spend proof) | One spend's validity, zero-knowledge, proven on the user's device | Yes (hash-based) | No pairing and no trusted setup. Hiding FRI makes it zero-knowledge. Early draft considered a Plonky3-family circuit, RISC Zero or a custom AIR. It also noted SP1's own STARKs are not zero-knowledge, so they cannot carry a private spend alone. | 109 proven bits (DKT26), 96 (BCIKS20), 128 conjectured. About 115 KB per proof. Poseidon2's own constraints and FRI soundness are not formally verified. |
| SP1 zkVM, with a Groth16 wrap on BN254 | Leg 2 of the block proof | No | The sidecar: the well-tested path V1 already runs, a bridge to the hash-based route, so V2 is never weaker than V1. Groth16 is small and costs only 258,489 gas to check (runbook, real proof). Zero-knowledge. | Pairing-based: falls to a quantum computer. Trusts the Praxis ceremony. Can be dropped on seven days' notice. |
| Ziren zkVM, WHIR, Keccak | Leg 1 of the block proof | Hash-based; no proven end-to-end quantum level | The hash-based leg. Verified on chain by a generated verifier with no pairing. Early draft's option A: a STARK/FRI verifier in Solidity. Options B (Groth16 over BLS12-381 via EIP-2537, a stopgap that is not post-quantum) and C (enshrined proof verification) were weighed and set aside. | Costs about 19.7M gas over three transactions (section 5). The proof it ships is not zero-knowledge on its own, so V2 posts a plain proof of a recursion program instead (section 5). A generated verifier outside this repository. |
| Both legs required | Block validity | Partly | A forged block needs a flaw in each leg at once. | The weaker leg (SP1) is classical. See section 3.10. |
| ML-KEM-768 plus secp256k1 hybrid | Memo confidentiality and note discovery | Yes (needs both broken) | ML-KEM-768 is NIST's post-quantum standard (FIPS 203). secp256k1 is kept beside it because ML-KEM is newer, so reading a memo needs both to fail. | 1,152 bytes per memo of calldata. The address is 1,254 bytes. The tag authenticates the memo to the recipient but there is no sender signature. |
| HMAC-SHA256 key derivation from one seed | All wallet keys | Yes | Domain-separated labels give independent keys from one secret. | Wallet-signature sign-in is as safe as the wallet's ECDSA key. |
| Key split (spend, bind, nullifier) | Ownership, and exodus claims | Yes | The exodus must reveal something that cannot spend. | `bind` reveals the nullifier key, which links that seed's spends on all deployments. |
| Indexed nullifier tree (sorted linked list, depth 32, SHA-256) | No double spends | Yes | Absence proofs make insertion cheap, and the tree is canonical. | The wallet and node need the full tree to build witnesses. Bounds on tree depth: 2^32 records. |
| Note tree (depth 32, Poseidon2) and 32 recent anchors | Membership of inputs | Yes | Spends can anchor to a recent root without the block remembering all roots. | A wallet that stays offline long enough must use an older anchor, which the block lists. |
| Exodus (`freeze`, `commit`, `bind`, `exit`) | Last-resort exit with no leader and no proof | Yes (hashes only) | After 30 days of stall with an unserved forced entry, users must be able to leave without the provers. | Costs about 2.7M gas per note (`exodus.rs`); reveals the nullifier key. Details in section 7.6. |
| Deposit boxes (EIP-712) | Moving funds in on the owner's signature | No | Standard Ethereum signing. | Classical signature. Neither contract holds funds between calls. |

Notes on selected rows:

**Hash-based commitments and nullifiers.** Poseidon2 is used inside the circuit because proving a SHA-256 would cost far more rows.
SHA-256 and Keccak are used where Ethereum can check them natively. The early draft's goal 2 and 3 (spend authority as a hash
preimage, not a curve key) are what the code does.

**Hash-based STARK-style systems versus pairing-based.** A pairing-based proof (Groth16, KZG) is small and cheap to verify but
depends on elliptic-curve assumptions a quantum computer breaks. A hash-based proof (FRI, WHIR) depends only on hashes. Its cost is
size: it is larger and more expensive to verify on Ethereum. V2 pays that cost on the Ziren leg and keeps a Groth16 leg beside it.

**The Groth16 wrap, honestly.** SP1 proves a block with a STARK internally, then wraps it in a Groth16 proof so Ethereum can check
it in a few hundred thousand gas. That on-chain check uses the BN254 pairing precompile. It is not post-quantum. V2 keeps it as
the second leg, for the reason above, and says so plainly.

**What the Ziren streaming WHIR verifier changes.** On Ethereum the Ziren leg is a verifier contract that OPSuccinct's generator
produces: pure Solidity and Yul, no pairing, no curve. It checks a WHIR proof (a hash-based proximity test, in the same family as
FRI, with a cheaper verifier) in three transactions (`begin`, then two `step` calls) that each fit under Ethereum's 16,777,216-gas
transaction cap. So the hash-based check runs on mainnet today, at about 20M gas a block, shared by every spend in it.

**Exodus.** It is the one place a user's funds must be recoverable with nothing but hashes: the contract's `TacitV2Hasher` replays
Poseidon2 and SHA-256 for the Merkle paths and the nullifier absence proof. There is no zkVM and no verifier in that path.

Items in this table not verified against code: the Poseidon2 collision figures (copied from the audit guide); the statement that
the Ziren proof is Keccak-based end to end (the on-chain entry is generated code outside this repository).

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
with the streaming WHIR verifier is the newer, hash-based route the system is moving to. The spec says the same in its own words:
the SP1 leg "keeps v2 no weaker than the live chain while the hash leg is new", and "later, drop SP1 (7 days' notice) for a
hash-only chain" (`docs/TACITBLOCKS-V2.md`, "The block verifiers" and "Rollout").

**What the code does, exactly** (`TacitBlocksV2.sol`):

- **Both legs must accept.** `land` takes one proof per verifier and loops over every verifier not dropped; each must return true
  or the block is refused (`BadProof(i)`). Neither leg alone is enough to land a block. There is no "either one" mode, no
  fallback, and no choice between legs per block. So today the sidecar is an extra requirement, not a substitute.
- **The set is fixed at deployment**: one to four verifiers. The deployed chain has two: the hash leg (Ziren) at index 0 and
  SP1 at index 1 (`verifierAt(0)`, `verifierAt(1)`). The set can never grow and one verifier always stays.
- **Retiring SP1**: `scheduleDrop(1)` by the ops multisig, effective after `DROP_DELAY` (7 days) by anyone's `drop()` call. After
  that, only the Ziren leg is checked, and the chain rests on hashes alone for block validity. A drop can be cancelled.
- **Retiring Ziren is deliberately hard**: the index-0 leg drops only from a chain that has been retired to a successor and is
  `stuck` (no landing for `skipWait` + 1 day, 8 days on a first stall, with the oldest unreached forced entry overdue throughout).
  A landing cancels a scheduled drop of it. This is a way out for a stalled chain, not a quiet downgrade.

**Which legs are live.** Both V2 legs, Ziren and SP1, are live on mainnet since 10 December 2026: every V2 block lands only when
both verify. V1 keeps running beside it on SP1 with Groth16.

**What is not post-quantum until the sidecar is retired.** Because both legs are required, V2 blocks stay forgeable by anyone who
can break BN254 *and* find a flaw in the Ziren leg. A quantum computer alone does not forge a block, because the Ziren leg still
stands. But the SP1 leg itself is not post-quantum, and until it is dropped, the chain's block validity does not rest on hashes
alone. Memos, spends and the exodus are hash-based or hybrid regardless (section 3.10).

| | Ziren leg (the route the system is moving to) | SP1 leg (the sidecar) |
|---|---|---|
| Proof system | Hash-based (WHIR, Keccak) | STARK wrapped in Groth16 on BN254 |
| On-chain check | Generated streaming verifier, three transactions, about 19.7M gas (Q6, earlier setup) | `SP1VerifierPraxis`, one call, 258,489 gas |
| Quantum standing | Hash-based; no proven end-to-end level | Not post-quantum |
| Trusts | Hash assumptions and Ziren's code | The Praxis ceremony, BN254 |
| Retire it | Only from a retired, stuck chain | `scheduleDrop(1)`, 7 days' notice |

Both legs prove the same block program, so a bug in the block program or spend relation is proven faithfully by both. That is why
soundness rests on those two programs (`contracts/starfish/SOUNDNESS.md`).

### 5.3 The SP1 leg

SP1 proves the block, shrinks it, and wraps it in Groth16. The wrap is keyed by **Tacit's own setup ceremony (Praxis)**, so the
verifier is `SP1VerifierPraxis`, not Succinct's. `SP1BlockVerifier` pins the block program's verifying key and insists on a
version-specific SP1 verifier (one that exposes `VERIFIER_HASH`), never SP1's gateway, because the gateway owner could route to
verifiers added later. The prover refuses to start without the Praxis key files.

Measured (runbook, section 5): a 16-spend block proves in 80 s on a 24 GB GPU (1:41 in all, 1 GiB host memory); on 64 CPU cores the
same block takes 19.6 minutes and 118 GiB. The SP1 on-chain check: 258,489 gas on a real proof (runbook), or 214,205 on the Praxis
sample proof (the gas test's log). The two figures are different proofs.

### 5.4 The Ziren leg: recursion, shrink and the zero-knowledge problem

Ziren's compact shrink proof (the small proof its generated verifier checks) is **not zero-knowledge**. Posted directly, it opens
values of the block program's trace, which could show how a block's own spends fit together: which deposit funded which outputs,
which spend paid which exit, and their amounts. It never reveals keys, note secrets or memos, because each spend proof is
zero-knowledge on its own. Checking a zero-knowledge version directly on Ethereum costs 80M to 134M gas over nine transactions
(`docs/TacitV2.md`), which is why private hash-based blocks were off mainnet.

V2 uses a **recursion route**, "zero knowledge inside, plain outside". The steps (`e2e/prove-ziren-rec-leg.sh`):

```
1-2  Ziren core + compress: prove the block program          (ordinary Ziren proof, not zero-knowledge)
3    zk wrap over Poseidon2-KoalaBear                         (a zero-knowledge proof of the above)
4    a recursion program verifies the zk proof in full
5    plain compact Keccak shrink of step 4's program          (this is what goes on chain)
6    export to OPSuccinct's generator; compile the machine; check it is the deployed verifier's machine
7    settlement calls: begin, step, step
```

So what is posted on chain is a plain proof that a recursion program ran, and that program checked the block's zero-knowledge proof.
It says nothing about the block beyond its result. It is the same kind of proof the contract already checks, at about the same gas,
so `ZirenBlockVerifier` and `TacitBlocksV2` are the same either way.

The recursion code lives in a fork of Ziren, branch `zk-recursion` (`github.com/z0r0z/Ziren`), on top of upstream commit `d991994`.
The audit guide says its native verifier and its circuit agree on a 2,228-case corpus of tampered proofs and that three internal
reviews found nothing to exploit. Neither claim is checked in this repository (the recursion code is not here).

Measured (runbook): step 4 takes 110 s and step 5 about 10 to 11 minutes at peak 17.7 GiB. The plain Ziren leg (core + compress) on
a 4-spend block takes about 13 minutes and peaks near 86 GiB on a 64-core machine; Ziren's GPU prover needs Docker, so this leg
stays on CPU. With CPU provers a block takes longer than the leader's 600 s exclusive window, so the leader's turn rarely applies
(section 7.5).

### 5.5 The on-chain verifier for the Ziren leg

`ZirenBlockVerifier` wraps a **shrink entry**: a contract generated by OPSuccinct's `contracts/ziren-shrink-verifier` for one program
(it fixes the program's key). It records the entry's code hash and refuses an entry whose code can run `DELEGATECALL`, `CALLCODE` or
`SELFDESTRUCT`, or that is an EIP-7702 delegation, so no proxy can swap what it runs. Nothing on chain ties the entry to
`ziren.program_vkey` (the entry exposes no key), so the release build recomputes the entry's key words from the program key and
pins the code hash.

The verifier is **streaming**: `begin` takes the packet (at most about 115 KB of calldata each, under the public mempool limit), then
`step` calls process segments of the WHIR tail. `verify` reads only what they recorded. The last transaction in the block's sequence
is `land`, which calls `verify` on both legs.

### 5.6 Program keys and pins

A **program key** identifies a compiled program: the verifier accepts only proofs of exactly that program. The **pins**
(`contracts/starfish/programs/pins.json`) record, for each leg, the SHA-256 of the compiled program (the ELF) and its key, plus the
code hashes of every contract. The deploy script reads the pins from this file, never the environment, and refuses to broadcast on
any mismatch.

`programs/pins.sh sp1|ziren` rebuilds a leg's block program from scratch and compares. The build must be reproducible: the sources
are staged at a fixed path (`/tmp/tacit-v2-guests`, built into the program, so `pins.sh` refuses any other root), dependencies and
toolchains are locked, and no Docker is needed. **"Pins reproduce on two machines"** means a second Linux x86-64 machine with the
same toolchains rebuilds the same ELF bytes and the same key, so a deployed verifier provably checks exactly this source. The spec
records two rebuilds at different paths gave the same output, and that SP1's leg reproduced on a second machine; Ziren's toolchain is
on one machine only (`docs/TACITBLOCKS-V2.md`, "The pinned programs"). Any change to `block/`, `spend/`, `vendor/`, `sp1-block/` or
`ziren-block/` changes the keys.

The deployed pins are final and recorded in `pins.json`: the Ziren entry code hash is `0xebdaade5...864c`, equal to the code
deployed on mainnet, the Ziren program key is `0x003476c2...2e91`, and `code.ziren_kernels_hash` hashes the kernels at their
deployed addresses. Hashes quoted elsewhere in this guide (`0xcb04bb9a...`, `0x00c2ea52...`) belong to the build before deployment.

**Where to read the code:** `contracts/starfish/src/SP1BlockVerifier.sol`, `ZirenBlockVerifier.sol`, `programs/pins.sh`,
`programs/pins.json`, `e2e/README.md` (what was landed with both real proofs), `e2e/prove-ziren-rec-leg.sh`,
`docs/V2-DEPLOY-RUNBOOK.md`.

---

## 6. Hardening

This section separates three kinds of change, because they are not the same thing:

- **Fixing a real defect**: something was wrong.
- **Extra margin**: nothing was shown wrong, and the parameter now has more room.
- **Testing that found nothing**: evidence, not a change to the system.

### 6.1 Poseidon2 in the Ziren proof stack: 20 to 30 internal rounds

**What.** Ziren's recursion circuit and prover use a Poseidon2 over KoalaBear. It moved from 20 to 30 internal (partial) rounds,
with the constants generated by Plonky3's own Grain-based script.

**Why.** Two separate things:
- The old fork's constants were **non-standard** (not the ones Plonky3's script produces). That is a fact about the old build.
  Whether it made the old build weaker was **not investigated**.
- The paper's own formulas say 8 full + 20 partial rounds already meet 128 bits, so 30 is **extra margin**, not a fix of a shown
  weakness.

**What was checked** (an independent check on 2026-12-09, **passed**; the scripts used, `chk.py`, `mat.py` and `sec.py`, are not
in this repository, so this guide could not rerun them):
- A separate Python Grain implementation was first validated against Plonky3's literal 8+20 KoalaBear constants and test vector.
  Its 8+30 output then matched all 38 rows of `RC_16_38_U32` in `crates/primitives/src/lib.rs`.
- The Rust, Go and C++ copies are identical (608 numbers each), and every place that hard-codes the internal round count says 30.
- Known-answer vectors match. They come from Plonky3's Python reference permutation with (8,30) Grain constants, independent of the fork code.
- The internal diagonal is unchanged and valid, and the characteristic polynomial of `M_I^k` is irreducible for k = 1 to 64.
- The old fork constants (`RC_16_30`) were not Grain/standard, and the old initialisation sliced them 4/20/6, which looks inconsistent.
  This was **not investigated**, so whether the old build was weaker is still unknown.
- By the Poseidon paper's formulas 8+20 already met 128 bits with margin, so 8+30 is extra margin.

**Not covered by that check:** the Go gnark circuit's known-answer test was not run; nothing proves the hash inside the AIR and
recursion chips except that a 4-spend block proved end to end; newer cryptanalysis was not considered.

(Separately, in the older Ziren checkout `ziren-zk-recwhir` available when this guide was written, `ROUNDS_P: usize = 20` is in
`crates/pcs/src/kb31_poseidon2.rs`, the "before" state. The 30-round code is in the fork, not in a checkout this guide could read.)

**What it does not cover.** It touches Ziren's hash only. The spend proofs and `TacitV2Hasher.sol` keep the standard parameters
(20 partial rounds, `KOALABEAR_POSEIDON2_PARTIAL_ROUNDS_16`), as the audit guide says.

**Consequence.** Every Ziren key, the recursion key map and the generated verifier change with it.

### 6.2 The regenerated key map and root

The recursion program checks that the proof it verifies is for an allowed program. The **key map** is the set of allowed recursion
keys, committed as a Merkle root. Changing the hash changes every key, so the map had to be regenerated. This is a consequence of 6.1,
not a separate hardening.

From the regeneration run (not reproducible from this repository alone): 420 chunks merged to **41,910 unique keys** (the old map had 41,911; one
chunk, 41100-41200, gave 99 entries; **not explained**). The new root is
`0x0049770c8050d9cd1bd0a5853b53470f15a47d0b8f90d31e3bf0a1728650fbc7`, committed in the fork as `bfb8952`. A 4-spend block proved end
to end through it with key checking on (host core + compress 13:19 and 99.8 GiB, zk wrap 6:19, step 4 127 s, step 5 about 44 minutes).
The program key was unchanged when recomputed at fork commit `c7e7058` (Q6), now in `pins.json`.

### 6.3 The WHIR schedule "Q6"

The Ziren verifier's security level is set by a schedule: how many rounds of folding, at what rates, with how many queries. The
chosen schedule ("Q6") is, per the audit guide and `fv/ziren/params.py`:

| Parameter | Q6 | Previous default |
|---|---|---|
| Fold per round | 3, 4, 4, 3, 3 | 1, 3, 4, 4, 4 |
| Queried rates (log) | 6, 7, 9, 10, 11 | 4, 6, 8, 10, 12 |
| Johnson `m` | 1 | 3 |
| Component target | 145 bits | 128 bits |
| Grinding | 28 bits | 27 bits |
| Final polynomial | 2^4 | not stated in the sources read |
| Queries per round | 49, 41, 30, 27, 24 | 57, 37, 27, 22, 18 |

Q6 measures 142.01 bits (weakest component) and 141.01 (union of components) at full grinding credit for this final WHIR stage alone, and 128.01 / 127.01
with every grinding bit counted at half. These replace the 145.00 / 142.02 and 131.00 / 128.02 that `fv/ziren/params.py` printed before the batching row was corrected
(the script itself is unchanged). They are accounting for one stage, not a quantum security level for the proof; the previous default measured 127.15 and 113.65 in
the old accounting (audit guide). The checker is `fv/ziren/params.py --quantum`. The 145-bit component target was chosen so that
the union of all components would reach 128 bits at half credit; after the batching correction that union is 127.01, so the aim is
not met on this accounting.

**Gas.** With Q6 on the earlier setup the three settlement transactions measured 19,746,216 gas on the real proof (audit guide), against
19,563,178 for the previous default; about 250K of the difference is the new checks in `begin` (6.4). On the **regenerated verifier**
(30 rounds, Q6) a complete real Ziren shrink proof was accepted end to end in 3 transactions on local Anvil with the
transaction cap enforced: **19,951,281 gas** in total (about 1% above the earlier Q6 figure), proof packet 225,246 bytes, entry 13,338
bytes, WHIR 13,261 bytes, measured by a script outside this repo (`begin` 11,641,140, `step0` 2,960,100, `step1` 5,350,041; `begin` is about 283K higher than before, plausibly the added hardening, which was not isolated). The entry runtime code hash is `0xcb04bb9a...6fee06`, recorded in `pins.json`.

**What this does not cover.** The figures are for the WHIR component of the Ziren verifier. They are not a security claim about the
spend proofs or the SP1 leg.

### 6.4 The Ziren verifier generator (OPSuccinct, branch `tune-first-fold`)

The on-chain verifier is generated code. The branch `tune-first-fold` in the generator's repository carries four commits since a
baseline that already ported Ziren main. Read from their diffs:

| Commit | What it does | Kind |
|---|---|---|
| `874ae63` | Baseline plus the diffs porting Ziren main (field degree, verification procedure). | Port |
| `89effc4` | Lets the first WHIR fold be any size from 1 to 8 instead of one fixed size: builds the equality table over the fold point (`eqTable`) and uses it in `firstWeights` and the initial transpose. Needed by Q6's first fold of 3. Adds `rehearse_measure.py`. | Support for the new schedule |
| `2db7821` | Lets the generator accept a final polynomial of length 2^1 to 2^24 (it asserted exactly 2^5 before). Needed by Q6's 2^4. | Support for the new schedule |
| `1ea0784` | `begin` now **rejects any packet field no verifier equation reads**: every chip's opened `local_cumulative_sum`, and every WHIR-only slot a later step supplies. Ensures each proof has exactly one accepted packet. The check that `main_original_commitment` equals `main_commitment` was tried and dropped, because honest proofs differ there. | Hardening (closes malleability) |
| `a94248a` | For a final polynomial longer than 64 coefficients, the generated code reads it in a loop instead of straight-line code, because `solc` could not lay out the stack for the straight-line version. Same reads in the same order. Q6's 16 coefficients do not trigger it. | Compile fix |

Only `1ea0784` hardens the verifier. The others make the generator able to produce Q6. This closes a malleability, not an
unsoundness: the Ziren leg's differential test had shown 72 proofs accepted by both the native and on-chain verifier that differed
only in unread slots (`fv/RESULTS.md`). On the previous build the wire scan found 51 of 60,864 flipped bytes accepted, all unread or ABI padding, none altering
a checked value.

### 6.5 Earlier hardening recorded in the audit guide and `fv/RESULTS.md`

| Hardening | What it is | Kind | Checked against |
|---|---|---|---|
| One spend secret per seed, split keys | The owner key is `compress(bind_hash, nk)`. The exodus reveals bind key and nullifier key, never the spend secret. | Fixed a real design defect (commit `8957e30eb`: a revealed exodus key would otherwise have spent) | `keys.rs`, `spend/src/lib.rs`; tests `a_revealed_bind_key_spends_nothing` named in `SOUNDNESS.md` and the audit guide. Test body not run here. |
| Rho widened to six elements (about 186 bits) | The note's randomness field | Margin (same commit) | `RHO = 6` in `spend/src/lib.rs`. |
| Earliest-commitment-wins in `bind` | A copier who sees the revealed keys cannot bind over the owner, because the owner committed before revealing. | Fixed a real exodus attack | `bind` in `TacitBlocksV2.sol`; tests in `TacitBlocksV2Exodus*.t.sol` and the fuzz suite. |
| Forced-entry bounds | `MIN_FORCED_LEN` (default 64 KiB) to `MAX_FORCED_LEN` (126,976), so a junk entry cannot be tiny or exceed the mempool. | Hardening | `force` in `TacitBlocksV2.sol`. |
| The escape (`skipWait`) | An entry no block can read is passed over only after the chain is stuck for 7, 14, then 28 days. | Fixed a liveness hole: an unreadable entry could hold the chain for good | `land` and `skipWait` in the contract. |
| Packed pools | The four pools kept in two storage words, as words 13 and 14 carry them. Cuts `land` execution gas by 5.2% over the fixture blocks (73,554 gas over four blocks). | Gas optimization, not a security change | `fv/RESULTS.md`; see the open item in 9. |
| Spend proofs only in one shape | `shape.rs` refuses any proof that is not the one shape and encoding. | Hardening against a panic in a guest | `spend/src/shape.rs`. |
| Verifier hygiene | `SP1BlockVerifier` refuses the gateway; `ZirenBlockVerifier` refuses entries that can delegatecall, callcode, selfdestruct or are 7702 delegations. | Hardening | The two contracts. |
| Mutation testing of the contracts | 44 deliberate bugs written into copies of the five contracts; all 44 caught by the fuzz and Halmos suites. After the packed-pools change, the 25 chain mutants were rerun and all 25 were caught. | Testing | `fv/adversarial/mutate.py`, `fv/RESULTS.md` (recorded, not rerun here) |
| Differential test against Ziren's native verifier | Regenerated build: 1,515 cases, 47 disagreements, all on-chain refuses and native accepts (the hardening), 0 unexpected. Previous build: 1,514 cases, 0 disagreements. | Testing | `fv/ziren/diff_corpus.py` (recorded, not rerun) |
| Source mutants of the generated WHIR tail | Regenerated build: 510 of 542 killed, 3 not compiling, 29 survivors all accounted for (section 9). Previous build: 140 of 140. | Testing | `fv/ziren/whir_mut.py` (recorded) |
| Fuzzed streaming transactions | Regenerated build: 6,600 transactions, 550 sequences, 0 violations. Previous build: 11,400. | Testing | `fv/ziren/stream_fuzz.py` (recorded) |
| Timing-rule model | Apalache bounded check of bookkeeping only. | Testing, weak | `fv/apalache/TacitBlocksV2Timing.tla` |

### 6.6 What none of this covers

- The generated Ziren verifier, which is outside this repository. `fv/ziren/` tests it by differential and mutation, not by proof.
- The kernels' and entry's source mutation, a second genuine proof of the same build, and Merkle and transcript checks under an SMT
  solver (`fv/RESULTS.md`, "Not covered").
- The recursion circuit: its checks live on the Ziren branch, not here.
- FRI and STARK soundness, and Poseidon2's own constraints in the spend AIR, are not formally verified (`fv/RESULTS.md`, S1).
- The SP1 leg's quantum weakness. Hardening the Ziren leg does not change it.
- The old-fork Poseidon2 question in 6.1.
- An outside audit (section 9).

**Where to read the code:** `contracts/starfish/fv/RESULTS.md`, `docs/V2-AUDIT-GUIDE.md` (sections 3 and 5),
`contracts/starfish/fv/ziren/`.

---

## 7. The contracts

All in `contracts/starfish/src/`, solc 0.8.39, via-IR, EVM `prague`. Addresses are the same on every chain by CREATE3 through
CreateX (table in `docs/TacitV2.md`).

### 7.1 The pieces

| Contract | Role |
|---|---|
| `TacitBlocksV2` | The chain. Holds all four assets. Deposits, `land`, forced queue, withdrawals, governance, exodus. Contains `SwitchedTac`. |
| `ZirenBlockVerifier`, `SP1BlockVerifier` | The two legs (section 5). |
| `SP1VerifierPraxis`, `Groth16Verifier` | The Groth16 check under the Praxis key (under `sp1-praxis/`). |
| `TacitV2Hasher` | Poseidon2 and SHA-256 compression for the exodus. Pure code, no storage. |
| `TacitSeatsV2` | Whose turn it is to land. Holds staked TAC. |
| `TacitV2Boxes` | CREATE2 deposit boxes. |
| `TacitV2Zap` | One-transaction deposits. |
| `FixedTurns` | One fixed leader, for test deployments. |

`StarfishPool.sol`, `StarfishPoolFactory.sol` and `StarfishBoxes.sol` are superseded code. `src/zk/` is an unused experiment
(audit guide, section 3).

### 7.2 `land`: what it takes and what it checks

`land(bytes publicValues, bytes[] proofs, Lists lists)`:

- `publicValues`: the 18 words, 576 bytes exactly.
- `proofs`: one per verifier, in set order. A dropped verifier's proof is ignored.
- `lists`: leaves, memos, nullifiers, anchors, deposits, refunds (the refund address of each deposit taken), exits, migrations and
  migration totals.

Checks, in order, from the code:

1. The chain is not frozen.
2. **Turn**: while less than `WINDOW` (default 600 s) has passed since the last landing, and the queue is not `backlogged`, only
   `TURNS.turn()` may land.
3. The block sits on top: word 0 equals `state`, word 2 equals `noteRoot`.
4. **Time**: the block's time (word 12) is not in the future, at most `TIME_WINDOW` (1 hour) in the past, and not before the last
   block's.
5. The tip recipient is not a dead end (this contract, or a token it holds).
6. The relation id (word 9) equals the contract's `SPEND_VK`.
7. The queue position and hash (words 10, 11) match `queueHash`.
8. **Skips**: entries passed over unread are allowed only once the chain is stuck (section 7.5).
9. The caps (word 17) equal those in force at the block's time (`capsAt`).
10. **Forced inclusion**: every overdue entry must be reached, or `MAX_FORCED` (16) read.
11. **The proofs**: every enabled verifier must return true.
12. The lists: outputs and memos (recomputing memo hashes), nullifiers, anchors (each must be in `knownRoot`), deposits (each must
    match a pending deposit and its refund address, within the cap), exits (each address valid, amount at most `inChain`),
    moves.
13. **Solvency**: each asset's pool in words 13 and 14 must equal the contract's `inChain` for the asset.
14. Effects: new state, note root and `knownRoot`, queue position, height, timestamps. A landing cancels a scheduled drop of the
    first verifier.

The proofs run late on purpose: a block that fails the cheap checks costs no verification.

### 7.3 Deposits and withdrawals

`deposit(asset, shareCount, amount, body, refund)` holds a deposit as pending, keyed by its record and refund address. ETH comes
as value. TAC, DAI and wstETH are pulled by transfer and all of the amount must arrive (a token that keeps part is refused). `body`
is the body hash of the one spend that will take the deposit in. The deposit sits until a block takes it in (the block lists it and
`land` deletes the pending entry) or the refund address reclaims it (`reclaim`): after 7 days (`RECLAIM_AFTER`), or at once if it no
longer fits the caps or its share price has been passed.

`withdraw(asset, to)` pays what exits have credited. Exits do not pay directly: a landing credits `owed`, and anyone may call
`withdraw`. Payouts and refunds never go to the contract itself or to a token it holds.

**Zaps and boxes.** `TacitV2Zap` deposits in one transaction using EIP-2612, DAI's permit, Permit2 or ETH to wstETH, and holds nothing
between calls. `TacitV2Boxes` deploys a CREATE2 box whose address fixes the owner and asset, so anyone can pay by plain transfer.
The owner's EIP-712 signature completes the deposit or reclaims. A TAC box first collects V1's credit.

### 7.4 Caps and `setCaps`

Each asset has a cap on what the chain holds for its notes. Since launch: 10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH (the live
value is `capOf`). Caps limit **deposits only**, never exits, moves or reclaims.

The ops multisig sets them with `setCaps`, at most once per `TIME_WINDOW` (1 hour). Each block names the caps it took deposits
under (word 17), and the contract holds it to those in force at the block's time, so a block proven just before a change still
lands (`capsBefore`). A pending deposit that no longer fits can be reclaimed early.

### 7.5 Forced entries, the escape and liveness

**Forcing.** `force(payload)` posts a spend to a queue every block must serve in order. The payload must be between `MIN_FORCED_LEN`
(default 64 KiB) and `MAX_FORCED_LEN` (126,976 bytes). A deposit-taking entry must come from the deposit's refund address.
An entry becomes **overdue** after `FORCE_DELAY` (deploy default 1 hour, bounds 10 minutes to 1 day) by the block's own time, or
`FORCE_DELAY + 10 minutes` by the clock. From then, every landing must reach it or read 16 entries.

**Who may land.** The scheduled leader, for `WINDOW` after the last landing. After that, anyone. And while a queued entry has
waited `FORCE_DELAY + WINDOW`, anyone may land, and only a block that reaches past that entry. So a leader can delay blocks but
cannot stop them. Note the practical caveat in the runbook: with CPU provers a block takes longer than 600 s, so the leader's
exclusive turn seldom applies.

**The escape.** Suppose an entry is one the provers cannot read (it would stop the program, or one zkVM refuses and the other
takes). A block may pass the next entries over unread, giving only their payload hashes, but only once the chain is stuck: nothing
landed for `skipWait`, the first unreached entry has been overdue for all of `skipWait`, and every entry passed is overdue.
`skipWait` is 7, then 14, then 28 days across successive such blocks (`SKIP_AFTER << run`, run capped at 3). A fourth wait would be 56
days, past the exodus, so a censoring leader gets three passes.

**The leader and node.** The node (`contracts/starfish/node/`) is a Rust HTTP service holding the mempool, both trees and the
address book. The leader (`starfish-leader/`, JavaScript) asks the node for a block, runs the provers, and sends `land`. Both are
liveness-only: every block is checked on chain, so they can delay but never make the chain accept a bad block. The most recent node
change (commit `5c9298b83`) gives the leader's own loopback calls their own pool of 16 body-reading slots, apart from the outside
limit, so a flood of slow outside senders cannot fill the slots the leader needs. That is the node-side liveness fix in the current
branch. (A second recent commit, `afc660308`, only corrects a test's expected TAC fee.)

**TacitSeatsV2** picks the leader. A seat is `SEAT` of TAC locked in the contract (on mainnet the deploy script copies `SEAT` and
`SLOT_BLOCKS` from the live `TacitSeats`; elsewhere 1,000 TAC and 50 blocks). Time runs in slots of `SLOT_BLOCKS` Ethereum blocks;
an epoch is 16 slots. Each slot, one seat leads, drawn from the slot number and an epoch seed (`block.prevrandao`, taken in the
first of the epoch's first four blocks in which anyone calls `turn`). A seat taken or left counts from the next epoch, so no holder
can choose its turns. `HOUSE` holds `HOUSE_SEATS` standing seats (default 10) and leads any epoch whose seed nobody kept. A seat's
TAC returns 7 days after it is left. There is no owner, and `turn` never reverts. It affects liveness only.

### 7.6 The exodus

If the chain stops, notes must be able to leave with no leader, no proof system and no operator.

1. **`freeze(state)`**: allowed once the oldest unreached forced entry has been overdue for 30 days (`EXODUS_AFTER`), **whatever
   landed since** (a prover landing now and then, reading only entries ahead of it, cannot hold it out). An idle chain with an empty queue never freezes. It takes the full state bytes (checked against the
   state digest) and records the note root, note count and nullifier tree root and size, plus what the contract holds per asset.
   From then on `land`, `force` and `deposit` are closed for good. `reclaim` and `withdraw` still work.
2. **`commit(c)`**: at any time, anyone records a hash commitment `keccak256(abi.encode(block.chainid, chain, bindKey, nullifierKey, to))`. It reveals nothing.
3. **`bind(bindKey, nullifierKey, to)`**: after the freeze and once the commitment is `REVEAL_DELAY` (1 hour) old, anyone may
   reveal it. This ties the owner key those keys give to the address `to`. The earliest commitment revealed holds the binding. A
   copier who sees the revealed keys can only commit later, so cannot bind over the owner.
4. **`exit(owner, notes)`**: once a binding is `BIND_SETTLE` (1 day) old, each note is proven: its opening is in the frozen note
   tree at its position, and its nullifier is absent from the frozen nullifier tree (the record just below it points past it). It
   pays shares at the frozen pool's rate, with no fee, scaled by `exodusHeld`. The wallet sends at most 5 notes per call
   (`EXITS_PER_CALL`; the code comment gives about 2.7M gas per note).

What `bind` reveals: the bind key and the nullifier key, which are one pair per seed and the same on every V2 deployment. The spend
secret is never revealed. Anyone can then derive that seed's nullifiers on every deployment. The wallet commits on every
deployment before it binds on any (`exodus_commit_calls`).

Accepted trade-offs recorded in the audit guide: until the first block lands, a single forced entry lets anyone freeze the chain after
30 days (mitigation: land the first block within days). And an entry no block can read, if re-posted after each pass within a month,
ends the chain in an exodus instead of a stall.

### 7.7 Governance: who can do what

The ops multisig has exactly four powers (`TacitBlocksV2.sol`, header comment and audit guide invariant 8):

| Power | Limits |
|---|---|
| `setCaps` | At most once per hour. Deposits only. |
| `scheduleDrop` / `cancelDrop` / `drop` | Takes effect after `DROP_DELAY` (7 days). The verifier set never grows and one verifier always stays. The first (hash) leg can be dropped only from a retired chain that is `stuck` (no landing for `skipWait + 1 day`, 8 days on a first stall, with the oldest unreached entry overdue throughout). A landing cancels a scheduled drop of that leg. |
| `retire(next)` | Once. Stops deposits. Blocks, exits and moves go on. |
| `switchTac` | Once. For a bridge exploit that inflates TAC. Mints exactly what the chain owes in TAC (its TAC notes and its unwithdrawn TAC credits) to `SWITCHED_TAC`, a fixed Solady token made by CREATE2 under a salt set at deployment. The old TAC stays locked. The TAC cap does not bound the amount (credits count against no cap): the run book sets the cap to zero first and pays every TAC credit in old TAC before it. Must be sent privately. |

It **cannot** add a verifier, move funds, change what a block may do, or change a binding or an exit. No governance call moves a
balance (fuzzed; Halmos for access and for `scheduleDrop`, `cancelDrop`, `setCaps`, `retire`).

**The roles in one table:**

| Actor | Can | Cannot |
|---|---|---|
| Leader | Pick which spends go in a block; delay blocks by up to the window; earn tips | Steal funds, forge a block, read keys or secrets, hold a forced entry past its delay (except by the three-pass escape) |
| Anyone | Land a block after the window or when an entry is overdue; `force`; `reclaim`; `withdraw`; `drop` after a schedule; run the exodus | |
| Owner of a note | Spend, force, reclaim, exit | Move another's notes |
| Ops multisig | The four powers above | Everything else |
| Prover (any) | Build a block | Land one the verifiers reject |

**Can a leader censor?** In the short run, a leader can decline to include a spend. The remedy is `force`: after `FORCE_DELAY`
every block must reach the entry (16 overdue entries per block at most). A leader can avoid it only by halting the chain, and the contract bounds that: three escapes (7,
14 and 28 days), each in public, then the exodus opens. So censorship costs the leader a halted chain, it does not silently
exclude a user. Landing a block still needs both legs' provers, so "anyone may land" is only as real as access to provers.

### 7.8 Migration and successor moves

A spend's exit slot may be a **move** to a successor chain (`Dest::Move`). The block publishes only each move's **item**
(`SHA-256("tacit-v2-migrate" ‖ successor ‖ asset ‖ note ‖ value)`, 52 bytes with the successor address) and each successor's total
per asset (96 bytes). The contract credits each successor its total in `owed` and records `migrationsOf(height)` and
`migrated(height, to, asset)`. The successor can later make notes up to that total from that block, once shown a list with the
recorded hash. This lets V2 retire to a later chain without users giving up privacy: a proof system can be dropped or replaced and
notes cross privately. After `retire`, the chain records the successor so wallets can name it. A deposit box at the successor is the
alternative route.

### 7.9 Calldata and gas, in one place

| Item | Figure | How measured |
|---|---|---|
| Memo | 1,152 bytes of calldata each | Constant `MEMO_LEN` |
| Landing of 16 forced entries (32 memos) | 45,924 bytes, 678,156 gas by the calldata formula, about 590K of it the memos; EIP-7623 floor 1,716,390 | `forge test --match-test test_aLandingOfSixteenHeavyForcedEntriesFitsOneTransaction -vv`, run for this guide |
| `land` execution, stub verifiers, same 16 heavy entries | 1,200,734 | Same test |
| `land` for a normal block | 466,521 to 673,257 | Mainnet, blocks 1 to 15 (gas used by each landing transaction) |
| Ziren three settlement transactions | 19,956,664 to 20,006,428 (`begin` about 11.65M, then about 2.97M to 3.01M and 5.34M) | Mainnet, blocks 1, 14 and 15; 19,951,281 on local Anvil before deployment |
| SP1 Groth16 check | 258,489 (real proof) or 214,205 (Praxis sample) | Runbook; the same test's log |
| Whole block | 20.5M to 20.7M gas over four transactions | Mainnet, blocks 1, 14 and 15 |

**Where to read the code:** `src/TacitBlocksV2.sol`, `src/TacitSeatsV2.sol`, `src/TacitV2Boxes.sol`, `src/TacitV2Zap.sol`,
`src/TacitV2Hasher.sol`, `script/DeployTacitBlocksV2.s.sol` (checks code hashes and every immutable after deploy),
`docs/V2-AUDIT-GUIDE.md` section 4 (the invariants).

---

## 8. How to run and test it

Toolchains: Foundry (the audit guide says tested with `forge 1.5.1-stable`; the formal-verification results used forge 1.10.1),
solc 0.8.39 (from `foundry.toml`), Rust stable, Node 20 or later. The zkVM legs need SP1 6.10 and Ziren's guest toolchain at `d991994c` (the host SDK is our fork at `c7e7058`) on Linux x86-64.

### Contracts

```sh
cd contracts/starfish
forge build
forge test --no-match-path '*Fork*'           # offline
forge test --match-path '*Fork*' --fork-url <mainnet archive RPC>
```

The audit guide records, at its commit, 244 tests in 25 suites passing and 12 fork tests in 2 suites passing. These counts
were not rerun for this guide (only the one gas test above was). The suites: unit, fuzz, invariant, exodus (`TacitBlocksV2Exodus*.t.sol`), a replay of random blocks from the block program
(`TacitBlocksV2Replay.t.sol`), a fixture of three blocks the block program built (`TacitBlocksV2Fixture.t.sol`), gas, and the
verifiers and periphery. Larger runs: `FOUNDRY_FUZZ_RUNS`, `FOUNDRY_INVARIANT_RUNS`, `FOUNDRY_INVARIANT_DEPTH`.

### Rust crates

```sh
(cd contracts/starfish/spend  && cargo test --release)
(cd contracts/starfish/block  && cargo test --release --features testing)
(cd contracts/starfish/wallet && cargo test --release)
(cd contracts/starfish/node   && cargo test --release)
```

Long `spend` tests are `#[ignore]`: the malformed-proof fuzz, writing the 3,004-entry malformed corpus that each zkVM's `verify`
guest replays, and `security_bits`. The block crate's `fixture` test writes `test/fixtures/tacit-blocks-v2.json`, which the forge
fixture suite lands, so a drift on either side breaks one of them.

### The fuzz and invariant campaign

`fv/adversarial/` holds a handler that lets the caller choose every verifier answer, every block word and list, the exodus state
bytes and the hash checks. Recorded results (`fv/RESULTS.md`): 20,000 runs x 200 calls (4,000,000 calls) pass for the chain suite
(before the packed-pools change), 10,000 x 200 for boxes and the zap, and 100,000 runs each for the two legs. Run commands are in
the file. One check, solvency, fails only on forge 1.5.1 to 1.7.1 (section 9).

### Formal verification

Start with [`fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md), which explains all of it in plain words. The tool results
below are recorded in `fv/RESULTS.md`; the Lean work is in `fv/lean/`.

| Tool | What it covers | Result |
|---|---|---|
| Lean 4.19.0 (`fv/lean/`) | 833 theorems about models of the block program and the contract: funds and accounting, what a block may do, landing and liveness, trees, the spend relation and its encodings, parameter arithmetic, memos | All kernel-checked, using only Lean's three standard axioms. The models are transcribed by hand and checked against the code by differential tests, not by a refinement proof; premises are listed in `fv/lean/AXIOMS.md`, limits in `fv/lean/LIMITATIONS.md` |
| Halmos 0.3.3 | 11 checks: withdraw, deposit and reclaim solvency; SP1 leg key and gateway refusal; `land` refusing when any verifier refuses; governance access and no fund movement; withdraw never paying a dead end | 11 of 11 pass, proofs only for the functions they call. `land` past the verifier check, `exit`, `freeze`, `switchTac` are not symbolically covered: Halmos hits a SHA-256 tool bug. |
| Fuzz (forge invariants) | Solvency, caps, only-proofs-move-notes, governance, forced inclusion, deposits, withdrawals, TAC switch, boxes, zap, legs, reentrancy, exodus | Pass, with the one open solvency failure |
| Mutation | 44 mutants (25 on the chain after packed pools) | All killed |
| Kani 0.68 | Spend value balance over all values; no-double-spend insertion at stated bounds; note appends for 1+1 and 1+2 leaves; decoders never panic at fixed sizes | Pass at bounds. B1, B4, B6 (conservation, deposits, fees) are tested only: Kani ran out of memory. Full S1 sum: no result in 25 minutes. |
| cargo-fuzz | Decoders never panic | 80,332,939 inputs in 601 s, no crash |
| Proptest | The block against an independent specification | 1,800 blocks over 300 chains, 1,286 applied; all properties held |
| Apalache | Timing model bookkeeping | Passes 12 steps, weak: no exodus or stuck transitions |
| Slither | Static analysis | 0 results |
| Ziren verifier (`fv/ziren/`) | Differential vs native verifier, wire scan, mutants, fuzz, parameter recomputation | See section 6.5 |

**Not run:** Kontrol (needs the K toolchain), Certora (needs a licence key), solc's SMTChecker (no transient storage support),
Aderyn (download failed), the differential suite. Not formally covered: S1's ownership and nullifier derivation (tested by 13 bad
witnesses, not proven), FRI/STARK soundness, Poseidon2's own constraints, symbolic `land`, `exit`, `freeze`, `switchTac`.

### End to end

```sh
node tests/starfish-leader-units.test.mjs
(cd contracts/starfish/node && cargo build --features sham --bins --examples) && (cd contracts/starfish && forge build)
node tests/starfish-leader-anvil.mjs        # local anvil, stand-in proofs, 9 blocks
```

`e2e/README.md` records how real blocks were proven by both zkVMs and landed with both real verifiers on a local Osaka node that
enforces the 16,777,216-gas transaction cap. Those scripts need the zkVM toolchains, OPSuccinct and a large CPU or GPU prover.

### Pins

```sh
contracts/starfish/programs/pins.sh sp1      # rebuild and compare against pins.json
contracts/starfish/programs/pins.sh ziren
forge script script/DeployTacitBlocksV2.s.sol --sig 'codePins()'
```

`--write` records new values. See the runbook for the order (freeze, pins, Ziren entry, fork rehearsal, deploy, leader, first block).

---

## 9. Status and open items

Where a thing is unfinished or unverified, it says so.

**Recorded for the 2026-12-09 build, before deployment.** The pins below were superseded at deployment on 2026-12-10 by those in
[`pins.json`](../contracts/starfish/programs/pins.json); the method and the verifier results carry over.
- The Poseidon2 30-round change passed an independent check (6.1). Its constants are in the fork, not in this repository.
- **Pins.** Both legs reproduced on two separate machines from the committed sources with the fork. SP1's ELF SHA-256
  (`efcce84a...ed2842`) and program key (`0x006dcdbb...9f6d`) equal the pins. Ziren's ELF SHA-256 (`afdcbb65...b435`) is unchanged and its
  **program key is now `0x00c2ea52047ddec53a48a279ccfd3a1a626c68e1c080c778d4c8052a615fa1e7`** (unchanged when recomputed at fork
  commit `c7e7058` with Q6, published at `github.com/z0r0z/Ziren` branch `p2-rounds`; `pins.json` records it and the host's `Cargo.toml`
  depends on that rev). The previous key `0x00afefab...1292` belongs to the build before the Poseidon2 change. `pins.sh ziren` and `pins.sh sp1` were rerun on a second, physically different machine from the committed state and both report
  "matches pins.json".
- Key map and root: 41,910 keys, root in 6.2.
- **Regenerated verifier** (30-round Poseidon2, Q6): accepts a complete real Ziren shrink proof in 3 transactions on local Anvil with the
  transaction cap enforced, total 19,951,281 gas (`begin` 11,641,140, `step0` 2,960,100, `step1` 5,350,041; +1.04% over 19,746,216).
  Entry code hash `0xcb04bb9a489b4ab750707177b9fee0a3a388514927cf98f80e08da4e7d6fee06` (13,338 bytes) is in `pins.json`, with
  `test/fixtures/ziren-streaming-entry.hex` rebuilt.
- **Verification of that verifier.** Mutation over all 542 sites with the extended corpus: 510 killed, 3 not compiling, 29 survivors, all
  accounted for: gaps in the tamper corpus (Merkle loops for the 41- and 30-query rounds, call offset, length and carried-state guards),
  now killed by added tampers; the final-polynomial checks (Yul lines 716, 718, 728), which cannot be reached by tampering a real proof
  because coefficients and query points enter the Fiat-Shamir transcript first, separated by fault injection after the transcript (shows
  the checks are live, does not prove a transcript-consistent forgery impossible); 21 `returndatasize` and header guards separated by a
  forwarding stub; one equivalent mutant (369); four that compile to identical bytecode (53, 149, 233, 394). Differential against Ziren's
  native verifier: 1,515 cases, 47 disagreements (45 nonzero `local_cumulative_sum`, 2 nonzero WHIR-only slots), all on-chain refuses and
  native accepts (the hardening), with the comparator computing the hardening predicate independently: 0 unexpected, 0 cases of on-chain
  accepts and native refuses, wire check refused 40 of 40. Wire scan over all 61,248 wire bytes: 40 accepted flips, all with the same state
  but the running hash, all ending `verified` (previous build: 51 of 60,864). Stream fuzz: 550 sequences, 6,600 transactions, 423
  verified, 0 violations. `params.py` at Q6: weakest component 145.00 bits, union of 27 components 142.02.
- **Not run on this build:** two tests that need a file no generator produces (`testSavedFullShrinkWhirComponent`,
  `testSavedPackedWhirComponentParity`); Halmos on the new Yul; a second rebuild to confirm the entry code hash is reproducible; a build
  without the `begin` hardening to isolate the gas change; Q6 fixtures for some starfish tests. Nothing on chain ties the Ziren
  entry to the program key (the entry exposes no key).

**At deployment (2026-12-10).** Both legs were rebuilt on the prover machine and matched every pin, a mainnet-fork rehearsal of the
deploy passed, and `code.ziren_kernels_hash` was recorded. The deployed Ziren entry's code hash equals `ziren.entry_codehash`
(`0xebdaade5...864c`), and the eight Solidity contracts are source-verified on Sourcify.

**Packed-pools solvency invariant: a forge artifact on 1.5.1 to 1.7.1 (mechanism not identified)**
- The solvency invariant fails for fixed seeds under **forge 1.5.1** and passes under **forge 1.10.0**, deterministically per seed and version:
  seeds `0x101` (current head) and `0x1` (old commit `48cff73de`) FAIL on 1.5.1 and PASS on 1.10.0. Replays of the saved calls never fail.
  More runs: forge 1.10.0 passes 30 of 30 fresh seeds and kills 25 of 25 mutants; 1.8.0 or later never failed; 1.5.1 fails 3 of 3 seeds and passes the same
  seeds with `--isolate`; 1.7.1 fails. The mechanism inside forge is **not identified**, so a contract path is excluded only by the absence of any failure on
  1.8.0 or later. Fuzz on forge 1.8.0 or later.
- Record the forge version next to every fuzz result. `fv/RESULTS.md` says forge 1.10.1 for its runs; the audit guide says 1.5.1 was
  the tested version, so its recorded pass counts (244 tests) came from the version that fails this seed. The audit guide's "six of six
  fixed seeds pass" is superseded.

**Prover performance**
- Step 5 of the Ziren recursion for the Q6 shrink took about 44 minutes at 96 threads and 18.5 GiB (measured on the regeneration run), about twice
  the earlier 22 to 24 minutes. The cause is unknown. The thread-contention guess was wrong: more threads were faster. The runbook's
  10 to 11 minute figure predates it.

**Post-quantum limits (exact)**
- The SP1 leg, the wallet-signature sign-in, the exodus payout addresses, box signatures and the secp256k1 half of memos are
  classical (section 3.10). Spend proof security (32 queries) is about 113.5 bits under DKT26 with the 20 grinding bits credited
  (about 95.8 with no credit) and 96.6 under BCIKS20, with 128 conjectured: classical figures. No quantum figure is recorded for
  it. (109 and 89.8 are the same calculator at 30 queries, the setting before.)
- The Poseidon2 digest's quantum collision resistance is about 83 bits by the textbook count, for an ideal 8-element hash; this is a
  benchmark, not a proven level for the fixed Poseidon2.
- The Ziren leg has no proven end-to-end quantum security level, no NIST category, and no certified query bound; see section 3.10
  and `docs/QUANTUM-STATUS.md` for the open obligations (whole-tree quantum extraction, recursion composition census, quantum
  Fiat-Shamir for the duplex, a PRG hybrid for the masks).

**Verification and audit**
- The outside audit of the contracts and the recursion route is in progress (PR #267). The recursion circuit is reviewed internally,
  not audited by outsiders.
- Formal verification is partial: see section 8 and `fv/OVERVIEW.md`. Open items there: bounded or tested-only properties B1, B4, B6; symbolic coverage
  of `land`, `exit`, `freeze`, `switchTac`; a stronger timing model; Kontrol and Certora not run; the generated Ziren verifier not
  proven.
- The Ziren leg's pins reproduced on two separate machines (see Pins above), but only with the fork build, not with `pins.sh` as committed.

**Other**
- Wallet in a browser: the bindings compile to WebAssembly but have not run there (`docs/TACITBLOCKS-V2.md`, "Still open"). The wallet
  UI is out of scope.
- Real multi-shard proving times on a GPU for Ziren are not recorded (it needs Docker).
- With CPU provers, the leader's 600 s exclusive window never applies (runbook).
- `TacitBlocksV2.land` needs both provers: "anyone may land" depends on access to them.

---

## 10. Where the documents and the code disagree

- `fv/RESULTS.md` ("a second campaign passes") and the audit guide ("six of six fixed seeds pass") are superseded: the failure follows the forge version (1.5.1 fails, 1.10.0 passes), section 9.
- Ziren verifier figures (140 of 140 mutants, 0 disagreements in 1,514 cases, 51 of 60,864 wire flips) belong to the previous build. `fv/RESULTS.md` and the audit guide now label them so and give the regenerated build's figures.
- The key map had 41,911 keys before and has 41,910 now; the difference is unexplained.
- `docs/TacitV2.md` says "the tuned Ziren verifier brings a block down to about 18.5M" and about 19.5M for the three Ziren
  transactions. The audit guide gives 19,746,216 (Q6) and 19,563,178 (previous default). Mainnet blocks measure 19,956,664 to
  20,006,428 for the three Ziren transactions (section 7.9), which supersedes both.
- `docs/TacitV2.md` says an exit's proof "checks only those two" and shows "about 20M gas in four transactions". The gas test
  shows `land` execution with stub verifiers at 1,200,734 gas for 16 of the heaviest forced entries, above the "0.4M to 0.8M"
  the guide gives for ordinary blocks. Both are correct for what they measure.
- The SP1 check is 258,489 gas in the runbook and 214,205 in the gas test: different proofs.
- `docs/STARFISH-V2.md` is marked superseded: its proof options and its Pedersen-free commitment story are the early plan, not what
  was built. It still says the live chain's Halo2 and KZG proofs are the V1 baseline, which is right.
- The relationship between the legs: the design intent (spec, `docs/TacitV2.md`) calls SP1 a bridge to be dropped later. The code
  requires both legs on every block and has no fallback or either-one mode. This guide states the code.
- The audit guide gives the forced payload cap as 124 KiB. The code is 126,976 bytes, which is exactly 124 KiB.
- The audit guide and `fv/RESULTS.md` differ on forge versions (1.5.1 and 1.10.1). Both are recorded as used.

---

## 11. Glossary

| Term | Meaning |
|---|---|
| Anchor | The note-tree root a spend proves its inputs against. |
| Block | A batch of spends and deposits applied together, proven by one proof per leg. |
| Bind key | A secret revealed only by the exodus. It cannot spend. |
| Commitment | A hash that fixes a value without revealing it. A note's leaf is a commitment. |
| Exodus | The last-resort exit after a 30-day stall: freeze, commit, bind, exit, using hashes only. |
| FRI | A hash-based protocol that checks a committed polynomial is close to low degree. |
| Forced entry | A spend posted on Ethereum by its owner that every block must include once overdue. |
| Groth16 | A small pairing-based proof system. Cheap on Ethereum, not post-quantum. |
| Johnson `m` | A parameter in WHIR's soundness analysis; higher gives more security per query. |
| KoalaBear | A 31-bit prime field (2^31 - 2^24 + 1) used for the proofs. |
| Leg | One zkVM's proof and its on-chain check. |
| Leader | The party whose turn it is to land blocks. It builds and pays for the block and keeps tips. |
| ML-KEM-768 | NIST's post-quantum key-encapsulation standard (FIPS 203). |
| Note | A private claim on shares of one asset's pool. |
| Nullifier | A value revealed when a note is spent, so the chain can refuse a second spend. |
| Nullifier key | The hash of the spend secret. Names a wallet's nullifiers. |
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
| Starfish | The project's codename for V2. Directories and the branch use it. |
| Streaming verifier | A verifier whose work is spread over several transactions to fit the gas cap. |
| Tip | The part of a spend's fee above the least fee, paid to the leader. |
| WHIR | A hash-based proximity test in the FRI family with fewer queries and a cheaper verifier. |
| Wrap | Converting a proof to a different proof system (SP1's Groth16 wrap). |
| zkVM | A virtual machine whose execution can be proven. |
| Ziren | ZKM's zkVM, the hash-based leg. |

---

## 12. Reading order

The five files to read first:

1. `docs/TacitV2.md`: the public overview, short.
2. `contracts/starfish/SOUNDNESS.md`: what breaks if each part alone is wrong.
3. `contracts/starfish/spend/src/lib.rs`: the spend relation, with its top-of-file comment.
4. `contracts/starfish/block/src/lib.rs`: the block program and the 18 words.
5. `contracts/starfish/src/TacitBlocksV2.sol`: `land`, `force`, the exodus and governance.

Then, to go deep:

- `docs/V2-AUDIT-GUIDE.md`: scope, invariants, attacker models, known issues.
- `docs/TACITBLOCKS-V2.md`: the full specification (long).
- `contracts/starfish/wallet/src/keys.rs`, `memo.rs`, `wallet.rs`, `exodus.rs`: keys, memos, scanning, the exodus calls.
- `contracts/starfish/src/ZirenBlockVerifier.sol`, `SP1BlockVerifier.sol`, `programs/pins.sh`: the verifier set and pins.
- `contracts/starfish/e2e/README.md` and `prove-ziren-rec-leg.sh`: how real proofs were produced and landed.
- `contracts/starfish/fv/OVERVIEW.md`, then `fv/RESULTS.md` and `fv/ziren/params.py`: what was proven, fuzzed and not run.
- `docs/V2-DEPLOY-RUNBOOK.md`: the order of the release.
- `docs/EVM-POOL.md` and `docs/STEALTH-WITHDRAW.md`: V1's pay pool and stealth exits, background only (not read in detail for this guide).
