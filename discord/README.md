# Discord holder verification

The bot uses Discord's HTTP interactions endpoint in `worker/src/index.js`.
No Gateway connection or long-running bot process is needed. `bot.js` is a
setup tool: it publishes the persistent panel, or registers the optional
`/verify` fallback.

A holder qualifies with **at least 100 TAC** in either their public Ethereum
wallet or their staked public TAC/ETH Precision farm position. Each must meet
the threshold separately. The farm's TAC balance is
`staked LP shares × pool TAC reserve / total LP supply`, rounded down, read at
one Ethereum block. Unstaked LP shares and unclaimed rewards do not count.
The existing private Bitcoin TAC proof path remains available in the Classic app.
This is a verification-time check; roles are not periodically revoked.

### Safe and other smart accounts

A Safe connects to the page through WalletConnect (in Safe{Wallet}, paste the
pairing code). The API asks the account itself whether the signature is good
(ERC-1271), then applies the same 100 TAC rule to the account's address. This
needs a Safe 1.3.0 or later with its default fallback handler, on Ethereum.

Safe{Wallet} returns a signature only once the threshold is met, which can take
longer than a link lasts. So a smart account signs a message that does not name
the link: it names a tag derived from the Discord account with the bot token
(`HMAC-SHA256`, so signed messages, which anyone can list, do not identify the
member). Once the owners have signed, the member clicks **Verify** for a new
link and presses Verify on the page; Safe{Wallet} returns the signature it
already holds. A Safe set to sign on chain works the same way: after the
transaction executes, the page needs no further wallet request. Changing the bot
token changes every tag, so signatures collected before it no longer count.

## Configure the API

Deploy the worker with these settings:

| Setting | Value |
| --- | --- |
| `DISCORD_PUBLIC_KEY` | Application public key from Developer Portal → General Information |
| `DISCORD_BOT_TOKEN` | Bot token |
| `TAC_ROLE_ID` | Holder role ID |
| `GOV_TAC_ERC20_MAINNET` | `0xA1313eb9f3A445606D9583bcAc3ebeB56a858279` |
| `DISCORD_VERIFY_CHANNEL_ID` | Optional: restrict panel and fallback interactions to the `#verify` channel ID |
| `DAPP_URL` | Optional, defaults to `https://tacit.finance` |

Set the application's **Interactions Endpoint URL** to
`https://api.tacit.finance/discord/interaction`. Install the bot in the server
with **View Channel**, **Send Messages**, and **Manage Roles** permissions;
the bot's highest role must sit above the holder role.

The farm and pool addresses are the same deployed mainnet contracts used by
the trade page (`dapp/trade/farm-read.js`); clients cannot supply arbitrary
contracts or self-reported farm balances.

## Publish the panel

After deploying the API and the updated dapp:

```sh
cd discord
npm ci
cp .env.example .env
# Fill DISCORD_TOKEN and DISCORD_VERIFY_CHANNEL_ID in .env.
npm run panel
```

Save the printed `DISCORD_VERIFY_MESSAGE_ID` in `.env`. Subsequent
`npm run panel` calls edit that same message; leaving it empty creates a new
panel. The setup process exits after publishing. The shared message and Verify
button stay in `#verify` across API restarts, with no timer or collector to expire.
For visibility, make `#verify` read-only for members and optionally pin the panel.

Every click returns a new **ephemeral** response visible only to that member,
with a random verification link bound to their Discord account and server. The
link expires after ten minutes; clicking the shared panel again makes a fresh
one. The panel itself never contains an individual member's link. A wallet
signature proves ownership without a transaction or token approval. The API
only consumes the link after Discord accepts the role grant, so a failed grant
can be retried. After granting the role, the API replaces that member's private
link reply with “Verification succeeded!” and the role they now have. The shared
panel stays available for everyone else. Updating this reply is best effort:
a Discord message error does not reverse or fail the completed verification.

The pending nonce keeps the interaction's short-lived reply credential for the
ten-minute verification window; the verified record drops it.

Rollout: merge the PR and redeploy the `tacit-api` service.

The existing `/verify` command continues to work as a fallback. Registering it
is optional (`DISCORD_CLIENT_ID=… npm run register`).

## Checks

Run these one at a time from the repository root:

```sh
node --test-concurrency=1 tests/discord-panel.test.mjs
node tests/discord-gate.test.mjs
PLAYWRIGHT=playwright-core node tests/discord-page.mjs
FORK=https://ethereum-rpc.publicnode.com node tests/discord-safe-fork.mjs
```

The page test needs the Playwright Chromium headless shell installed. The fork
test needs `anvil` and viem (`worker-relay/node_modules`); it asks real Safe
1.3.0, 1.4.1 and 1.5.0 contracts on a mainnet fork. The other tests use mocked
Ethereum. All use mocked Discord endpoints; none publishes a panel or grants a live role.
