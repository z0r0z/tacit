# Starfish staging ground: pay pool v2 for ETH and TAC (scope, draft 2)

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

## Later: the V2 chain

The rollup scope of draft 1 (many assets in one crowd, fees in TAC, the migrate step from the tacit chain, a block proof
on Ethereum) stays the next step after the staging ground, with z's decisions recorded: a TAC input pays every spend's
fee, and ETH notes are plain values.

## Decided

- **Governance is the ops multisig** (z, 2026-12-07). `script/DeployStarfish.s.sol` reads it from `contracts/deployments/1.json` (`engineAdmin`) and never types it; on mainnet it also checks the address is the 45-byte multisig clone. A simulated run on a mainnet fork deployed the factory and both pools with it as governance.
- **No association set for the Tornado path for now** (z, 2026-12-07), with the risk above on record.
