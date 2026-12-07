# V2.0: Starfish: Start

![Tacit v2](https://gist.githubusercontent.com/z0r0z/d262d7ec465ec07309b4373f13b74b6a/raw/starfish.svg?v=2)

## Post-quantum privacy with native yield

Tacit v2 is a multi-asset private pool on Ethereum, built to outlast a quantum computer. Every pool earns.

- **Private.** Send to anyone inside the chain, exit to any Ethereum address. No one sees who holds what or who paid whom.
- **Earning.** Every spend and every exit pays into its asset's pool, so every share is worth more over time.
- **Hash-based.** Spends are proven with hashes, and every block is checked by a hash-based proof beside a classical one.
- **Batched.** A block costs about the same gas however many spends it carries, so the fuller the block, the less each spend pays.
- **Migratory.** The chain can retire to a successor, and notes cross to it privately. Proof systems can be dropped or replaced
  this way, so v2 keeps pace with new cryptography and new threats.

v1 stays exactly as it is. You move to v2 when you choose.

## Why move

- **No single curve holds it up.** Most privacy pools on Ethereum rest on one Groth16 proof over one elliptic curve (BN254). A v2
  block needs that kind of proof and a hash-based one, so breaking the curve alone forges nothing.
- **Cheaper.** Deposits are free and exits cost 0.1%. Railgun charges 0.25% in and 0.25% out; Privacy Pools charges 0.5% on ETH
  deposits.
- **Your fees come back to you.** What spends and exits pay stays in the pool, for everyone who holds.

## Notes and yield

You hold notes. A note is a private claim on shares of one asset's pool. Deposits and exits are public where they touch Ethereum;
everything between them stays inside the chain, and nothing there links one to the other.

Each spend pays a small least fee in shares, and each exit leaves 0.1% behind. Both stay in the pool, so the price of a share rises
for everyone who holds one. The yield is what the pool's own activity pays, with nothing minted.

## How a block lands

1. Your wallet proves your spend on your device and hands it to the leader's node. Nothing secret leaves the device.
2. The leader gathers the waiting spends into a block, proves it twice (with Ziren and with SP1), and lands it on Ethereum.
3. The contract accepts the block only if both proofs check, then records the new state and pays out exits.

A block costs about 19.8M gas whatever it holds, over four transactions: three settle the Ziren proof on its streaming verifier (19,441,127
gas), then `land` checks the SP1 proof and moves the state (403,218 gas). Measured on a local Osaka node that enforces the
16,777,216-gas transaction cap (`contracts/starfish/e2e/README.md`).

## Post-quantum by design

- **Spends:** hash-based proofs.
- **Memos:** ML-KEM-768 (the NIST post-quantum standard) together with a classical key. Reading one means breaking both.
- **Blocks:** two proofs, both required. Ziren's is hash-based (Keccak). SP1's is the proof system v1 runs on today. A forger has
  to break SP1 and also find a flaw in the Ziren verifier, so v2 is never weaker than v1, and a quantum computer alone is not
  enough. Later, SP1 can be dropped on 7 days' notice for a chain that rests on hashes alone.
- **Exodus:** hashes only, no proof system at all.

Ziren is ZKM's zero-knowledge virtual machine. Its compact proof, as it ships, is not zero-knowledge: it can reveal how a block's
own spends fit together (which deposit funded which outputs, which spend paid which exit, and their amounts). It never reveals keys,
note secrets, balances or memos, since every spend proof is zero-knowledge on its own. The pilot launches on that proof, under its
caps. Tacit's own Ziren fork with a zero-knowledge proof is built and tested, and its on-chain verifier follows; the chain then
retires to a successor that checks it, and notes move across privately. The verifier checks a proof over a few transactions, each under Ethereum's
per-transaction gas cap. Each proof leg checks exactly one block program, fixed at deployment, and anyone can rebuild both programs
from source and get the same bytes and keys (`contracts/starfish/programs/pins.sh`).

## Guarantees

- **Forced spends.** If the leader ignores your spend, post it to the contract yourself. An hour later, every block must include it.
  A leader can pass it over only by halting the whole chain for a week, in public. Each further pass in a row needs twice the
  halt (14 days, then 28). There is no fourth: the exodus opens first.
- **Deposits come back.** A deposit no block takes in goes back to its refund address after 7 days. One that no longer fits under
  the cap can be taken back at once.
- **Exodus.** If the chain stops for 30 days while a forced spend waits, or a leader keeps passing forced spends over, anyone can
  freeze it. Every note then leaves on its own.
- **No owner, no upgrades.** The ops multisig can do four things:
  - set the deposit caps, at most once an hour;
  - schedule dropping a proof leg, which takes effect after 7 days, so anyone who disagrees can leave first (the hash-based leg
    only from a retired chain stuck for 8 days);
  - retire the chain to a successor, once (deposits stop, exits go on);
  - switch to a new TAC, once, if the bridge that mints TAC is ever exploited.

  It can never add a verifier, move funds, or change what a block may do.

## Fees

| | ETH | TAC | DAI | wstETH |
|---|---|---|---|---|
| Least fee per spend | 0.00001 | 0.01 | 0.02 | 0.00001 |
| Deposit | free | free | free | free |
| Exit | 0.1% | 0.1% | 0.1% | 0.1% |

The least fee and the exit fee stay in the pool for holders. Both are fixed in the block program and pinned by the verifiers.

The tip pays the leader, who pays the gas: one spend's share of a block plus 20%, about 0.00016 ETH at 0.1 gwei, quoted live by
the node (`GET /fee`) and payable in the asset you spend. There is no minimum tip, and a tip paid in TAC costs half.

## Pilot caps

v2 opens with a cap on what each pool may hold: 10 ETH, 100,000 TAC, 25,000 DAI and 10 wstETH. The cap limits deposits only;
exits, moves and reclaims always work. The live value is on the contract (`capOf`) and the node (`GET /fee`). The caps come off
once the hash-based leg has been reviewed.

## Contracts

The same address on every chain (CREATE3 through CreateX).

| Contract | Address | Role |
|---|---|---|
| TacitBlocksV2 | `0x0000000000000c9e1d42cbd694a1dd3715e22d83` | The chain: deposits, blocks, forced spends, exits, caps, exodus |
| TacitV2Zap | `0x0000000000002b78a4b9cdfc4578cd47576b6d16` | One-transaction deposits: tokens with a permit, ETH as wstETH |
| TacitV2Boxes | `0x000000000000405778dce503380cfc52cd3b4116` | Deposit boxes: move in from v1, or receive with a plain transfer |
| ZirenBlockVerifier | `0x000000000001a487b4bf52ac31f5f678f6375644` | Proof leg 1: a block's Ziren proof |
| ZirenShrinkVerifier | `0x00000000000142412d89f92d9bb215f96cf8741d` | The Ziren proof checker leg 1 calls |
| SP1BlockVerifier | `0x0000000000014948b52365a4bf3456aa6cd4a5a1` | Proof leg 2: a block's SP1 proof |
| SP1VerifierPraxis | `0x0000000000018f42cc24fb231a34e79ab7a88ff4` | SP1's Groth16 checker, keyed by Tacit's own setup ceremony (Praxis) |
| TacitSeatsV2 | `0x000000000001d9435df37952cec1fa0745303698` | Whose turn it is to land a block: TAC stakers hold seats, the protocol holds ten standing ones |
| TacitV2Hasher | `0x000000000001ff6d6228b14c7120565e801fbc0e` | The hashes the exodus needs |

Stealth payments use Ethereum's standard ERC-5564 Announcer and ERC-6538 registry.

## Launch

Built and run end to end: the contracts, the block program, the wallet, the leader and its node, deposit boxes, the exodus, and a
block landed with both real proofs.

Formal verification: the decoders and the timing model pass at their bounds; the funds-critical properties are not yet
formally checked. See [Formal verification](STARFISH-V2.md#formal-verification).

Next: the final Ziren verifier, both programs pinned, the code frozen, the outside audit, then the pilot at the addresses above.
