# V2.0: Starfish: Start

![Tacit v2](https://gist.githubusercontent.com/z0r0z/d262d7ec465ec07309b4373f13b74b6a/raw/starfish.svg)

## Post-quantum privacy with native yield

Tacit v2 is a multi-asset private pool on Ethereum, built to outlast a quantum computer. Every pool earns.

- **Hash-based.** Spends are proven with hashes, and every block is checked by a hash-based proof beside a classical one.
- **Batched.** A block costs about the same gas however many spends it carries, so the fuller the block, the less each spend pays.
- **Migratory.** The chain is built to move: it can retire to a successor, and notes cross to it privately. A proof leg can be
  dropped, and a new one can come in through a successor, so v2 can keep pace with new cryptography and new threats.

## Notes

You hold notes. A note is a private claim on shares of one asset's pool. You send notes to anyone inside the chain, or exit them to
any Ethereum address. Inside the chain, no one sees who holds what or who paid whom. Deposits and exits are public where they touch
Ethereum; the chain does not link one to the other.

Every spend pays a small fee into its pool, and every exit leaves 0.1% behind. Both raise the value of every share. Holding is
earning.

v1 stays exactly as it is. You move to v2 when you choose.

## Post-quantum

- **Spend proofs** are hash-based.
- **Memos** are encrypted with ML-KEM-768 (the NIST post-quantum standard) together with a classical key. Reading one means breaking
  both.
- **Blocks** carry two proofs, and the contract needs both. One is Ziren's, which is hash-based. The other is SP1's, the proof
  system v1 runs on today.

A quantum computer that breaks elliptic curves can't forge a block, and can't read a memo.

## Blocks

1. Your wallet proves your spend on your device and hands it to the leader's node. Nothing secret leaves the device.
2. The leader gathers the waiting spends into a block, proves it with Ziren and with SP1, and lands it on Ethereum.
3. The contract accepts the block only if both proofs check, then records the new state and pays out exits.

A block costs about 14.3M gas however many spends it holds, so the fuller the block, the less each spend pays.

## Guarantees

- **Forced spends.** If the leader ignores your spend, post it to the contract yourself. An hour later, every block must include it.
  A leader can pass it over only by halting the whole chain for a week, in public. Each further pass in a row needs twice the
  halt (14 days, then 28). There is no fourth: the exodus opens first.
- **Deposits come back.** A deposit no block takes in goes back to its refund address after 7 days. One that no longer fits under
  the cap can be taken back at once.
- **Exodus.** If the chain stops for 30 days while a forced spend waits, or a leader keeps passing forced spends over, anyone can
  freeze it. Every note then leaves on its own, with no proofs at all.
- **No owner, no upgrades.** The ops multisig can do four things:
  - set the deposit caps, at most once an hour;
  - schedule dropping a proof leg, which takes effect after 7 days, so anyone who disagrees can leave first;
  - retire the chain to a successor, once (deposits stop, exits go on);
  - switch to a new TAC, once, if the bridge that mints TAC is ever exploited.

  It can never add a verifier, move funds, or change what a block may do.

## Ziren

Ziren is ZKM's zero-knowledge virtual machine. Its compact proof uses only hashes (Keccak), which makes it the post-quantum half of
every block's check.

- **Two proofs, both required.** A forger has to break SP1 (its curve, its code or its setup) and also find a flaw in the Ziren
  verifier. v2 is never weaker than v1, and a quantum computer alone is not enough.
- **Our own build.** Ziren's compact proof, as it ships, reveals parts of a block that the chain hides. Tacit runs its own fork of
  Ziren that makes that proof zero-knowledge.
- **Fits Ethereum.** The Ziren verifier checks a proof over a few transactions, each under Ethereum's per-transaction gas cap.
- **Pinned and reproducible.** Each proof leg checks exactly one block program, fixed at deployment. Anyone can rebuild both
  programs from source and get the same bytes and keys (`contracts/starfish/programs/pins.sh`).
- **No trap.** If the Ziren leg ever refused every block, it could be dropped only from a retired chain stuck for 8 days, and the
  exodus stays open either way.

## Fees

| Asset | Least fee per spend |
|---|---|
| ETH | 0.00001 ETH |
| TAC | 0.002 TAC |
| DAI | 0.02 DAI |
| wstETH | 0.00001 wstETH |

- **The least fee** stays in the pool, for holders. A deposit on its own pays none.
- **The exit fee** is 0.1% of what an exit takes out, also kept in the pool for holders.
- **The tip** pays the leader, who pays the gas. The node quotes it live (`GET /fee`): one spend's share of a block's gas plus 20%,
  about 0.00012 ETH at 0.1 gwei. There is no minimum tip.

The least fees and the exit fee are fixed in the block program and pinned by the verifiers.

## Pilot caps

v2 opens with a cap on what each pool may hold.

| Asset | Pilot cap |
|---|---|
| ETH | 10 ETH |
| TAC | 100,000 TAC |
| DAI | 25,000 DAI |
| wstETH | 10 wstETH |

The cap limits deposits only. Exits, moves and reclaims always work. The live value is on the contract (`capOf`) and the node
(`GET /fee`). The caps come off once the hash-based leg has been reviewed. Later, SP1 can be dropped on 7 days' notice for a chain
that rests on hashes alone.

## Contracts

The same address on every chain (CREATE3 through CreateX).

| Contract | Address | Role |
|---|---|---|
| TacitBlocksV2 | `0x0000000000000c9e1d42cbd694a1dd3715e22d83` | The chain: deposits, blocks, forced spends, exits, caps, exodus |
| TacitV2Zap | `0x0000000000002b78a4b9cdfc4578cd47576b6d16` | One-transaction deposits: TAC, DAI and wstETH with a permit, ETH as wstETH |
| TacitV2Boxes | `0x000000000000405778dce503380cfc52cd3b4116` | Deposit boxes: move in from v1, or receive with a plain transfer |
| ZirenBlockVerifier | `0x000000000001a487b4bf52ac31f5f678f6375644` | Proof leg 1: a block's Ziren proof |
| ZirenShrinkVerifier | `0x00000000000142412d89f92d9bb215f96cf8741d` | The Ziren proof checker leg 1 calls |
| SP1BlockVerifier | `0x0000000000014948b52365a4bf3456aa6cd4a5a1` | Proof leg 2: a block's SP1 proof |
| SP1VerifierPraxis | `0x0000000000018f42cc24fb231a34e79ab7a88ff4` | SP1's Groth16 checker, keyed by Tacit's own setup ceremony (Praxis) |
| FixedTurns | `0x000000000001d9435df37952cec1fa0745303698` | Whose turn it is to land a block |
| TacitV2Hasher | `0x000000000001ff6d6228b14c7120565e801fbc0e` | The hashes the exodus needs |

Stealth payments use Ethereum's standard ERC-5564 Announcer and ERC-6538 registry.

## Launch

Built and run end to end: the contracts, the block program, the wallet, the leader and its node, deposit boxes, the exodus, and a
block landed with both real proofs.

To launch: the final Ziren verifier, both programs pinned, the code frozen, the outside audit, then the pilot at the addresses
above.
