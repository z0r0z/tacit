# Tacit V2 (Starfish beta) wallet, one file

`dist/tacit-v2.html` is the Tacit V2 (Starfish beta) wallet as a single page. Its wallet, its proof code (WebAssembly), its logos and its fonts are
inside it. It loads no other script, font, stylesheet or analytics call. Open it from disk, serve it from any static server, pin it on IPFS, or fetch
it from Ethereum: tacit.wei names an ERC-8244 page contract, each build stored there is one version of the line, and the page says under its footer which
contract it was served from and whether tacit.wei names a newer one. A build is on Ethereum only once it has been deployed as the line's next version:
compare the fingerprint the page shows with the one published for the build you expect.

Step by step: [docs/STARFISH-SELF-HOST.md](../../docs/STARFISH-SELF-HOST.md). The site's own guide is
<https://tacit.finance/starfish/docs/>, the part "Run it yourself".

## Contents

1. [Build and verify](#build-and-verify)
2. [What it contacts](#what-it-contacts)
3. [The account](#the-account)
4. [Where it keeps data](#where-it-keeps-data)
5. [How it is checked against Ethereum](#how-it-is-checked-against-ethereum)
6. [Limits](#limits)
7. [Not in this file](#not-in-this-file)
8. [Source files](#source-files)
9. [Tests](#tests)

## Build and verify

    npm ci                                          # the esbuild version in package-lock.json
    node build/tacit-v2-dapp/build.mjs              # writes dist/tacit-v2.html, dist/tacit-v2-<12 hex>.html and dist/SHA256SUMS
    (cd build/tacit-v2-dapp/dist && shasum -a 256 -c SHA256SUMS)

* **The hash file.** `dist/SHA256SUMS` lists the file's SHA-256 under both names. The build also prints the hash, the size and the script's hash (the
  CSP hash, below). Read the values there; they change with every build, so none is written in this README.
* **The commit is inside the file.** The page's "Verify this file" box shows the git commit the file was built from (`git rev-parse HEAD` at build
  time). To get the same bytes, check out that commit, run `npm ci` and the build (checked: the same SHA-256 on Node 20.10, 22.22 and 24.24, in two different directories, with esbuild 0.28.2 from `package-lock.json`). Another commit gives another file, even when no wallet code changed.
* **Same bytes from the same inputs.** The build bundles this repository's own modules (`dapp/starfish/wallet/*`, `dapp/evm-wallet.js`,
  `dapp/vendor/tacit-deps.min.js`), the wallet's WebAssembly and four fonts. The output depends on the sources and the esbuild version in
  `package-lock.json`. If your hash differs, use the Node version of whoever published the file and compare again.
* **Two inputs are prepared once and committed**, so the build itself needs only Node and esbuild. The WebAssembly is carried packed as LZMA
  (`vendor/wallet-wasm.lzma`, made by `pack-wasm.mjs` with `xz`): every build checks, with the page's own decoder, that it unpacks to exactly the
  site's WebAssembly with its notes sections stripped. Three of the fonts are cut down to the characters the page's own text holds (`fonts/`, made by
  `subset-fonts.sh` with fontTools, which says what stays; IBM Plex Mono is carried whole, because its licence reserves its name for unmodified
  copies): `tests/tacit-v2-dapp-fonts.test.mjs` draws the page's characters with the full and the cut fonts in Chrome and compares the pixels. A
  character outside the cut fonts (a name someone typed, a wallet's own message) is drawn by the system's font.
* **One esbuild.** The root `package-lock.json` pins the esbuild this build uses. `build/` has its own lockfile with a different esbuild, and Node
  takes that one first when `build/node_modules` is installed. The build stops with a message when the esbuild it loaded is not the root's, so a
  file made with the wrong one is never written: build from a checkout where only the root's `npm ci` was run.
* **One script, named by its hash.** The page's content security policy is `default-src 'none'; script-src 'sha256-…' 'wasm-unsafe-eval'; …`, naming
  the one script in the file. The build prints that hash ("the CSP hash"), and the page shows the hash of the script that is running under "Verify this
  file". `connect-src` allows `https:` (the endpoints below), `http://localhost`, `http://127.0.0.1`, `wss://relay.walletconnect.org` / `.com` and the three
  Nostr relays of the deposit address row below.
  Nothing else may load: no image, font or frame from a host.
* **IPFS.** `pin.sh` pins the built file on Filebase, reads it back through the public gateway, checks its SHA-256 against `dist/SHA256SUMS`, and writes the
  CID and gateway address to `dist/IPFS` (the record of this build's pin: the download page shows it, and a test holds the docs page to it). The CID is the file's
  content address under `ipfs add --only-hash dist/tacit-v2.html` with default settings (CIDv0, `Qm…`), so anyone can work it out from their own copy. With
  `--cid-version 1 --raw-leaves` the same bytes give a different CID, because the blocks are laid out differently; either is fine, and the SHA-256 is what says the
  bytes are the right ones. For a subdomain gateway, `ipfs cid base32 <Qm… CID>` gives the `bafy…` form. Credentials for Filebase are the maintainers' (keychain); the check needs none.
* **Download on the site.** `npm run build` copies the built file to `dapp/starfish/app/` with its own `SHA256SUMS`
  ([how](../../dapp/starfish/app/README.md)), served at <https://tacit.finance/starfish/app/>.

## What it contacts

On opening, the page reads Ethereum through the endpoints below (the chain's blocks, and whether tacit.wei names a newer version) and asks the leaders
that are switched on for their fee and state: the house leader through Tacit's private route (a forwarder carries the request sealed, so the leader does
not see your internet address), any leader you added straight. Every address below
can be replaced under **Settings**. A settings file can be saved and loaded again, so your
lists survive a new copy of the page.

| What | Default | Why | Replace with |
|---|---|---|---|
| Ethereum endpoints | `https://tacit-node-gw.onrender.com/eth` (Tacit's node gateway), `https://rpc.mevblocker.io`, `https://mainnet.rpc.buidlguidl.com`, `https://ethereum-rpc.publicnode.com` | reads of the Starfish contracts and their `Published` logs; every read that matters is asked of several. The first three serve logs (two of them are not Tacit's); publicnode answers calls only | Settings, "Your Ethereum endpoints": your own node first, any others after. `https://` addresses, or `http://localhost` / `http://127.0.0.1` |
| Registry | `TacitPayRegistry` on Ethereum, `0x0000000000029534a955A164223417fc5f4fA405` (the one tacit.wei reads), keys `rpc` and `leaders` | suggests more endpoints and leaders; read through your endpoints, taken only when two answer alike, kept for an hour | Settings: switch it off, or "Trust only my own node" |
| Leaders | the house leader, `https://api.tacit.finance/v2-beta`, switched on | takes your spends and puts them in blocks; quotes fees | Settings, Leaders: add any number, each with an on switch; switch the house leader off. Your own: [run your own leader](../../docs/STARFISH-SELF-HOST.md#run-your-own-leader) |
| Block source | the landing contract's own `Published` logs | the blocks, rebuilt from Ethereum | Settings: a leader as the source instead (its blocks are checked against the same records) |
| WalletConnect | `wss://relay.walletconnect.org` / `.com` | only when you connect a phone wallet | a browser wallet needs no relay |
| Private route (forwarders) | Tacit's forwarders, `https://tacit-evm-pool-forwarder.onrender.com` and `-2`; if neither answers, `wss://relay.primal.net`, `wss://nos.lol`, `wss://offchain.pub` | carries every request to the house leader, and to the deposit address relay when you complete a deposit made to your deposit address, sealed so that neither sees your internet address. If none answers: the leader's fee and state are read straight; a spend, a posted spend, an address published or looked up is sent straight only after you say yes (once a visit); the relay is not reached at all | "Complete with my wallet" sends it yourself instead, through your endpoints |
| Host check | the same endpoints | on a host the page does not know, reads which tacit.wei version serves it, to decide whether to ask before sign-in | nothing to set |

No endpoint is asked for code: everything the page runs is in the file. A leader sees what you send it (a spend, a fee request). The
`https://etherscan.io/address/…` links in the page are links, not loads.

## The account

* **Wallet signature.** One signature from an Ethereum wallet over a fixed message makes the Starfish key. It stays in the tab and is not kept, so a
  reload asks for the signature again. The first time an address opens an account in a browser the page asks for the signature twice and opens the
  account only when the two are the same. The same wallet signing the same message opens the same account on tacit.finance/starfish and in this file.
* **24 words.** A BIP-39 recovery phrase of 24 words (a 32-byte root, the same encoding as the tacit.finance PQ ID). The seed is
  `HMAC-SHA256(root, "tacit-v2-seed")`. In this mode no public key leads to the account, and a wallet is asked for only to pay a deposit. The words
  stay in the tab and are never stored. Lose the words and the account is gone.
* **Where to sign in.** A signature or the words are the key to the account. On a host the page does not know, it asks first. Known: tacit.wei.limo,
  tacit.gwei.limo, tacit.finance, this computer (a file or localhost), and a w4eth.io / wei.limo / gwei.limo address whose contract is tacit.wei's or one
  tacit.wei follows. A copy on your own web server is not known to the page: it asks, and you answer for that server.

## Where it keeps data

* **Private origin** (localhost, or a gateway host that carries the file's own CID or name, such as `<cid>.ipfs.<gateway>` or `name.eth.limo`):
  records and settings are kept in this browser, and checked blocks in IndexedDB.
* **Shared origin** (a file opened from disk, a gateway path `gateway/ipfs/<cid>`, or any site that serves other pages): another page on that origin
  could read this one's storage or write records it would act on. So the records live in the page's memory, and once the wallet is open they are also
  sealed (AES-GCM, under a key made from your wallet's root) into one entry of the shared storage: a reload brings them back, and another page sees only
  ciphertext. Settings that decide whom to trust (endpoints, leaders) are not read back from shared storage. While another page holds a handle on this
  one (`window.opener`), no seal key is made and nothing is sealed; when that other page is served from the same address and could reach into this one,
  no account is opened in the window at all, and the page says to open it in a tab of its own.
* **Light or dark.** The page follows your system until you press the button in the header. That choice is kept in this browser, on a shared origin too
  (`tacit-v2-dapp-theme`): it is read back only as "light" or "dark" and decides nothing else.
* **Backups.** "Disconnect and clear" with unfinished records saves them to a file first. Settings and swap records can be saved to files. The account
  itself needs only the wallet or the 24 words: balances are rebuilt from Ethereum.
* **What a lost browser record costs, and where it is found again.** A deposit that paid the contract and that no block took: Settings, "A deposit that
  did not arrive" finds it from the contract's events and takes it back. A withdrawal the contract could not deliver to a contract address: Settings,
  "A withdrawal that did not arrive". A deposit address given out earlier: Receive, "look for coins at my earlier addresses" (the account's first 16).
  A withdrawal as another coin whose details were kept in this browser only (not published, and no backup file) cannot be finished or refunded
  without them: publish it, or keep the file.
* The wallet does not run inside a frame, and a browser keeps its cryptography from a plain `http://` address on a network: use a file, localhost or https.

## How it is checked against Ethereum

The page rebuilds each block from the landing contract's `Published` logs (leaves, memos, nullifiers, deposit records) and compares the rebuilt note
root with the contract's. The badge says "Verified" only when they match, as answered by the endpoints the page asks. On the page's own list one
endpoint's answer is enough, unless another endpoint answers differently. On a list you changed, two must agree, one of them from your list or the page's
(the registry's alone are never enough). With "Trust only my own node" and one endpoint of yours, that one is enough and the badge says so ("Verified by
your node"). Anything else shows "Not verified" and why. Because the logs carry every block's data, a leader cannot hide, add or change a block for this page.

The badge checks the chain's records against the contract's root. It does not re-run the Ziren and SP1 proofs: the contract checks those on chain, and how to
rebuild the verifiers and compare their keys is in [docs/REPRODUCE-BETA.md](../../docs/REPRODUCE-BETA.md).

## Limits

* **Caps.** Each asset's deposits are capped, and the ops multisig can change the caps, at most once an hour. A cap limits deposits only: exits, moves
  and reclaims always work. The live value is `capOf` on the contract and on the tracker, <https://tacit.finance/starfish/>.
* **What a leader can do.** Delay or decline a spend, and see the spends sent to it. It cannot steal: every block is checked on chain by two proof legs.
* **What a leader cannot do.** Hide, add or change a block this page reads, or move funds.
* **Forced spend.** A spend no block has taken after an hour can be posted straight to Ethereum (Settings, Post a spend), with an escrow that goes to
  whoever lands the block that reads it; blocks must then take it. If no block lands for 20 minutes, or a posted spend waits 1 hour 20 minutes, anyone
  may land one.
* **Emergency exit.** If a posted spend is still not taken 30 days after it was due, anyone may freeze the chain (an idle chain never freezes). Each
  holder then commits a payout address, binds it an hour later, and a day after that the contract pays the balance out (`exit`, then `withdraw`).
* **If Tacit goes away.** Settings opens with "If Tacit goes away": send to a leader of your own, post a spend yourself when none answers (the card offers it
  after about five minutes), the emergency exit, and your own Ethereum node. The emergency exit needs no leader: when none answers, or when you tick "Ask no
  leader", the page reads every block's record from your Ethereum endpoints, rebuilds the frozen state and each note's proof on your device, and sends
  nothing until the rebuilt state hashes to the contract's `state()`. That read needs an endpoint that serves old logs, in one call or in ranges: your own
  node, or a provider's plan that serves `eth_getLogs`, typed into Settings. When we tried late on 22 December 2026 (UTC) only Tacit's node served the whole
  history in one call; MEV Blocker takes ranges of up to 10,000 blocks and sometimes stalls, publicnode refused (`Archive requests require a personal token`),
  and the others we tried were capped, needed a key or were rate limited. At 359 blocks this page makes 5 `eth_getLogs` calls (24 requests if two of your
  own endpoints must give every block alike), counted with stub endpoints in `tests/starfish-page-log-calls.test.mjs`; the main site makes 20. The checking
  tool (`tools/starfish-rebuild-state.mjs`) took 22 seconds through Tacit's node and 55 through MEV Blocker on its default path (10 calls), and 34 and 65
  asking 100 blocks to a call. This page keeps every block it has checked in your browser (not when it is served from an origin shared with other sites), so
  a later visit reads only the blocks since the last one. We have not timed it in a browser on a weak connection. All of it was rehearsed on a fork of the beta, with the file opened from disk and Tacit's servers blocked (block proofs
  stubbed there; see the [self-host guide](../../docs/STARFISH-SELF-HOST.md#if-no-leader-answers-or-every-leader-is-gone)). After a freeze the page also
  refunds the escrow of spends you posted with `force` that no block took (the contract's `refundForced`, one transaction each, then `withdraw`); that step
  is tested against stubbed chain answers, not against a real freeze.
* **Deposits come back.** A deposit no block takes in returns to its refund address after 7 days.
* **A beta.** What the reviews cover and what they leave out is under "For researchers" at <https://tacit.finance/starfish/docs/#researchers>. Not
  everything here is post-quantum: the page's "Post-quantum protection" box says which parts are and which are not.

## Not in this file

The Tacit EVM pool, the V1 TAC move, the Tornado note import (it needs a relay and circuit files that cannot sit in one file) and the alpha network.
Deposits of ETH, TAC, DAI or wstETH, and zaps from ETH, USDC, USDT, USDS, USDe or BOLD, go to the Starfish contracts from your own Ethereum wallet; a
zap relies on the DEX pools it swaps through.

## Source files

* `src/entry.js` the page's code: settings, wallet wiring, the chain block source.
* `src/chain-blocks.js` decodes `Published` logs into the blocks the leader serves, and keeps them. `src/block-store.js` keeps checked blocks.
* `src/rpc.js` a small JSON-RPC reader over the endpoint list (reads made in one instant go out as one request, and a read left without an answer is
  asked again), and a cross-checked read (`crossRead`). An endpoint is given 20 seconds. A read that asks several endpoints gives up on a slow one
  after 8 seconds only once two others have answered, so endpoints that are all slow (a poor connection) are waited for and a slow read is not a
  failed one; an endpoint from the registry that the read no longer waits for is asked nothing more for it.
* `src/registry.js` reads the on-chain registry. `src/leaders.js` probes leaders and posts a spend to every leader that is on.
* `src/lineage.js` which tacit.wei version serves the page, and whether this host is one to sign in on. `src/shared-store.js` private and shared origins.
* `src/theme.js` the light or dark switch.
* `src/phrase.js` the 24-word sign-in. `src/wc.js` WalletConnect. `src/review.js` the sheet that asks before anything is proven or sent.
* `src/app.js` the tabs, Receive, Leaders, Force, Withdraw-as-stable, the verification badge, the pool total beside it and the account's dollar values.
* `src/worth.js` what a private balance is worth, and the sum (shown only when no balance is left out). `src/quotes.js` keeps a withdraw-as price for
  20 seconds; the withdrawal itself is priced again by the wallet when it is made.
* `template.html`, `dapp.css` the page. `build.mjs` the build. `publish.mjs` copies the built file to the site's download folder.
* `pack-wasm.mjs` and `subset-fonts.sh` make the two committed inputs (`vendor/wallet-wasm.lzma`, `fonts/`); a build runs neither.

The dollar figures (the pool total, each coin's share of it, the account's values) come from prices read on chain through the page's own endpoints, at
the Ethereum block the badge agreed on, and are shown only when the endpoints agree: ETH from Chainlink's ETH/USD feed (an answer older than six hours
is not used), wstETH as ETH times the token's own `stEthPerToken()`, DAI at $1, TAC from the Precision pool's spot price. They are a guide; no amount
the page sends is computed from them.

A long scan says how far it is: the wallet takes blocks a stretch at a time, the page stays responsive meanwhile, and a thin line over the balances fills
as it goes (the badge counts with it while it says "Syncing wallet").

## Tests

From the repository root:

    node --test tests/starfish-chain-blocks.test.mjs    # the decoder against a real contract log; refuses cut or lying logs
    node --test tests/tacit-v2-dapp-rpc.test.mjs        # the endpoint reader
    node --test tests/tacit-v2-dapp-rpc-stall.test.mjs  # the reader and an endpoint that is slow, silent or will not take a batch
    node --test tests/tacit-v2-dapp-worth.test.mjs      # what a balance is worth, and when a sum is shown
    node --test tests/tacit-v2-dapp-quotes.test.mjs     # the withdraw-as price: asked at once on a pick, kept 20 seconds
    node --test tests/starfish-hex.test.mjs             # the wallet's hex conversion, against the old one
    node --test tests/tacit-v2-dapp-fonts.test.mjs      # the cut fonts draw the page's characters as the full ones do (Chrome)
    node --test tests/tacit-v2-dapp-lineage.test.mjs    # which hosts are known
    node --test tests/tacit-v2-dapp-sealed.test.mjs     # private and shared origins, the sealed copy
    node --test tests/tacit-v2-dapp-phrase.test.mjs     # the 24-word sign-in
    node --test tests/tacit-v2-dapp-router.test.mjs     # the leader router
    node --test tests/starfish-app-download.test.mjs    # the site's download folder matches dist, with its hashes
    node --test tests/tacit-v2-dapp.test.mjs            # the built file in real Chrome, from disk: one script, named by the policy; nothing sent
                                                         # anywhere; a sign-in and a full scan with no block request to the leader; settings refuse
                                                         # non-https addresses. Mainnet reads are real; every send is refused
    node tests/tacit-v2-dapp-fork.mjs                   # the built file in real Chrome against a mainnet fork (anvil): ETH, pay-with-ETH and
                                                         # USDC/USDT/USDS deposits
    node tests/tacit-v2-dapp-endpoints-live.mjs         # the default endpoints, live

The Chrome tests need Chrome, and the fork test needs `anvil`. The on-chain docs snapshot has its own tests in
[build/starfish-docs-onchain](../starfish-docs-onchain/README.md).
