# Run the Starfish beta app yourself

The Starfish beta app is one HTML file. You can keep a copy, check it, and open it from your own disk or your own server, with your own Ethereum node
and your own leader, instead of trusting a website to hand you the code each time. This guide is for users and for researchers who want to verify what
they run. It covers the beta only (see [what the file leaves out](../build/tacit-v2-dapp/README.md#not-in-this-file)).

The same file is also stored on Ethereum, as the ERC-8244 page that the name `tacit.wei` points to: <https://tacit.wei.limo/> serves it, and its hash is
the one in `SHA256SUMS`.

## 1. Get the file and check it

Either way you end with a file called `tacit-v2.html`.

**Download.** <https://tacit.finance/starfish/app/> has the file, its `SHA256SUMS` and the commit it was built from. Check it next to the file:

    shasum -a 256 -c SHA256SUMS

**Build it.** The file names the git commit it was built from (the box "Verify this file" in the page, or `grep -o 'git checkout [0-9a-f]*' tacit-v2.html`).
In a clone of <https://github.com/z0r0z/tacit>:

    git checkout <that commit>
    npm ci
    node build/tacit-v2-dapp/build.mjs
    cat build/tacit-v2-dapp/dist/SHA256SUMS

The same sources, the same esbuild version (`package-lock.json`) and the same Node version give the same bytes; the commit is inside the file, so a
different commit gives a different file. If the hashes differ, use the Node version of whoever published the file.

**Compare against a second place.** A hash served next to a file by the same host shows only that the download was whole. Compare yours with your
own rebuild, with the release notes, or with the bytes on IPFS (below). When the on-chain copy is deployed, `html()` on the page contract gives a
third place to compare.

## 2. Three ways to open it

The page uses the browser's crypto, which a browser gives only to `https://`, `http://localhost` and files. A plain `http://` address on a network
does not work.

### (a) From disk

Double-click `tacit-v2.html`, or open it with your browser's Open File. Nothing to install.

* A file is a shared origin: every file you open from disk shares one storage with it. The page therefore keeps its records in memory and, once your
  wallet is open, seals them (AES-GCM, key made from your wallet's root) into one entry of that shared storage so a reload finds them. It does not
  read endpoints or leaders back from shared storage; set them under Settings each visit, or load your saved settings file.
* Browsers differ in what a file page may do. Wallet extensions inject into pages opened from a file in some browsers and not in others (a Chrome
  extension needs "Allow access to file URLs"). If your wallet does not show up, use (b) or sign in with the 24-word phrase.
* Your Ethereum node must answer requests from a file page. A file's origin is `null`, so the node must allow any origin (CORS `*`), which a node on
  your own computer can do and a public endpoint usually does.

### (b) Serve it on localhost

    mkdir starfish && cp tacit-v2.html SHA256SUMS starfish/ && cd starfish
    python3 -m http.server 8000 --bind 127.0.0.1

Open `http://localhost:8000/tacit-v2.html`. Any static server does the same (`npx serve`, `caddy file-server`, `nginx`). Bind to `127.0.0.1`, not to the
network, unless you mean to share it.

* `localhost` is a private origin for this file's purposes: records and settings stay in this browser's storage, and blocks the page has already
  checked are kept in IndexedDB so the next visit is quick.

### (c) Pin it on IPFS, or serve it from your own host

    ipfs add --only-hash tacit-v2.html      # prints the file's CID with default settings; the same bytes always give the same CID
    ipfs add tacit-v2.html                  # the same, and adds it to your node (then `ipfs pin add <cid>` keeps it)

The maintainers' pin of each build is recorded on its download page (<https://tacit.finance/starfish/app/>) and in `build/tacit-v2-dapp/dist/IPFS`: the
CID, the gateway address, and the SHA-256 of the file it holds. `ipfs add --only-hash` on your copy prints the same CID when the bytes are the same. (With
`--cid-version 1 --raw-leaves` the same bytes get a different CID, so compare the SHA-256 when in doubt.) A subdomain gateway needs the base32 form, which
`ipfs cid base32 <CID>` prints.

Open it through a **subdomain gateway**, where the CID is part of the host name: `https://<cid>.ipfs.<gateway>/` (for a local Kubo node,
`http://<cid>.ipfs.localhost:8080/`). The page recognises that host as belonging to this file alone and keeps its records in this browser. A path
gateway (`https://<gateway>/ipfs/<cid>`) shares its origin with every other page on that gateway, so the page treats it as a shared origin: records in
memory plus a sealed copy.

Your own web host works the same way, with these cautions:

* Serve it over `https://`, and treat the host as part of the trust. Whoever controls the host can swap the file, and a swapped file can take your
  key at sign-in. The page asks before signing in on a host it does not know (known: tacit.wei.limo, tacit.gwei.limo, tacit.finance, a file, localhost,
  and a w4eth.io or wei.limo address whose contract belongs to the tacit.wei line). Check the hash of what your host serves
  (`curl -s https://your.host/tacit-v2.html | shasum -a 256`) against yours.
* Give it its own host name. A host that also serves other pages makes the file a shared origin: the same sealed-copy rule applies.
* Do not add scripts, analytics or a wrapper page around it. The file's content security policy allows exactly one script and the page refuses to run
  inside a frame; a proxy that rewrites the file breaks the hash.
* Sign in (wallet signature or the 24 words) only on a copy whose hash you have checked, on a host you know.

## 3. Point it at your own Ethereum node

Settings, "Your Ethereum endpoints": add your node first. The page accepts `https://` addresses, and `http://localhost` and `http://127.0.0.1` (its
policy allows no other plain-`http` address, so a node elsewhere on your network needs `https://`, or a tunnel to localhost).

What the page needs from the node:

* `eth_call` and `eth_getLogs` over the landing contract's `Published` logs, from the contract's deployment block (the docs page names the contract and
  block). Some providers refuse wide log ranges; a node of your own does not.
* Browser access: CORS must allow the page's origin (for a file, any origin). For a node you run, for example `--http.corsdomain '*'` on geth or reth.
* How the badge counts: on the page's own list one endpoint's answer is enough, unless another endpoint answers differently. On a list you changed, two
  must agree, one of them from your list or the page's (the registry's alone are never enough). With "Trust only my own node" ticked and one endpoint of
  yours, that one is enough and the badge reads "Verified by your node". For a cross-check add a second node you trust. "Trust only my own node" also
  stops the page asking the on-chain registry's endpoints.
* To stop asking Tacit's node gateway and the public endpoints, remove them from the list once yours is in. Save a settings file so the list survives
  a new copy of the page.

## 4. Point it at your own leader

A leader takes your spends and puts them in blocks, and quotes fees. Reading the chain needs no leader.

Settings, Leaders: add an address (`https://…/v2-beta`, or `http://localhost:…`), switch it on, press Check. The house leader
(`https://api.tacit.finance/v2-beta`) is on by default; switch it off to send to your own alone. A spend goes to every leader that is on, and any one of
them can put it in a block. The leaders of the on-chain registry are suggestions only and are never switched on for you.

### If no leader answers, or every leader is gone

The first section of Settings, "If Tacit goes away", gathers the ways out and shows how each one stands:

1. **Send to a different leader.** Add its address as above and switch the house leader off. The page reads the chain from Ethereum, so nothing else
   changes.
2. **Post a spend yourself.** This is for leaders that are down and for leaders that are up but refuse or ignore a spend. If a leader refuses it, or none
   answers for about five minutes, the card says "Not accepted" and offers "Send it yourself". The main site's card also has "Skip leaders: post it to
   Ethereum yourself" under Send, which proves the spend on your device and posts it without asking a leader. The spend is posted
   to the core contract (`force(bytes)`) with an ETH escrow, at least 0.001 ETH, paid to the leader whose block takes it. The spend is then public and
   linked to your address. Settings offers the same for a spend a leader took that no block has taken after an hour. Blocks must then take posted
   spends in order.
3. **Emergency exit.** If a posted spend is still not taken 30 days after it was due, anyone may freeze the chain. The page then commits your payout
   address (one transaction), waits one hour (the contract's rule), binds your balance to that address (one transaction) and, one day later, pays it
   out. It publishes two of your keys and links your payout address to your account; the page says so before you start. None of it needs a leader:
   see "With no leader at all" below.
4. **Your own Ethereum node.** Settings, Ethereum endpoints: add your own, and switch on "Trust only my own node" to rely on it alone.

This was rehearsed on a fork of the beta, with the file opened from disk and Tacit's servers blocked. First with one leader running on the same
computer: a withdrawal through that leader, that leader switched off, the page offering "Send it yourself" and posting the spend. Then with no leader
running at all: the page read all 357 blocks of the fork from Ethereum and froze the chain (the fork's clock moved forward 31 days), then the commit,
the one-hour wait, the bind and the payout to the account owner, with "Ask no leader" ticked. Every request to the stopped leader failed and the page
went on without it. The block proofs were not real on the fork (its verifier contracts accept anything), so this tests the app and the contract's
timing rules, not the prover.

**With no leader at all.** The freeze and the exit need two things from outside the contract: the chain's frozen state (2,264 bytes) and, for each
note, a proof that it was never spent. The page asks leaders for them first and holds every answer to the contract's own `state()`. If none answers, or
you tick "Ask no leader: read every block from Ethereum myself (slower)", it reads every block's record (the contract's `Published` events) from your
Ethereum endpoints and rebuilds the state, the spent-note tree and each proof on your device. The rebuilt state must hash to the contract's `state()`
before anything is sent; a wrong record stops it with nothing sent. The same records give the page your own notes, so a new device or a cleared browser
still finds its balance. It says "Reading every block from Ethereum, N of M" while it works, and keeps what it has read for the next try while the page
stays open. The contract's waits are unchanged.

* *What it needs.* An Ethereum endpoint that serves `eth_getLogs` back to the beta's first block, in one call or in ranges: your own node (Settings,
  "Trust only my own node") or a provider's plan that serves it, typed into Settings (the endpoints you type are asked first). Free public endpoints mostly
  do not. We tried late on 22 December 2026 (UTC), asking for every event of the core contract since the beta's first block (43,496 blocks): Tacit's node served
  it in one call (2,399 logs, 26.7 seconds). MEV Blocker refuses more than 10,000 blocks in a call and sometimes stalls; read in ranges and asked again, it
  served all of it. In the same probe Cloudflare capped the range, Ankr needed a key, 1RPC had reached its usage limit, and the rest failed or were rate
  limited. On 23 December (UTC) publicnode refused `eth_getLogs` with "Archive requests require a personal token". So whoever means to be able to walk
  away should have their own node, or a plan that serves `eth_getLogs`, typed into Settings before they need it.
* *How many calls.* At the beta's present size of 359 blocks (43,637 Ethereum blocks since the first), counted with stub endpoints in place of Ethereum
  (`tests/starfish-page-log-calls.test.mjs`): the one-file page makes 5 `eth_getLogs` calls, one for each window of 9,500 Ethereum blocks. If you list your
  own endpoints and two must give every block alike, it also asks each block once more from a second endpoint: 359 single-block calls, sent about 20 to a
  request, 24 requests in all. The main site reads 100 blocks at a time, each in 5 windows, so it makes 20 calls. The number grows with the chain.
* *How long.* We have not timed either page in a browser on a weak connection. We timed the tool below on 23 December 2026 (UTC), through Tacit's node:
  22 seconds on its default path (`--read windows`: the one-file page's windows, plus 5 calls for the `Landed` events it checks each block against, 10 calls
  in all) and 34 seconds with `--read heights` (100 blocks to a call over the whole range, 4 calls, plus the same 5: 9 calls in all), about 2 seconds of
  each to rebuild on a laptop. Through MEV Blocker the two took 55 and 65 seconds, each with one call that stalled for 45 seconds and was asked again. The
  page keeps what it has read while it stays open. The one-file page also keeps every block it has checked in your browser (not when it is served from an
  origin shared with other sites), so on a later visit it reads only the blocks since the last one.
* *Try it without the page.* `node tools/starfish-rebuild-state.mjs --rpc <endpoint>` only reads. It checks every block against the contract's own
  record of it. When an endpoint stalls or drops the connection it asks again (four times, with a pause), it waits out a rate limit, it cuts a range the
  endpoint refuses (to the limit the endpoint names, or by half), and it keeps every range it has read. An endpoint that will not serve the logs stops it
  with a plain message. `--read heights` asks for 100 blocks to a call, as the main site does, over the whole range at once (cut into windows when the
  endpoint refuses that; the main site cuts each call into windows of 9,500 blocks); `--timeout SECONDS` sets the time each call gets (45 by default).
* *What an endpoint can and cannot do.* It cannot make the contract pay anything that is not in the chain: the contract checks every note and proof
  against the frozen chain. It can refuse or answer wrongly, and the page then stops with nothing sent. It can also garble a memo, so that one of your
  notes is not found and the payout is short: if it is, try another endpoint before you pay out.
* *What the payout is.* Each note's full worth at the frozen rate, with no exit fee. The account line shows what a normal exit would pay, which keeps
  0.1% back, so the payout can be 0.1% more than the line showed (in the rehearsal, 0.399327 ETH paid and 0.398927 shown).
* *Spends you posted that no block took.* The escrow of a spend you posted with `force` that no block took is not in the payout. After the freeze the
  contract credits it back to the address that posted it when anyone calls `refundForced(index)`, and `withdraw` then pays it. The page does this for the
  connected Ethereum wallet: it reads the contract's own queue (`queueDone`, `queued`, `forcedBy`, `forcedFee`, up to 2,048 waiting entries in one look),
  lists your entries with what each holds, and refunds them with one transaction each, confirmed in your wallet. The payout then withdraws that credit
  too, or a button withdraws it on its own. It has been tested against stubbed chain answers (`tests/starfish-exodus-refund.test.mjs`), not against a
  real freeze.

The limits of the emergency exit are also in the [build README](../build/tacit-v2-dapp/README.md#limits) and in the site docs.

### Run your own leader

Landing blocks is open to the holder of a seat in `TacitSeatsV2` (a staked seat; see [V2-README](V2-README.md), "TacitSeatsV2") and, when a turn passes
unused, to anyone once the window has run (20 minutes after the last block). A leader runs two proof legs (Ziren and SP1) and pays Ethereum gas for each
block, so it needs provers on large machines and a funded landing wallet. Read these before you start, in this order:

1. [V2-DEPLOY-RUNBOOK.md](V2-DEPLOY-RUNBOOK.md): the leader and node, client identity and the settings that matter.
2. [V2-LAUNCH-SETTINGS.md](V2-LAUNCH-SETTINGS.md): the leader's and node's settings (tip floors, batching, balances, per-client limits).
3. [REPRODUCE-BETA.md](REPRODUCE-BETA.md): rebuild the two block programs and check their keys against the pins.
4. The code: `starfish-leader/` (the leader; `start.sh` and `Dockerfile` start it with its node) and `contracts/starfish/node/` (the node). The leader
   serves `GET /state`, `GET /fee`, `POST /spend`, `POST /forced` and `GET /receipt/<id>`, which is what the app calls.

This guide does not promise that a seat is available to you; the seat terms are on the contract.

## 5. What you are trusting, and what you are not

| You trust | Why |
|---|---|
| The file you checked (its hash, or your own rebuild) | it holds all the code the page runs |
| The Ethereum endpoints you set | blocks are rebuilt from their logs and compared with the contract's root; on the page's own list one is enough unless another disagrees, on a list you changed two must agree unless you tick "Trust only my own node" with one endpoint of yours |
| Your wallet, or your 24 words | they are the key to the account |
| The Starfish contracts and their verifiers | they hold the funds and check every block's proofs |
| The DEX pools a zap swaps through | only when you pay with, or withdraw as, another coin |

| You do not need to trust | Why |
|---|---|
| A leader, for what your page reads | it cannot hide, add or change a block the page rebuilds from Ethereum |
| A leader, for your funds | every block is checked on chain; a leader can delay or decline a spend, and you can post one yourself |
| A website, for the code | you run your own copy of the file |

It is a beta, with deposit caps. What the five independent reviews cover and what they leave out, and the formal-verification results, are under "For
researchers" at <https://tacit.finance/starfish/docs/#researchers>. The page's "Post-quantum protection" box says which parts are hash-based and which
are classical; the file as a whole is not described as post-quantum here.

## 6. Check what the file does

* **It contacts only what you set.** Open the browser's network panel: requests go to your Ethereum endpoints, to leaders you switched on, and, if you
  connect a phone wallet, to WalletConnect. The page's own policy forbids any other load.
* **One script.** The policy names the script by its hash (`script-src 'sha256-…'`), and "Verify this file" shows the hash of the script that is
  running. Extract the policy from the file and compare with the build's printed "CSP hash".
* **Tests.** The built file is tested in a real browser, opened from disk (one script, named by the policy; nothing sent anywhere; a sign-in and a
  full scan with no block request to the leader) and against a mainnet fork. The commands are in the
  [build README](../build/tacit-v2-dapp/README.md#tests).

## 7. A copy on Ethereum

This app file is stored on Ethereum as an ERC-8244 page: the name `tacit.wei` points to its contract, `html()` there returns the exact bytes, and
<https://tacit.wei.limo/> serves them, so a copy can be fetched and hashed against `SHA256SUMS` with no Tacit server involved.
The docs page and its "For researchers" section can be built into a self-contained snapshot for storing the same way; the tooling is in
[build/starfish-docs-onchain](../build/starfish-docs-onchain/README.md). That one is not deployed.
