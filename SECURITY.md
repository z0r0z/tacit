# Security

## Reporting a vulnerability

Please send reports to [security@tacit.finance](mailto:security@tacit.finance). If you prefer, open a support
ticket in the [Tacit Discord](https://discord.gg/VxYx9XSBrM) (the **#support** channel, "Open a ticket"), which
reaches the maintainers directly.

Include what you found, where it is, and the steps to reproduce it. Please keep it private until it is fixed.

- **Use email or a ticket, not social media.** Replying to or messaging maintainers on X or elsewhere is not a
  contact path we monitor for security reports, and a public post can expose the issue before it is fixed.
- **Expect some delay.** We receive a high volume of automated, AI-generated reports, so a review can take a
  while. A report with a working reproduction against the production contracts below is read first.

## Scope: production contracts

Please focus on the contracts and code that are live. The addresses below are the Ethereum mainnet
deployments; [`docs/DEPLOYMENTS.md`](./docs/DEPLOYMENTS.md) is the full record, with the SP1 program keys, other
chains and their verification links, and [`docs/VERIFY-LIVE.md`](./docs/VERIFY-LIVE.md) checks the live
deployment against this repository.

**Core protocol**

| Contract | Address |
| --- | --- |
| ConfidentialPool (immutable) | [`0x000000000Ed1eabD231Be41d93b719056F7febFC`](https://etherscan.io/address/0x000000000Ed1eabD231Be41d93b719056F7febFC) |
| ConfidentialRouter | [`0x000000005dA3E3B73726af3c774Deeb9472D4992`](https://etherscan.io/address/0x000000005dA3E3B73726af3c774Deeb9472D4992) |
| TacitRelayer | [`0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3`](https://etherscan.io/address/0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3) |
| CollateralEngine (governed by the ops multisig) | [`0x000000003f608BDdF0ca45934003ffb9DbDF70DB`](https://etherscan.io/address/0x000000003f608BDdF0ca45934003ffb9DbDF70DB) |
| CanonicalAssetFactory | [`0x0000000042c2D57499Df64BAF81bfA2C6E100535`](https://etherscan.io/address/0x0000000042c2D57499Df64BAF81bfA2C6E100535) |
| TacitPublicAmm | [`0x00000000E36C7EC997CC59DCda9E03673B448119`](https://etherscan.io/address/0x00000000E36C7EC997CC59DCda9E03673B448119) |
| BtcCallExecutor | [`0x00000000Df8263Ac5810C53B31AaE20ee53C247f`](https://etherscan.io/address/0x00000000Df8263Ac5810C53B31AaE20ee53C247f) |
| EthCallOutbox | [`0x00000000a26a6E291972666a9687741dBa11Af46`](https://etherscan.io/address/0x00000000a26a6E291972666a9687741dBa11Af46) |
| WstEthUsdFeed | [`0x000000005010E4A43e83a658D36BF3ADb38ed62c`](https://etherscan.io/address/0x000000005010E4A43e83a658D36BF3ADb38ed62c) |
| CbtcEscrowHelper | [`0x000000008eCD09f922C9FbbDD9ACA5aE8F0beBfA`](https://etherscan.io/address/0x000000008eCD09f922C9FbbDD9ACA5aE8F0beBfA) |
| BitcoinLightRelay | [`0x20A6ddc2C6E620c6248B5A34E85996516FDd19D0`](https://etherscan.io/address/0x20A6ddc2C6E620c6248B5A34E85996516FDd19D0) |
| WrapTipForwarder | [`0x000000D218B03db5837943b0b05DeA2965AE956e`](https://etherscan.io/address/0x000000D218B03db5837943b0b05DeA2965AE956e) |
| WrapTokenTipForwarder | [`0x0000007b1d93d72f698A861aA86Ac675D6AF7216`](https://etherscan.io/address/0x0000007b1d93d72f698A861aA86Ac675D6AF7216) |
| SettleTipForwarder | [`0x0000008353ee6Dea1236544938C546E27010416D`](https://etherscan.io/address/0x0000008353ee6Dea1236544938C546E27010416D) |

**Tokens**

| Token | Address |
| --- | --- |
| TAC (ERC-20) | [`0xA1313eb9f3A445606D9583bcAc3ebeB56a858279`](https://etherscan.io/address/0xA1313eb9f3A445606D9583bcAc3ebeB56a858279) |
| tacBTC (cBTC) | [`0xdf1d99148bEb7a9AFf1d95C49B3d22b7ed90D696`](https://etherscan.io/address/0xdf1d99148bEb7a9AFf1d95C49B3d22b7ed90D696) |
| tacUSD (cUSD) | [`0x23cACFFAc2674514A6d4F6cD420B4cc2aC921564`](https://etherscan.io/address/0x23cACFFAc2674514A6d4F6cD420B4cc2aC921564) |

**Tacit chain and gas relay**

| Contract | Address |
| --- | --- |
| TacitBlocks (the Tacit chain; holds its TAC) | [`0x00000000000a9147ffd8d41d152d730ca5f84e6c`](https://etherscan.io/address/0x00000000000a9147ffd8d41d152d730ca5f84e6c) |
| TacitSeats | [`0x00000000001f703eae70de3b528213e4802790fb`](https://etherscan.io/address/0x00000000001f703eae70de3b528213e4802790fb) |
| TacitGasRelay | [`0x000000197E8f0B64463B2010e568fF42090Af88d`](https://etherscan.io/address/0x000000197E8f0B64463B2010e568fF42090Af88d) |

**TAC vaults**

| Contract | Address |
| --- | --- |
| Dollar vault (TacVault, lends TACD) | [`0x00000087ac9ed3E1Bd443E00FBe18B4EdcAEeb1F`](https://etherscan.io/address/0x00000087ac9ed3E1Bd443E00FBe18B4EdcAEeb1F) |
| Ether vault (TacVault, lends TACE) | [`0x00000047bFC8cF504967049D9Cf9E1FD9651ED80`](https://etherscan.io/address/0x00000047bFC8cF504967049D9Cf9E1FD9651ED80) |
| TacVaultRouter | [`0x000000F9ab49650502BeC910D13b4717F0082598`](https://etherscan.io/address/0x000000F9ab49650502BeC910D13b4717F0082598) |
| TACD (TacSynth) | [`0xA0f6B02561C8ef08335B69aD25e022C0B342147C`](https://etherscan.io/address/0xA0f6B02561C8ef08335B69aD25e022C0B342147C) |
| TACE (TacSynth) | [`0x9DE27883C5Dc9Db47BE12E595D59b8f1aBEC8570`](https://etherscan.io/address/0x9DE27883C5Dc9Db47BE12E595D59b8f1aBEC8570) |

**Private ETH pool**

| Contract | Address |
| --- | --- |
| TacitEvmPool (Ethereum; other chains in docs/DEPLOYMENTS.md) | [`0x000000c2A20657CE25f2Ba99737933D031AFBEE9`](https://etherscan.io/address/0x000000c2A20657CE25f2Ba99737933D031AFBEE9) |
| TacitEvmPoolRouter | [`0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5`](https://etherscan.io/address/0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5) |

**Launch programs**

| Contract | Address |
| --- | --- |
| PointsDistributor (season 1) | [`0x000000C918e44A3a443937fA7594eA4f7C95D6b9`](https://etherscan.io/address/0x000000C918e44A3a443937fA7594eA4f7C95D6b9) |
| PointsDistributor (season 2; same verified source as season 1) | [`0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0`](https://etherscan.io/address/0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0) |
| FarmManager | [`0x000031C47Cb61faB1CE2790a69625FABB71EDE24`](https://etherscan.io/address/0x000031C47Cb61faB1CE2790a69625FABB71EDE24) |
| WrappedTac (wTAC) | [`0x2018139a8FDd3666855BE3315C7683b4D6aB7AEf`](https://etherscan.io/address/0x2018139a8FDd3666855BE3315C7683b4D6aB7AEf) |
| PrecisionFarm | [`0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0`](https://etherscan.io/address/0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0) |
| TacBuyback | [`0x6919cbEf0e70AFFA02Ae02c86c532A137154f250`](https://etherscan.io/address/0x6919cbEf0e70AFFA02Ae02c86c532A137154f250) |
| TacAirdrop | [`0x4b4cb98D0C836c2783Ac46f0078b904dab533AE8`](https://etherscan.io/address/0x4b4cb98D0C836c2783Ac46f0078b904dab533AE8) |

The ops multisig is [`0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2`](https://etherscan.io/address/0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2).

This repository also holds code that is not deployed or is no longer used: earlier experiments, test and
tooling code, drafts, and legacy paths kept for reference. Please focus reports on the production contracts
and the code that serves them. If you are unsure whether something is live, ask first.

## Bug bounty

Tacit pays up to 250,000 TAC for information that helps secure the Tacit protocol and its dapps. The bounty is
held by the [ops multisig](https://etherscan.io/address/0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2).

## Audits

Tacit's v1 release was reviewed in three audits:

- [Fable 5.1 lock checkpoint](./audit/AUDIT-2026-09-16-17-fable51-lock-checkpoint.md), the review that gated the deploy.
- [External automated review](./audit/AUDIT-2026-09-21-gpt-astra-external-review.md).
- [Pashov `solidity-auditor` v4 round](./audit/AUDIT-2026-09-24-pashov-solidity-auditor-v4.md), a 24-agent review run
  after deployment that extended to the zkVM guest.

The full review history is in [audit/AUDITS.md](./audit/AUDITS.md).
