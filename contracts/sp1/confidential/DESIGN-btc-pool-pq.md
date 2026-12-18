# Hash-only Bitcoin pool generation (prototype)

Status: **prototype**. Built, tested and executed in the SP1 zkVM (including the swap's joint-note spends); not deployed, not indexed, and its opcode
is a prototype assignment until the DAO agrees to it. Code: `btc-pool-pq/` (relation crate `core`, guest
`program`), host `btc-pool-host/src/bin/btc_pool_pq_prove.rs`, wallet side `dapp/btc-pool-pq.js`, vectors
`tests/vectors/btc-pool-pq-vectors.json`.

## 1. What it is

A Bitcoin-native shielded pool generation whose notes contain **no elliptic-curve point**. A note's value
commitment, its spend authority and its nullifier key are SHA-256 hashes, and a spend is authorised by a
hash-based one-time signature (W-OTS) that is checked inside the zkVM and never published. Everything the
chain carries about a note is a hash, a memo the guest never reads, or a proof.

It keeps the shape of the live pool: the same carrier envelope, a body read by indexers, a depth-32 tree,
nullifiers, up to 2 inputs and 3 outputs, an optional exit to the outer Tacit layer and an optional want. A
wallet that knows one generation knows the other.

Proofs verify against the **same SP1 Groth16 key** as the live `btc-pool-prover`. Only the program vkey is
new; no ceremony is involved.

## 2. Notes

All hashes are SHA-256 with an ASCII tag prefix. No tag is a prefix of another, so two kinds of hash never
share a preimage.

| piece | formula |
|---|---|
| value commitment | `vc = H("tacit-pqpool-vc-v1" ‖ value(8, BE) ‖ blinding(32))` |
| nullifier-key tag | `nk_tag = H("tacit-pqpool-nk-v1" ‖ nk)` |
| authority (kind 1) | `auth = H("tacit-pqpool-auth-v1" ‖ 0x01 ‖ pub_seed ‖ pk_root)` |
| leaf | `leaf = H("tacit-pqpool-leaf-v1" ‖ asset ‖ vc ‖ auth ‖ nk_tag)` |
| nullifier | `nf = H("tacit-pqpool-nf-v1" ‖ leaf ‖ nk ‖ leaf_index(8, BE))` |
| signed message | `m = H("tacit-pqpool-spend-v1" ‖ body)` |
| tree node | `H(left ‖ right)`, `zeros[0] = 0³²`, depth 32 |

The value commitment is a hash, not a Pedersen commitment. That is sufficient because the relation opens
every commitment explicitly and checks conservation on the opened `u64` values in `u128`: nothing uses
homomorphism. `nk` is any 32 bytes; a hash has no aliases, so the canonical-scalar checks of a curve-based
nullifier key disappear.

The authority is the hash of a **descriptor** (`kind ‖ …`). Kind 1 is a single W-OTS key. A new kind (for
example the joint authority of §6) is added without changing the leaf.

## 3. The one-time signature

W-OTS in the tweakable-hash form of SPHINCS+-SHA2 "simple", `n = 32` bytes, `w = 16`:

- 64 message digits (the nibbles of `m`) and 3 checksum digits of `Σ(15 − d)`: 67 chains, a 2,144-byte
  signature.
- chain step `F(pub_seed, i, j, x) = SHA-256(pub_seed ‖ 0³² ‖ 0x01 ‖ i ‖ j ‖ 0x00 ‖ x)`. The first 64-byte
  block is the same for every step of one key, so its compression state is computed once and each step
  costs one SHA-256 compression.
- `sk_i = H("tacit-pqpool-sk-v1" ‖ sk_seed ‖ pub_seed ‖ i(2, BE))`,
  `pk_root = H("tacit-pqpool-pk-v1" ‖ pub_seed ‖ end_0 ‖ … ‖ end_66)`.

The relation never "verifies a signature" as a separate step: it recomputes `pk_root` from the signature
and `m`, rebuilds `auth` and the leaf, and proves the leaf is in the tree. A signature over any other body
implies a different key root and fails membership.

**One key signs one body.** Signing is deterministic, so signing the same body twice yields the same bytes
and reveals nothing. Signing two different bodies with one key gives a forger chain positions it can
combine. A wallet therefore re-broadcasts a spend that did not land with the *same* body and never rebuilds
it under the same note key. Every note has its own key, and a note is spent once, so this is the natural
discipline of a nullifier pool rather than an extra burden.

The signature travels in the prover's private witness. It never reaches the chain.

## 4. Body and public values

Opcode **`0x70`** (prototype). The body:

```
opcode(1) ‖ asset(32) ‖ h_anchor(u32 LE) ‖ bind(36) ‖ n_in(1) ‖ nf(32)·n_in ‖ n_out(1)
‖ per output: vc(32) ‖ auth(32) ‖ nk_tag(32) ‖ memo_len(u16 LE) ‖ memo
‖ has_exit(1) ‖ [exit_vout(u32 LE) ‖ Cx ‖ Cy ‖ dest_spk_hash]
‖ has_want(1) ‖ [vout(u32 LE) ‖ value(u64 LE) ‖ spk_hash]
```

`1 ≤ n_in ≤ 2`, `n_out ≤ 3`, `n_out + has_exit ≥ 1`, `memo_len ≤ 1,536`, no trailing bytes. The memo is
opaque to the relation and not part of the leaf; 1,536 bytes fits a hybrid ML-KEM-768 + secp256k1 memo.

Public values: `abi.encode(uint16 2, bytes32 root, bytes32 sha256(body))`.

## 5. The relation

For a witness `(body, root, inputs, openings)`:

1. Parse the body canonically. Inputs match `n_in`; nullifiers are pairwise distinct.
2. Per input: path of length 32 and `leaf_index < 2³²`; recompute `pk_root` from the signature over `m`,
   then `auth`, `vc` from the opening, `nk_tag` from `nk`, the leaf, and require membership under `root`;
   require `nf` equals the body's nullifier.
3. Per pool output: the opening hashes to the body's `vc`.
4. The exit, if any, opens its Pedersen commitment. An exit hands value to the outer Tacit layer, so it uses
   that layer's format; the hash-only property covers what is inside the pool.
5. `Σ inputs = Σ outputs + exit` in `u128`.

## 6. The hash-lock swap on this generation

The live key-share swap (DESIGN-btc-pool-native-peg.md §1.2) uses a MuSig2 adaptor whose adaptor point is a pool
key share; that needs a curve point in the note. On this generation the same no-custody trade is a
**hash-lock**, which Bitcoin Script checks natively. Code: `dapp/pq-swap-btc.js` (the Bitcoin leg),
`dapp/pq-swap-session.js` (order and deadlines), the pool side in `btc-pool-pq/core` (authority kind 2).

**The joint note** (authority kind 2): `auth = H("tacit-pqpool-auth-v1" ‖ 0x02 ‖ auth_0 ‖ lock_0 ‖ auth_1 ‖ lock_1)`.
Slot 0 is B's one-time key with N's lock `h_N`; slot 1 is N's one-time key with B's lock `h_B`. A spend names its
slot and supplies the key's signature plus a 32-byte preimage `x` with `SHA-256(x) = lock`; the relation
rebuilds the kind-2 authority from them and proves the leaf is in the tree, so a wrong slot, key or preimage
gives no membership. Both sides compute one leaf, so there is one nullifier: whichever spend lands first,
the other is a double spend.

**The Bitcoin lock**: one P2TR output under the NUMS key (no key path), two leaves:

- `redeem`: `SIZE 32 EQUALVERIFY SHA256 <h_N> EQUALVERIFY <K_B> CHECKSIGVERIFY <K_N> CHECKSIG`. N takes the BTC
  and its witness carries `x_N`.
- `refund`: `<t1> CSV DROP SIZE 32 EQUALVERIFY SHA256 <h_B> EQUALVERIFY <K_B> CHECKSIG`. B takes it back after
  `t1` blocks and its witness carries `x_B`.

Exactly one of the two spends confirms, so exactly one of `x_N` / `x_B` is published: N redeems and B sweeps the
joint note with `x_N`, or B refunds and N recovers it with `x_B`. No adaptor signatures, nonces, cancel or
punish transactions are needed. B's signature in the redeem leaf is its acceptance: N funds the joint note only
after the lock is deep, so B signs the finished redeem transaction after checking the note against its own tree
root, and that signature is the only gate B has. Both spends carry a P2A anchor for child-pays-for-parent; the
transactions are version 2 for BIP-68.

**Order**: B locks first (only Bitcoin has timelocks). N waits for the lock to reach its chosen depth and
funds the joint note. B checks the note (`checkJointNote` rebuilds the leaf from the shared opening and B's own
terms and finds it in B's own tree), then signs `redeem`. N redeems before `t_r = lockHeight + t1 - delta`; a
redeem that loses to the refund has published `x_N` for nothing, so the session refuses to broadcast it from
`t_r` on. Past `t1`, B refunds. The note's recovery has no deadline.

## 7. Cost (measured)

SP1 6.2 executor, network gas. Every committed vector was executed in the guest; its public values match
the Rust relation and the JavaScript mirror byte for byte, and the guest refuses a flipped signature byte,
an inflated output, a wrong root and a wrong nullifier key.

| spend | instructions | gas |
|---|---|---|
| 1 in, 2 out | 888,582 | 1,163,446 |
| 2 in, 3 out | 1,683,230 | 2,192,193 |
| 1 in, exit | 940,475 | 1,234,528 |
| 2 in, 1 out, exit, want | 1,649,261 | 2,148,708 |
| 2 in, 2 out, exit, 1,153-byte memo (built by `dapp/btc-pool-pq.js`) | 1,754,167 | 2,297,847 |
| joint note, sweep (slot 0) or recovery (slot 1), 1 in 1 out | about 0.82M–0.89M | about 1.07M–1.16M |

For comparison, the live `btc-pool-prover` costs 679,166 gas for 1 in / 2 out and 1,202,924 for 2 in /
3 out: this generation costs about **1.7–1.8×** per spend. Nearly all of it is the one-time signature
(about 1.1M gas per input). Outputs become almost free, since a hash commitment replaces a curve check.

The parameter choice was measured, not assumed (`bench-hashauth/`): SHA-256 chains on the SP1 precompile beat
the keccak syscall by about 22%, `w = 16` beats `w = 256` by about 8×, and software hashing would cost about
4×. **`sha2` must resolve to exactly 0.10.8** or the SP1 precompile patch does not apply and the guest
silently hashes in software; `btc-pool-pq/core` pins it.

## 8. Pins

`btc-pool-pq/elf-vkey-pin.json` records the ELF's sha256, size and vkey, separate from `elf-vkey-pin.json`
because nothing deploys or verifies this guest yet.

## 9. Not done

- Indexer support: nothing reads `0x70` yet, and the opcode needs the DAO.
- A Bitcoin regtest or signet run of the swap of §6: the leaves are validated in this repo by a small evaluator of the opcodes they use plus BIP-341 control-block and BIP-340 checks, which is not consensus code. No `bitcoind` was available.
- A network Groth16 proof of the kind-2 spends (they execute in the guest). The kind-1 spend was proved on the network against the earlier build of this guest; the guest has changed since (a new vkey), so a proof of the current build is still owed.
- Wallet UI, note scanning and the memo format (the relation treats the memo as opaque bytes).
- Moving existing notes: this is a new pool with a new root; notes from the live pool would arrive through a
  migration path, not a relation change.
