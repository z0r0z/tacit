# V2.0: Starfish: Start

Tacit v2, code name Starfish, on one page: what it is, how it works, the contracts, the pilot, the proofs and the fees.
Nothing is deployed yet. The addresses below are where the contracts will be.

## What it is

Private ETH, TAC, DAI and wstETH on Ethereum, built to outlast a quantum computer.

- **Notes.** You hold notes. Each note is a private claim on shares of one asset's pool. You can send notes to anyone inside the chain,
  or exit them to any Ethereum address.
- **Blocks.** A leader gathers spends into blocks and lands each block on Ethereum with two proofs that it followed the rules.
- **Post-quantum.** Spend proofs are hash-based. Memos are encrypted with ML-KEM-768 (the NIST post-quantum standard) together with a
  classical key, so reading one takes breaking both. One of a block's two proofs is hash-based too. A quantum computer that breaks
  elliptic curves still can't forge a block or read a memo.
- **Opt in.** v1 stays exactly as it is. You move to v2 when you choose to.

## How it works

1. **Your wallet proves your spend** on your device and hands it to the leader's node. Nothing secret leaves the device.
2. **The leader builds a block** from the spends waiting, proves it twice (once with Ziren, once with SP1), and lands it on Ethereum.
   One block costs about 14.3M gas whatever its size (measured end to end on a local node), so the more spends a block holds, the
   less each one pays.
3. **The contract accepts the block only if both proofs check.** It then records the new state and pays out exits.

Holders earn: every spend pays a small fee into its asset's pool, and every exit leaves 0.1% behind. Both raise the value of every
share in that pool.

### What protects you

- **Forced spends.** If the leader ignores your spend, you post it to the contract yourself. Once it has waited one hour, the contract
  refuses every block that leaves it out. A leader can pass it over only after halting the whole chain for a week, in public. Post
  it again and each further pass in a row needs twice the halt (14 days, then 28). The fourth would need 56, so the exodus opens
  first, 30 days into it.
- **Deposits come back.** A deposit that no block takes in goes back to its refund address after 7 days. If it no longer fits under the
  cap, it can be taken back at once.
- **Exodus.** If the chain stops for good (30 days with no block while a forced spend waits), or a leader keeps passing forced spends
  over, everyone can take their notes out with no proofs at all.
- **No owner, no upgrades.** The ops multisig can do only four things:
  - set the deposit caps (at most once an hour);
  - schedule dropping a proof leg, which takes effect after 7 days so anyone who disagrees can leave first;
  - retire the chain to a successor once (deposits stop, exits go on);
  - switch to a new TAC once, if the bridge that mints TAC is ever exploited.

  It can never add a verifier, move funds, or change what a block may do.

## The contracts

The addresses come from CREATE3 through CreateX and are the same on every chain. Each was checked against Ethereum mainnet on 2026-12-08:
none has code yet.

| Contract | Address | What it does |
|---|---|---|
| TacitBlocksV2 | `0x0000000000000c9e1d42cbd694a1dd3715e22d83` | The chain: deposits, blocks, forced spends, exits, caps, exodus |
| TacitV2Zap | `0x0000000000002b78a4b9cdfc4578cd47576b6d16` | One-transaction token deposits with a permit (TAC, DAI, wstETH), and ETH as wstETH |
| TacitV2Boxes | `0x000000000000405778dce503380cfc52cd3b4116` | Deposit boxes: move in from v1 or receive from any wallet with a plain transfer |
| ZirenBlockVerifier | `0x000000000001a487b4bf52ac31f5f678f6375644` | Proof leg 1: checks a block's Ziren proof (hash-based) |
| ZirenShrinkVerifier | `0x00000000000142412d89f92d9bb215f96cf8741d` | The Ziren proof checker that leg 1 calls |
| SP1BlockVerifier | `0x0000000000014948b52365a4bf3456aa6cd4a5a1` | Proof leg 2: checks a block's SP1 proof |
| SP1VerifierPraxis | `0x0000000000018f42cc24fb231a34e79ab7a88ff4` | SP1's Groth16 checker, under the key from Tacit's own setup ceremony (Praxis) |
| FixedTurns | `0x000000000001d9435df37952cec1fa0745303698` | Whose turn it is to land a block |
| TacitV2Hasher | `0x000000000001ff6d6228b14c7120565e801fbc0e` | The hashes the exodus needs |

The chain keeps using Ethereum's standard contracts for stealth payments: the ERC-5564 Announcer and the ERC-6538 registry.

## The pilot cap

v2 starts with a cap on what each pool may hold, so a flaw nobody has found yet can reach only a little.

| Asset | Pilot cap |
|---|---|
| ETH | 10 ETH |
| TAC | 100,000 TAC |
| DAI | 25,000 DAI |
| wstETH | 10 wstETH |

- The cap limits deposits only. Exits, moves and reclaims always work.
- The ops multisig may raise or lower the caps, at most once an hour. The live value is on the contract (`capOf`) and the node
  (`GET /fee`).
- **Rollout:** pocket change first (this pilot). The caps come off once the hash-based leg has been reviewed. Later, SP1 can be
  dropped on 7 days' notice for a chain that rests on hashes alone.

## Ziren, and our take on it

**What it is.** Ziren is ZKM's zero-knowledge virtual machine. Its compact proof uses only hashes (Keccak), with no elliptic curves,
which makes it the post-quantum half of v2's check.

**Why two proofs, and both required.** Every block is proven twice, from the same block program: once with Ziren, once with SP1 (the
proof system the live chain already uses). The contract needs both to accept. A forger would have to defeat the SP1 leg (its curve, its code
or its setup) and also find a flaw in the new Ziren verifier. So v2 is never weaker than v1, and a quantum computer alone isn't enough.

**Our take:**

- **We ship our own Ziren build.** Ziren's compact proof is posted with every block. Out of the box it isn't zero-knowledge: it would
  reveal parts of the block that the chain hides, such as which outputs came from the same spend. So we maintain our own fork of
  Ziren that adds zero-knowledge to that proof. It is going through our own review and adversarial testing now, and goes to outside
  audit with the rest.
- **It fits Ethereum's limits.** Ziren's verifier is large, so ours runs in a few steps across several transactions. Each step fits
  under Ethereum's per-transaction gas cap.
- **Pinned and reproducible.** Each proof leg checks exactly one block program, fixed at deployment. Once the v2 code is published,
  anyone can rebuild both programs from source and get the same bytes and keys (`contracts/starfish/programs/pins.sh`).
- **It can't trap funds.** If the Ziren leg ever refused every block, the chain could drop it only after being retired and stuck for
  8 days, and the exodus stays open either way. An idle chain keeps its hash leg.

## Fees: what we most want your input on

Three kinds of fee, all set in the block program or by the leader.

**1. The least fee per spend.** It stays in the pool and goes to holders.

| Asset | Least fee per spend |
|---|---|
| ETH | 0.00001 ETH |
| TAC | 0.002 TAC |
| DAI | 0.02 DAI |
| wstETH | 0.00001 wstETH |

A deposit on its own pays no least fee.

**2. The exit fee:** 0.1% of what an exit takes out (10 basis points). It also stays in the pool and goes to holders.

**3. The tip.** It pays the leader, who pays the gas. The leader's node quotes it live (`GET /fee`):

    tip ≈ (60,000 gas + 14,500,000 gas / 16) × (gas price) × 1.2

That is about 966,000 gas of block cost per spend (the block's cost shared over 16 spends), plus a 20% margin. At 0.1 gwei that's
about 0.00012 ETH a spend, and at 1 gwei about 0.0012 ETH. A token's tip is the same amount converted at a price the leader sets.

The least fees and the exit fee are fixed in the block program, which the verifiers pin, so changing them means a new deployment.
That is why we want input before launch. The tip terms are the leader's own settings and can change any time.

**Questions we'd like answered:**

- Are the least fees right for each asset? Should they be the same dollar amount across assets? Today they are fixed amounts of
  each token.
- Is 0.1% on exits right for a private pool? It pays holders, but it's also what someone leaving pays.
- Should deposits stay free of the least fee?
- The tip assumes 16 spends share a block. While blocks are emptier, should the leader charge the real cost (a pricier first
  month) or absorb the difference (a cheaper launch)?
- Is a 20% margin on the tip fair to users and enough for a leader?

## Where it stands

Done and tested end to end on a local Ethereum node:

- the contracts and the block program;
- the wallet core;
- the leader and its node;
- deposit boxes and the exodus;
- a block landed with both real proofs.

Before launch:

- finish the zero-knowledge Ziren build;
- build its final verifier and pin both programs;
- freeze the code;
- outside audit;
- the pocket-change deployment at the addresses above.
