// Build script. `npm run build` refreshes the cache-bust tokens, CSP hashes and
// service-worker cache version from the files in ../dapp/ and prints SHA-384
// hashes for the vendor bundle, index.html, and tacit.js. It reads the vendor
// bundles as committed.
//
// `npm run build:vendor` (--vendor) first re-bundles ../dapp/vendor/*.min.js
// from the npm-installed noble + scure + sats-connect + snarkjs + poseidon
// packages, then does the rest. Run it when a bundled dependency or an entry
// file changes. The output depends on the installed esbuild version.
//
// `npm run build:verify` (--verify-only) checks the fingerprints and writes nothing.
//
// The classic app's source is split: ../dapp/classic.html (markup + meta-CSP) loads
// ../dapp/tacit.js (the application module), which imports from
// ./vendor/tacit-deps.min.js.

import { build, transformSync } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConst } from 'node:zlib';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME_PAGES, bareCss, chromePage } from './chrome.mjs';
import { livePage } from './live.mjs';
import { firstStyles, EARLY } from './first-styles.mjs';

const HERE       = dirname(fileURLToPath(import.meta.url));
const ROOT       = resolve(HERE, '..');                     // /Users/z/tacit
const DAPP_DIR   = join(ROOT, 'dapp');                      // production output (pin this)
const VENDOR_DIR = join(DAPP_DIR, 'vendor');
const BUNDLE_OUT = join(VENDOR_DIR, 'tacit-deps.min.js');
const MIXER_OUT  = join(VENDOR_DIR, 'tacit-mixer.min.js'); // separate bundle, lazy-loaded
const SATSCONNECT_OUT = join(VENDOR_DIR, 'tacit-satsconnect.min.js'); // separate bundle, lazy-loaded
const POSEIDON_OUT = join(VENDOR_DIR, 'tacit-poseidon.min.js'); // separate bundle, lazy-loaded (Bitcoin pool)
const HTML       = join(DAPP_DIR, 'classic.html');                // the classic app, at /classic.html
const APP_JS     = join(DAPP_DIR, 'tacit.js');               // app code (extracted from inline)
const PREBOOT    = join(DAPP_DIR, 'preboot.js');             // head-loaded, SW-cached like tacit.js
const PRF_WALLET = join(DAPP_DIR, 'prf-wallet.js');          // passkey/PRF key derivation, SW-cached like tacit.js
const SW_JS      = join(DAPP_DIR, 'sw.js');
const VERIFY_HTML = join(DAPP_DIR, 'verify.html');   // self-contained verifier; its inline module is CSP-hash-pinned
const WELD_HTML  = join(DAPP_DIR, 'index.html');             // the front page (tacit weld, formerly /weld/): its code is one module, front/main.js
const MAIN_JS = join(DAPP_DIR, 'front', 'main.js');          // the front page's module, which tac/index.html and spx/index.html load too
const WELD_STATS_HTML = join(DAPP_DIR, 'stats', 'index.html');   // the stats page (once at /weld/stats/, which now only forwards): public reads only, its inline module CSP-hash-pinned
const WELD_KEEPER_HTML = join(DAPP_DIR, 'weld', 'keeper', 'index.html'); // community ops moved to /prove/: this page only forwards to its tabs, its inline module CSP-hash-pinned
const PAY_HTML = join(DAPP_DIR, 'pay', 'index.html');         // tacit pay: BTC and TAC payments, one file, its inline module CSP-hash-pinned
const PAY_ETH_HTML = join(DAPP_DIR, 'pay', 'eth', 'index.html');   // tacit pay's private ETH, likewise (served at /pay/eth/ and /pay/wei/)
const CEREMONY_HTML = join(DAPP_DIR, 'ceremony', 'index.html');     // the EVM pool's trusted-setup page: one classic inline script, CSP-hash-pinned
const SECRET_SATS_HTML = join(DAPP_DIR, 'secret-sats', 'index.html'); // the lite paper's viewer, likewise
const TACIT_V1_HTML = join(DAPP_DIR, 'tacit-v1', 'index.html');
const TAC_HTML = join(DAPP_DIR, 'tac', 'index.html');            // /tac/, TAC's page: the front page made for that address (tacPage below)
const SPX_HTML = join(DAPP_DIR, 'spx', 'index.html');            // /spx/, the SPX6900 community page: the front page with a part of its own (spxPage below)
const PEPE_HTML = join(DAPP_DIR, 'pepe', 'index.html');          // /pepe/, the PEPE Tide Pool page: made the same way (pepePage below)
const BOLD_HTML = join(DAPP_DIR, 'bold', 'index.html');          // /bold/, BOLD in the Tide Pool: the front page with a part of its own (boldPage below)
const TAC_TIDE_HTML = join(DAPP_DIR, 'tac', 'tide', 'index.html');   // /tac/tide/, TAC/ETH liquidity in the Tide Pool: made as /pepe/ is (tacTidePage below)
const OUT_DIR    = join(HERE, 'out');                        // build artifacts (gitignored)
const BR_OUT     = join(OUT_DIR, 'tacit.js.br');             // brotli-q11 copy for the edge route

const verifyOnly = process.argv.includes('--verify-only');
const rebundle = process.argv.includes('--vendor') && !verifyOnly;

async function bundleVendor() {
  if (!rebundle) {
    if (!existsSync(BUNDLE_OUT)) throw new Error(`bundle missing: ${BUNDLE_OUT}`);
    return readFileSync(BUNDLE_OUT);
  }
  await build({
    entryPoints: [join(HERE, 'entry.mjs')],
    bundle: true,
    format: 'esm',
    target: 'es2020',
    minify: true,
    legalComments: 'inline',  // keep MIT/ISC notices from noble + scure
    outfile: BUNDLE_OUT,
    logLevel: 'info',
  });
  return readFileSync(BUNDLE_OUT);
}

// Mixer bundle (snarkjs + ffjavascript). Built as a separate file so users
// who never visit the Mixer tab don't pay the ~800 KB cost — tacit.js
// loads it lazily via dynamic import inside verifyMixerProof.
async function bundleMixer() {
  if (!rebundle) {
    if (!existsSync(MIXER_OUT)) throw new Error(`bundle missing: ${MIXER_OUT}`);
    return readFileSync(MIXER_OUT);
  }
  await build({
    entryPoints: [join(HERE, 'entry-mixer.mjs')],
    bundle: true,
    format: 'esm',
    target: 'es2020',
    minify: true,
    legalComments: 'inline',
    outfile: MIXER_OUT,
    logLevel: 'info',
    // snarkjs uses Node-style dynamic imports for ceremony files we don't
    // need at verify-time. Mark them external so the bundler doesn't try to
    // resolve them — anything load-bearing (groth16.verify, ffjavascript)
    // gets bundled; ceremony helpers like fastfile / ejs error at runtime
    // only if a non-verify path tries to use them.
    external: ['fastfile', 'ejs', 'logplease', 'r1csfile', 'web-worker', 'fs', 'os', 'crypto', 'readline', 'path'],
    platform: 'browser',
  });
  return readFileSync(MIXER_OUT);
}

// Sats-Connect bundle (Xverse / Leather / OKX). Split like the mixer so
// burner/passkey sessions — which never connect an external BTC wallet —
// don't pay its cost on the eager critical path. tacit.js lazy-imports it
// via ensureSatsConnect() on first external-wallet use.
async function bundleSatsConnect() {
  if (!rebundle) {
    if (!existsSync(SATSCONNECT_OUT)) throw new Error(`bundle missing: ${SATSCONNECT_OUT}`);
    return readFileSync(SATSCONNECT_OUT);
  }
  await build({
    entryPoints: [join(HERE, 'entry-satsconnect.mjs')],
    bundle: true,
    format: 'esm',
    target: 'es2020',
    minify: true,
    legalComments: 'inline',
    outfile: SATSCONNECT_OUT,
    logLevel: 'info',
    platform: 'browser',
  });
  return readFileSync(SATSCONNECT_OUT);
}

// Poseidon bundle for the Bitcoin shielded pool (dapp/btc-pool-zk.js). Loaded only by pool pages.
async function bundlePoseidon() {
  if (!rebundle) {
    if (!existsSync(POSEIDON_OUT)) throw new Error(`bundle missing: ${POSEIDON_OUT}`);
    return readFileSync(POSEIDON_OUT);
  }
  await build({
    entryPoints: [join(HERE, 'entry-poseidon.mjs')],
    bundle: true,
    format: 'esm',
    target: 'es2020',
    minify: true,
    legalComments: 'inline',
    outfile: POSEIDON_OUT,
    logLevel: 'info',
    platform: 'neutral',
  });
  return readFileSync(POSEIDON_OUT);
}

const sha384b64 = buf => 'sha384-' + createHash('sha384').update(buf).digest('base64');

// Rewrite the `?cb=<token>` cache-bust handle on tacit.js URLs in
// classic.html so it tracks the current bytes of dapp/tacit.js. iOS Safari
// serves stale modulepreloaded ESM to long-lived tabs even with
// max-age=0; bumping the URL forces all clients to fetch fresh on next
// load. Token is a short sha256 prefix of tacit.js — idempotent (no-op
// if tacit.js bytes haven't changed) and impossible to forget because
// it runs on every build. Returns true if classic.html changed.
function updateCacheBust(htmlBytes, appJsBytes, prebootBytes) {
  const token = createHash('sha256').update(appJsBytes).digest('hex').slice(0, 8);
  // preboot.js is cached cache-first by the service worker exactly like
  // tacit.js, so it needs its own content-derived handle — sharing tacit.js's
  // would leave it stale whenever only preboot changed.
  const prebootToken = createHash('sha256').update(prebootBytes).digest('hex').slice(0, 8);
  const before = htmlBytes.toString('utf8');
  const after = before
    .replace(/(\.\/tacit\.js\?cb=)[A-Za-z0-9_-]+/g, `$1${token}`)
    .replace(/(\.\/preboot\.js\?cb=)[A-Za-z0-9_-]+/g, `$1${prebootToken}`);
  if (before === after) return { changed: false, token, prebootToken };
  writeFileSync(HTML, after);
  return { changed: true, token, prebootToken };
}

// dapp/sats/ is its own page with its own module graph. Every `"/<path>.js?cb=<token>"` it references
// carries a sha256 prefix of the file it names, rewritten importer-last (secret.js and eth.js,
// then app.js, then the page that loads app.js) so each token covers bytes already final. Returns the drift it found; writes only
// when asked, so --verify-only reuses the same walk.
const SATS_CB_FILES = ['sats/secret.js', 'sats/eth.js', 'sats/app.js', 'sats/index.html'];
// Signing in and the wallet's sheets, the same on every page, before all of them: what opens a key, the view, then the sheets, the sessions and the header's chip.
const LOGIN_CB_FILES = ['sheet.js', 'walletconnect.js', 'wallet-avatar.js', 'sign-wait.js', 'saved-key.js', 'btc-login.js', 'key-ways.js', 'sign-in.js',
  'trade/sheet.js', 'trade/sign-in.js', 'trade/export-dialog.js', 'trade/key.js', 'trade/btc-session.js'];
// The shared header's script loads the small glyph pictures' player (glyph-art.js, its worker and what starts it), which the front page's coins load too: those three after the
// glyph modules they name, and chrome.js after them all. Its hash is what siteChrome stamps into every page, so this list is walked before the pages' own.
const CHROME_CB_FILES = ['starfish/glyph/starfish.js', 'lander/coin-solid.js', 'glyph-art.js', 'glyph-art-worker.js', 'glyph-art-start.js', 'chrome.js'];
// Weld's stats and keeper pages keep their imports in their inline module, so their tokens are rewritten before those modules' CSP hashes are
// taken (updatePinnedCsp below). The front page's module is front/main.js, hashed before dapp/index.html (and /tac/ and /spx/) that load it.
// (TAC's Bitcoin pool, tac/pool.js and what it loads, the sheets, front/sheets.js, TAC's page, front/tac.js, and the Portfolio's NFTs, front/gallery.js, are hashed before the front page that loads them)
const WELD_CB_FILES = ['activity-preview.js', 'btc-borrow.js', 'btcswap-page.js', 'evm-pool-sync-worker.js', 'holding-prove-worker.js', 'tac/sats.js', 'tac/claim.js', 'tac/pool.js', 'front/sheets.js', 'front/tac.js', 'front/foot.js', 'front/menu.js', 'private-route.js', 'own-nfts.js', 'own-reads.js', 'front/gallery.js', 'front-route.js', 'spx/luna-wait.js', 'spx/aeon-pick.js', 'spx/tide-lp.js', 'spx/tide.js', 'spx/read-worker.js', 'spx/tide-open.js', 'spx/tide-lp-ui.js', 'spx/hero.html', 'pepe/frog-wait.js', 'pepe/hero.html', 'tac/tide/tac-wait.js', 'tac/tide/hero.html', 'bold/bold.js', 'front/tile.js', 'front/main.js',
  'starfish/glyph/engine.js', 'starfish/glyph/starfish.js', 'starfish/glyph/coins.js', 'lander/coin-solid.js', 'front/coins.js', 'lander/clock.js', 'lander/scene.js', 'lander/player.js', 'lander/worker.js', 'lander/lander.js', 'index.html', 'stats/index.html'];
// dapp/pay/ and dapp/pay/eth/ are built the same way as weld: one page each, every import in its inline module.
// /starfish/ tracker: leaves first (config, core), then the tracker, then the page that loads it; private-route.js's token is the pay pass's.
// The page's glyph pictures follow the same order: the stage, what the clips share, the clips, their player, its worker, the page's script.
const STARFISH_CB_FILES = ['starfish/token-pick.js', 'starfish/tracker-config.js', 'starfish/tracker-core.js', 'starfish/tracker-store.js', 'starfish/tracker.js',
  'starfish/glyph/engine.js', 'starfish/glyph/starfish.js', 'starfish/glyph/coins.js', 'starfish/glyph/water.js',
  'starfish/glyph/feed.js', 'starfish/glyph/curve.js', 'starfish/glyph/locks.js', 'starfish/glyph/chapters.js', 'starfish/glyph/story.js',
  'starfish/glyph/player.js', 'starfish/glyph/worker.js', 'starfish/glyphs.js',
  'starfish/wallet/wc.js', 'starfish/wallet/remember.js', 'starfish/wallet/config.js', 'starfish/wallet/move-guard.js', 'starfish/wallet/points-link.js', 'starfish/wallet/box-complete.js', 'starfish/wallet/move.js', 'starfish/wallet/starfish-v2.js', 'starfish/wallet/activity.js', 'starfish/wallet/scan-cache.js', 'starfish/wallet/exodus-local.js', 'starfish/wallet/starfish-v2-wallet.js', 'starfish/wallet/page.js', 'starfish/wallet/index.html',
  'starfish/wallet/gift.js', 'starfish/wallet/gift-ui.js', 'starfish/wallet/tornado.js', 'starfish/wallet/swap.js',
  'starfish/leaders/chain.js', 'starfish/leaders/page.js', 'starfish/leaders/index.html',
  'starfish/card.js', 'starfish/index.html', 'tornado/page.js', 'tornado/index.html'];
const PAY_CB_FILES = ['private-route.js', 'relay-route.js', 'own-reads.js', 'pay-with.js', 'pay/early.js', 'pay/index.html', 'pay/eth/index.html'];
// dapp/tac/ holds TAC's Bitcoin pool, which TAC's page draws: pool.js lazy-imports sats.js and claim.js, so those are hashed first, then pool.js
// (and the front page, in the weld walk above). /tac/ itself is the front page made for its address (tacPage below).
const TAC_CB_FILES = ['tac/sats.js', 'tac/claim.js', 'tac/pool.js'];
// dapp/trade/ is the TAC trade page: its modules are hashed first (the venues module and the order book it imports are the shared ones the
// front page uses, so their tokens come out the same), then app.js, then the page that loads it.
const TRADE_CB_FILES = ['own-reads.js', 'trade/tape.js', 'trade/chart.js', 'trade/book.js', 'trade/depth.js', 'trade/wallet.js', 'trade/util.js', 'trade/btc.js', 'trade/btc-ticket.js', 'trade/lots.js', 'trade/farm.js', 'trade/limit.js', 'trade/app.js', 'trade/index.html',
  'trade/poolux.js', 'own-nfts.js', 'pfp.js', 'pfp-ui.js', 'trade/rewards-dot.js', 'trade/connect.js', 'teth/read.js', 'teth/wrap.js', 'teth/prover.js', 'teth/market.js', 'teth/app.js', 'teth/index.html',
  'cbtc/events.js', 'cbtc/history-base.js', 'cbtc/read.js', 'cbtc/app.js', 'cbtc/index.html',
  'evm-dutch-orders.js', 'trade/orders/curves.js', 'trade/orders/names.js', 'trade/orders/app.js', 'trade/tac/orders/index.html'];
// dapp/vault/ is the borrow page: the same walk, leaves first (its arithmetic, its chain reads and its addresses), then app.js, then the page.
const VAULT_CB_FILES = ['own-reads.js', 'vault/math.js', 'vault/deployments.js', 'vault/chain.js', 'vault/feed.js', 'vault/batch.js', 'vault/router.js', 'vault/engine.js', 'vault/reopen.js', 'vault/close.js', 'vault/pools.js', 'vault/quote.js', 'vault/mine.js', 'vault/app.js', 'vault/index.html'];
// dapp/tasks/ is the page of jobs paid in TAC: the check of a job's transactions first, then app.js, then the page.
const TASKS_CB_FILES = ['tasks/verify.js', 'tasks/app.js', 'tasks/index.html'];
// dapp/discord/ is where the verification panel sends a holder: shared message/holdings helpers, then app.js, then the page.
const GOVERN_CB_FILES = ['own-nfts.js', 'own-reads.js', 'pfp.js', 'wei-names.js', 'govern/message.js', 'govern/chain.js', 'govern/parts.js', 'govern/app.js', 'govern/index.html'];
const CHAT_CB_FILES = ['own-reads.js', 'chat/message.js', 'chat/text.js', 'chat/emoji.js', 'chat/lang.js', 'chat/wns.js', 'chat/name.js', 'chat/embed.js', 'chat/tip.js', 'chat/app.js', 'chat/index.html'];
const DISCORD_CB_FILES = ['discord/message.js', 'discord/holdings.js', 'discord/app.js', 'discord/index.html'];
const RECOVER_CB_FILES = ['recover/core.js', 'recover/ui.js', 'recover/app.js', 'recover/index.html'];
// dapp/praxis/ is the Tacit Praxis ceremony's page: the receipts' check and share link, then app.js, then the page.
const PRAXIS_CB_FILES = ['own-nfts.js', 'pfp.js', 'praxis/browser/core.js', 'praxis/browser/pool.js', 'praxis/browser/flow.js', 'praxis/browser/worker.js', 'praxis/browser/beat.js', 'praxis/receipt.js', 'praxis/web.js', 'praxis/app.js', 'praxis/index.html'];
// dapp/praxis/signet/ is the record of Praxis locks on signet and the mint over them: the claim calls, the mint's
// own reads and its wallet, then the panel, then app.js, then the page.
const PRAXIS_SIGNET_CB_FILES = [
  'praxis/signet/gate.js', 'praxis/signet/mint.js', 'praxis/signet/wallet.js', 'praxis/signet/mint-ui.js',
  'praxis/signet/app.js', 'praxis/signet/index.html',
];
// dapp/face/ is the FACE RACE sale page: its config and drawing helpers, the catch-up recorder, then app.js, then the page.
// dapp/shop/ is where a buyer takes an address from the shop: the shelf (its events and calls), then app.js, then the page.
const SHOP_CB_FILES = ['own-nfts.js', 'pfp.js', 'shop/shelf.js', 'shop/cards.js', 'shop/cards-starfish.js', 'shop/cards-private.js', 'shop/offers.js', 'shop/book-core.js', 'shop/points-rules.js', 'shop/market-core.js', 'shop/market.js', 'shop/book.js', 'shop/vault-core.js', 'shop/vault-starfish.js', 'shop/vault.js', 'shop/early.js', 'shop/cards-app.js', 'shop/app.js', 'shop/index.html'];
const FACE_CB_FILES = ['face/config.js', 'face/pixel.js', 'face/catchup.js', 'face/app.js', 'face/index.html'];
// dapp/fast/ is where TAC on Bitcoin goes to the private balance through a provider: its wiring and its page logic first, then app.js, then the page.
const FAST_CB_FILES = ['own-nfts.js', 'pfp.js', 'fastbridge-price.js', 'fastbridge-reverse-client.js', 'fast/want.js', 'fast/discover.js', 'fast/sweep.js', 'fast/wire.js', 'fast/pair-keep.js', 'fast/pair-wire.js', 'fast/ui.js', 'fast/provide.js', 'fast/reverse.js', 'fast/via-estimate.js', 'fast/app.js', 'fast/index.html'];
// dapp/chain/: the old /chain/ address, which app.js sends on to TAC's page, and live.js and ui.js, which TAC's page reads.
const CHAIN_CB_FILES = ['chain/ui.js', 'chain/live.js', 'chain/app.js', 'chain/index.html'];
// dapp/prove/ starts and pauses proving on this computer: its words, then app.js (which also takes community-prove.js), then the page.
const PROVE_CB_FILES = ['own-nfts.js', 'own-reads.js', 'pfp.js', 'community-prove.js', 'prove/view.js', 'prove/chain.js', 'prove/invader.js', 'prove/ops.js', 'prove/review.js', 'prove/phase1.js', 'prove/txbtc-chain.js', 'prove/txbtc.js', 'prove/saltcore.js', 'prove/saltgpu.js', 'prove/tabmine.js', 'prove/salt-worker.js', 'prove/app.js', 'prove/index.html'];   // an importer after what it imports: a file's token is of its bytes once its own imports are stamped
// dapp/help/ asks the community help desk: its page logic first, then app.js, then the page.
const HELP_CB_FILES = ['help/ui.js', 'help/embed.js', 'help/app.js', 'help/index.html'];
// dapp/nodes/ is the status page for the community nodes: the page logic, the shared document rules, then app.js and the page.
const NODES_CB_FILES = ['nodes/ui.js', 'nodes-list.js', 'nodes/app.js', 'nodes/index.html'];
// dapp/taxis/ is the Taxis page: Praxis-based Bitcoin locks, their mainnet demos and a research corner. Leaves first (decode, tracker, life), then ui.js, app.js, the page.
const TAXIS_CB_FILES = ['taxis/decode.js', 'taxis/tracker.js', 'taxis/life.js', 'taxis/ui.js', 'taxis/txbtc.js', 'taxis/app.js', 'taxis/index.html'];
// dapp/crowd/ is who builds and backs Tacit (tools/crowd-snapshot.mjs writes it): app.js, then the page.
const CROWD_CB_FILES = ['crowd/app.js', 'crowd/index.html'];
const QUANTUM_CB_FILES = ['quantum/praxis-wall.js', 'quantum/index.html'];
// dapp/build/ is the page for builders and dapp/docs/ the docs pages, which share its one script: the script, then the pages.
const BUILD_CB_FILES = ['build/app.js', 'build/index.html', 'docs/chain/index.html', 'docs/btc/index.html'];
// dapp/assets/ lists Tacit's own assets and the farms under them: the farms' reading first, then app.js, then the page.
const ASSETS_CB_FILES = ['assets/farms.js', 'assets/app.js', 'assets/index.html'];
// dapp/etch/ makes an asset on Bitcoin and searches the ones that exist: its search first, then app.js, then the page (it loads /trade/btc.js, hashed with the trade page's).
const ETCH_CB_FILES = ['etch/minter.js', 'etch/eth.js', 'etch/find.js', 'etch/app.js', 'etch/index.html'];
// dapp/rewards/ looks up the airdrop and the points of an address or name: its one script, then the page.
const REWARDS_CB_FILES = ['own-reads.js', 'rewards/farms.js', 'rewards/app.js', 'rewards/index.html'];
// dapp/farm/ is the TAC/ETH pool's page: its script, then the page.
const FARM_CB_FILES = ['farm/app.js', 'farm/index.html'];
// The large pools' modules, which the Pay page's Deposit tab loads when ?fixed=1 is on: the notes' module first, then the flow over it, then the Pay cards (each one's imports are tokened).
const LARGE_POOL_CB_FILES = ['fixed-pool-notes.js', 'fixed-pool-flow.js', 'fixed-pool-box.js', 'fixed-pool-pay.js'];
// dapp/bridge/ follows this browser's bridges and shows how each way is proven: its reading of the journals first, then app.js, then the page.
const BRIDGE_CB_FILES = ['bridge/track.js', 'bridge/mover.js', 'bridge/app.js', 'bridge/index.html'];
// dapp/swap/ is the swap card the front page's Swap tab draws (its own address only forwards there): its routes first (and the aggregated route
// over them), the private swaps (later.js reads the aggregated route), then the card.
const SWAP_CB_FILES = ['own-reads.js', 'gas-relay.js', 'swap/route.js', 'swap/aggregate.js', 'swap/solvers.js', 'swap/pool-points.js', 'swap/bitcoin-pool.js', 'swap/bitcoin.js','swap/atomic-probe.js', 'swap/atomic-market.js', 'swap/atomic.js', 'swap/private.js', 'swap/later.js', 'swap/hop.js', 'swap/link.js', 'swap/route-name.js', 'swap/tried.js', 'swap/card.js'];
// dapp/btc/ is the BTC and ETH page: the swap card's lane (swapped above, so its tokens are final), then app.js, then the page.
const BTC_CB_FILES = ['btc/send.js', 'btc/add-eth.js', 'btc/panel.js', 'btc/app.js', 'btc/index.html', 'providers/app.js', 'providers/index.html'];
// tests/swap-harness/ is the swap card's test page. It names the card's modules by their tokens, which must be the ones the card's own imports carry or the page
// loads a second copy of each module, so it is swept last, after every file it names has its own.
const HARNESS_CB_FILES = ['../tests/swap-harness/app.js', '../tests/swap-harness/index.html'];
// dapp/splitter/ is the tip splitter page: its encodings and the contract's creation code first, then app.js, then the page.
const SPLITTER_CB_FILES = ['splitter/abi.js', 'splitter/bytecode.js', 'splitter/app.js', 'splitter/index.html'];
// dapp/pq/ is the quantum backup page: its core first, then app.js, then the page.
const PQ_CB_FILES = ['pq/core.js', 'pq/sim.js', 'pq/invaders.js', 'pq/app.js', 'pq/index.html'];
// dapp/relay/ is the public page on what the relay earns and spends and what the buyback has bought, the settles it holds for any sender, and
// paying for its proofs: the encodings first, then the open board and the proofs panel, then app.js, then the page.
const RELAY_CB_FILES = ['relay/abi.js', 'relay/open.js', 'relay/prove.js', 'relay/app.js', 'relay/index.html'];
// The trade page has one address for each asset it trades: /trade/tac/ is TAC's, and /trade/ (which will list assets later) takes that
// address today. Both are the same page, so /trade/tac/index.html is made from /trade/index.html, differing only in the address
// the page names as its own, and `--verify-only` fails when it is not what this makes.
const TRADE_PAGE = 'trade/index.html', TRADE_ASSETS = [['tac', 'trade/tac/index.html']];
const tradeAssetPage = (slug) => readFileSync(join(DAPP_DIR, TRADE_PAGE), 'utf8').replaceAll('https://tacit.finance/trade/"', `https://tacit.finance/trade/${slug}/"`)
  .replace('<head>', `<head>\n<!-- Made from /trade/index.html by \`npm run build\` (build/build.mjs): edit that file, not this one. -->`);
// TAC's page, /tac/, is the front page at TAC's address: the same document and module, which draws TAC's page when its address is /tac/, so a Tacit
// key opened on either is open on both (it is held in memory only) and moving between them loads nothing again. tac/index.html is made from
// index.html here, differing only in the head's name for it, the swap card's preloads (the card is drawn there only when a tile opens it), a preload
// of front/tac.js and chain/live.js (both are imported immediately on TAC's page, under the URLs the module imports) and a mark on <html> that lays it out as TAC's page before
// the module runs; it is made last, once index.html's tokens and pin are final, and `--verify-only` fails when it is not what this makes.
const TAC_PAGE_DESC = 'The Tacit chain: stake TAC privately, earn from every payment and pay privately. A zk-rollup settled on Ethereum, connected to Bitcoin by proof.';
const TAC_PAGE_SWAPS = [
  ['<html lang="en">', '<html lang="en" data-page="tac">'],
  ['<title>tacit defi</title>', '<title>tacit TAC</title>'],
  ['<link rel="canonical" href="https://tacit.finance/">', '<link rel="canonical" href="https://tacit.finance/tac/">'],
  ['<meta property="og:url" content="https://tacit.finance/">', '<meta property="og:url" content="https://tacit.finance/tac/">'],
  ['<meta property="og:title" content="tacit defi">', '<meta property="og:title" content="tacit TAC">'],
];
const TAC_PAGE_PRELOAD = /\bimport\('(\/front\/tac\.js\?cb=[0-9a-f]{8})'\)/g;
const TAC_PAGE_LIVE_PRELOAD = /\bimport\('(\/chain\/live\.js\?cb=[0-9a-f]{8})'\)/g;
function tacPageOf(text, code = readFileSync(MAIN_JS, 'utf8')) {
  for (const [a, b] of TAC_PAGE_SWAPS) {
    if (text.split(a).length !== 2) throw new Error(`index.html has no single ${a}: update TAC_PAGE_SWAPS in build/build.mjs`);
    text = text.replace(a, b);
  }
  const tacJs = [...code.matchAll(TAC_PAGE_PRELOAD)].map((m) => m[1]);
  const liveJs = [...code.matchAll(TAC_PAGE_LIVE_PRELOAD)].map((m) => m[1]);
  if (tacJs.length !== (existsSync(TAC_JS) ? 1 : 0)) throw new Error(`front/main.js imports /front/tac.js ${tacJs.length} times: update tacPageOf in build/build.mjs`);
  if (liveJs.length !== 1) throw new Error(`front/main.js imports /chain/live.js ${liveJs.length} times: update tacPageOf in build/build.mjs`);
  if (tacJs.length) {
    const preloads = [...tacJs, ...liveJs];
    if (text.split('<!-- preload:end -->').length !== 2 || preloads.some((u) => text.includes(`href="${u}"`))) throw new Error('index.html should have one <!-- preload:end --> and no TAC-page-only preload: update tacPageOf in build/build.mjs');
    text = text.replace('<!-- preload:end -->', `${preloads.map((u) => `<link rel="modulepreload" href="${u}">`).join('\n')}\n<!-- preload:end -->`);
  }
  const desc = /(<meta (?:name="description"|property="og:description") content=")[^"]*(">)/g;
  if ((text.match(desc) || []).length !== 2) throw new Error('index.html should have one description and one og:description: update tacPageOf in build/build.mjs');
  return text.replace(desc, (m, a, b) => `${a}${TAC_PAGE_DESC}${b}`)
    .replace('<head>', '<head>\n<!-- Made from /index.html by `npm run build` (build/build.mjs): edit that file, not this one. -->');
}
// The front page's sheets are front/sheets.js, which the page's module imports when one first opens, and TAC's page is front/tac.js, which it
// imports when TAC's page opens (build/split-front.mjs made both). Each one's install(ctx) takes the page's names it reads from ctx: by value
// on its first line, and as ctx.X for the page's let and var bindings, so it sees them change. The page's sheetsCtx (in front/main.js), between
// `// front-sheets:begin` and `// front-sheets:end`, and its tacCtx, between `// front-tac:begin` and `// front-tac:end`, are made here
// from those two lists. A name the module reads from the page without ctx, a name ctx carries that the page does not declare, and a
// let or var taken by value fail the build, so a sheet or TAC's page cannot open into a ReferenceError or a stale value.
const FRONT_MODULES = [['front/sheets.js', 'front-sheets', 'sheetsCtx'], ['front/tac.js', 'front-tac', 'tacCtx']];
const TAC_JS = join(DAPP_DIR, 'front', 'tac.js');
const NOT_NAMES = new Set('await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield arguments eval undefined NaN Infinity __proto__'.split(' '));
function frontModule(write, rel, mark, ctxName) {
  const file = join(DAPP_DIR, rel), BLOCK = new RegExp(`// ${mark}:begin\\n[\\s\\S]*?// ${mark}:end`), page = readFileSync(MAIN_JS, 'utf8');
  if (!existsSync(file)) { if (BLOCK.test(page)) throw new Error(`front/main.js has the ${mark} block, but there is no dapp/${rel}`); return []; }
  const js = readFileSync(file, 'utf8');
  if (!BLOCK.test(page)) throw new Error(`front/main.js has no ${mark} block`);
  const main = [page];
  const head = /^const \{ ([^}]*) \} = ctx;$/m.exec(js);
  if (!head) throw new Error(`${rel}: install() does not start with \`const { … } = ctx;\``);
  // esbuild's define replaces only the names the module reads and does not declare; its copy also has no comments
  const words = [...new Set(js.match(/[A-Za-z_$][\w$]*/g))].filter((w) => !NOT_NAMES.has(w));
  const marked = transformSync(js, { format: 'esm', logLevel: 'silent', define: Object.fromEntries(words.map((w) => [w, `__front_free_${w}`])) }).code;
  const free = [...new Set([...marked.matchAll(/__front_free_([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))];
  const byValue = head[1].split(',').map((x) => x.trim()).filter(Boolean);
  const live = [...new Set([...marked.matchAll(/\bctx\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();
  const want = `// ${mark}:begin\nconst ${ctxName} = () => ({ ${[...byValue, ...live.map((x) => `get ${x}() { return ${x}; }`)].join(', ')} });\n// ${mark}:end`;
  // which of those the page's module declares (define replaces only the names it does not), and which it declares with let or var:
  // a let or var statement starts a line, and esbuild says which of the names in one are constant, imported or lexical
  const names = [...new Set([...free, ...byValue, ...live])];
  const probed = transformSync(`${main[0]}\nexport const __front_probe = [${names.join(', ')}];`, { format: 'esm', logLevel: 'silent', define: Object.fromEntries(names.filter((n) => !NOT_NAMES.has(n)).map((n) => [n, `__front_free_${n}`])) }).code;
  const undeclared = new Set([...probed.slice(probed.lastIndexOf('__front_probe = [')).matchAll(/__front_free_([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const inLetVar = new Set([...main[0].matchAll(/^(?:let|var)\s[\s\S]*?;$/gm)].flatMap((m) => m[0].match(/[A-Za-z_$][\w$]*/g)));
  const maybe = byValue.filter((n) => !undeclared.has(n) && inLetVar.has(n));
  const said = (tail) => { try { return transformSync(`${main[0]}\n${tail}`, { format: 'esm', logLevel: 'silent', logLimit: 0 }).warnings.map((w) => w.text); } catch (e) { if (!e.errors) throw e; return [...e.errors, ...(e.warnings || [])].map((w) => w.text); } };
  const named = (texts, re) => new Set(texts.map((t) => re.exec(t)?.[1]).filter(Boolean));
  const fixed = maybe.length ? named(said(`(() => { ${maybe.map((n) => `${n} = 0;`).join(' ')} });`), /^This assignment will throw because "(.+)" is (?:a constant|an import)$/) : new Set();
  const lexical = maybe.length ? named(said(`var ${maybe.join(', ')};`), /^The symbol "(.+)" has already been declared$/) : new Set();
  const esc = (n) => n.replace(/\$/g, '\\$');
  const letOrVar = (n) => maybe.includes(n) && !fixed.has(n) && (lexical.has(n) ? !new RegExp(`^class\\s+${esc(n)}\\b`, 'm').test(main[0]) : !new RegExp(`^(?:async\\s+)?function\\s*\\*?\\s*${esc(n)}\\s*\\(`, 'm').test(main[0]));
  const problems = [
    ...free.filter((n) => !undeclared.has(n)).map((n) => `${rel} reads ${n} from the page's module without ctx: add it to install's first line (or read it as ctx.${n} if it is a let or var)`),
    ...[...byValue, ...live].filter((n) => undeclared.has(n)).map((n) => `${rel} takes ${n} from ctx, but the page's module does not declare it`),
    ...byValue.filter(letOrVar).map((n) => `${rel} takes the page's let or var ${n} by value: read it as ctx.${n}`),
  ];
  if (problems.length) throw new Error(problems.join('\n    '));
  if (BLOCK.exec(page)[0] === want) return [];
  if (write) writeFileSync(MAIN_JS, page.replace(BLOCK, () => want));
  return [`front/main.js ${ctxName} does not carry what ${rel} takes from ctx`];
}
const frontSheets = (write) => FRONT_MODULES.flatMap(([rel, mark, ctxName]) => frontModule(write, rel, mark, ctxName));
function tacPage(write) {
  const want = tacPageOf(noTile(frontWhole())), got = existsSync(TAC_HTML) ? readFileSync(TAC_HTML, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(TAC_HTML, want);
  return ['tac/index.html is not /index.html made for /tac/'];
}
// The swap's own address, /swap/, is the front page too: the same document and module, made from index.html with the head's name for it and a mark on
// <html> that /front-route.js reads to open the card on the swap the address names. It was a page that forwarded to /, which cost a second document
// (about 640 ms to the first quote, z 12-30). The front page is cross-origin isolated by its response headers: served without them, /front-route.js
// still goes on to / as the forwarder did.
const SWAP_HTML = join(DAPP_DIR, 'swap', 'index.html');
const SWAP_TITLE = 'Swap on Tacit, in public or in private';
const SWAP_DESC = 'The best onchain price across DEX aggregators. Turn on Swap privately and it goes through Starfish first, then out to the address you choose.';
// It opens on the swap card, so the card's modules, which wait in the front page's #warm template until something reaches for them, are preloaded in its head.
const WARM_LINKS = /<!-- warm:begin -->\n<template id="warm">\n((?:<link rel="modulepreload" href="[^"]+">\n)+)<\/template>\n<!-- warm:end -->\n/;
// (its card as a visitor with nothing remembered finds it, recorded by tools/swap-first.mjs: in the first paint, where the front page has its Deposit card. Who is shown it: front-route.js)
const SWAP_FIRST = new URL('./swap-first.html', import.meta.url), STAND_IN = /<div class="hx-sk" aria-hidden="true">(?:<i class="[a-z]"><\/i>)+<\/div>/;
function swapPageOf(text) {
  if (text.split(STAND_IN).length !== 2) throw new Error('index.html should have one stand-in for its card (.hx-sk): update swapPageOf in build/build.mjs');
  text = text.replace(STAND_IN, (m) => `${m}${readFileSync(SWAP_FIRST, 'utf8').trim()}`);
  const card = WARM_LINKS.exec(text)?.[1];
  if (!card?.includes('"/swap/card.js?') || text.split('<!-- preload:end -->').length !== 2) throw new Error('index.html should have the swap card\'s modules in its #warm template and one <!-- preload:end -->: update swapPageOf in build/build.mjs');
  text = text.replace(WARM_LINKS, '').replace('<!-- preload:end -->', () => `${card}<!-- preload:end -->`);
  for (const [a, b] of [
    ['<html lang="en">', '<html lang="en" data-entry="swap">'],
    ['<title>tacit defi</title>', `<title>${SWAP_TITLE}</title>`],
    ['<link rel="canonical" href="https://tacit.finance/">', '<link rel="canonical" href="https://tacit.finance/swap/">'],
    ['<meta property="og:url" content="https://tacit.finance/">', '<meta property="og:url" content="https://tacit.finance/swap/">'],
    ['<meta property="og:title" content="tacit defi">', `<meta property="og:title" content="${SWAP_TITLE}">`],
  ]) {
    if (text.split(a).length !== 2) throw new Error(`index.html has no single ${a}: update swapPageOf in build/build.mjs`);
    text = text.replace(a, b);
  }
  const desc = /(<meta (?:name="description"|property="og:description") content=")[^"]*(">)/g;
  if ((text.match(desc) || []).length !== 2) throw new Error('index.html should have one description and one og:description: update swapPageOf in build/build.mjs');
  return text.replace(desc, (m, a, b) => `${a}${SWAP_DESC}${b}`)
    .replace('<head>', '<head>\n<!-- Made from /index.html by `npm run build` (build/build.mjs): edit that file, not this one. -->');
}
function swapPage(write) {
  const want = swapPageOf(noTile(frontWhole())), got = existsSync(SWAP_HTML) ? readFileSync(SWAP_HTML, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(SWAP_HTML, want);
  return ['swap/index.html is not /index.html made for /swap/'];
}
// The SPX6900 community page, /spx/, is the front page too: the same document and module (so the tile, its Shield, Send, Withdraw and Bridge and a Tacit key
// work as they do there), with the page's own parts (spx/hero.html in the place of the title, spx/below.html above the explainer) and its own styles and fonts (spx/spx.css) added. spx/index.html is
// made from index.html here, differing only in the head's name for it, those additions and a mark on <html> that lets the styles lay it out as this page.
// It is made after the tokens and pin of index.html are final, and `--verify-only` fails when it is not what this makes.
// The head of a Tide Pool page (/spx/, /pepe/, /tac/tide/, /bold/) is its own in one more way: the V1 tile is never built there (hxShut in front/main.js), so the swap card's sheet
// is not preloaded, and what the first screen is made of is: the page's sheet (`css`) and first picture (`art`, when it opens on one), named near the end of a long document
// otherwise, and the Tide Pool's modules (`mods`), which the page's module would only name once it runs.
const TIDE_MODS = ['/spx/tide-open.js', '/spx/tide-lp-ui.js', '/pool-v2/root.js', '/sealed-request.js'], BOLD_MODS = ['/bold/bold.js', '/pool-v2/root.js', '/sealed-request.js'];
const SPX_ART = /<img src="(\/spx\/aeon-\d+\.webp)"/;
function tidePreloads(text, { page, hero, css, art = null, mods = TIDE_MODS }) {
  const sheet = /<link rel="preload" href="\/swap\/card\.css\?cb=[0-9a-f]{8}" as="style" fetchpriority="low">\n/;
  if (!sheet.test(text)) throw new Error('index.html does not preload the swap card\'s sheet: update tidePreloads in build/build.mjs');
  const pic = art && art.exec(hero)?.[1];
  if ((art && !pic) || text.split('<!-- preload:end -->').length !== 2) throw new Error(`${page}/hero.html should open on a piece, and index.html have one <!-- preload:end -->: update tidePreloads in build/build.mjs`);
  // every module those reach by static imports, under the URL its importer writes (a module already preloaded under that URL is left where it is)
  const main = readFileSync(MAIN_JS, 'utf8'), route = readFileSync(join(DAPP_DIR, 'private-route.js'), 'utf8'), seen = new Set();
  const walk = (url) => {
    if (seen.has(url)) return;
    seen.add(url);
    const path = url.split('?')[0];
    for (const m of readFileSync(join(DAPP_DIR, path), 'utf8').matchAll(STATIC_IMPORT)) if (/^[./]/.test(m[2])) { const u = new URL(m[2], `https://x${path}`); walk(u.pathname + u.search); }
  };
  for (const path of mods) {
    const url = new RegExp(`['"](${path.replace(/[.]/g, '\\.')}(?:\\?cb=[0-9a-f]{8})?)['"]`).exec(`${hero}\n${main}\n${route}`)?.[1];
    if (!url) throw new Error(`${path} is not named by the ${page} page: update TIDE_MODS or BOLD_MODS in build/build.mjs`);
    walk(url);
  }
  const asked = text.replace(WARM_BLOCK, '');      // what waits in the #warm template is not asked for yet
  // (a module the page's import map sends to its versioned URL is preloaded there: a link to the bare one would load it twice)
  const map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(text)?.[1] || '{"imports":{}}').imports;
  const add = [...new Set([...seen].map((u) => map[u] || u))].filter((u) => !asked.includes(`rel="modulepreload" href="${u}"`)).map((u) => `<link rel="modulepreload" href="${u}">`);
  return text.replace('<!-- preload:end -->', () => `${add.join('\n')}\n<!-- preload:end -->`)
    .replace(sheet, () => `<link rel="preload" href="/${css}?cb=${fileToken(css)}" as="style">\n${pic ? `<link rel="preload" href="${pic}" as="image" media="(min-width: 760px)" fetchpriority="high">\n` : ''}`);
}
const SPX_PAGE_DESC = 'SPX6900, privately: enter the Tide Pool with ETH or $SPX, earn while it sits there, and exit to either.';
const SPX_PAGE_SWAPS = [
  ['<html lang="en">', '<html lang="en" data-page="spx">'],
  ['<title>tacit defi</title>', '<title>tacit SPX</title>'],
  ['<link rel="canonical" href="https://tacit.finance/">', '<link rel="canonical" href="https://tacit.finance/spx/">'],
  ['<meta property="og:url" content="https://tacit.finance/">', '<meta property="og:url" content="https://tacit.finance/spx/">'],
  ['<meta property="og:title" content="tacit defi">', '<meta property="og:title" content="tacit SPX">'],
  ['<meta property="og:image" content="https://tacit.finance/tacit-card.png">', '<meta property="og:image" content="https://tacit.finance/spx/card.jpg">'],
];
function spxPageOf(text) {
  for (const [a, b] of SPX_PAGE_SWAPS) {
    if (text.split(a).length !== 2) throw new Error(`index.html has no single ${a}: update SPX_PAGE_SWAPS in build/build.mjs`);
    text = text.replace(a, b);
  }
  const top = /    <div class="hero-t">\n      <h1 id="hero-h">[^\n]*<\/h1>\n      <p class="sub">[^\n]*<\/p>\n    <\/div>\n/, below = '  <section class="ld" id="how"', end = '<!-- chrome:head:end -->';
  if (text.split(top).length !== 2 || text.split(below).length !== 2 || text.split(end).length !== 2) throw new Error('index.html should have one hero title block, one #how section and one chrome:head:end marker: update spxPageOf in build/build.mjs');
  // the live numbers are a section of their own on the front page; SPX's page has them under its card
  const live = /  <section class="sx pi lv"[^\n]*>\n([\s\S]*?)  <\/section><!-- front-live:end -->\n\n/, card = /    <p class="fback" id="hx-fback" hidden><\/p>\n/;
  if (text.split(card).length !== 2 || !live.test(text)) throw new Error('index.html should have one front-live section and one #hx-fback line: update spxPageOf in build/build.mjs');
  const rows = live.exec(text)[1];
  text = text.replace(live, '').replace(card, (m) => m + rows);
  // what the wallet holds is under the front page's story; SPX's page has it under its card
  const dash = /  <section class="dash" id="dash"[\s\S]*?<\/section>\n\n/;
  if (!dash.test(text)) throw new Error('index.html should have a #dash section: update spxPageOf in build/build.mjs');
  const held = dash.exec(text)[0];
  text = text.replace(held, '').replace(below, () => held + below);
  const part = (name) => readFileSync(join(DAPP_DIR, 'spx', name), 'utf8').trimEnd();
  text = tidePreloads(text, { page: 'spx', hero: part('hero.html'), css: 'spx/spx.css', art: SPX_ART });
  text = text.replace(top, () => `${part('hero.html')}\n`).replace(below, () => `${part('below.html')}\n\n${below}`)
    .replace(end, () => `${end}\n<link rel="preload" href="/fonts/orbitron-latin.woff2" as="font" type="font/woff2" crossorigin fetchpriority="low">\n<link rel="stylesheet" href="/spx/spx.css?cb=${fileToken('spx/spx.css')}">`);
  const desc = /(<meta (?:name="description"|property="og:description") content=")[^"]*(">)/g;
  if ((text.match(desc) || []).length !== 2) throw new Error('index.html should have one description and one og:description: update spxPageOf in build/build.mjs');
  return text.replace(desc, (m, a, b) => `${a}${SPX_PAGE_DESC}${b}`)
    .replace('<head>', '<head>\n<!-- Made from /index.html by `npm run build` (build/build.mjs): edit that file (and spx/hero.html, spx/below.html, spx/spx.css), not this one. -->');
}
function spxPage(write) {
  const want = spxPageOf(noTile(frontWhole())), got = existsSync(SPX_HTML) ? readFileSync(SPX_HTML, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(SPX_HTML, want);
  return ['spx/index.html is not /index.html made for /spx/'];
}
// The body of a Tide Pool page made from the front page (/pepe/, /bold/, /tac/tide/), laid out as /spx/ is (spxPageOf): <dir>/hero.html in the place of the title, the live
// numbers under the card, what the wallet holds above the explainer, <dir>/below.html above it, and the page's own styles (<dir>/<css>). `dir` is where the page lives
// (its slug, unless it sits under another page's, as tac/tide does) and `css` its sheet's name (<slug>.css unless the page names its own).
function tidePartBodyOf(text, slug, dir = slug, css = `${slug}.css`) {
  const top = /    <div class="hero-t">\n      <h1 id="hero-h">[^\n]*<\/h1>\n      <p class="sub">[^\n]*<\/p>\n    <\/div>\n/, below = '  <section class="ld" id="how"', end = '<!-- chrome:head:end -->';
  if (text.split(top).length !== 2 || text.split(below).length !== 2 || text.split(end).length !== 2) throw new Error(`index.html should have one hero title block, one #how section and one chrome:head:end marker: update tidePartBodyOf in build/build.mjs (${slug})`);
  const live = /  <section class="sx pi lv"[^\n]*>\n([\s\S]*?)  <\/section><!-- front-live:end -->\n\n/, card = /    <p class="fback" id="hx-fback" hidden><\/p>\n/;
  if (text.split(card).length !== 2 || !live.test(text)) throw new Error(`index.html should have one front-live section and one #hx-fback line: update tidePartBodyOf in build/build.mjs (${slug})`);
  const rows = live.exec(text)[1];
  text = text.replace(live, '').replace(card, (m) => m + rows);
  const dash = /  <section class="dash" id="dash"[\s\S]*?<\/section>\n\n/;
  if (!dash.test(text)) throw new Error(`index.html should have a #dash section: update tidePartBodyOf in build/build.mjs (${slug})`);
  const held = dash.exec(text)[0];
  text = text.replace(held, '').replace(below, () => held + below);
  const part = (name) => readFileSync(join(DAPP_DIR, dir, name), 'utf8').trimEnd();
  text = tidePreloads(text, { page: slug, hero: part('hero.html'), css: `${dir}/${css}`, mods: slug === 'bold' ? BOLD_MODS : TIDE_MODS });
  return text.replace(top, () => `${part('hero.html')}\n`).replace(below, () => `${part('below.html')}\n\n${below}`)
    .replace(end, () => `${end}\n<link rel="stylesheet" href="/${dir}/${css}?cb=${fileToken(`${dir}/${css}`)}">`);
}
// The PEPE page, /pepe/, is the front page too, made as /spx/ is: pepe/hero.html in the place of the title, pepe/below.html above the explainer, its own styles
// (pepe/pepe.css) and a mark on <html>. The front page's module draws the Tide Pool's PEPE/ETH slot in it (#pepe-hold) and its styles hide the V1 tile.
// It is made after the tokens of index.html are final, and `--verify-only` fails when it is not what this makes.
const PEPE_PAGE = {
  slug: 'pepe', title: 'tacit PEPE', card: 'https://tacit.finance/pepe/card.jpg',
  desc: 'PEPE, privately: enter the Tide Pool with ETH or $PEPE, earn while it sits there, and exit to either.',
};
function partPageOf(text, { slug, dir = slug, css = `${slug}.css`, title, card, desc }) {
  const swaps = [
    ['<html lang="en">', `<html lang="en" data-page="${slug}">`],
    ['<title>tacit defi</title>', `<title>${title}</title>`],
    ['<link rel="canonical" href="https://tacit.finance/">', `<link rel="canonical" href="https://tacit.finance/${dir}/">`],
    ['<meta property="og:url" content="https://tacit.finance/">', `<meta property="og:url" content="https://tacit.finance/${dir}/">`],
    ['<meta property="og:title" content="tacit defi">', `<meta property="og:title" content="${title}">`],
    ['<meta property="og:image" content="https://tacit.finance/tacit-card.png">', `<meta property="og:image" content="${card}">`],
  ];
  for (const [a, b] of swaps) {
    if (text.split(a).length !== 2) throw new Error(`index.html has no single ${a}: update partPageOf in build/build.mjs`);
    text = text.replace(a, b);
  }
  text = tidePartBodyOf(text, slug, dir, css);
  const d = /(<meta (?:name="description"|property="og:description") content=")[^"]*(">)/g;
  if ((text.match(d) || []).length !== 2) throw new Error('index.html should have one description and one og:description: update partPageOf in build/build.mjs');
  return text.replace(d, (m, a, b) => `${a}${desc}${b}`)
    .replace('<head>', `<head>\n<!-- Made from /index.html by \`npm run build\` (build/build.mjs): edit that file (and ${dir}/hero.html, ${dir}/below.html, ${dir}/${css}), not this one. -->`);
}
function pepePage(write) {
  if (!existsSync(join(DAPP_DIR, 'pepe', 'hero.html'))) return [];
  const want = partPageOf(noTile(frontWhole()), PEPE_PAGE), got = existsSync(PEPE_HTML) ? readFileSync(PEPE_HTML, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(PEPE_HTML, want);
  return ['pepe/index.html is not /index.html made for /pepe/'];
}
// The TAC Tide Pool page, /tac/tide/, is the front page too, made as /pepe/ is: tac/tide/hero.html in the place of the title, tac/tide/below.html above the explainer,
// its own styles (tac/tide/tide.css) and the mark data-page="tac-tide" on <html>. The front page's module draws the Tide Pool's TAC/ETH slot (slot 4, liquidity of Tacit's
// Precision pool) in it (#tac-tide-hold). It sits under /tac/ (TAC's own page, which the router tells apart by its whole path). `--verify-only` fails when it is not what this makes.
const TAC_TIDE_PAGE = {
  slug: 'tac-tide', dir: 'tac/tide', css: 'tide.css', title: 'tacit TAC Tide Pool', card: 'https://tacit.finance/tacit-card.png',
  desc: 'TAC/ETH liquidity, privately: enter the Tide Pool with ETH, TAC or LP, earn on every spend and exit, and exit to any of them.',
};
function tacTidePage(write) {
  if (!existsSync(join(DAPP_DIR, 'tac', 'tide', 'hero.html'))) return [];
  const want = partPageOf(noTile(frontWhole()), TAC_TIDE_PAGE), got = existsSync(TAC_TIDE_HTML) ? readFileSync(TAC_TIDE_HTML, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(TAC_TIDE_HTML, want);
  return ['tac/tide/index.html is not /index.html made for /tac/tide/'];
}
// The BOLD page, /bold/, is the front page too, made the way /spx/ is: its own parts (bold/hero.html in the place of the title, bold/below.html above the explainer) and its own
// styles (bold/bold.css) added, the mark on <html> that lets them lay it out as this page, and the head's name for it. Its panel (bold/bold.js) is opened by front/main.js
// on that mark. Made after the tokens and pin of index.html are final; `--verify-only` fails when bold/index.html is not what this makes.
const BOLD_PAGE_DESC = 'BOLD, privately: deposit it into the Tide Pool, send it inside the pool, take it out to any address.';
const BOLD_PAGE_SWAPS = [
  ['<html lang="en">', '<html lang="en" data-page="bold">'],
  ['<title>tacit defi</title>', '<title>tacit BOLD</title>'],
  ['<link rel="canonical" href="https://tacit.finance/">', '<link rel="canonical" href="https://tacit.finance/bold/">'],
  ['<meta property="og:url" content="https://tacit.finance/">', '<meta property="og:url" content="https://tacit.finance/bold/">'],
  ['<meta property="og:title" content="tacit defi">', '<meta property="og:title" content="tacit BOLD">'],
];
function boldPageOf(text) {
  for (const [a, b] of BOLD_PAGE_SWAPS) {
    if (text.split(a).length !== 2) throw new Error(`index.html has no single ${a}: update BOLD_PAGE_SWAPS in build/build.mjs`);
    text = text.replace(a, b);
  }
  text = tidePartBodyOf(text, 'bold');
  const desc = /(<meta (?:name="description"|property="og:description") content=")[^"]*(">)/g;
  if ((text.match(desc) || []).length !== 2) throw new Error('index.html should have one description and one og:description: update boldPageOf in build/build.mjs');
  return text.replace(desc, (m, a, b) => `${a}${BOLD_PAGE_DESC}${b}`)
    .replace('<head>', '<head>\n<!-- Made from /index.html by `npm run build` (build/build.mjs): edit that file (and bold/hero.html, bold/below.html, bold/bold.css), not this one. -->');
}
function boldPage(write) {
  const want = boldPageOf(noTile(frontWhole())), got = existsSync(BOLD_HTML) ? readFileSync(BOLD_HTML, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(BOLD_HTML, want);
  return ['bold/index.html is not /index.html made for /bold/'];
}
function tradeAssetPages(write) {
  const drift = [];
  for (const [slug, rel] of TRADE_ASSETS) {
    const file = join(DAPP_DIR, rel), want = tradeAssetPage(slug), got = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (got !== want) { drift.push(`${rel} is not /${TRADE_PAGE} made for /trade/${slug}/`); if (write) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, want); } }
  }
  return drift;
}
// The tETH and cBTC pages (/teth/, /cbtc/) are the same page in other markets: each wears the TAC page's stylesheet, between the markers
// in its own head, so they cannot drift apart. What only one needs follows the block, in a style of its own.
const STYLE_PAGES = ['teth/index.html', 'cbtc/index.html', 'trade/tac/orders/index.html'], STYLE_BLOCK = /<style>[\s\S]*?<\/style>/, STYLE_MARKS = /(<!-- style:shared:begin -->\n)[\s\S]*?(\n<!-- style:shared:end -->)/;
function tethPageStyle(write) {
  const drift = [];
  for (const rel of STYLE_PAGES) {
    const file = join(DAPP_DIR, rel);
    if (!existsSync(file)) continue;
    const want = STYLE_BLOCK.exec(readFileSync(join(DAPP_DIR, TRADE_PAGE), 'utf8'))[0], before = readFileSync(file, 'utf8');
    if (!STYLE_MARKS.test(before)) throw new Error(`${rel} has no style:shared markers`);
    const after = before.replace(STYLE_MARKS, (m, x, y) => `${x}${want}${y}`);
    if (after !== before) { drift.push(`${rel} does not carry /${TRADE_PAGE}'s styles`); if (write) writeFileSync(file, after); }
  }
  return drift;
}
// The Bitcoin market module on the trade page (trade/btc.js) is styled by the classic app's own stylesheet: the slice of classic.html between
// the market page's markers, with the tokens that slice reads taken from the trade page's, so the two cannot drift apart. The sheet is
// generated, and `--verify-only` fails when it is not what this makes.
const BTC_CSS = 'trade/btc-market.css', BTC_CSS_FROM = ['/* ── Market page (btc-market.js)', "/* ── TAC's Ethereum trading lane"];
function btcMarketCss(write) {
  const classic = readFileSync(join(DAPP_DIR, 'classic.html'), 'utf8'), a = classic.indexOf(BTC_CSS_FROM[0]), b = classic.indexOf(BTC_CSS_FROM[1]);
  if (a < 0 || b < a) throw new Error(`classic.html no longer has the market page's stylesheet between "${BTC_CSS_FROM[0]}" and "${BTC_CSS_FROM[1]}": update BTC_CSS_FROM in build/build.mjs`);
  const want = `/* Made from classic.html's market page styles by \`npm run build\` (build/build.mjs): edit that, not this. */
/* The tokens those styles read, taken from the trade page's, so the market follows its light and dark. */
:root {
  --bg: var(--paper); --bg-alt: var(--field); --bg-warm: var(--field); --bg-card: var(--card);
  --ink-mid: var(--mute); --ink-faint: var(--mute); --hairline: var(--hair);
  --green: var(--ok); --buy: var(--ok); --red: var(--err); --sell: var(--err); --red-warn: var(--warn); --amber: var(--warn);
}
${classic.slice(a, b).trim()}
`;
  const file = join(DAPP_DIR, BTC_CSS), got = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (got === want) return [];
  if (write) writeFileSync(file, want);
  return [`${BTC_CSS} is not the market page's styles from classic.html`];
}
// The header's page links, the footer and the links to their stylesheet and script (dapp/chrome.css, chrome.js) are made once, in build/chrome.mjs, and stamped
// between each page's chrome markers, so no page can carry an older set. The trade page's copy for each asset is made from /trade/ afterwards.
function siteChrome(write) {
  const drift = [];
  for (const rel of Object.keys(CHROME_PAGES)) {
    const file = join(DAPP_DIR, rel);
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8'), after = chromePage(before, rel, DAPP_DIR);
    if (after !== before) { drift.push(`${rel} does not carry the shared header links and footer`); if (write) writeFileSync(file, after); }
  }
  return drift;
}
// The front page's stylesheet is dapp/front/page.css. The page carries the part of it that the plain address shows inline, and the sheet itself as a file that the first paint does
// not wait for (build/first-styles.mjs). The pages made from the front page each open on another view, so theirs is inline and whole (frontWhole).
const PAGE_CSS = join(DAPP_DIR, 'front', 'page.css');
const FIRST_BLOCK = /<!-- first-styles:begin -->[\s\S]*?<!-- first-styles:end -->/;
function frontStyles(write) {
  const before = readFileSync(WELD_HTML, 'utf8');
  if (!FIRST_BLOCK.test(before)) throw new Error('index.html has no <!-- first-styles:begin --> block');
  const css = firstStyles(readFileSync(PAGE_CSS, 'utf8'), before.replace(FIRST_BLOCK, ''), EARLY.map((f) => readFileSync(join(DAPP_DIR, f), 'utf8')));
  const after = before.replace(FIRST_BLOCK, () => `<!-- first-styles:begin -->\n<style>\n/* Picked from front/page.css by \`npm run build\`: edit that file, not this. */\n${css}\n</style>\n<!-- first-styles:end -->`);
  if (after === before) return [];
  if (write) writeFileSync(WELD_HTML, after);
  return ['index.html does not carry the first styles of front/page.css'];
}
// The routing script (dapp/front-route.js) says what the first paint looks like, so the first paint waits for it: it stands in the page itself, since as a file it arrived behind
// everything else the head asks for. It is that file without its comments, and the one inline script the page's policy lets run, by its hash (PINNED_PAGES).
const ROUTE_BLOCK = /<!-- route:begin -->[\s\S]*?<!-- route:end -->/;
function frontRoute(write) {
  const before = readFileSync(WELD_HTML, 'utf8'), code = transformSync(readFileSync(join(DAPP_DIR, 'front-route.js'), 'utf8'), { charset: 'utf8', legalComments: 'none' }).code.trim();
  if (!ROUTE_BLOCK.test(before)) throw new Error('index.html has no <!-- route:begin --> block');
  if (/<\/script|<!--/i.test(code)) throw new Error('front-route.js says </script or <!--, which would end or change the inline script it is made into');
  const after = before.replace(ROUTE_BLOCK, () => `<!-- route:begin -->\n<script>${code}</script>\n<!-- route:end -->`);
  if (after === before) return [];
  if (write) writeFileSync(WELD_HTML, after);
  return ['index.html does not carry front-route.js'];
}
function frontWhole() {
  const text = readFileSync(WELD_HTML, 'utf8'), early = /<link rel="preload" href="\/front\/page\.css\?cb=[0-9a-f]{8}" as="style" fetchpriority="low">\n/, sheet = /<!-- the page's own sheet, whole:[^\n]*-->\n<link rel="stylesheet" href="\/front\/page\.css\?cb=[0-9a-f]{8}" media="print" id="page-css">\n/;
  for (const re of [early, sheet, FIRST_BLOCK]) if (text.split(re).length !== 2) throw new Error(`index.html should have one ${re}: update frontWhole in build/build.mjs`);
  return text.replace(early, '').replace(sheet, '').replace(FIRST_BLOCK, () => `<style>\n${readFileSync(PAGE_CSS, 'utf8').trimEnd()}\n</style>`);
}
// The front page's Deposit card, drawn by its own module (dapp/front/tile.js) and written into the page, so the first paint has the card and not a stand-in for it.
// The pages made from the front page open on something else, or never show it: their copies leave it out (noTile).
const TILE_BLOCK = /<!-- tile:begin -->[\s\S]*?<!-- tile:end -->/;
const { tileHtml, START: TILE_START } = await import('../dapp/front/tile.js');
function frontTile(write) {
  const file = join(DAPP_DIR, 'index.html'), before = readFileSync(file, 'utf8');
  if (!TILE_BLOCK.test(before)) throw new Error('index.html has no <!-- tile:begin --> block');
  const after = before.replace(TILE_BLOCK, () => `<!-- tile:begin -->${tileHtml(TILE_START)}<!-- tile:end -->`);
  if (after === before) return [];
  if (write) writeFileSync(file, after);
  return ['index.html does not hold the card front/tile.js draws'];
}
// (and the story's picture, which is part of the front page's first screen and far down theirs, is not asked for with their first files)
const STORY_PRELOAD = /<link rel="modulepreload" href="\/(?:lander\/(?:worker|player|scene|coin-solid)|starfish\/glyph\/(?:engine|starfish|coins))\.js\?cb=[0-9a-f]{8}">\n/g;
function noTile(text) {
  if (!TILE_BLOCK.test(text) || (text.match(STORY_PRELOAD) || []).length !== 7) throw new Error('index.html should have a <!-- tile:begin --> block and preload the 7 files of the story\'s picture: update noTile in build/build.mjs');
  return text.replace(TILE_BLOCK, '').replace(STORY_PRELOAD, '');
}
// The fast bridge page's card and its table of costs, drawn by their own module (dapp/fast/parts.js) and written into the page in the same way.
const { cardHtml, costsHtml, costWait } = await import('../dapp/fast/parts.js');
function fastCard(write) {
  const file = join(DAPP_DIR, 'fast/index.html'), before = readFileSync(file, 'utf8');
  let after = before;
  for (const [name, html] of [['card', cardHtml()], ['costs', costsHtml(costWait())]]) {
    const block = new RegExp(`<!-- ${name}:begin -->[\\s\\S]*?<!-- ${name}:end -->`);
    if (!block.test(after)) throw new Error(`fast/index.html has no <!-- ${name}:begin --> block`);
    after = after.replace(block, () => `<!-- ${name}:begin -->${html}<!-- ${name}:end -->`);
  }
  if (after === before) return [];
  if (write) writeFileSync(file, after);
  return ['fast/index.html does not hold the card fast/parts.js draws'];
}
// The Vote page as it opens, before its list is read: the two cards dapp/govern/parts.js draws, written into the page.
const { listHtml, sideHtml } = await import('../dapp/govern/parts.js');
function voteCards(write) {
  const file = join(DAPP_DIR, 'govern/index.html'), before = readFileSync(file, 'utf8');
  let after = before;
  for (const [name, html] of [['list', listHtml()], ['side', sideHtml()]]) {
    const block = new RegExp(`<!-- ${name}:begin -->[\\s\\S]*?<!-- ${name}:end -->`);
    if (!block.test(after)) throw new Error(`govern/index.html has no <!-- ${name}:begin --> block`);
    after = after.replace(block, () => `<!-- ${name}:begin -->${html}<!-- ${name}:end -->`);
  }
  if (after === before) return [];
  if (write) writeFileSync(file, after);
  return ['govern/index.html does not hold the cards govern/parts.js draws'];
}
// The farm page's form, drawn by its own module (dapp/trade/farm-form.js) and written into the page with its styles (dapp/trade/farm-form.css), so the first paint has the form and not
// an empty card. /rewards/ shows the same form when its row is opened, and loads both files then.
const FARM_BLOCK = /<!-- farm-form:begin -->[\s\S]*?<!-- farm-form:end -->/, FARM_STYLES = /\/\* farm-form:begin [^*]*\*\/[\s\S]*?\/\* farm-form:end \*\//;
const { farmHtml, FARM_PAGE } = await import('../dapp/trade/farm-form.js');
function farmForm(write) {
  const file = join(DAPP_DIR, 'farm', 'index.html'), before = readFileSync(file, 'utf8'), css = bareCss(readFileSync(join(DAPP_DIR, 'trade', 'farm-form.css'), 'utf8'));
  for (const re of [FARM_BLOCK, FARM_STYLES]) if (!re.test(before)) throw new Error(`farm/index.html has no ${re} block`);
  const after = before.replace(FARM_BLOCK, () => `<!-- farm-form:begin -->${farmHtml(FARM_PAGE)}<!-- farm-form:end -->`)
    .replace(FARM_STYLES, () => `/* farm-form:begin (trade/farm-form.css, written here by the build: edit that file) */\n${css}\n/* farm-form:end */`);
  if (after === before) return [];
  if (write) writeFileSync(file, after);
  return ['farm/index.html does not hold the form trade/farm-form.js draws, or its styles'];
}
// What dapp/lander/contracts.js says is live, written into the front page (build/live.mjs); /tac/ and /spx/ are made from it afterwards.
function liveParts(write) {
  const before = readFileSync(WELD_HTML, 'utf8'), after = livePage(before);
  if (after === before) return [];
  if (write) writeFileSync(WELD_HTML, after);
  return ['index.html does not say what lander/contracts.js says is live'];
}
// A file under dapp/ as it is now: its text, its token and what it imports, each worked out once for as long as the file does not change. The walks below go
// through the same few hundred modules for every page, and read each of them hundreds of times over a build without this.
const readOnce = new Map();
function asIs(path) {
  const file = join(DAPP_DIR, path), s = statSync(file, { bigint: true }), at = `${s.mtimeNs}:${s.size}`, had = readOnce.get(file);
  if (had && had.at === at) return had;
  const bytes = readFileSync(file), made = {}, once = (k, f) => (k in made ? made[k] : (made[k] = f()));
  const now = {
    at,
    get text() { return once('text', () => bytes.toString('utf8')); },
    get token() { return once('token', () => createHash('sha256').update(bytes).digest('hex').slice(0, 8)); },
    get statics() { return once('statics', () => [...now.text.matchAll(STATIC_IMPORT)].map((m) => m[2]).filter((u) => /^[./]/.test(u))); },
    get imports() { return once('imports', () => [...now.statics, ...[...now.text.matchAll(DYNAMIC_IMPORT)].map((m) => m[2]).filter((u) => /^[./]/.test(u))]); },
    get code() { return once('code', () => now.text.replace(LATER_BLOCK, '').replace(INTENT_BLOCK, '')); },
  };
  readOnce.set(file, now);
  return now;
}
function pageCacheBust(files, write) {
  const drift = [];
  for (const rel of files) {
    const file = join(DAPP_DIR, rel);
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8');
    const after = before.replace(/(["'])(\.{0,2}\/[\w./-]+\.(?:js|css))\?cb=([A-Za-z0-9_-]+)\1/g, (m, q, path, got) => {
      const at = new URL(path, `https://x/${rel}`).pathname;      // (a module a server imports as well names its neighbour as `./route.js`)
      if (!existsSync(join(DAPP_DIR, at))) return m;
      const want = asIs(at).token;
      if (got !== want) drift.push(`${rel} ${path} ?cb=${got} but sha256(dapp${at})=${want}`);
      return `${q}${path}?cb=${want}${q}`;
    });
    if (write && after !== before) writeFileSync(file, after);
  }
  return drift;
}

// A page's module graph is discovered one import statement at a time, so each level of it costs a round trip before
// the next level starts: the pay pages' unified-address chain was five deep. The page names its modules in a
// `<!-- preload-roots: /a.js /b.js | /c.js -->` comment. Everything the first group reaches through static imports is
// preloaded from the head, under the exact URL the page (or the module importing it) uses, so it is fetched in parallel
// from the first bytes of the HTML. The group after the bar is what the page needs right after it starts, not before:
// the module's first lines preload it, once what the page waits on has arrived, so the two do not share bandwidth.
// A third group, after a second bar (`<!-- preload-roots: /a.js | | /lazy.js -->`), is what the page loads on demand: its list is
// written into the page as `WARM_MODULES`, and the page appends the same modulepreload links when something first reaches for it.
// A page whose script is a file (a CSP without inline script) has a `<!-- warm:begin --><!-- warm:end -->` block instead: the same links inside an inert
// <template>, which the script clones into the head. The root of this group may be named by the page's own modules rather than by the page.
// A fourth group, after a third bar, is another such list for a page whose script holds the third: its links are in the page's #warm template (the front page's is the swap card).
// Generated here so it cannot go stale; --verify-only reports a block that no longer matches.
// The front page's module is a file (front/main.js), so its preload-later and preload-intent blocks are written there.
const PRELOAD_CODE = { 'index.html': 'front/main.js', 'starfish/index.html': 'starfish/tracker.js', 'starfish/leaders/index.html': 'starfish/leaders/page.js', 'starfish/wallet/index.html': 'starfish/wallet/page.js', 'tornado/index.html': 'tornado/page.js' };
const PRELOAD_PAGES = ['chat/index.html', 'sats/index.html', 'providers/index.html', 'recover/index.html', 'face/index.html', 'index.html', 'pay/index.html', 'pay/eth/index.html', 'trade/index.html', 'trade/tac/orders/index.html', 'teth/index.html', 'cbtc/index.html', 'vault/index.html', 'tasks/index.html', 'splitter/index.html', 'pq/index.html', 'relay/index.html', 'etch/index.html', 'assets/index.html', 'rewards/index.html', 'bridge/index.html', 'discord/index.html', 'govern/index.html', 'shop/index.html', 'fast/index.html', 'prove/index.html', 'help/index.html', 'nodes/index.html', 'farm/index.html', 'btc/index.html', 'praxis/index.html', 'taxis/index.html', 'starfish/index.html', 'starfish/wallet/index.html', 'starfish/leaders/index.html', 'tornado/index.html'];
const STATIC_IMPORT = /(?:^|[\n;}])\s*(?:import|export)\s*(?:[^'"();]*?\sfrom\s*)?(['"])([^'"]+)\1/g;
const WARM_BLOCK = /<!-- warm:begin -->[\s\S]*?<!-- warm:end -->/;
const HEAD_BLOCK = /<!-- preload:begin -->[\s\S]*?<!-- preload:end -->/, LATER_BLOCK = /\/\/ preload-later:begin\n[\s\S]*?\/\/ preload-later:end/, INTENT_BLOCK = /\/\/ preload-intent:begin\n[\s\S]*?\/\/ preload-intent:end/;
// ── workers ──
// A worker has no import map: it asks for its modules one import statement at a time, each at its bare URL, and every worker of every kind asks again, two to five round trips
// before the first answer. So the scanners are made into one file, with what they import in it, and the module that starts one names that file with its token and the scanner it
// wants as the worker's name (worker-start.js): one request for all of them the first time, and none after (the service worker keeps versioned files). The Bitcoin pool's is a file of
// its own: half of it is a hash the others have no use for. The sources stay what is edited and read; nothing but a worker loads a made file. They go under /btc-pool/ because an
// isolated page refuses a worker sent without the embedder policy, and the site sends that for everything there (tools/site-isolation-rules.mjs).
const WORKER_DIR = 'btc-pool/workers';
const WORKERS = { 'scan-worker.js': ['confidential-memo', 'confidential-chain-memo', 'confidential-bridge', 'confidential-tree', 'stealth-scan'], 'btc-pool-scan-worker.js': ['btc-pool-scan'] };
const WORKER_STARTERS = Object.values(WORKERS).flat().map((n) => `${n}-workers.js`);
// Made with the root's esbuild, the version package-lock.json names, wherever the build runs: `import 'esbuild'` takes build/'s own where that is installed, another version, which writes other bytes.
const pinnedEsbuild = () => {
  const want = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages['node_modules/esbuild'].version, got = createRequire(join(ROOT, 'package.json'))('esbuild');
  if (got.version !== want) throw new Error(`the worker files are made with esbuild ${want}, and this is ${got.version}: run npm ci at the root`);
  return got;
};
async function workerFiles(write) {
  const pinned = pinnedEsbuild();
  // a module named with its token and without is one module, as in a page with a map
  const plain = { name: 'plain', setup: (b) => b.onResolve({ filter: /\.js\?cb=/ }, (a) => b.resolve(a.path.split('?')[0].replace(/^\//, `${DAPP_DIR}/`), { resolveDir: a.resolveDir, kind: a.kind, importer: a.importer })) };
  // the scan module for browsers without vectors stays a file of its own, for them to fetch (scan-fast.js)
  const older = { name: 'older', setup: (b) => b.onResolve({ filter: /\/vendor\/tacit-scan\.js$/ }, () => ({ path: `/vendor/tacit-scan.js?cb=${fileToken('/vendor/tacit-scan.js')}`, external: true })) };
  const made = await Promise.all(Object.entries(WORKERS).map(async ([file, names]) => {
    // only the scanner asked for runs: esbuild wraps what is required in a function, and the rest of the file is never called
    const contents = `${names.map((n) => `if (self.name === '${n}') require('./${n}-worker.js');`).join('\n')}\nif (!self.onmessage) throw new Error(\`no worker here is named "\${self.name}"\`);`;
    const r = await pinned.build({ stdin: { contents, resolveDir: DAPP_DIR, sourcefile: `made/${file}` }, bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'none', charset: 'ascii', write: false, logLevel: 'error', plugins: [older, plain] });
    return [`${WORKER_DIR}/${file}`, `// Made from ${names.map((n) => `/${n}-worker.js`).join(', ')} by build/build.mjs. Do not edit.\n${r.outputFiles[0].text}`];
  }));
  const drift = [];
  if (write) mkdirSync(join(DAPP_DIR, WORKER_DIR), { recursive: true });
  for (const [rel, text] of made) {
    const file = join(DAPP_DIR, rel);
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
    drift.push(`${rel} is not what its sources make`);
    if (write) writeFileSync(file, text);
  }
  return drift;
}
// ── import maps ──
// A page that carries `<!-- importmap:begin --><!-- importmap:end -->` in its head (before its preload block) gets an import map that sends every
// first-party module it can reach, through static or dynamic imports, to `path?cb=<token>`: the token is the first eight hex digits of that
// file's own sha-256, the same token pageCacheBust writes, so a file's URL changes when its bytes do and at no other time. No source file
// is edited and nothing cascades: an importer's text does not hold its imports' tokens. The service worker (dapp/sw.js) keeps a versioned
// file once its bytes are checked against its token, so a repeat visit asks the network for none of them. A browser without import maps
// loads the modules as it always did. The preload links name the same tokened URLs, which a map does not rewrite (a preload of the bare URL
// would fetch the module twice). Inline, the map is script to the page's CSP: its hash is pinned in script-src, as the other inline scripts'
// are; a page that pins a hash for an inline script of its own (PINNED_PAGES) keeps that one first, where its pattern looks for it, and the map's after it.
// Only a module that some importer names with no token needs a line: one always named with its token is already at the URL the map would give.
const DYNAMIC_IMPORT = /\bimport\(\s*(['"])([^'"]+)\1\s*\)/g;
const IMPORTMAP_BLOCK = /<!-- importmap:begin -->[\s\S]*?<!-- importmap:end -->/;
const fileToken = (path) => asIs(path).token;
function importMapOf(page) {
  if (!IMPORTMAP_BLOCK.test(page)) return null;
  const code = page.replace(HEAD_BLOCK, '').replace(IMPORTMAP_BLOCK, '').replace(LATER_BLOCK, '').replace(INTENT_BLOCK, '').replace(WARM_BLOCK, '');
  const reached = new Set(), bare = new Set();
  const see = (spec, from) => { const u = new URL(spec, from); if (!u.search) bare.add(u.pathname); walk(u.pathname); };
  const walk = (path) => {
    if (reached.has(path) || !path.endsWith('.js') || !existsSync(join(DAPP_DIR, path))) return;
    reached.add(path);
    if (path.startsWith('/vendor/') || path.endsWith('.min.js')) return;            // a bundle: nothing in it to follow
    for (const u of asIs(path).imports) see(u, `https://x${path}`);
  };
  const roots = ((/<!-- preload-roots:([^>]*?)-->/.exec(page) || [])[1] || '').split(/[\s|]+/).filter(Boolean);
  for (const m of code.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"?]+)/g)) roots.push(m[1]);
  for (const r of roots) walk(r.split('?')[0]);
  for (const re of [STATIC_IMPORT, DYNAMIC_IMPORT]) for (const m of code.matchAll(re)) if (/^[./]/.test(m[2])) see(m[2], 'https://x/');
  const entries = new Map([...reached].filter((path) => bare.has(path)).sort().map((path) => [path, `${path}?cb=${asIs(path).token}`]));
  const text = JSON.stringify({ imports: Object.fromEntries(entries) });
  return {
    entries, text,
    // a URL the page writes with no token goes by its tokened one; one that has a token already (the page's own entries) is left as written
    url: (u) => { const [path, query] = [u.split('?')[0], u.includes('?')]; return !query && entries.has(path) ? entries.get(path) : u; },
    block: `<!-- importmap:begin -->\n<script type="importmap">${text}</script>\n<!-- importmap:end -->`,
    digest: 'sha256-' + createHash('sha256').update(text, 'utf8').digest('base64'),
  };
}
function preloadBlocks(page) {
  const spec = (/<!-- preload-roots:([^>]*?)-->/.exec(page) || [])[1];
  if (!spec) return null;
  const [roots, later = '', intent = '', fourth = ''] = spec.split('|');
  const code = page.replace(HEAD_BLOCK, '').replace(LATER_BLOCK, '').replace(INTENT_BLOCK, '').replace(WARM_BLOCK, '');
  // the URL a root goes by is the one the page writes, or else the one a module already reached writes
  const urlOf = (path, seen = []) => {
    const re = new RegExp(`(["'])(${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\?cb=[A-Za-z0-9_-]+)?)\\1`);
    let m = re.exec(code);
    for (const u of seen) { if (m) break; m = re.exec(asIs(u.split('?')[0]).code); }
    if (!m) throw new Error(`preload root ${path} is not imported by the page`);
    return m[2];
  };
  const reach = (list, seen) => {
    const walk = (url) => {
      if (seen.has(url)) return;
      const path = url.split('?')[0], file = join(DAPP_DIR, path);
      if (!existsSync(file)) throw new Error(`preload: ${url} is not in dapp/`);
      seen.add(url);
      for (const spec of asIs(path).statics) { const u = new URL(spec, `https://x${path}`); walk(u.pathname + u.search); }
    };
    for (const r of list.trim().split(/\s+/).filter(Boolean)) walk(urlOf(r, seen));
    return seen;
  };
  const im = importMapOf(page), placed = new Set();
  const fin = (urls) => urls.map((u) => (im ? im.url(u) : u)).filter((u) => !placed.has(u) && placed.add(u));
  const first = reach(roots, new Set()), laterSeen = reach(later, new Set(first));
  const headUrls = fin([...first]), after = fin([...laterSeen].slice(first.size));
  const warm = fin([...reach(intent, new Set(laterSeen))].slice(laterSeen.size));
  const own = [...reach(fourth, new Set(laterSeen))].slice(laterSeen.size).map((u) => (im ? im.url(u) : u));
  const head = headUrls.map((u) => `<link rel="modulepreload" href="${u}"${u.startsWith('/vendor/tacit-deps') ? ' fetchpriority="high"' : ''}>`);
  return {
    head: `<!-- preload:begin -->\n${head.join('\n')}\n<!-- preload:end -->`,
    later: after.length
      ? `// preload-later:begin\nfor (const u of ${JSON.stringify(after)}) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: u }));\n// preload-later:end`
      : `// preload-later:begin\n// preload-later:end`,
    intent: `// preload-intent:begin\nconst WARM_MODULES = ${JSON.stringify(warm)};\n// preload-intent:end`,
    warm: `<!-- warm:begin -->\n<template id="warm">\n${(fourth.trim() ? own : warm).map((u) => `<link rel="modulepreload" href="${u}">`).join('\n')}\n</template>\n<!-- warm:end -->`,
    wantsIntent: !!intent.trim(), wantsWarm: !!fourth.trim(),
  };
}
function pagePreloads(write) {
  const drift = [];
  for (const rel of PRELOAD_PAGES) {
    const file = join(DAPP_DIR, rel);
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8');
    const blocks = preloadBlocks(before);
    if (!blocks) continue;
    const codeRel = PRELOAD_CODE[rel], codeFile = codeRel && join(DAPP_DIR, codeRel), code = codeFile ? readFileSync(codeFile, 'utf8') : before;
    if (!LATER_BLOCK.test(code) && blocks.later.includes('for (')) throw new Error(`${codeRel || rel} has no preload-later block`);   // a page with nothing after the bar needs none (the trade page runs no inline script)
    if (blocks.wantsIntent && !INTENT_BLOCK.test(code) && !WARM_BLOCK.test(code)) throw new Error(`${codeRel || rel} has no preload-intent or warm block`);
    if (blocks.wantsWarm && !WARM_BLOCK.test(before)) throw new Error(`${rel} has no warm block for the fourth group of its preload-roots`);
    const inCode = (t) => t.replace(LATER_BLOCK, () => blocks.later).replace(INTENT_BLOCK, () => blocks.intent).replace(WARM_BLOCK, () => blocks.warm);
    const after = codeFile ? before.replace(HEAD_BLOCK, () => blocks.head).replace(WARM_BLOCK, (was) => (blocks.wantsWarm ? blocks.warm : was)) : inCode(before.replace(HEAD_BLOCK, () => blocks.head));
    if (after !== before) { drift.push(`${rel} modulepreload links do not match the page's imports`); if (write) writeFileSync(file, after); }
    if (codeFile && inCode(code) !== code) { drift.push(`${codeRel} preload blocks do not match the page's imports`); if (write) writeFileSync(codeFile, inCode(code)); }
  }
  return drift;
}

function pageImportMaps(write) {
  const drift = [];
  for (const rel of PRELOAD_PAGES) {
    const file = join(DAPP_DIR, rel);
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8'), im = importMapOf(before);
    if (!im) continue;
    const own = PINNED_PAGES.find((pp) => pp.file === file), first = before.replace(IMPORTMAP_BLOCK, (x) => ' '.repeat(x.length)).search(/<script\b[^>]*\btype="module"|\brel="modulepreload"/);
    if (first >= 0 && first < before.indexOf('<!-- importmap:begin -->')) throw new Error(`${rel}: the import map must come before the page's first module`);
    if (!/<!-- importmap:end -->\s*<!-- preload-roots:/.test(before) && before.indexOf('<!-- importmap:begin -->') > before.indexOf('<!-- preload:begin -->')) throw new Error(`${rel}: the import map must come before the preload links`);
    let after = before.replace(IMPORTMAP_BLOCK, () => im.block);
    // script-src keeps its other sources, and the page's own hash if it pins one, and takes the map's in place of any earlier one
    const pin = own ? verifyCspDigest(after, own.script) : null;
    after = after.replace(/(<meta http-equiv="Content-Security-Policy" content="[^"]*?script-src)([^;"]*)/, (_, head, sources) =>
      `${head}${sources.replace(/\s+'sha256-[A-Za-z0-9+/=]+'/g, '').replace(/^\s+'self'/, (self) => (pin ? `${self} '${pin}'` : self))} '${im.digest}'`);
    if (!after.includes(`'${im.digest}'`)) throw new Error(`${rel} has no script-src to pin the import map's hash in`);
    if (after !== before) { drift.push(`${rel} import map or its CSP hash is stale`); if (write) writeFileSync(file, after); }
  }
  return drift;
}

// Unlike tacit.js/preboot.js (fingerprinted via their own `?cb=` URL param),
// vendor/tacit-deps.min.js (the crypto bundle) and prf-wallet.js (passkey/PRF
// key derivation) are imported by dozens of dapp/*.js files at their bare
// path with no query string, so sw.js's cache-first STATIC_CACHE would keep
// serving an already-cached copy of either file indefinitely — the only
// refresh path is a best-effort background revalidate that can be killed
// before it completes. Folding a hash of both files' bytes into
// CACHE_VERSION forces the SW's activate handler (which purges every cache
// name not matching the current CACHE_VERSION) to invalidate STATIC_CACHE
// the moment either file's content changes, the same "impossible to forget"
// guarantee updateCacheBust gives tacit.js.
function updateCacheVersion(swBytes, vendorBundle, prfWalletBytes) {
  const token = createHash('sha256').update(Buffer.concat([vendorBundle, prfWalletBytes])).digest('hex').slice(0, 8);
  const before = swBytes.toString('utf8');
  const after = before.replace(
    /(const CACHE_VERSION = ')([^']*?)(?:-[0-9a-f]{8})?(')/,
    (_, pre, label, post) => `${pre}${label}-${token}${post}`
  );
  if (before === after) return { changed: false, token };
  writeFileSync(SW_JS, after);
  return { changed: true, token };
}


// verify.html keeps its script inline on purpose (auditable in one View-Source) but must NOT fall back to
// `script-src 'unsafe-inline'`: it is served from the same origin as the key-bearing dapp, whose whole
// defence is that no inline script runs there, and CSP is per-response — one page opting out is enough.
// Pinning the exact sha256 of its own inline module keeps both properties. Recomputed on every build so an
// edit to that script can never leave a stale pin (which would simply stop the page working, loudly).
// Returns { changed, digest } or null when the page has no inline module. `script` picks the inline script a page pins
// when it is not a module.
const INLINE_MODULE = /<script type="module">([\s\S]*?)<\/script>/;
function verifyCspDigest(htmlText, script = INLINE_MODULE) {
  const m = script.exec(htmlText);
  if (!m) return null;
  return 'sha256-' + createHash('sha256').update(m[1], 'utf8').digest('base64');
}
// The pinned pages and where each keeps its hash: verify.html's script-src is the hash alone, weld's is 'self' plus
// the hash (it also imports same-origin modules). The ceremony and paper pages run one classic inline script and load no
// other, so theirs is the hash alone.
const INLINE_CLASSIC = /<script>([\s\S]*?)<\/script>/;
const HASH_ONLY = { re: /script-src '(unsafe-inline|sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src '${d}'` };
const PINNED_PAGES = [
  // the front page's routing script, and with it every page made from the front page, which are made after this
  { name: 'index.html', file: WELD_HTML, script: INLINE_CLASSIC, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  { name: 'verify.html', file: VERIFY_HTML, re: /script-src '(unsafe-inline|sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src '${d}'` },
  { name: 'stats/index.html', file: WELD_STATS_HTML, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  { name: 'weld/keeper/index.html', file: WELD_KEEPER_HTML, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  { name: 'pay/index.html', file: PAY_HTML, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  { name: 'pay/eth/index.html', file: PAY_ETH_HTML, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  // the trade page's first chain reads run inline in its head (one classic script beside its modules), in /trade/ and in each asset's copy of it
  ...['trade/index.html', ...TRADE_ASSETS.map(([, rel]) => rel)].map((rel) => ({ name: rel, file: join(DAPP_DIR, rel), script: INLINE_CLASSIC, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` })),
  // the rewards page settles two things before its first paint, inline in its head (a file of its own cost a round trip that held everything else back)
  { name: 'rewards/index.html', file: join(DAPP_DIR, 'rewards', 'index.html'), script: INLINE_CLASSIC, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  // the side menu's place, said before the first paint (side-early.js), stands in the farm page's head (build/chrome.mjs, `pinned`)
  { name: 'farm/index.html', file: join(DAPP_DIR, 'farm', 'index.html'), script: INLINE_CLASSIC, re: /script-src 'self' '(sha256-[A-Za-z0-9+/=]+)'/, put: (d) => `script-src 'self' '${d}'` },
  { name: 'ceremony/index.html', file: CEREMONY_HTML, script: INLINE_CLASSIC, ...HASH_ONLY },
  { name: 'secret-sats/index.html', file: SECRET_SATS_HTML, script: INLINE_CLASSIC, ...HASH_ONLY },
  { name: 'tacit-v1/index.html', file: TACIT_V1_HTML, script: INLINE_CLASSIC, ...HASH_ONLY },
  // the token pools' admin page: one classic inline script, which sends what the owner presses from their wallet
  { name: 'admin/token-pools/index.html', file: join(DAPP_DIR, 'admin', 'token-pools', 'index.html'), script: INLINE_CLASSIC, ...HASH_ONLY },
  // the gas relay's deploy page: the same shape, for an ownerless contract with no arguments
  { name: 'admin/gas-relay/index.html', file: join(DAPP_DIR, 'admin', 'gas-relay', 'index.html'), script: INLINE_CLASSIC, ...HASH_ONLY },
  // the small redirect pages and the chain admin page: each pins its one classic inline script the same way
  ...['starfish/tornado', 'trade/cbtc', 'trade/teth', 'weld/stats', 'admin/tacit-chain'].map((dir) => ({ name: `${dir}/index.html`, file: join(DAPP_DIR, ...dir.split('/'), 'index.html'), script: INLINE_CLASSIC, ...HASH_ONLY })),
];
function updatePinnedCsp(page) {
  const htmlText = readFileSync(page.file).toString('utf8');
  const digest = verifyCspDigest(htmlText, page.script);
  if (!digest) return { changed: false, digest: null };
  // (the policy names one script: a browser would refuse any other)
  const inline = page.script === INLINE_CLASSIC ? htmlText.replace(/<!--[\s\S]*?-->/g, '').split('<script>').length - 1 : 1;
  if (inline > 1) throw new Error(`${page.name} has ${inline} inline scripts, and its policy names one of them: make them one`);
  const after = htmlText.replace(page.re, page.put(digest));
  if (after === htmlText) return { changed: false, digest };
  writeFileSync(page.file, after);
  return { changed: true, digest };
}

async function main() {
  mkdirSync(VENDOR_DIR, { recursive: true });

  console.log(rebundle ? '• Bundling vendor deps...' : '• Reading existing bundle...');
  const bundle = await bundleVendor();
  console.log(`  ${BUNDLE_OUT}`);
  console.log(`  ${bundle.length.toLocaleString()} bytes · ${sha384b64(bundle)}`);

  console.log(rebundle ? '• Bundling mixer deps (snarkjs)...' : '• Reading existing mixer bundle...');
  const mixerBundle = await bundleMixer();
  console.log(`  ${MIXER_OUT}`);
  console.log(`  ${mixerBundle.length.toLocaleString()} bytes · ${sha384b64(mixerBundle)}`);

  console.log(rebundle ? '• Bundling sats-connect...' : '• Reading existing sats-connect bundle...');
  const satsConnectBundle = await bundleSatsConnect();
  console.log(`  ${SATSCONNECT_OUT}`);
  console.log(`  ${satsConnectBundle.length.toLocaleString()} bytes · ${sha384b64(satsConnectBundle)}`);

  console.log(rebundle ? '• Bundling poseidon (Bitcoin pool)...' : '• Reading existing poseidon bundle...');
  const poseidonBundle = await bundlePoseidon();
  console.log(`  ${POSEIDON_OUT}`);
  console.log(`  ${poseidonBundle.length.toLocaleString()} bytes · ${sha384b64(poseidonBundle)}`);

  if (!existsSync(HTML)) throw new Error(`source not found: ${HTML}`);
  if (!existsSync(APP_JS)) throw new Error(`source not found: ${APP_JS}`);
  if (!existsSync(PREBOOT)) throw new Error(`source not found: ${PREBOOT}`);
  if (!existsSync(PRF_WALLET)) throw new Error(`source not found: ${PRF_WALLET}`);
  if (!existsSync(SW_JS)) throw new Error(`source not found: ${SW_JS}`);
  let html = readFileSync(HTML);
  const appJs = readFileSync(APP_JS);
  const preboot = readFileSync(PREBOOT);
  const prfWallet = readFileSync(PRF_WALLET);

  let cb = null;
  let brBytes = null;
  if (verifyOnly) {
    // --verify-only must actually VERIFY the fingerprints, not just skip writing them. It used to skip both
    // updateCacheBust and updateCacheVersion entirely, so it could not tell a committed tree whose tokens
    // match its bytes from one where someone edited dapp/ and never ran the build. Nothing else catches that:
    // no CI job touches dapp/, there is no hook, and Render autodeploys straight from git. The sharpest edge
    // is prf-wallet.js and the vendor crypto bundle — imported at bare paths, cache-first in the service
    // worker, and invalidated ONLY by CACHE_VERSION — so a skipped build leaves returning visitors on the
    // pre-fix module indefinitely. Recompute all three and fail loudly on any drift.
    const wantCb = createHash('sha256').update(appJs).digest('hex').slice(0, 8);
    const wantPreboot = createHash('sha256').update(preboot).digest('hex').slice(0, 8);
    const wantSw = createHash('sha256').update(Buffer.concat([bundle, prfWallet])).digest('hex').slice(0, 8);
    const htmlText = html.toString('utf8');
    const swText = readFileSync(SW_JS).toString('utf8');
    const found = (re, text) => { const m = re.exec(text); return m ? m[1] : null; };
    const drift = [];
    const gotCb = found(/\.\/tacit\.js\?cb=([A-Za-z0-9_-]+)/, htmlText);
    const gotPreboot = found(/\.\/preboot\.js\?cb=([A-Za-z0-9_-]+)/, htmlText);
    const gotSw = found(/const CACHE_VERSION = '[^']*?-([0-9a-f]{8})'/, swText);
    if (gotCb !== wantCb) drift.push(`classic.html tacit.js ?cb=${gotCb} but sha256(dapp/tacit.js)=${wantCb}`);
    if (gotPreboot !== wantPreboot) drift.push(`classic.html preboot.js ?cb=${gotPreboot} but sha256(dapp/preboot.js)=${wantPreboot}`);
    if (gotSw !== wantSw) drift.push(`sw.js CACHE_VERSION suffix ${gotSw} but sha256(vendor‖prf-wallet)=${wantSw}`);
    drift.push(...await workerFiles(false), ...pageCacheBust(WORKER_STARTERS, false), ...pageCacheBust(CHROME_CB_FILES, false), ...liveParts(false), ...frontTile(false), ...farmForm(false), ...fastCard(false), ...voteCards(false), ...siteChrome(false), ...frontStyles(false), ...frontRoute(false), ...frontSheets(false), ...pageCacheBust(LOGIN_CB_FILES, false), ...pageCacheBust(SATS_CB_FILES, false), ...pageCacheBust(STARFISH_CB_FILES, false), ...pageCacheBust(REWARDS_CB_FILES, false), ...pageCacheBust(FARM_CB_FILES, false), ...pageCacheBust(LARGE_POOL_CB_FILES, false), ...pageCacheBust(BRIDGE_CB_FILES, false), ...pageCacheBust(WELD_CB_FILES, false), ...pageCacheBust(TAC_CB_FILES, false), ...btcMarketCss(false), ...tethPageStyle(false), ...pageCacheBust(TRADE_CB_FILES, false), ...tradeAssetPages(false), ...pageCacheBust(VAULT_CB_FILES, false), ...pageCacheBust(TASKS_CB_FILES, false), ...pageCacheBust(CHAT_CB_FILES, false), ...pageCacheBust(DISCORD_CB_FILES, false), ...pageCacheBust(GOVERN_CB_FILES, false), ...pageCacheBust(PRAXIS_CB_FILES, false), ...pageCacheBust(PRAXIS_SIGNET_CB_FILES, false), ...pageCacheBust(SHOP_CB_FILES, false), ...pageCacheBust(FACE_CB_FILES, false), ...pageCacheBust(FAST_CB_FILES, false), ...pageCacheBust(CHAIN_CB_FILES, false), ...pageCacheBust(PROVE_CB_FILES, false), ...pageCacheBust(HELP_CB_FILES, false), ...pageCacheBust(CROWD_CB_FILES, false), ...pageCacheBust(QUANTUM_CB_FILES, false), ...pageCacheBust(NODES_CB_FILES, false), ...pageCacheBust(TAXIS_CB_FILES, false), ...pageCacheBust(BUILD_CB_FILES, false), ...pageCacheBust(SWAP_CB_FILES, false), ...pageCacheBust(BTC_CB_FILES, false), ...pageCacheBust(ETCH_CB_FILES, false), ...pageCacheBust(ASSETS_CB_FILES, false), ...pageCacheBust(SPLITTER_CB_FILES, false), ...pageCacheBust(PQ_CB_FILES, false), ...pageCacheBust(RELAY_CB_FILES, false), ...pageCacheBust(PAY_CB_FILES, false));
    drift.push(...pageCacheBust(RECOVER_CB_FILES, false), ...pageImportMaps(false), ...pagePreloads(false), ...pageCacheBust(HARNESS_CB_FILES, false), ...tacPage(false), ...swapPage(false), ...spxPage(false), ...pepePage(false), ...tacTidePage(false), ...boldPage(false));
    if (drift.length) {
      console.error('✗ cache-bust tokens or preload links are stale — run `npm run build` and commit the result:');
      for (const d of drift) console.error(`    ${d}`);
      process.exit(1);
    }
    for (const page of PINNED_PAGES) {
      if (!existsSync(page.file)) continue;
      const vText = readFileSync(page.file).toString('utf8');
      const want = verifyCspDigest(vText, page.script);
      const got = (page.re.exec(vText) || [])[1] || null;
      if (want && got !== want) {
        console.error(`✗ ${page.name} CSP script hash is stale — run \`npm run build\` and commit the result:`);
        console.error(`    script-src '${got}' but sha256(inline module)=${want}`);
        process.exit(1);
      }
      if (want) console.log(`• ${page.name} CSP hash verified: ${want}`);
    }
    console.log(`• Cache-bust tokens verified: tacit.js ${wantCb} · preboot ${wantPreboot} · SW ${wantSw}`);
  }
  if (!verifyOnly) {
    cb = updateCacheBust(html, appJs, preboot);
    console.log(`• Cache-bust token: ?cb=${cb.token}${cb.changed ? ' (updated)' : ' (unchanged)'} · preboot ?cb=${cb.prebootToken}`);
    if (cb.changed) html = readFileSync(HTML);
    const workerDrift = await workerFiles(true);
    console.log(`• scan workers' files: ${workerDrift.length ? `${workerDrift.length} made again` : 'unchanged'}`);
    pageCacheBust(WORKER_STARTERS, true);
    pageCacheBust(CHROME_CB_FILES, true);                       // chrome.js's own imports first: its hash is what siteChrome stamps into every page
    console.log(`• what is live on the front page: ${liveParts(true).length ? 'updated' : 'unchanged'}`);
    console.log(`• the Deposit card in the front page: ${frontTile(true).length ? 'updated' : 'unchanged'}`);
    console.log(`• the card in the fast bridge page: ${fastCard(true).length ? 'updated' : 'unchanged'}`);
    console.log(`• the cards in the Vote page: ${voteCards(true).length ? 'updated' : 'unchanged'}`);
    console.log(`• the form in the farm page: ${farmForm(true).length ? 'updated' : 'unchanged'}`);
    const chromeDrift = siteChrome(true);
    console.log(`• header links and footer: ${chromeDrift.length ? `${chromeDrift.length} page(s) updated` : 'unchanged'}`);
    console.log(`• the front page's first styles: ${frontStyles(true).length ? 'updated' : 'unchanged'}`);
    const loginDrift = pageCacheBust(LOGIN_CB_FILES, true);
    console.log(`• sign-in and sheets cache-bust: ${loginDrift.length ? `${loginDrift.length} token(s) updated` : 'unchanged'}`);
    const satsDrift = pageCacheBust(SATS_CB_FILES, true);
    console.log(`• sats page cache-bust: ${satsDrift.length ? `${satsDrift.length} token(s) updated` : 'unchanged'}`);
    const sheetsDrift = frontSheets(true);
    console.log(`• front page sheets' and TAC page's ctx: ${sheetsDrift.length ? `made again (${sheetsDrift.length})` : 'unchanged'}`);
    const weldDrift = pageCacheBust(WELD_CB_FILES, true);
    console.log(`• weld page cache-bust: ${weldDrift.length ? `${weldDrift.length} token(s) updated` : 'unchanged'}`);
    const tacDrift = pageCacheBust(TAC_CB_FILES, true);
    console.log(`• tac page cache-bust: ${tacDrift.length ? `${tacDrift.length} token(s) updated` : 'unchanged'}`);
    const cssDrift = btcMarketCss(true);
    console.log(`• trade page market styles: ${cssDrift.length ? 'updated' : 'unchanged'}`);
    const styleDrift = tethPageStyle(true);
    console.log(`• tETH page styles: ${styleDrift.length ? 'updated' : 'unchanged'}`);
    const tradeDrift = pageCacheBust(TRADE_CB_FILES, true);
    console.log(`• trade page cache-bust: ${tradeDrift.length ? `${tradeDrift.length} token(s) updated` : 'unchanged'}`);
    const tradeAssets = tradeAssetPages(true);
    console.log(`• trade page for each asset: ${tradeAssets.length ? 'updated' : 'unchanged'}`);
    const vaultDrift = pageCacheBust(VAULT_CB_FILES, true);
    console.log(`• vault page cache-bust: ${vaultDrift.length ? `${vaultDrift.length} token(s) updated` : 'unchanged'}`);
    const tasksDrift = pageCacheBust(TASKS_CB_FILES, true);
    pageCacheBust(CHAT_CB_FILES, true);
    const discordDrift = pageCacheBust(DISCORD_CB_FILES, true);
    const governDrift = pageCacheBust(GOVERN_CB_FILES, true);
    const recoverDrift = pageCacheBust(RECOVER_CB_FILES, true);
    const praxisDrift = pageCacheBust(PRAXIS_CB_FILES, true);
    console.log(`• praxis page cache-bust: ${praxisDrift.length ? `${praxisDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• praxis signet page cache-bust: ${pageCacheBust(PRAXIS_SIGNET_CB_FILES, true).length} token(s) updated`);
    const shopDrift = pageCacheBust(SHOP_CB_FILES, true);
    const faceDrift = pageCacheBust(FACE_CB_FILES, true);
    console.log(`• face page cache-bust: ${faceDrift.length ? `${faceDrift.length} token(s) updated` : 'unchanged'}`);
    const fastDrift = pageCacheBust(FAST_CB_FILES, true);
    const chainDrift = pageCacheBust(CHAIN_CB_FILES, true);
    const proveDrift = pageCacheBust(PROVE_CB_FILES, true);
    const helpDrift = pageCacheBust(HELP_CB_FILES, true);
    console.log(`• crowd page cache-bust: ${pageCacheBust(CROWD_CB_FILES, true).length} token(s) updated`);
    console.log(`• quantum page cache-bust: ${pageCacheBust(QUANTUM_CB_FILES, true).length} token(s) updated`);
    const nodesDrift = pageCacheBust(NODES_CB_FILES, true);
    console.log(`• nodes page cache-bust: ${nodesDrift.length ? `${nodesDrift.length} token(s) updated` : 'unchanged'}`);
    const taxisDrift = pageCacheBust(TAXIS_CB_FILES, true);
    console.log(`• taxis page cache-bust: ${taxisDrift.length ? `${taxisDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• help page cache-bust: ${helpDrift.length ? `${helpDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• prove page cache-bust: ${proveDrift.length ? `${proveDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• fast page cache-bust: ${fastDrift.length ? `${fastDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• chain page cache-bust: ${chainDrift.length ? `${chainDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• govern page cache-bust: ${governDrift.length ? `${governDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• discord page cache-bust: ${discordDrift.length ? `${discordDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• recover page cache-bust: ${recoverDrift.length ? `${recoverDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• shop page cache-bust: ${shopDrift.length ? `${shopDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• tasks page cache-bust: ${tasksDrift.length ? `${tasksDrift.length} token(s) updated` : 'unchanged'}`);
    const buildDrift = pageCacheBust(BUILD_CB_FILES, true);
    console.log(`• build page cache-bust: ${buildDrift.length ? `${buildDrift.length} token(s) updated` : 'unchanged'}`);
    const swapDrift = pageCacheBust(SWAP_CB_FILES, true);
    if (swapDrift.length) pageCacheBust(WELD_CB_FILES, true);   // the front page draws the swap card, whose tokens this pass has just written
    const btcDrift = pageCacheBust(BTC_CB_FILES, true);
    console.log(`• btc page cache-bust: ${btcDrift.length ? `${btcDrift.length} token(s) updated` : 'unchanged'}`);
    const etchDrift = pageCacheBust(ETCH_CB_FILES, true);
    const assetsDrift = pageCacheBust(ASSETS_CB_FILES, true);
    const rewardsDrift = pageCacheBust(REWARDS_CB_FILES, true);
    console.log(`• rewards page cache-bust: ${rewardsDrift.length ? `${rewardsDrift.length} token(s) updated` : 'unchanged'}`);
    const farmDrift = pageCacheBust(FARM_CB_FILES, true);
    console.log(`• farm page cache-bust: ${farmDrift.length ? `${farmDrift.length} token(s) updated` : 'unchanged'}`);
    const largePoolDrift = pageCacheBust(LARGE_POOL_CB_FILES, true);
    console.log(`• large-pool modules cache-bust: ${largePoolDrift.length ? `${largePoolDrift.length} token(s) updated` : 'unchanged'}`);
    const bridgeDrift = pageCacheBust(BRIDGE_CB_FILES, true);
    console.log(`• bridge page cache-bust: ${bridgeDrift.length ? `${bridgeDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• assets page cache-bust: ${assetsDrift.length ? `${assetsDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• swap page cache-bust: ${swapDrift.length ? `${swapDrift.length} token(s) updated` : 'unchanged'}`);
    console.log(`• etch page cache-bust: ${etchDrift.length ? `${etchDrift.length} token(s) updated` : 'unchanged'}`);
    const relayDrift = pageCacheBust(RELAY_CB_FILES, true);
    console.log(`• relay page cache-bust: ${relayDrift.length ? `${relayDrift.length} token(s) updated` : 'unchanged'}`);
    const splitterDrift = pageCacheBust(SPLITTER_CB_FILES, true);
    console.log(`• splitter page cache-bust: ${splitterDrift.length ? `${splitterDrift.length} token(s) updated` : 'unchanged'}`);
    const pqDrift = pageCacheBust(PQ_CB_FILES, true);
    console.log(`• pq page cache-bust: ${pqDrift.length ? `${pqDrift.length} token(s) updated` : 'unchanged'}`);
    const starfishDrift = pageCacheBust(STARFISH_CB_FILES, true);
    console.log(`• starfish page cache-bust: ${starfishDrift.length ? `${starfishDrift.length} token(s) updated` : 'unchanged'}`);
    // the one-file Starfish wallet's download folder (dapp/starfish/app/), copied from build/tacit-v2-dapp/dist/ (made by `node build/tacit-v2-dapp/build.mjs`)
    if (existsSync(join(ROOT, 'build', 'tacit-v2-dapp', 'dist', 'tacit-v2.html'))) {
      try { const pub = await import('./tacit-v2-dapp/publish.mjs'); const want = pub.expected(); const bad = pub.differs(want); mkdirSync(pub.OUT, { recursive: true }); for (const [n, v] of Object.entries(want)) writeFileSync(join(pub.OUT, n), v); console.log(`• starfish app download: ${bad.length ? `${bad.join(', ')} written` : 'unchanged'}`); }
      catch (e) { console.log(`• starfish app download: NOT updated (${e.message})`); }
    }
    const payDrift = pageCacheBust(PAY_CB_FILES, true);
    console.log(`• pay page cache-bust: ${payDrift.length ? `${payDrift.length} token(s) updated` : 'unchanged'}`);
    const mapDrift = pageImportMaps(true);
    console.log(`• page import maps: ${mapDrift.length ? 'updated' : 'unchanged'}`);
    const preDrift = pagePreloads(true);
    console.log(`• page preloads: ${preDrift.length ? 'updated' : 'unchanged'}`);
    if (preDrift.length || mapDrift.length) tradeAssetPages(true);   // the trade page's copy for each asset carries its map and preloads too
    if (preDrift.length) pageCacheBust(TRADE_CB_FILES, true);   // and the preloads sit in the head the page's own tokens are read from
    if (preDrift.length) pageCacheBust(WELD_CB_FILES, true);    // the front page's preload blocks are in front/main.js, whose token the page carries
    const harnessDrift = pageCacheBust(HARNESS_CB_FILES, true);
    console.log(`• swap test page cache-bust: ${harnessDrift.length ? `${harnessDrift.length} token(s) updated` : 'unchanged'}`);

    console.log(`• the front page's routing script: ${frontRoute(true).length ? 'updated' : 'unchanged'}`);
    for (const page of PINNED_PAGES) {
      if (!existsSync(page.file)) continue;
      const v = updatePinnedCsp(page);
      if (v.digest) console.log(`• ${page.name} CSP hash: ${v.digest}${v.changed ? ' (updated)' : ' (unchanged)'}`);
    }
    console.log(`• TAC's page: ${tacPage(true).length ? 'made again from index.html' : 'unchanged'}`);
    console.log(`• Swap page: ${swapPage(true).length ? 'made again from index.html' : 'unchanged'}`);
    console.log(`• SPX page: ${spxPage(true).length ? 'made again from index.html' : 'unchanged'}`);
    console.log(`• PEPE page: ${pepePage(true).length ? 'made again from index.html' : 'unchanged'}`);
    console.log(`• TAC Tide Pool page: ${tacTidePage(true).length ? 'made again from index.html' : 'unchanged'}`);
    console.log(`• BOLD page: ${boldPage(true).length ? 'made again from index.html' : 'unchanged'}`);
    const swVer = updateCacheVersion(readFileSync(SW_JS), bundle, prfWallet);
    console.log(`• SW cache version: ${swVer.token}${swVer.changed ? ' (updated — will bust STATIC_CACHE)' : ' (unchanged)'}`);
    // Brotli-q11 copy for the edge-delivery route (worker handleDappBundle).
    // The static origin's on-the-fly brotli lands ~40% above q11 on these
    // bytes; precompressing here and uploading to KV captures the gap.
    // Emitted under build/out/ (gitignored) — a ~1MB binary that changes
    // with every dapp edit doesn't belong in git history. Round-trip
    // verified before writing so the artifact can never decode to bytes
    // other than the exact tacit.js the ?cb token was derived from.
    mkdirSync(OUT_DIR, { recursive: true });
    // The copy made last time is kept while it still unpacks to these exact bytes: q11 is most of a build's time, and tacit.js seldom changes between two.
    try { const kept = readFileSync(BR_OUT); if (brotliDecompressSync(kept).equals(appJs)) brBytes = kept; } catch { /* none yet, or not readable */ }
    console.log(brBytes ? '• tacit.js (brotli q11): unchanged' : '• Compressing tacit.js (brotli q11)...');
    if (!brBytes) {
      brBytes = brotliCompressSync(appJs, { params: {
        [zlibConst.BROTLI_PARAM_QUALITY]: 11,
        // 16MB window (RFC 7932 max for standard streams — every browser's
        // Content-Encoding: br decoder accepts it). Node defaults to 22
        // (4MB), which leaves ratio on the table for a ~5MB input. This is
        // NOT the non-standard LARGE_WINDOW extension.
        [zlibConst.BROTLI_PARAM_LGWIN]: 24,
        [zlibConst.BROTLI_PARAM_SIZE_HINT]: appJs.length,
      } });
      if (!brotliDecompressSync(brBytes).equals(appJs)) {
        throw new Error('tacit.js.br round-trip mismatch — refusing to emit');
      }
      writeFileSync(BR_OUT, brBytes);
    }
    console.log(`  ${BR_OUT}`);
    console.log(`  ${brBytes.length.toLocaleString()} bytes (${(100 * brBytes.length / appJs.length).toFixed(1)}% of raw) · ${sha384b64(brBytes)}`);
  }

  console.log(`  ${HTML}`);
  console.log(`  ${html.length.toLocaleString()} bytes · ${sha384b64(html)}`);
  console.log(`  ${APP_JS}`);
  console.log(`  ${appJs.length.toLocaleString()} bytes · ${sha384b64(appJs)}`);

  console.log('\nDone. Pin /Users/z/tacit/dapp/ to IPFS:');
  console.log('  ipfs add -r /Users/z/tacit/dapp');
  console.log('\nIntegrity hashes (publish in release notes):');
  console.log(`  vendor/tacit-deps.min.js        ${sha384b64(bundle)}`);
  console.log(`  vendor/tacit-mixer.min.js       ${sha384b64(mixerBundle)}`);
  console.log(`  vendor/tacit-satsconnect.min.js ${sha384b64(satsConnectBundle)}`);
  console.log(`  tacit.js                        ${sha384b64(appJs)}`);
  console.log(`  classic.html                    ${sha384b64(html)}`);
  if (brBytes && cb) {
    console.log('\nEdge-compressed copy (serve via the worker /tacit.js route):');
    console.log(`  cd ${join(ROOT, 'worker')} && npx wrangler kv key put "dapp:tacit.js.br" --path ${BR_OUT} --binding REGISTRY_KV --remote --metadata '{"cb":"${cb.token}"}'`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
