# Quantum status of Tacit V2 (plain English)

Status as of 9 December 2026. Two independent external reviews and our own follow-up are behind this page. This page says what
V2 can and cannot claim about quantum computers. It does not certify anything.

## What we can and cannot claim

**Recommended public wording.**

> V2 block proofs on the Ziren leg are hash-based, with no known quantum attack. Their parameters are chosen for a stated target
> under named assumptions, and a complete quantum security proof does not exist yet. Note memos are hybrid ML-KEM-768 and
> secp256k1, so reading one takes breaking both.

**We do not claim, and no document should say:**

- that V2 is "proven post-quantum" or has a proven quantum security level;
- that V2 has a NIST security category;
- that V2 is "as secure as ML-KEM-768";
- that the whole of V2, or every proof family, has at least 112 raw bits: the independently summed identified-event probabilities (round-2 review, no grinding credit) are 111.51 for a core shard, 111.51 for the native global proof, 111.51 for normalize/ordinary recursion, 111.35 for the root/step 4 and 110.87 for the private step 3, 113.59 for compact step 5 (conditional), and four interface terms are not yet charged; each single query, fold and mix term is at least 112 raw under DKT26, which is a different statement;
- that every compact component has 145 bits (the corrected batching certificate gives 141.99 at 544 stripes with the exact grinding credit);
- a number such as "128 quantum bits" or "2^45.6 quantum queries" for the proof system.
- that every proof in V2 reaches the 112-bit raw floor of the block-proof schedules: the client spend proof (the forced-spend path) is 113 bits under DKT26 including 20 bits of query-grinding work credit (about 93 bits raw, without grinding; 112 under DKT26 with grinding counted only), 96.6 under BCIKS20, with 128 conjectured; the grind is classical work credit and this is not a quantum figure. A forced spend must fit one mempool transaction (a proof is about 120.5 KB, 122.6 KB the largest measured), which caps its query count (32), so it is stated as is.

**Why.** Neither review found an attack on an accepted block or a recoverable witness. They found that the proof of the claim is
incomplete: the number that was circulating is arithmetic under assumptions nobody has proved, and a few of those assumptions
were stated wrongly. The sections below say which, and what we checked in our own code.

## What the reviews established

- **The challenge field is a degree-5 extension** of KoalaBear (X^5 + X^2 - 1, about 154.94 bits), never degree 4. Checked:
  `contracts/starfish/fv/ziren/extract_arith.py` tests that polynomial's irreducibility, and the Ziren verifier's arithmetic is
  the same degree-5 field. Any older text that says four is stale.
- **The "about 2^45.6 queries" figure is a reproduction, not a result.** It follows from the original ledger's model: an assumed
  compiler loss of `80 Q^2` times each round's error, a union over proof nodes at the same query budget, and nominal hash terms.
  Both reviews reproduce the arithmetic. Neither certifies it, because it rests on the open items in the table below. Swapping in
  one published constant gives about 2^44.6 and is still not a certificate.
- **The "hash limit of 2^72.4" was misattributed.** That row of the ledger also contained a randomness term. The nominal hash term
  alone (`152 Q^3 / p^8`, with `p` the base field order) reaches probability 1/2 at log2 Q = 79.89 (66.89 at 2^-40). The correction
  does not change the 45.6 reproduction, whose limit comes from the round errors.
- **Release build.** Both the proof-system Merkle compressor and Tacit's application hash (owner, leaf, nullifier, note tree, exodus hasher) now use the feed-forward form `prefix8(P(x)+x)` with `x = L || R`; the raw form discussed here is the earlier design, kept to explain the choice.
- **A1, restated.** The ledger assumed the Poseidon2 hash behaves like independent random oracles in three modes. The raw
  two-to-one compressor is `C(L,R) = prefix8(P(L || R))`: the permutation `P` over 16 field elements, then keep the first 8
  (`TruncatedPermutation` in Plonky3's `symmetric/src/compression.rs`; our recursion circuit's `poseidon2_compress_v2` does the
  same). Anyone who can run `P` backwards can pick a digest and get a preimage with one inverse call, and two different
  preimages (a collision) with two. That holds even for an ideal permutation, so the compressor is not collision-resistant as a
  stand-alone function and more rounds do not change it. **This is not a forgery on the Merkle tree:** the children of a node must
  themselves be reachable subtree roots of real leaves, and the inverse trick does not supply that. The correct assumption is
  therefore **whole-tree quantum extractability**: the complete prehashed tree (leaf hashing, openings and the shared duplex)
  can be extracted from a quantum adversary. A classical theorem of that shape exists for a specified construction (ePrint
  2026/089); the quantum counterpart is not proved, and no finite constant for the ledger's `c Q^3 / p^8` term can be derived from
  the cited results.
- **A2, restated.** Quantum recursive composition does exist (CDHZ26, ePrint 2025/2166, Theorem 10.6), but it charges extra
  oracle queries for each extractor and verifier, factors of two at each composition, and commutativity errors for the shared
  oracle. The ledger's rule that recursion depth adds no growth is not supported by it. We have not read that theorem ourselves;
  this is the reviewers' account.
- **Q6 batching, corrected.** For the final WHIR stage the earlier scripts printed 145.00 / 142.02 (weakest / union) and, with
  grinding at half credit, 131.00 / 128.02. The pinned scoring function (`batching_credit_bits` in `crates/pcs/src/whir/jagged.rs`:
  the batching term's raw bits, floored, plus the exact grinding credit) puts the weakest component at 114.2 raw bits at 21
  stacking-height bits and 544 stripes, so **141.99** with the 28-bit grind credited in full (27.989) and **127.99** with it at
  half credit; the earlier figures are superseded. The union over all components was not recomputed. Under no grinding credit the
  batching row is 114.01 raw (8-column union), or 117.01 raw in the interleaved form of Jo26, which is a lead we have not checked.
  "Half credit for grinding" is an accounting convention, not a theorem.
- **Where we are with no grinding credit.** In the pinned build (`9dad0989`, see `contracts/starfish/programs/pins.json`) every
  query phase and every folding step of the compact schedule is solved to at least **112 raw bits** with no grinding credit, which
  is b = 48 in the reviewers' `T = 2b + 16` convention. The batching term at the 544-stripe cap is also above 112 raw before any
  grind, and the final mix is 119.52 raw bits. Unit tests in `crates/pcs/src/whir/zk.rs` hold these in place
  (`the_zk_compact_schedule_is_at_the_zero_credit_floor`, `the_batching_term_is_sized_for_the_stripe_cap`,
  `the_final_mix_meets_the_target`). The sources these figures come from (`crates/pcs/src/whir/`, `crates/pcs/src/shrink/`,
  `crates/primitives/`, `crates/prover/src/shrink/`, and `crates/pcs/src/params.rs`, `zk_budget.rs`, `zk_rng.rs`) are identical
  at `9dad0989` and at `df22272f0`, the commit the round-2 review measured. The round-2 review's sums over a whole proof family
  are still just under 112 (the list above), and four interface terms are not yet charged. A target of b = 64 cannot be reached
  at degree 5 whatever the query count, so it needs a larger extension.
- **Privacy.** Local masking lemmas are proved: seeded row openings, a full-rank sumcheck mask, and the out-of-domain pads. The
  pad-rank failure bound is about 2^-149 under independent ideal randomness. The real prover does not use ideal randomness: it
  expands 256-bit seeds (`random_cells` in `crates/pcs/src/whir/zk.rs` fills each block from `StdRng::from_seed`, seeds from
  `zk_rng.rs`). A quantum pseudorandom-generator assumption, and a commitment and programmed-oracle (QROM) simulation argument,
  remain. What a leader sees is each spend's public values only: root, nullifiers, output leaves, memos, asset and the deposit,
  exit and fee values (`PV_DEP`, `PV_EXIT`, `PV_FEE` in `spend/src/lib.rs`); the private note values stay inside the proof. A
  forced spend posted to Ethereum is fully public.
- **Two soundness holes were found and are fixed in the pinned build:** F1, a blind direction when the private wrapper's
  auxiliary table fills a power-of-two cube, closed by an extra pad row (`zk_stages_unchecked`, `is_power_of_two` check); F2, the
  last private mixing step, which had been budgeted at a single 1/|K|, now has a 14-bit grind before the last challenge
  (`ZK_FINAL_MIX_POW_BITS`). The final mix is 119.52 raw bits before that grind and meets the 129.5 credited target with it, so
  the grind is not what carries it past the 112 raw floor. The program keys in this repository come from that build
  (`contracts/starfish/programs/pins.json`).

## Scope of any post-quantum statement

The statement is about the Ziren leg and the hash-based parts only. It excludes, and no document should imply otherwise:

- **The SP1 leg** (Groth16 over BN254, Praxis ceremony). It is assumed dropped: governance calls `scheduleDrop(1)` and, after
  `DROP_DELAY` (7 days), anyone calls `drop()` within `DROP_GRACE` (30 days) of that time, or the drop lapses (`TacitBlocksV2.sol`; index 1 is the SP1 leg, checked in the deploy script). Until
  then both legs are required, so a quantum computer alone does not forge a block, but that is not a post-quantum guarantee for the
  SP1 half. Governance is a classical multisig.
- **Wallet-signature accounts.** A seed derived from an ECDSA signature is as strong as that key. Accounts must come from a
  passkey or a 24-word phrase to be in scope.
- **Reused deposit boxes.** Deposits are in scope only through fresh boxes or directly; a reused box exposes classical
  signatures.
- **The Ziren proof must be the zero-knowledge fork** (the recursion route), not a plain compact shrink of the block.
- **Transport.** Network observers are outside the claim unless the transport is hybrid.
- **Everything public on Ethereum** is classical: transaction signatures, exit addresses, governance.

## Open obligations

| # | Obligation | Status |
|---|---|---|
| 1 | A1: quantum extractability of the whole prehashed Merkle tree (leaf hashing, openings, shared duplex) | Open. No finite constant derived. Classical analogue exists (ePrint 2026/089, Theorem 3) |
| 2 | A2: census of recursion composition. Apply the quantum composition theorem with its query shifts, factors of two and commutativity errors to the real node graph | Open. The "no growth with depth" rule is unsupported |
| 3 | Quantum Fiat-Shamir for the overwrite duplex over the same permutation, for this multi-round protocol | Open. The closest quantum duplex result covers a three-round protocol only |
| 4 | PRG hybrid for the masks: replace ideal randomness by the seed expansion in `random_cells` | Open. Needs a quantum PRG assumption |
| 5 | Joint model for the single Poseidon2 permutation used for leaves, nodes and transcript | Open. Separate theorems do not compose by themselves |
| 6 | Commitment and QROM simulation argument for the private wrapper (unsalted commitments, shared transcript) | Open. Local masking lemmas are proved |
| 7 | Census of nodes, rounds and queries for a real block (the block's actual shard and recursion graph, every challenge's components, setup queries) | Open. Low engineering cost; no key change if instrumentation only |
| 8 | Application-key binding of regenerated artifacts: the entry, verifier and keys must bind to the intended program | Open. A deploy-time check is drafted separately; not part of this change |
| 9 | Non-WHIR rows (LogUp/GKR, zerocheck, dense reduction) for the compress root and the final stage | Upstream rounded values or not available; not regenerated |

## Optional hardening, not adopted

- **Feed-forward in the raw compressor** (add the input back before truncating) removes the inverse-permutation construction
  above. By itself it does not prove whole-tree extractability; it would be adopted only inside a specified, analysed mode.
- **A whole-tree-friendly mode**: a fully specified, domain-separated hash for nodes that a quantum extraction theorem can target.
  A rate-8 sponge would take at least two permutation calls per node.

Both change every Poseidon2 chip, every recursion circuit and every key, so they belong to a later version, not this one.

A **node and query census** (item 7) is the cheapest first step, and it should come before any parameter increase. More rounds
or wider digests alone do not close items 1 to 3.
