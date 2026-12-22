# Starfish docs, backed up on Ethereum (tooling; nothing is deployed)

This folder builds a **self-contained snapshot of the Starfish beta docs** (the docs page with its "For researchers" section, "How it works" and
"Privacy") as one HTML document, and holds everything needed to store it on Ethereum as an
[ERC-8244](https://eip.tools/eip/8244) page: the chunk plan, an ownerless wrapper contract, its tests, a local rehearsal and the deploy steps.

**Status: being prepared.** No transaction has been sent. No contract exists. Do not describe the snapshot as stored on chain until the steps in
[Deploy](#deploy) are done and read back.

## What is in the snapshot

* The three static pages `dapp/starfish/docs/index.html`, `how-it-works/index.html` and `privacy/index.html`, as three parts of one document. The
  "For researchers" section is in the first, with the "Run it yourself" section.
* Inline CSS only. No script, no font, no image, no frame, no form, no relative link, and a content security policy of
  `default-src 'none'; style-src 'unsafe-inline'`. Links to other pages of the site and to GitHub and IPFS are absolute `https://` links; links among
  the three parts are in-page anchors.
* The proofs, reviews and pins the researchers section points at (Lean files, JadeWard's reports, pins, the IPFS manifest) are **linked, not
  copied**: they are large and live in other places. Their names, tags, commits and the IPFS manifest address are written in the page. Backing
  up those files themselves is a separate job (the IPFS manifest named in the section is the existing one).
* A box at the top says it is a snapshot and lists the SHA-256 of each of the three source files, so a reader can tell which version of the docs it
  is. The page's numbers are those of that version.

## Files

| File | What |
|---|---|
| `build.mjs` | makes `dist/starfish-docs.html` and `dist/manifest.json`; `--chunks` also writes `out/chunkNN.initcode.hex`; `--check` fails if `dist/` is out of date |
| `dist/starfish-docs.html` | the snapshot (committed, so it can be read and diffed) |
| `dist/manifest.json` | its size, SHA-256 and keccak256, the three sources' hashes, and the chunk plan with each chunk's code hash |
| `src/StarfishDocs8244.sol` | the wrapper contract: `html()` (ERC-8244), `request()` (ERC-5219 / ERC-4804). No owner, no steward, no upgrade |
| `test/StarfishDocs8244.t.sol`, `foundry.toml` | forge tests of the wrapper (no forge-std needed) |
| `plan.mjs` | the gas estimate, and the wrapper's creation data from the chunks' addresses. Sends nothing |
| `rehearse.mjs` | deploys everything on a local anvil from the plan's own data and compares `html()` with the page |
| `out/`, `forge-out/` | generated, git-ignored |

The tests are `tests/starfish-docs-onchain.test.mjs` (in the repository's `tests/`) and `test/StarfishDocs8244.t.sol`.

## Build and check

From the repository root, after `npm ci`:

    node build/starfish-docs-onchain/build.mjs --chunks     # dist/starfish-docs.html, dist/manifest.json, out/chunkNN.initcode.hex
    node build/starfish-docs-onchain/build.mjs --check      # exit 1 if the docs pages changed since dist/ was made

The output depends only on the three docs files and the `jsdom` version in `package-lock.json`: it reads no clock, no git commit and no network. Building
twice gives the same bytes; the test checks that. When any of the three docs pages changes, build again and commit the new `dist/`.

Read the page's figures from `dist/manifest.json` (`bytes`, `sha256`, `keccak256`, `chunks.count`); they change with the docs and none is written here.
To check a snapshot against the live docs, build from the same commit and compare `sha256`.

## Tests

    nice -n 10 node --test tests/starfish-docs-onchain.test.mjs                  # reproducible; self-contained; the researchers section is the live page's; the chunk plan reassembles to the page
    (cd build/starfish-docs-onchain && forge test --use <solc 0.8.37> -vv)      # the wrapper serves the page byte for byte; refuses a missing, reordered, duplicated or non-chunk contract and a wrong hash
    node build/starfish-docs-onchain/rehearse.mjs                               # the whole deploy on a local anvil, read back

`forge build` and `forge test` need solc 0.8.37: forge fetches it, or pass a local binary with `--use /path/to/solc`. `rehearse.mjs` needs `anvil` and a
`forge build` first for the wrapper's bytecode.

## Cost

Gas is paid by whoever deploys. `node build/starfish-docs-onchain/plan.mjs` prints the estimate for the current page; `rehearse.mjs` measures it on a local
anvil. For the page as built when this was written (about 78.7 KB, 4 chunks), anvil measured:

| Transaction | Gas |
|---|---|
| chunks 1 to 3 (24,576 bytes of code each) | 5,368,866 each |
| chunk 4 (the rest) | 1,129,491 |
| wrapper | 709,743 |
| total, 5 transactions | about 17.9M |

A full chunk costs about 5.4M gas, the same as tacit.wei's chunks on mainnet, under the per-transaction cap. ETH is gas times the gas price of the day
(at 1 gwei the total is about 0.018 ETH; at 0.1 gwei, one tenth of that). Re-run the two scripts for the page you are about to deploy.
Reading the page back (`html()` as an `eth_call`) costs about 0.6M gas of execution and nothing on chain.

## Deploy

### Who signs

* **Chunks and wrapper: any funded wallet.** The wrapper has no owner, so no authority is needed to deploy it, and nobody gets one by deploying it. A
  contract-creation transaction cannot be sent by the ops multisig itself (its `execute` calls an address), so the multisig has no part in these five
  transactions.
* **A name pointing at it: the owner of that name.** If the page should be served under a name (for example through a `.wei` or `.gwei` gateway), the
  account that owns the name signs one `setAddr`. For a name the ops multisig owns (`0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2`, 2 of 5 owners,
  one-hour delay) that is the queue described in the erc8244-dapps repository, `tacit-wei/deploy/TACIT-WEI-DEPLOY.md`, steps 6 to 8: two owners sign the
  op id of the call (`execute(address,uint256,bytes,bytes)`), and after the delay anyone releases it (`executeQueued`). **Do not point `tacit.wei`
  at this page**: `tacit.wei` serves the wallet. A name for the docs has not been chosen.

### Steps

1. **Freeze the docs.** Deploy from a commit whose docs pages are final. `node build/starfish-docs-onchain/build.mjs --chunks`, then `--check`, the
   node test, the forge test and `rehearse.mjs` must all pass. Write down the commit and the page's `sha256` and `keccak256` from `dist/manifest.json`.
2. **Estimate.** `node build/starfish-docs-onchain/plan.mjs` and check the wallet has the total plus a margin.
3. **Chunks.** For each `out/chunkNN.initcode.hex`, in order, send a contract-creation transaction (no `to`, `data` = the file's contents, gas limit
   about 5.5M for a full chunk). Record each receipt's contract address. Any wallet or `cast send --create` works; the data is the same format as
   tacit.wei's `out/*.creation.txt`, so its CreateX-based helper can be pointed at these files if deterministic addresses are wanted.
4. **Check each chunk.** `eth_getCode(chunk)` must be `0x00` followed by that slice of the page: its keccak256 is `chunks.plan[n].runtimeCodehash` in the
   manifest.
5. **Wrapper.** `(cd build/starfish-docs-onchain && forge build --use <solc 0.8.37>)`, then
   `node build/starfish-docs-onchain/plan.mjs wrapper 0xChunk1,0xChunk2,…` (the addresses in page order) writes `out/wrapper.creation.hex`. Estimate it
   first (`eth_estimateGas` on that data succeeds only if the chunks reassemble to the page, because the constructor reverts otherwise), then send it as a
   creation transaction.
6. **Read it back.** `cast call <wrapper> "html()(string)" --rpc-url <rpc>` unquoted must hash (SHA-256) to the manifest's `sha256`; `PAGE_HASH()` must equal
   `keccak256`; `chunkCount()` and `chunkAt(i)` list the chunks. Open `https://<wrapper>.w4eth.io/` (ERC-8244 gateway) and check it renders and loads nothing.
7. **Verify the source** of the wrapper on Sourcify and Etherscan (solc 0.8.37, optimizer 200 runs, evm `prague`, `bytecode_hash` none, no constructor
   arguments in the source: they are the chunks' addresses and the page hash).
8. **Record it.** Fill `deployment` in `dist/manifest.json` (chain id, wrapper, chunk addresses, page hashes, transaction hashes, the commit) and
   commit it. Only then change a page, a README or a doc to say the snapshot is stored on Ethereum, and link the wrapper's address.

### What this does not do

* It does not store the app file (`tacit-v2.html`). A page of the tacit.wei line for the app is a separate job, with its own wrapper, on the tacit.wei lineage's
  process.
* It does not make the docs permanent in the sense of unchanging truth: the snapshot is the docs as of one commit, and the live pages go on changing.
* It does not back up the Lean proofs, reviews or pins the researchers section links to.
* It does not send, sign or estimate anything on a network by itself: `plan.mjs` and `rehearse.mjs` touch only this computer.
