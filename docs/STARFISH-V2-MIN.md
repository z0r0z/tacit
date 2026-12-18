# Starfish staging ground: pay pool v2 for ETH and TAC (scope, draft 2)

> **Historical scope draft (2026-12-07).** V2 is live since 2026-12-10; the current design is [`TACITBLOCKS-V2.md`](TACITBLOCKS-V2.md)
> and every V2 document is listed in [`V2-START-HERE.md`](V2-START-HERE.md).

Draft for the core team, 2026-12-07. Facts are checked against `origin/main` and mainnet as marked; everything else is proposal.
Companion to `STARFISH-V2.md`. Code: `contracts/starfish/` (local branch `starfish-spec`).

## What it is

A new place on Ethereum to deposit ETH and TAC, and to move existing deposits into, that is also a working mixer: deposit
any amount, send privately, withdraw through a relayer. It is the live pay pool (`TacitEvmPool`) with the smallest change
that removes BN254: the proof becomes opaque bytes for a hash-based verifier. When a fuller Tacit system is ready (more
assets, the V2 chain), holders move again the same way they move in.

## Contracts (35 tests pass, 2026-12-07)

| Contract | What | Change from what is live |
|---|---|---|
| `StarfishPool` | One asset per pool: notes, transfers with change, deposit and withdraw in one relation | `transact()` and `_settle()` are the live pay pool's, except the proof is `bytes` and the 11 public inputs are 32-byte words (no BN254 field); the empty root is a constructor input; plus the verifier set and retirement below |
| `StarfishBoxes` | Deposit boxes: an address per deposit intent that anything can pay with a plain transfer; anyone completes it into the pool with the owner's proof, or it refunds after the deadline | The live router's deposit boxes, on their own |
| `StarfishPoolFactory` | Opens the pool and boxes for any asset (ETH is `address(0)`), one pool per asset | New, about 50 lines |

**Verifier set.** Each pool is fixed at deployment to one to four verifiers. Governance picks the live one and may retire one
for good; it can never point the pool at other code. With no governance address the first verifier is fixed forever.

**Retirement.** Governance may name a successor once; from then on the pool refuses deposits, and withdrawals and transfers
stay open.

**Why one pool per asset.** It is the smallest change to the live code. A single contract holding every asset would carry
the same logic and the same exposure to a forged proof, but needs per-asset accounting added to keep one odd token from
touching the others; it also adds no privacy, because assets do not convert inside the pool. The app shows ETH and TAC as
one place.

## Ways in

- **v1 (tETH and TAC):** v1's deployed exit recipes run calls from a one-time escrow (`activateExit`, selector
  `0x1699fd5b`, in the mainnet router's code), so an exit can deposit straight into the pool in the same transaction.
  The pool hides which v1 note left; the amount is public.
- **Tornado Cash (ETH):** a Tornado withdrawal pays a deposit box address; anyone then completes it into the pool, or it
  refunds after its deadline. Tornado's contracts need no change.
- **The tacit chain (TAC):** exit, then deposit (directly or through a box).
- **A wallet or an exchange:** deposit directly, or pay a box.

## Ways out

Withdraw to any address. To move into a successor, withdraw into the successor's own deposit box: nothing more is needed
in this pool.

## ERC-20s

Any ERC-20 gets its own pool from the factory. Not supported: rebasing tokens (use the wrapped form, e.g. wstETH) and
fee-on-transfer tokens (refused at deposit).

## Still needed before anything goes live

1. **The relation in a hash-based proof system** (the same 2-in/2-out statement as `dapp/circuits/evm-pool/transact.circom`)
   and the client prover. Waits on T2.
2. **The hash-based verifier** for it on Ethereum, audited. Waits on T2.
3. **The empty-tree root** under the relation's hash, a constructor input.
4. **App:** deposit and move-in flows (v1 exit recipe, Tornado box), relayers.

## Risks

- **Gas:** each transaction checks its own proof on-chain, likely a few million gas per withdrawal (T2 measures it): fine
  for large notes, costly for small payments. The V2 chain later spreads the cost over a block.
- **The verifier and the relation** carry the security; the pool code is the reviewed live design.
- **Tornado's funds** include proceeds of large hacks. A direct path from Tornado brings them into the anonymity set and
  points them at us. The association-set model the app already has (deposits reviewed before they join the set, a public
  exit otherwise) is an option for that path; get legal advice before promoting it.

## What T2 research found (2026-12-07)

From a research pass with sources (published measurements unless marked):

- **Hash-based proof checks on Ethereum cost about 6–14M gas per proof today.** StarkWare SHARP: 6.1M over 12 transactions (read
  from mainnet 12-06). ZKM Ziren (KoalaBear, WHIR, Keccak): 13.7M in one transaction, measured by ZKM, draft. EF sol-whir-p3 LeanVM
  terminal verifier: 10.7M, unaudited, contracts over the 24 KB size limit. For a pool that checks a proof per transaction, that is
  roughly 20–50 times a Tornado withdrawal.
- **leanPCS** (draft EIP, binary field GF(2^128), Keccak) would bring a proof check to about 32k gas, but it is not scheduled for
  any fork; Vitalik (12-04) says next year is possible.
- **Client proofs that are zero-knowledge:** Plonky3 with `HidingFriPcs` (audited toolkit, ZK mode little exercised, no published
  ZK-mode or phone numbers) and the EF lean stack / ProveKit (ZK, runs on phones today, 2.6 MB proofs, prototype). Not
  zero-knowledge: SP1 STARKs, Stwo. Plonky2 is archived; RISC Zero is slow with fresh critical fixes.
- **The EF chose Keccak-256** for Ethereum's hash-based cryptography and flagged attacks on reduced-round Poseidon (11-24).

What this means for the staging pool:

1. **One hash for every verifier in the set.** The note tree is shared state, so every verifier the pool may switch to must prove
   the same relation with the same hash. Keccak-256 for leaves, tree and nullifiers works in any proof system, is what the EF
   picked, is cheap in the EVM, and is what leanPCS uses. It is costlier to prove than Poseidon2 (EF prototype: a depth-32 Keccak
   Merkle path in about 1.7 s on an M4 Max).
2. **Gas per withdrawal is the open cost question.** At today's 6–14M gas a proof, each withdrawal is expensive until leanPCS
   (about 32k) or until proofs are batched. The fixed verifier set lets the pool start on one verifier and switch when a cheaper
   one exists, as long as the relation and hash stay the same.

## T2 first measurements (2026-12-07, Vast box: AMD EPYC 7713, 26 cores)

Plonky3 `0d80373` (2026-10-26), `prove_prime_field_31` example, KoalaBear, its default parameters (conjectured 100-bit;
**proven only 57-59 bits**), not zero-knowledge:

| Proven | Commitments | Prove | Verify | Proof |
|---|---|---|---|---|
| 512 Poseidon2 permutations | Poseidon2, FRI | 118 ms | 77 ms | 525 KB |
| 512 Poseidon2 permutations | Keccak, FRI | 81 ms | 66 ms | 526 KB |
| 512 Poseidon2 permutations | Keccak, STIR | 195 ms | 66 ms | 414 KB |
| 42 Keccak-f permutations | Keccak, FRI | 290 ms | 14 ms | 1.07 MB |
| 42 Keccak-f permutations | Keccak, STIR | 381 ms | 15 ms | 1.04 MB |

Read so far:

- **Client proving time is not the problem.** A spend's ~74 hashes is a fraction of these runs: well under a second on this
  server, seconds on a laptop (to measure).
- **Keccak costs about 40 times Poseidon2 per hash to prove** (about 7 ms against 0.16 ms here). The pool never hashes the tree
  on-chain (insertion is proven inside the proof), so a Keccak tree buys verifier-set uniformity and the EF's choice, not gas.
- **Raw proofs are far too big to check on Ethereum per transaction** (0.4-1 MB, before raising proven security to 100+ bits).
  A deployment needs production parameters plus a final compression step: the user's zero-knowledge proof wrapped, by the
  relayer for example, into a small proof with Keccak commitments, the 100-180 KB, 10-14M gas class the research measured.
  The wrapper does not need to be zero-knowledge, since it only sees the user's proof.

### Security sweep (same box, 512 Poseidon2 permutations, Keccak commitments, FRI)

| Blowup | Target | Prove | Proof | Proven | Conjectured |
|---|---|---|---|---|---|
| 2 | 100 | 78 ms | 526 KB | 57 bits | 100 bits |
| 2 | 120 | 72 ms | 642 KB | 67 bits | 113 bits |
| 4 | 120 | 84 ms | 348 KB | 68 bits | 113 bits |
| 8 | 120 | 88 ms | 250 KB | 69 bits | 112 bits |
| 16 | 120 | refused: the challenge field is too small for the target | | | |

- **Proven security tops out near 69 bits** with KoalaBear's quartic extension, whatever the queries or blowup. 100+ proven
  bits needs a bigger extension (quintic or octic) or WHIR with Johnson-bound parameters (the research found WHIR over
  KoalaBear quintic at 100 provable bits). That is a requirement on the chosen stack, not a tuning knob.
- **A larger blowup shrinks proofs at almost no prove-time cost** (526 KB to 250 KB for the same work).
- **ProveKit:** compiling the Keccak toy spend (74 Keccak hashes) to its constraint system ran 24+ minutes single-threaded at
  8 GB without finishing. Keccak inside a client circuit is a poor fit there; a Poseidon2 tree is the realistic choice for
  phone proving, which makes the "one hash for every verifier" rule a choice between Poseidon2 (cheap to prove, field-bound)
  and Keccak (universal, about 40 times costlier to prove).

### ProveKit, the full toy spend with a Poseidon2 tree (same box)

ProveKit `893f6d5` (2026-11-12), Noir circuit: two depth-32 Poseidon2 paths, ten more hashes, the value balance;
zero-knowledge on (hiding witness), Keccak commitments:

| Step | Time | Peak memory | Size |
|---|---|---|---|
| prepare (once per circuit) | 15.0 s | 291 MB | prover key 658 KB, verifier key 489 KB |
| prove | **0.27 s** | **65 MB** | proof **348 KB** |
| verify | 0.08 s | 44 MB | |

A whole private spend proves in a quarter of a second on a server core budget with 65 MB of memory, which is phone
territory. The 348 KB proof is too big to check on Ethereum one by one, which is fine in the block design: the block
prover checks it and only the block proof goes on-chain. Not yet measured: phone and browser timings, ProveKit's proven
security level, and the on-chain gas of a block proof (the research figures stand: 6-14M today).

## Later: the V2 chain

The rollup scope of draft 1 (many assets in one crowd, fees in TAC, the migrate step from the tacit chain, a block proof
on Ethereum) stays the next step after the staging ground, with z's decisions recorded: a TAC input pays every spend's
fee, and ETH notes are plain values.

## Decided

- **Governance is the ops multisig** (z, 2026-12-07). `script/DeployStarfish.s.sol` reads it from `contracts/deployments/1.json` (`engineAdmin`) and never types it; on mainnet it also checks the address is the 45-byte multisig clone. A simulated run on a mainnet fork deployed the factory and both pools with it as governance.
- **No association set for the Tornado path for now** (z, 2026-12-07), with the risk above on record.
