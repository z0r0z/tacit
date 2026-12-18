# tacit.finance on TacitBlocks v2: design and UI brief

> **Historical working brief (2026-12-07), kept for the record.** Its "local only" instructions no longer apply; V2 is live at
> [tacit.finance/starfish](https://tacit.finance/starfish/). Every V2 document is listed in [`V2-START-HERE.md`](V2-START-HERE.md).

For the design and UI team that reworks tacit.finance around the new pool (TacitBlocks v2). Written 2026-12-07 by the v2 lead for z.

**This brief and the work it asks for are local only.** It lives on the local branch `starfish-spec`, which holds the whole v2 stack.
Nothing from it is pushed, deployed, posted or shown outside this machine until z says so. Read "Branch and commits" before the first commit.

## 1. What we are doing

The ETH side of tacit.finance moves onto TacitBlocks v2, and the site handles the move for the user. Bitcoin moves to v2 later. Until
then the Bitcoin side keeps a short list of features.

- **New money goes to v2.** Every new ETH deposit on the landing page's tile goes into the v2 pool, and so does every deposit made
  anywhere else on the site.
- **Sends go through v2.** A send hops into v2 by default. A user who wants to stay where they are keeps a quiet option to send within
  the earlier pool.
- **Earlier balances find their way over.** The site finds the user's ETH in the earlier pools and offers a one-step move into v2.
  It nudges, and never forces. An earlier balance always stays withdrawable.
- **Kept on the earlier pool for now:** the confidential pool's farm and swap, for ETH and SPX only (SPX is the largest deposit there),
  including the SPX shield flow.
- **Everything else nudges into v2**, Tacit pay above all.
- **Bitcoin side, for now:**
  - TAC silent payments and silent BTC sends are the focus.
  - Kept: the TAC slow and fast bridges, and the ETH↔BTC atomic swap (small amounts).
  - All of these are phased out later, as Bitcoin comes to v2.
- **Stealth addresses become part of v2** (section 6): paying anyone privately out of v2, and anyone paying into v2 privately.
- **Simpler overall.** Fewer tabs, fewer assets and fewer choices on the ETH side. The user sees one pool and one balance per asset.

The user should not need to know that v1 and v2 exist. No version numbers in the main UI. Where the earlier pool has to be named, call it
"your earlier balance" or "previous pool", never "v1", "classic" or "legacy". The word "classic" already names another page, which is out
of scope.

## 2. What v2 is, as far as the UI is concerned

Full spec: `docs/TACITBLOCKS-V2.md` (read "What it is", "Changed", "Forced spends", "Moving in", "Zaps", "The wallet").

- **Sign-in and the wallet's seed.** One sign-in opens the earlier wallet and v2. The v2 seed comes from the sign-in's root
  (`seedFromRoot(root)`), never from the earlier Tacit key: every tacit1 address shows that key's public key, so a v2 seed made from
  it would fall to a quantum computer with it. The spec's "The wallet" section has the rule; in short:
  - passkey: the root is the PQ ID root, the passkey's PRF output for `CHAIN_SALT` (`prf-wallet.js`), asked for in the same prompt;
  - a wallet's signature of the identity message (`evm-wallet.js`): the root is `signatureRoot(sig)`, taken before the signature's
    bytes are cleared. Offer such users a passkey later ("move to a passkey"; do not call a wallet-signature account quantum-safe: its keys rest on the Ethereum signature, see `docs/QUANTUM-STATUS.md`); the wallet then moves their notes to the
    passkey's keys.
  - A new user's sign-up offers the passkey first and the wallet signature second: with no earlier money to bring, they can start
    on a passkey, whose keys do not rest on an Ethereum signature.
- **Addresses.** A v2 address is long: `tacit2:` and 2,508 hex characters, because it carries a post-quantum key. Its short form,
  `tacit2:` and 64 hex characters (`shortAddress`), is what people see, copy, read out and put in name records. A sender's wallet
  fetches the whole address for a short one and checks it (`shortAddressMatches`); a mistyped short address matches nothing and can't
  send money elsewhere. The "show addresses in full" rule (section 5) means the short form here, with the whole address behind a copy
  button and in a QR code (capital hex fits a QR code's alphanumeric mode).
- **Existing addresses and names keep working.** On first v2 sign-in the wallet registers its v2 address under its tacit1 key in
  the ERC-6538 registry the site already uses: `registerKeysOnBehalf`, signed by the tacit1 key's Ethereum address, scheme
  `0xd595edc167df8217bed6d40e5b5e537217f0289fe7bfb442659d61d6e0658c72` (keccak256 of "tacit-v2-address-registry"), sent by the relayer
  so the user pays nothing.
  - **What it stores:** the address's 32-byte hash (the short form's bytes), not the whole address. The whole address follows the
    call's arguments as extra calldata, which the registry ignores. Measured on the live registry's code: 118,979 gas, against
    994,328 to store the whole 1,254 bytes.
  - **The node:** the wallet also posts its whole address to the node, which keeps it by hash.
  - **Sending to a tacit1 address,** or to a name whose Tacit record holds one:
    1. Read the hash from the registry.
    2. Get the whole address from the node by its short form, or from the registering transaction's calldata (its
       `StealthMetaAddressSet` log names the transaction).
    3. Check it with `shortAddressMatches`.
    4. Send in v2.

    With nothing registered yet, the send goes through the previous pool as today.
  - A name's Tacit record (`confidential-names.js` `RECORD_KEY`, the .wei names included) may hold a short v2 address instead; tell
    the two apart by their prefix.
  - The registry link rests on the tacit1 key, a classical one, so the wallet keeps the first v2 address it resolves for each contact
    and says so plainly if a later lookup differs.
- **Assets:** ETH, TAC, DAI and wstETH (asset ids 1 to 4).
  - Notes count shares of that asset's pool, and a share's value only rises.
  - The wallet shows values in the asset; it converts shares at the current rate.
- **Fees:**
  - Every spend of notes pays a small least fee in shares that stays with holders: 0.00001 ETH, 0.01 TAC, 0.02 DAI, 0.00001 wstETH.
  - On top of that, a tip pays the leader, who pays the gas; the node quotes it (`GET /fee`).
  - An exit leaves 0.1% in the pool.
  - Show one fee number with a breakdown on tap.
- **Caps.** Each asset's pool has a cap, which the ops multisig can change, at most once an hour (launch values: 10 ETH, 100,000 TAC,
  25,000 DAI, 10 wstETH). Read it live from `GET /fee` (`cap`) or the contract's `capOf(asset)`, never from a constant. A deposit that would pass the
  cap is refused by the contract; one that was made but no longer fits (the cap lowered, or others taken in first) can be taken back at
  once. Show the room left, and stop a deposit that doesn't fit before the user signs. A cap never holds anyone in: exits always work.
- **Deposits.** One transaction:
  - ETH: the chain's `deposit` with value.
  - TAC and wstETH: an EIP-2612 permit to the zap.
  - DAI: DAI's own permit, which has a different shape from EIP-2612; the zap has a function just for it.
  - Any token: Permit2 for an exact amount.
  - ETH can also go in as wstETH (`depositEthAsWsteth`).
  - The wallet builds the deposit spend first. Its body fixes the amount, so the call takes no free amount.
  - A deposit names a refund address, which gets the deposit back if no block takes it in. The default is a fresh address, not the
    connected wallet's (section 6).
- **Sends and exits.**
  - The wallet (`contracts/starfish/wallet`, browser bindings in `wasm.rs`) scans, builds and proves the spend on the device, and hands
    the bytes to the node (`POST /spend`), whose leader puts it in a block.
  - An exit pays an Ethereum address when its block lands.
  - Typical time to a block is minutes. Show "sent, waiting for a block", then "in block N".
  - Refuse any protocol contract as an exit, refund or reclaim destination: every address in section 3, the box contract's boxes,
    the tokens, and the earlier pools' contracts. Money sent there is lost, and the contracts can't refuse every case themselves.
  - Read each asset's pool and shares (`AssetTerms`) from the landing contract's `pools(asset)` through the user's own RPC, never from
    the node alone. The wallet prices deposits and exits from them without checking, and a deposit priced from a lying source buys
    too few shares; the contract refuses one that asks for too many, never one that asks for too few.
- **If the leader ignores a spend:** the user can post it to the forced queue (`TacitBlocksV2.force`, payload from `POST /forced`).
  Every block must take it within the force delay (1 hour at launch). The UI offers this after a spend has waited past a threshold, as
  "Send it yourself" (a public Ethereum transaction that costs gas). `force` is payable: it escrows ETH, at least `forceFeeNow()`
  (it follows the base fee, between 0.001 and 0.01 ETH at launch), and the contract pays the escrow to whoever lands the block that
  takes the entry. Quote `forceFeeNow()` and add some for the base fee's next move; any more is escrowed whole. It is the user's
  guarantee and should be easy to find, never in the way.
- **Moving in from the earlier pools: deposit boxes (`TacitV2Boxes`).**
  1. The wallet takes its next box: an address from the seed and an index (`new_box`).
  2. The earlier pool's withdrawal pays that address with a plain transfer.
  3. Once the payout has landed, the wallet signs a completion (`complete_box`), and anyone can send it; the tip in the signature pays
     whoever does.
  4. A box can also be reclaimed to any address at any time with a signature (`reclaim_box`). Nothing is ever stuck in a box.
  - The move is public: the earlier pool's withdrawal and the box's completion are linked on chain. Say that once, plainly, where the
    user starts a move.
- **Exodus.** If the chain ever stops for good, there is a way out that needs no proofs. The contract, wallet calls and node
  endpoint are built; its UI comes later. Leave room for a "recover my funds" path in the account area. Don't build it yet. When it
  is built, the wallet sends the commit call on every deployment the seed holds notes on (`exodusCommitCalls`, each on its own chain),
  waits until each has settled, reads `commits(c)`, the block's time and `frozen()` from each chain at one settled block and hands
  them to `exodusBindCall` (which refuses until all are in order), and makes exits only while the chain binds the notes to the user's
  own address (`exodusExitCalls` checks it). The first address a seed commits to on a deployment is final there: commit only to a
  durable address the user controls.
  The JS signatures are unchanged: `exodusCommitCall(to)`, `exodusCommitCalls(to, elsewhere)`, `exodusBindCall(to, elsewhere,
  reads)`, `exodusNullifiers()`, `exodusExitCalls(state, witnesses, bound, to)`. What they encode changed with the split keys: the
  commitment is keccak256(abi.encode(chainid, lander, bindKey, nullifierKey, to)), the bind call is `bind(bytes32 bindKey, bytes32
  nullifierKey, address to)` (100 bytes) and each exit note's rho is six words (`uint256[6]`). A bind reveals the bind key and the
  nullifier key, which spend nothing but link the seed's spends on every deployment: say so plainly in the recover screen.

## 3. Contract addresses (CREATE3, the same on every chain)

These are deployed on Ethereum mainnet (16 December 2026, deploy block 26,645,808), through CreateX, from the protocol's deployer. The
addresses follow from the salts alone, so they hold whatever the constructor arguments are. Wire them through the deployment config as
the other pools are.

| Contract | Address | What the UI does with it |
|---|---|---|
| TacitBlocksV2 (the chain) | `0x000000000000001a8f86d612db457d7c0252a282` | ETH deposits, forced spends, reclaiming a waiting deposit, reading caps and state |
| TacitV2Zap | `0x0000000000005d6d505cda49ff6c6b2fa23c3632` | Token deposits with a permit (TAC, DAI, wstETH), ETH as wstETH |
| TacitV2Boxes | `0x0000000000004a589ba6e2eda4b4f4909bba600c` | Box addresses (`boxOf`), completions and reclaims (moving in, private receive) |
| TacitV2Calls (exit and call escrows) | `0x000000000001d6c63b3b5a3013ab50215c407afb` | `escrowOf`, `execute` and `refund` for an exit that runs calls |
| ZirenBlockVerifier | `0x0000000000005e0ddc8e5d477bcda62e21b5f1fc` | None (verifier) |
| SP1BlockVerifier | `0x000000000000d3a9d3c6ca12d444d32e4e42681b` | None (verifier) |
| SP1VerifierPraxis | `0x000000000000fa120efbce808fb2e21a1fba21f6` | None (verifier) |
| TacitSeatsV2 (leader turns; its place in `create3.json` is named `FixedTurns`) | `0x000000000001c30175a9c8d3f72cd1b756fcd312` | None |
| TacitV2Hasher (exodus hashes) | `0x000000000000d60948f04bae9eef705346924947` | With the chain, which takes its address |
| Ziren shrink verifier | `0x000000000001a133bb85ca514d60ef5a62acbeea` | None (verifier) |
| ZirenStreamGate | `0x0000000000015049bb296f7709d3994b1ec5cd17` | None (the leader's streaming calls) |
| TacitV2Lens | `0x0000000000013d13b17f26ed92c1a145c047ef05` | None (advisory `check`) |

The Ziren shrink verifier also uses a WHIR verifier, a closing module and 36 kernel contracts, whose addresses are in `create3.json` too.
Each address holds the code in `contracts/starfish/programs/pins.json`; `contracts/starfish/script/verify-pins.sh` checks that
(`docs/REPRODUCE-BETA.md`).

- Box addresses are not in this table: each is CREATE2 by TacitV2Boxes from (asset, owner), computed with `boxOf` or by the wallet.
- The deploy script (`contracts/starfish/script/DeployTacitBlocksV2.s.sol`) deploys to exactly these addresses from
  `contracts/starfish/script/create3.json`, and refuses to deploy anywhere else on mainnet.
- If ops ever switch TAC (an emergency path), the new TAC appears at the chain's `SWITCHED_TAC()`, an address fixed from deployment.
  Read the TAC the chain uses from `tacToken()`, never from a constant, and treat `SWITCHED_TAC()` as a protocol address before a
  switch.
- External contracts the UI already knows stay as they are: Permit2, the TAC, DAI and wstETH tokens, the ERC-5564 Announcer
  `0x55649E01B5Df198D18D95b5cc5051630cfD45564`, and the ERC-6538 registry `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`.

## 4. Page by page

### Landing page ETH tile
- A deposit goes to v2: build the deposit spend in the wallet, then send `deposit{value}` to the chain.
- One amount field, the fee line, the cap's room left, and one button.
- After it lands, the balance shows in the v2 account.
- If the user has an earlier balance, a quiet line under the tile says so and offers the move (below).
- Today's 1 ETH per-deposit limit belongs to the earlier pool and doesn't carry over: v2 has its own caps (section 2).

### Send
- **Default: v2.**
  - From a v2 balance, it's a private send inside v2 to a v2 recipient, or an exit to an Ethereum address (a one-time address where
    the recipient has one; section 6).
  - From an earlier balance, the send first moves the money into v2 through a box (same flow as "Move to v2"), then sends. Show it as
    one action with two steps and their progress.
- **Option: "Keep it in the previous pool".** A small toggle or link, off by default, shown only when the user has an earlier
  balance. It runs today's send unchanged.
- Recipient field: a v2 address (short or whole), a tacit1 address, an Ethereum address, an ENS or .wei name, or a stealth
  meta-address (`st:eth:0x…`). Detect which, and say in a few words what will happen:
  - a short v2 address: fetch the whole one and check it, then send in v2;
  - a tacit1 address, or a name pointing at one: look up its v2 address (section 2) and send in v2; with none registered, send
    through the previous pool, with one line saying the recipient gets it there.
- **Progress: three states, shown the moment the user taps send.** A block takes minutes to prove and land, so the wallet shows
  the spend as done from the user's side as soon as the node takes it, and counts down to the landing:
  1. **Sending:** the wallet proves the spend on the device (a few seconds).
  2. **Accepted, landing in ~N min:** the node checked the proof and the notes, and the spend is in the next block. The spent notes
     are locked in the wallet from here, so nothing can spend them twice. N is the node's estimate (`GET /fee` and the block's
     status); show a progress bar, not a spinner. The user can close the page: the wallet picks the state up again on return.
  3. **Landed:** final on Ethereum, with a link to the landing transaction. Exits show as paid.
  - On the recipient's side, an accepted payment shows as **Incoming, landing in ~N min** and becomes spendable once it lands.
  - If a leader drops an accepted spend, the wallet sends it again, and past the force delay offers to post it on chain itself
    (a forced spend). The user never loses the spend, only time; say so in one line, never as an error.

### Tacit pay (`/pay/`, `/pay/eth/`)
- Moves to v2. Payment links and requests pay into v2:
  - a payer already in v2 sends a private note;
  - a payer outside pays a one-time box address (section 6).
- Existing pay balances get the earlier-balance treatment: a move-to-v2 card, and withdrawals kept working.

### Earlier balances: find and move
- One place, in the account area, lists every earlier balance v2 can hold:
  - ETH in the earlier confidential pool (shown today as "tETH");
  - ETH in the pay pool;
  - TAC, on the Tacit chain or as a note in the earlier confidential pool.
- Each shows its amount and has a "Move to v2" button and a plain "Withdraw" link.
- Other earlier balances (cUSD, cBTC, SPX, the pay pool's tokens) stay where they are and withdraw as today. SPX keeps its farm and swap.
- **Move to v2:**
  1. take the next box of the asset;
  2. run the earlier pool's withdrawal to that box address, with the existing withdrawal code and the box as recipient:
     - earlier pool: `unwrapNow` / `assetOutNow`;
     - pay pool: its withdraw;
     - Tacit chain: an exit to the box's address. The boxes contract collects the chain's credit when the box completes.
  3. wait for it to land;
  4. sign the completion and hand it to the leader or keeper.
- Show each step and survive a reload in the middle: the box index and the stage are kept on the device, and the box address can always
  be found again from the seed.
- **Nudges:** a dismissible banner on the pages where earlier balances live, and the line on the landing tile. No modal blocks anything,
  and no countdown.

### Confidential pool farm and swap (kept, ETH and SPX only)
- The swap tab and the farm/earn tab stay for ETH and SPX, including the SPX shield.
- Other assets in those tabs: withdraw-only (the button to take money out stays; the rest goes).
- A short line in the earn tab points to v2 for everything else.

### Everything else on the ETH side
- Features not named above go withdraw-only where users may hold money, and are hidden where they can't.
- List each one you hide or narrow in your report, with the file and the reason.

### Bitcoin side
- **Focus:**
  - TAC silent payments (sending TAC to and from silent-payment addresses);
  - silent BTC sends (BIP-352).
- **Kept:**
  - the TAC slow bridge and fast bridge;
  - the ETH↔BTC atomic swap. Keep its amounts small, with today's limits shown plainly.
- **Everything else on the Bitcoin side:** withdraw- or exit-only where a user may hold a balance (Bitcoin shielded pool notes, for
  example, must stay exitable), hidden otherwise.
- A line on the Bitcoin pages says Bitcoin is coming to v2. It makes no date promise.

## 5. Design direction

- **Keep the logos and animations.** Calm, not flashy; "less tacky" never means removing them.
- **Copy:**
  - no hedging copy, disclaimers or footnotes that undercut the page;
  - say what happens in plain words;
  - where a user should know something (a move is public, an exit's amount is public), say it once, short, at the point of action.
- **Page titles** follow the existing convention (see the new-page checklist).
- **Phones first.** Every flow works at phone width with no sideways scrolling.
- **One balance per asset.** The account shows each asset once. Its earlier part, if any, sits underneath with the move action.
- **Progress over spinners.** Every multi-step flow (move, box completion, forced spend) shows where it is, survives a reload and says
  what to do if it stalls.
- Start from the existing tokens and components; don't make a second design system.
- The earlier reskin rules in `docs/DESIGN-BOUNTY.md` still hold:
  - no new dependencies, CDNs or remote fonts, and no wider CSP;
  - keep the ids, `data-` attributes and classes `tools/weld-check.mjs` reads (or update the check in the same commit);
  - keep the menu and footer order `tools/chrome-check.mjs` checks;
  - show addresses in full (`addrView`);
  - keep "Submitted", "in flight" and "confirmed" as different words;
  - keep the tile's skeleton height locks.

## 6. Stealth addresses in v2

The site already has stealth withdrawals and Private receive on the earlier system:
- ERC-5564 one-time exits, scheme 1, and post-quantum ERC-8441 scheme 3 behind flags;
- an ERC-6538 registry;
- the leader announces exits through the ERC-5564 Announcer;
- the inbox finds payments; an ETH sweep;
- see `docs/STEALTH-WITHDRAW.md` and `dapp/stealth-*.js`.

v2 should make this the normal way money enters and leaves privately.

**Paying out of v2 to anyone (stealth exit).**
- The send flow exits to a one-time address derived from the recipient's registered meta-address, instead of to their public address,
  whenever the recipient has one.
- Prefer scheme 3 (post-quantum, which fits v2) when the recipient has registered it, else scheme 1.
- The leader announces the exit. Hand the announcement over with the spend:
  `POST /spend { payload, announce: { scheme, ephemeralPublicKey, viewTag } }`.
  - Scheme 1: a 33-byte key. Scheme 3: 33 + 1,088 bytes.
  - The node takes it only with an exit to an address. It keeps it with the spend, through a restart.
  - The leader sends `Announcer.announce` just before it pays that exit out. The metadata follows ERC-5564: view tag, then
    `0xeeeeeeee` and `0xee…ee` for ETH, or `a9059cbb` and the token for a token, then the amount the address received. The app's
    existing scanners already read both forms.
  - If someone else pays the exit out first, the leader announces it on its own after two minutes.
- Any ERC-5564 wallet finds the payment.

**Receiving into v2 from anyone (Private receive, v2).**
- **A payer who is in v2:** a private note to the recipient's v2 receive code. Best case: nothing public at all.
- **A payer outside v2, with a plain wallet or an exchange:** a fresh deposit box address, one per payer or per request, as a QR and a
  link.
  - The money sits at that address until the recipient's wallet signs its completion into v2. No gas for the recipient: the
    completion's tip pays whoever sends it.
  - The wallet watches its next few box indices per asset (a gap limit, as an HD wallet does) to notice payments.
  - Each box index is used once.
- **A payer with a stealth-aware wallet** (our own app, when paying someone's meta-address): pay the box of the one-time address,
  `boxOf(asset, oneTimeAddress)`, instead of the one-time address itself.
  - The recipient's one-time key then signs the box's completion: gasless, for any of the four assets, straight into v2.
  - Announce it as a normal ERC-5564 announcement of the one-time address. The recipient's inbox checks that address's boxes.
- **A third-party ERC-5564 payment to the one-time address itself:**
  - ETH is swept into v2 with one transaction from the one-time key (a v2 deposit paying its own gas, as today's ETH sweep does).
  - Tokens there need a little ETH for gas; say so.

**Defaults that keep people unlinkable.**
- Refund addresses and exit destinations default to fresh addresses derived from the wallet, not the connected wallet's address.
- Choosing the public address is allowed, with a one-line note.
- Never reuse a box or a one-time address.

## 7. Where things are today

Paths are under `dapp/` on `origin/main`, with line numbers as of 2026-12-07; lines drift, so search for the name. Read files with
`git show origin/main:<path>` until `origin/main` is merged into your branch.

**Two earlier deposit targets.**
- The landing tile's default Shield ("Swap, farm, borrow") puts ETH in the earlier confidential pool `0x000000000Ed1eabD231Be41d93b719056F7febFC`
  through the wrap-with-tip forwarder `0x000000D218B03db5837943b0b05DeA2965AE956e` and a relay settle. The UI calls that balance
  "tETH": it is the pool's ETH asset (`teth/read.js` reads the same pool), not a pool of its own.
- "Pay anyone" puts ETH in the pay pool (TacitEvmPool `0x000000c2A20657CE25f2Ba99737933D031AFBEE9`, router
  `0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5`) with `transact`, proven on the device.

**Landing page and its tile.**
- `index.html` (title "tacit defi"; the tile is `section#hx`, about l.3201) loads one module, `front/main.js` (16k lines; `/tac/` and
  `/spx/` load it too, generated by `build/build.mjs` `tacPage`/`spxPage`). `front-route.js` routes; `front-guard.js` shows a reload
  card if the module fails.
- `front/main.js`:
  - addresses: `ADDR` l.85-106, `DEVICE_CHAINS` l.117, `EVM_POOL`/`EVM_ROUTER` l.122;
  - the private route is installed at l.58;
  - tile state `HX` l.10415, tabs `HX_HEAD` l.10420, the shield sources `HX_SH` l.10452, the routes `HX_WAY` l.10470 (`'ether>defi'`,
    `'ether>pay'`, …), `paintHx` l.15394;
  - deposit dispatch `hxGo` about l.13166:
    - earlier pool: `hxWrapGo` l.13533 → `wrapNow` l.3658;
    - pay pool: `hxDepositGo` l.14652 → `depositNow` l.14674 → `devDepositSend` l.6078.
  - **These are the places a v2 deposit replaces.**
- `swap/card.js` (`mountSwapCard` l.3295) draws the flows inside the tile:
  - the "Use it to" choice of where a deposit goes is `homesHtml` l.368: "DeFi pool", "Pay pool", "Tacit chain";
  - the host hooks are `hxMoves` in `front/main.js` l.11940.

**Deposit limit and guard.**
- `deposit-pause.js`: `DEPOSITS_PAUSED` (false), `DEPOSIT_CAP_WEI` (1 ETH), `BY_TARGET` (the earlier pools' deposit calls it
  recognises).
- It is enforced in `front/main.js` `sendTx` l.2526 and `sendBatch` l.6149, in `wallet-prompts.js` (`guardProvider`), and in
  `confidential-pool-ux.js` (`guardSigner`).
- The limit is shown only as an error after the user presses the button.
- v2's limit is its cap, read from the node. Don't add v2's targets to `BY_TARGET` without asking z.

**Send.**
- The live send is `hxSendGo` in `front/main.js` l.11290. The route is chosen in `hxSendWay` l.10664, and the recipient is classified
  by `hxRcptKind` l.11086.
- Earlier-pool ETH:
  - out to an address: `unwrapNow` l.3932 (other assets: `assetOutNow` about l.3912);
  - to a tacit1 address: `stealthSendNow` l.3878.
- Pay-pool ETH: `hxSendPoolOutGo`, or `/pay/eth/`.
- `confidential-unified-send.js` is loaded by no page (only a test imports it); don't build on it.
- `confidential-send-tab.js` is the classic page's tab (out of scope).

**Swap and farm (kept for ETH and SPX).**
- Tile swap: the private lane is `swap/private.js` `makePrivate` (the earlier pool, through `getUx`); the public lane is
  `swap/route.js`, `swap/aggregate.js` and `evm-trade-venues.js`.
- Tile earn: dispatch in `hxGo` about l.13213 (`hxZapGo`, `hxJoinGo`, `xtEarnGo` l.5552, `hxPubGo`).
- Farms: `confidential-deployments.js` `MAINNET_FARM` l.111 (pid0 TAC/cETH, pid1 cETH/cUSD, pid2 cETH/cBTC), plus standalone SPX/TAC and
  SPX/cETH farms (l.126-128).
- SPX (SPX6900, `0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c`) is an external token in the earlier pool. Its shield and pool code
  is `xtWrapNow` l.5140, `xtShieldRaw` l.5598, `xtZapDeposit` about l.5620, `spxFarmOf` l.5462 and `xtPoolStart` l.5487. The `/spx/`
  page is generated.
- The classic `cswap`/`earn` tabs live on `classic.html` and are out of scope.

**Tacit pay.**
- `/pay/` (`pay/index.html`):
  - BTC mode: silent payments, `btcSend` l.1803, `btcReceive` l.1994;
  - TAC mode: the Bitcoin shielded pool via `sats/secret.js`; `tacSend` l.2316, `tacMove` l.2549 (Buy / Shield / Withdraw).
- `/pay/eth/` (`pay/eth/index.html`, 6k lines) is the pay pool:
  - `POOL`/`ROUTER` l.1016;
  - tabs at l.2992: `formDeposit` l.3424 ("From my wallet", "From an exchange" = deposit box, "Through a pool"), `formSend` l.3777,
    `formWithdraw` l.4186 (with the one-time option), `formReceive` l.4582 (shows the `st:eth` meta-address).
- Both pages are CSP-pinned (inline modules): a change means a rebuild that rewrites the pin.

**Stealth and boxes today.**
- `stealth-withdraw.js`: Announcer, registry, `deriveStealth`, `announceCalldata`, `stealthExit`, `scanStealth`.
- `stealth-receive.js`: keys, register, scan, reshield, `sweepEthTx`.
- `stealth-pq.js` and `stealth-receive-pq.js` (scheme 3).
- `stealth-inbox.js` (Private receive; opened from `front/main.js` `stealthInboxOpen` l.2062, the `#private-receive` hash, and the
  wallet sheet).
- `pay-stealth.js` (the one-time withdraw option).
- The pay pool already has one-time deposit addresses: `evm-pool-wallet.js` `receiveBoxAt` l.1559 and `depositBox` l.1612, behind
  "From an exchange". v2's boxes take the same place in the UI.

**Finding earlier balances** (the scanners "Move to v2" starts from).
- Earlier pool: `front/main.js` `scanPrivate` l.3338 → `confidential-pool-ux.js` `balance` l.1113.
- Pay pool: `deviceSync` l.5881 and `loadHeld` l.6013 → `evm-pool-wallet.js` `makeEvmPoolWallet` l.498.
- Tacit chain: `chainScan` l.2151 → `tacit-chain-client.js`.
- Bitcoin: `loadBtc` l.6264; shielded pool notes: `sats/secret.js` `poolNotes` l.305.
- No page recovers every pool at once today; the account area's list of earlier balances is new.

**Bitcoin side.**
- Silent payments: `bip352.js`, `sp-hints.js`, and the `tacit.js` sends (`buildAndBroadcastCXferMulti` l.24463,
  `buildAndBroadcastSatsSend` l.30645). On the tile: `btcRoute` l.6386, `btcSendNow` l.6417.
- Shielded pool (exit-only from now on): `btc-shielded-pool.js`, `btc-pool-*.js`, `tac/pool.js`, `/sats/`, `/pay/#tac`.
- Slow bridge (kept): `bridge-*.js`, `crossout-ux.js`, `burndep-ux.js`, the `/bridge/` page; tile hooks `hxBridgeInGo`, `hxBridgeOutGo`.
- Fast bridge (kept): `/fast/`, `fastbridge-*.js`.
- Atomic swap (kept): `swap/atomic*.js`, `fast/pair-*.js`, `fastbridge-pair.js`, the `/btc/` page, `adaptor-*.js`, `kss*.js`.

**Plumbing.**
- Private route: `private-route.js`. Its allowed API calls are `API_PATHS` l.182, and `__tacitRelayFetch` is installed by
  `relay-route.js` or `front/main.js`. A v2 node is a new host: route it the way the keeper and forwarders are routed, and add it to
  every page's CSP `connect-src` (`tests/relay-list.test.mjs` checks this).
- Addresses: `confidential-deployments.js` plus `confidential-deployments.generated.js` (written by `tools/sync-deployment-config.mjs`).
  Hard-coded copies to keep in step: `front/main.js` `ADDR`, `pay/eth/index.html` `POOL`/`ROUTER`, `deposit-pause.js`, `stealth-withdraw.js`,
  `teth/read.js`. Put v2's addresses in one module and import it everywhere.
- Build: `build/build.mjs`.
  - `pageCacheBust` rewrites every `?cb=` to the file's hash.
  - `PINNED_PAGES` and `updatePinnedCsp` rewrite the CSP pins of pages with inline scripts.
  - `updateCacheVersion` stamps `sw.js`.
  - CI runs `npm run build:verify`, which must show no drift.
- COOP/COEP for `/`, `/tac/` and `/spx/` come from `tools/site-isolation-rules.mjs`; a worker needs a rule there.
- Wallet connection: `evm-wallet.js` (EIP-6963), identity from a signed message (`identity-message.js`) or a passkey
  (`prf-wallet.js`). The v2 wallet's seed should come from the same identity, so one sign-in opens both.

**Design today.**
- There is no shared token file: each page has its own `:root`. The current palette ("Graphite") is in `index.html` l.176-195 (dark
  l.186) and `chrome.css` l.273-282.
- Fonts are in `dapp/fonts/`. Logos are in `dapp/brand/`, with the SVG sprite in `index.html` about l.2974.
- Components: `sheet.js`, the `.seg` tabs, the `.hx` tile, `.kv`/`.btn`/`.note`, and `address-view.js`.
- Titles are lowercase "tacit <name>"; on `/` the title is set at run time (`viewTitle` l.2845).

## 8. Engineering rules (non-negotiable)

- **The private route.** Every network read goes through the private route (`__tacitRelayFetch` and the forwarders). Never bypass it
  to fix a test or a slow read; fix the harness or the deadline. `tests/private-route.test.mjs` must pass. Any new endpoint (the v2
  node) goes into the route's allowed paths the same way the existing ones are.
- **Building.** Run `npm run build` after any dapp change. Without it the site ships stale scripts. Check the CSP pins and the cache-bust
  stamps it writes.
- **New pages.** There is no checklist file. A new page:
  - adds its chrome markers and its name to `build/chrome.mjs` `CHROME_PAGES` (see `build/README.md`);
  - gets an `*_CB_FILES` list in `build/build.mjs` (importers last) and its preload roots;
  - goes in `PINNED_PAGES` if it has inline scripts;
  - gets a route in `front-route.js` if it needs one, and a COOP/COEP rule if it runs workers;
  - carries a CSP whose `connect-src` passes the CSP tests.
  - Templates: `dapp/bridge/index.html` (tight CSP) or `docs/dapp-template/index.html`.
- **Tests.**
  - Run `node tools/check.mjs` before handing work back. The offline CI gate is `tools/run-js-suites.mjs`.
  - Browser tests run with `PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/<x>.mjs`, and `SHOTS=<dir>` saves
    screenshots.
  - `tools/weld-check.mjs` is the full front-page check.
  - `tests/README.md` has the rest.
- **Proving an end-to-end flow** means clicking the real page in a browser with its saved state, not calling functions from the console.
- **Don't touch:** the "classic" page; anything under `docs/internal/`; contracts; the node, leader or wallet crates (ask the lead
  for changes there).
- **This laptop is small (8 GB).** One heavy build or browser run at a time, run with `nice`.
- **Never kill processes by name pattern.**
- **No secrets** in code, commits or logs. Never ask a user or reporter for their address.

## 9. Building against v2 before it is deployed

v2 is not on any public chain yet. Run it locally:
- **The local stack:** `node tools/starfish-local-stack.mjs` serves a v2 chain until Ctrl-C:
  - anvil on `127.0.0.1:8545`, chain id 31337, one block a second;
  - v2's contracts with both proof legs stubbed, and ERC-20 stand-ins for TAC, DAI and wstETH (18 decimals);
  - the ERC-6538 registry and ERC-5564 announcer at their mainnet addresses, with mainnet's code;
  - the leader, which proves blocks natively in a second or two, lands them, pays exits and sends registrations;
  - its node at `http://127.0.0.1:8797`.

  It prints everything it made and writes it to `stack.json` in its folder (`STACK_DIR`; the leader's log is beside it). Set `FUND` to
  your browser wallet's address (comma-separated for several) to give it 1,000 ETH and a million of each token; anvil's ten accounts
  get the tokens too. Move time with `cast rpc evm_increaseTime <secs>` and `cast rpc evm_mine`.

  Build first:
  - `forge build` in `contracts/starfish`;
  - in `contracts/starfish/node`: `cargo build --features sham --bins --examples`.

  If the node isn't in its default place, point `CARGO_TARGET_DIR` or `NODE_BIN` at it. A deposit through it lands in block 1 within
  seconds.
- `tests/starfish-leader-anvil.mjs` is the same setup run as a test (the two share `tests/starfish-stack-lib.mjs`).
- The deploy script `contracts/starfish/script/DeployTacitBlocksV2.s.sol` also runs whole on a mainnet fork
  (`DeployTacitBlocksV2Fork.t.sol`), with the real tokens, Permit2 and the earlier pools, which is where "Move to v2" from a real earlier
  pool can be rehearsed.
- The wallet's browser bindings compile for WebAssembly but have not run in a browser yet. Getting them loaded on a page is the first
  integration task. Ask the lead if the package build needs changes on the Rust side.
- How long a spend takes to prove on the device, and how much memory it needs, has not been measured in a browser, least of all on a
  phone. Measure it first (a desktop browser and a mid-range phone) and report it: if it is slow, the flows need a progress state for
  proving, and that shapes the design.

## 10. What the lead still owes this work

- **The node runs as one Render service, `tacit-v2-node`; its public origin is a deployment setting, not a browser dependency.** It
  runs from `starfish-leader/Dockerfile`, with its archive, mempool and address book on a persistent disk at `/data`. The service
  is created when v2 is deployed; its host then goes into `OUR_HOSTS` and the relevant CSP at deploy. Browser calls use the API's
  sealed `/v2/` proxy through the private route, and the node sees the API service's daily token, never the person's address. Build
  against the local stack (section 9), whose node serves the same routes.

Done:
- The CREATE3 deploy script (section 3).
- Stealth announcements in the node and leader (section 6).
- The local stack (section 9).
- The address book and the registry path (section 2), with routes for whole addresses, registrations and status:
  - `POST /address { address }` gives `{ short }`.
  - `GET /address/<short>` gives `{ address, short }`, or 404.
  - `POST /register { registrant, signature, address }` gives `{ id, short, status }`. The signature is the registrant's EIP-712
    signature of the registry entry for the address's 32-byte hash, under the registry's current nonce for the registrant.
  - `GET /register/<registrant>` gives `waiting`, `sent` (with `tx`) or `refused` (with `error`).
  - Posts are limited per client address per hour. Make them through the private route like every other node call.
  - The leader estimates each registration before paying for it, so a bad signature is refused and costs nothing. It also fills the
    book from the registry.

## 11. Branch and commits

- **Branches.** Work on a local branch `starfish-ui` made from `starfish-spec`, in a worktree of your own:
  `git worktree add -b starfish-ui ../tacit-wt-ui starfish-spec`. Bring in `origin/main`'s latest `dapp/` work by merging `origin/main`
  into `starfish-ui` (`starfish-spec` touches no `dapp/` file, so the merge brings only `main`'s own work). The lead reviews and
  merges `starfish-ui` into `starfish-spec`.
- **Never push and never deploy.** No `git push`, no PR, no deploy, no live-site check that changes anything, until z says so. Ask
  first, every time.
- **Commit locally as soon as a piece builds and its checks pass.** Don't let work sit uncommitted for hours.
- **Commit by explicit path**, never `git add -A` or `git add .`. The tree has other people's untracked files.
- **Commit messages follow z's commit-message rule**, the netspek routine in the global `CLAUDE.md` every session loads. Read the rule
  file it names before your first commit, and follow it for every commit. No Co-Authored-By or "Generated with" lines.
- Keep commits small and about one thing, so the lead can review and merge them one by one.

## 12. What to hand back

- The flows built, each proven by clicking through it in a browser against the local v2 stack, with screenshots at phone and desktop
  width.
- A list of every feature hidden or narrowed, with file and reason.
- The tests added or changed and their results (the private-route test and the existing UI tests included).
- Open questions for z, short.

## Known limits of the page (from the outside review)

- **What the node learns (L-15).** At each start the page posts its whole address and polls its spends' receipts, and before a private
  send to a short or `tacit1` address it asks the node for the payee's address (a whole `tacit2` address is not looked up). Behind the
  sealed route the node also sees one pseudonym per client network per day. So the node operator can tie a user's spends, exits and
  deposits to an address and name each private payee. This is a privacy limit of using a node, not of the chain: run your own node,
  or send to whole `tacit2` addresses.
- **What the page believes (L-14, I-13).** The page takes leaves, memos and nullifiers from the node. Where its scan reaches the
  chain's own height, the tree it built must end at the landing contract's note root, or the scan fails; a lying node cannot make a
  tree with false notes reach that root. Memos and nullifiers are not bound to anything on the chain, so a node can still hide an
  incoming note or leave a spent one in the balance until the user scans from another node. A send the node keeps answering "queued"
  to locks later sends: `clearPending()` drops the record.
