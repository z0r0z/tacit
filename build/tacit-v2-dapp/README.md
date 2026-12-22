# Tacit V2 (Starfish) wallet, one file

`dist/tacit-v2.html` is the Tacit V2 (Starfish) wallet as a single page. Open it from disk, from any static server or from an IPFS gateway. Its wallet,
its proof code (WebAssembly) and its logos and fonts are inside it. It loads nothing else: no script, font, stylesheet or analytics call. The page's
security policy allows exactly one script, named by its SHA-256, and that is the script in the file.

## Build and check

    node build/tacit-v2-dapp/build.mjs          # writes dist/tacit-v2.html and dist/SHA256SUMS
    (cd build/tacit-v2-dapp/dist && shasum -a 256 -c SHA256SUMS)

The build bundles this repository's own wallet modules (`dapp/starfish/wallet/*`, `dapp/evm-wallet.js`, `dapp/vendor/tacit-deps.min.js`) and the wallet's
WebAssembly. The same sources and the same esbuild version give the same bytes. To publish on IPFS the content address of the file is
`ipfs add --cid-version 1 --raw-leaves dist/tacit-v2.html`.

## What it does and what it relies on

* Keys and proofs: made in the page. The Starfish key comes from one Ethereum wallet signature and stays in the tab; it is not kept, so a reload asks for the signature again. Signing the same message with the same wallet opens the same account anywhere.
* Ethereum reads: the endpoints in "Your Ethereum endpoints", a list. Default: three (two public endpoints and Tacit's own node gateway); add your own node first, or any number of others. The on-chain registry (`TacitPayRegistry`, key `rpc`) may add more, and every read that matters is asked of several endpoints and must agree: two different hosts, one of them from the page's list or yours (the registry's alone are never enough). With only endpoints you typed, one is enough, and the badge says so. Single reads are spread over the list. Settings can be saved to a file and loaded again, so your list survives a new copy of the page.
* Blocks: by default read from the landing contract's own `Published` logs, which carry every block's leaves, memos, nullifiers and deposit records. With this source a leader cannot hide, add or change a block. The other source, a leader node, is checked against the same records. The page shows "Verified against Ethereum" only when the rebuilt note root equals the contract's, as answered by at least two endpoints.
* Storage: on this computer (localhost) or a gateway host that carries the file's own CID or name, the page keeps its records in this browser. Opened from a file, a gateway path or a site that serves other pages, it keeps them in memory and, once the wallet is open, seals them (AES-GCM, under a key made from your wallet's root) into one entry of the shared storage. "Disconnect and clear" with unfinished records saves them to a file first.
* Leaders (Settings → Leaders): add as many as you like, each with an on switch; the house leader is on by default so the page works out of the box, and you can switch it off or add others. A spend is posted to every leader that is on; any one of them can put it in a block. Fees come from the leaders that answer.
* Posting a spend yourself and the emergency exit (Settings, and Private balances): a spend no block has taken after an hour can be posted straight to Ethereum, and blocks must then take it. If a posted spend is still not taken 30 days after it was due, anyone may freeze the chain (an idle chain never freezes); each holder then commits a payout address, binds it an hour later, and a day after that the contract pays the balance out (`exit`, then `withdraw`).
* Deposits of ETH, TAC, DAI or wstETH, or paid with ETH (into TAC, DAI or wstETH) or with USDC, USDT, USDS, USDe or BOLD (swapped into DAI in the same transaction; BOLD through BOLD/USDC then USDC/DAI), go to the Starfish contracts straight from your Ethereum wallet. A DAI balance can be withdrawn as USDC, USDT, USDS, USDe, BOLD or ETH, and a wstETH balance as ETH (a swap that runs after the exit lands, when someone presses Finish swap).
* What the page relies on: the Starfish contracts and verifiers on Ethereum, the Ethereum endpoints you set, and, for zaps, the DEX pools they swap through.

Not in this file: the Tacit EVM pool, the V1 TAC move, the Tornado note import (it needs a relay and circuit files that cannot sit in one file), the alpha network.

Sign-in: an Ethereum wallet signature (the same account as tacit.finance/starfish), or a 24-word recovery phrase (BIP-39 words for a 32-byte root, the same encoding as the tacit.finance PQ ID; the seed is HMAC-SHA256(root, "tacit-v2-seed")). In phrase mode a wallet is asked for only to pay a deposit; the words stay in the tab and are never stored.

## Files

* `src/entry.js` the page's code: settings, wallet wiring, the chain block source.
* `src/chain-blocks.js` decodes `Published` logs into the blocks the leader serves, and keeps them.
* `src/rpc.js` a small JSON-RPC reader over the endpoint list, and a cross-checked read (`crossRead`).
* `src/registry.js` reads the on-chain RPC registry. `src/leaders.js` probes leaders and posts a spend to every leader that is on. `src/app.js` the tabs, Receive, Leaders, Force, Withdraw-as-stable and the verification badge.
* `template.html`, `dapp.css` the page.
* `build.mjs` the build.

## Tests

* `node --test tests/starfish-chain-blocks.test.mjs` the decoder against a real log of the contract and the block the leader serves for it; refuses cut or lying logs.
* `node tests/tacit-v2-dapp-fork.mjs` the built file in real Chrome against a mainnet fork (anvil): ETH, pay-with-ETH and USDC/USDT/USDS deposits mined on the fork.
* `node --test tests/tacit-v2-dapp.test.mjs` the built file in real Chrome, opened from disk: one script only and named by the policy; nothing sent anywhere; a sign-in and a full scan of the chain's blocks with no block request to the leader; the leader source; settings refuse non-https addresses. Mainnet reads are real (through our own node); every send is refused.
