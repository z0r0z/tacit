# TAC/SPX Tide Pool proposal

Open `/spx/?pool=tac-spx` to preview both routes. The configuration is deliberately null. The existing SPX/ETH deployment and migration remain separate.

## What is held

The [Uniswap V2 factory](https://etherscan.io/address/0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f) returns [this pair](https://etherscan.io/address/0x213bc9633cb834926ae1728bf427b1c69ca9bc4c) for TAC (token0, 18 decimals) and SPX (token1, 8 decimals). TacSpxPool checks that binding on Ethereum and uses raw LP in slot 2. One value unit represents 10^10 LP base units. The other three addresses have no transfer implementation. A separate chain domain, leader, wallet storage namespace and anonymity set are required.

The MIT-licensed TidePool.sol is the unmodified source from [the verified Tide deployment](https://etherscan.io/address/0x0000000042f1e6b752c846853c337fa0d767004d#code), which was absent from this checkout. TacSpxPool specializes its constructor. Review the constructor inputs, verifier compatibility and runtime independently before deployment.

## Entry and recovery

1. A holder of existing LP approves the zap and deposits exact whole value units. Any fractional remainder stays in the wallet.
2. A V1 holder first unbonds any farm position in V1. Choose a free SPX/TAC liquidity note. Removing it leaves private TAC and SPX notes. Review each withdrawal individually, including its fee and recipient. The selectors include earlier free notes as well. The connected Ethereum address and amounts become public and linkable. Once settled, withdrawals cannot be reversed. Either leg can be resumed separately.
3. The last step works from the public wallet. Check the two amounts received. The quote fits them to current reserves without swapping. The wallet caps both approvals at the fitted amounts. The proof fixes the LP minimum at 99.5% of quoted liquidity rounded down to whole value units. The call expires after 20 minutes. A thin market can have a distorted price. Check the ratio before signing.
4. The zap pulls from the caller directly into the pair, mints, deposits the fixed amount and returns excess LP to the caller in one transaction. A revert rolls back this transaction only. Prior approvals may remain and can be revoked. Unspent TAC and SPX remain with the caller. The leader still has to include the deposit. Check pending deposits and reclaim eligible LP if inclusion fails. A private exit credits the connected account, which collects raw LP after settlement.

## Before activation

- Review and deploy the pool with verified Tide-compatible verifier, turns, governance, genesis and forced-entry parameters. Deploy a compatible boxes contract for wallet key derivation and TacSpxZap with the pool address. Check runtime sizes and publish verified sources.
- Provision the independent chain indexer, prover and leader. Verify block production, fees, forced inclusion, refunds, exits and recovery against a fork and a staging chain. Test V1 relay and self-settlement paths with both tokens. Local fixture tests do not prove these integrations.
- Set the reviewed deployment in dapp/spx/tac-spx.js with chain, boxes, zap, tokens (all four addresses in order), born (deployment block) and node (dedicated HTTPS endpoint). Rebuild frontend cache keys. Verify token getters and the zap binding before enabling. Do not use the existing Tide node.
