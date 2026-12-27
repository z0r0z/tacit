// Runs the page suites (the tests/ files that drive a real browser), cut off from the internet: the gate behind .github/workflows/browser-suites.yml.
//
//   node tools/run-browser-suites.mjs                    every suite not skipped
//   node tools/run-browser-suites.mjs --shard 2/6        the second sixth of them
//   node tools/run-browser-suites.mjs --list             what would run, and what is skipped and why
//   node tools/run-browser-suites.mjs tests/foo.mjs      just these, skipped or not
//   BROWSER_CHANNEL=chrome node tools/run-browser-suites.mjs …    with the Chrome installed here (else: npx playwright-core install chromium)
//   --jobs 2, --timeout 600 (seconds a suite), --retries 1 (a suite that fails is run once more; one that timed out is not), --online (leave the internet on)
//
// Every tests/*.mjs that names playwright is covered the moment it is added; one leaves only by being named in SKIP with its reason.
// A suite that says it skipped itself counts as not run, and fails: a row of passes that checked nothing is what this gate is against.
import { readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PRELOAD = join(ROOT, 'tools', 'noweb-browser.cjs');
const FORK = 'starts anvil on a live chain, so it needs the internet: run it here, before a change to what it covers';
const LIVE = 'reads live prices or a live pool, with no stand-in for them: run it with --online';
const SERVED = 'opens dapp/ on a server it expects to find running, and a live shelf';
const BEHIND = 'the page has moved on and the suite has not, to be brought up to date:';
const SKIP = new Map(Object.entries({
  'tests/assoc-pool-page.mjs': 'needs the association circuit files (ASSOC_ARTIFACTS), which are not in the repo',
  'tests/bold-page.mjs': 'writes its pictures to a folder on one machine',
  'tests/buy-route-fallback.mjs': LIVE,
  'tests/checkpoints-admin.test.mjs': FORK,
  'tests/deploy-router-page.mjs': FORK,
  'tests/earn-token-farm.mjs': LIVE,
  'tests/etch-eth.mjs': FORK,
  'tests/etch-shield-page.mjs': FORK,
  'tests/farm-zap-fork.mjs': FORK,
  'tests/fixed-pool-pay-page.mjs': `${BEHIND} the points row, and note reads that now need the private route answered`,
  'tests/front-earn-fork.mjs': FORK,
  'tests/front-prices.mjs': FORK,
  'tests/front-promo.mjs': `${BEHIND} the Bitcoin and ETH opening it checks is off until V2`,
  'tests/front-tile-height.mjs': 'measures text to the pixel as macOS draws it: at 340 px Linux wraps a line sooner',
  'tests/orders-page.mjs': FORK,
  'tests/orders-page-actions.mjs': FORK,
  'tests/pay-eth-no-shift.mjs': 'measures text to the pixel: on Linux the monospace fallback is wider and the page shifts 0.12. To look into, not only a test matter',
  'tests/pay-eth-poolstat.mjs': `${BEHIND} the page shows Ethereum only unless asked for all chains`,
  'tests/pay-tab-session.mjs': `${BEHIND} the 24 words offer covers the tabs, and open tabs now share a sign-in`,
  'tests/pay-tac-ask-self.browser.mjs': `${BEHIND} it counts the page’s chain reads as posts`,
  'tests/paypool-press-fork.mjs': 'forks mainnet and needs the exec-stdin binary built',
  'tests/pepe-page.mjs': LIVE,
  'tests/pool-v2-card.browser.mjs': 'needs the pool v2 circuit build and compiled contracts',
  'tests/pool-v2-live-card.browser.mjs': 'reads Sepolia live',
  'tests/pq-page.mjs': FORK,
  'tests/praxis-browser-contribute.test.mjs': 'the ceremony it takes part in has closed',
  'tests/readable-links.mjs': `${BEHIND} the card opens on Starfish and Earn has one pool; also reads live prices. tests/front-fresh-links.mjs covers the links`,
  'tests/rewards-claim.mjs': FORK,
  'tests/shield-any-token.mjs': `${BEHIND} the card opens on Starfish`,
  'tests/shield-buy-any.mjs': `${BEHIND} the way out has a choice of coin now; also reads live prices`,
  'tests/shield-buy-link.mjs': LIVE,
  'tests/shop-cards-page.mjs': FORK,
  'tests/shop-market-page.mjs': SERVED,
  'tests/shop-offers-flow.mjs': SERVED,
  'tests/shop-offers-page.mjs': SERVED,
  'tests/shop-page.mjs': FORK,
  'tests/shop-zap-page.mjs': FORK,
  'tests/spx-page.mjs': LIVE,
  'tests/starfish-gift-stack.browser.mjs': 'takes PLAYWRIGHT as a folder and compiles contracts',
  'tests/starfish-move-fork.browser.mjs': FORK,
  'tests/starfish-swap-fork.browser.mjs': FORK,
  'tests/starfish-ui-browser.mjs': `${BEHIND} the card it opens moved to /starfish/wallet/`,
  'tests/swap-demo-run.mjs': FORK,
  'tests/swap-page.mjs': FORK,
  'tests/swap-self-settle.mjs': LIVE,
  'tests/tac-tide-lp-fork.browser.mjs': FORK,
  'tests/tac-tide-page.mjs': LIVE,
  'tests/tacit-v2-dapp-fonts.test.mjs': 'compares glyphs to the pixel as macOS draws them',
  'tests/tacit-v2-dapp-fork.mjs': FORK,
  'tests/tacit-v2-dapp-late-chain.test.mjs': LIVE,
  'tests/tacit-v2-dapp.test.mjs': LIVE,
  'tests/token-pool-admin-page.mjs': FORK,
  'tests/trade-farm.mjs': FORK,
  'tests/trade-limit.mjs': FORK,
  'tests/trade-offline.mjs': `${BEHIND} the farm panel’s words changed`,
  'tests/trade-page.mjs': FORK,
  'tests/vault-feed-e2e.mjs': 'needs FORK_RPC, a mainnet fork at one block',
  'tests/vault-page.mjs': 'needs contracts/out compiled for the vault',
}));
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };
const named = process.argv.slice(2).filter((a) => /^tests\/.*\.mjs$/.test(a));
const all = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.mjs')).map((f) => `tests/${f}`).filter((f) => /playwright/.test(readFileSync(join(ROOT, f), 'utf8'))).sort();
for (const f of SKIP.keys()) if (!all.includes(f)) { console.error(`SKIP names ${f}, which is not a browser suite here`); process.exit(1); }
const [part, of] = arg('--shard', '1/1').split('/').map(Number);
if (!(of >= 1 && part >= 1 && part <= of)) { console.error('--shard is <part>/<of>'); process.exit(1); }
const run = named.length ? named : all.filter((f) => !SKIP.has(f)).filter((_, i) => i % of === part - 1);

if (process.argv.includes('--list')) {
  console.log(`${run.length} suites would run:`); for (const f of run) console.log('  ' + f);
  console.log(`\n${SKIP.size} skipped:`); for (const [f, why] of SKIP) console.log(`  ${f}  — ${why}`);
  process.exit(0);
}
if (!run.length) { console.error('no suite to run'); process.exit(1); }

// Several suites say "skip" and pass when there is no browser: start one first, so that a run without one is a failure and not a row of passes.
createRequire(import.meta.url)(PRELOAD);
const { chromium } = createRequire(import.meta.url)('playwright-core');
const b = await chromium.launch(); console.log(`browser ${b.version()}`); await b.close();

const JOBS = Math.max(1, Number(arg('--jobs', 2))), TIMEOUT = Math.max(10, Number(arg('--timeout', 600))) * 1000, RETRIES = Math.max(0, Number(arg('--retries', 1)));
const ONLINE = process.argv.includes('--online');
const preload = ONLINE ? [] : ['--require', join(ROOT, 'tools', 'noweb.cjs')];
const env = { ...process.env, PLAYWRIGHT: 'playwright-core', NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${PRELOAD}`.trim(), ...(ONLINE ? { BROWSER_ONLINE: '1' } : {}) };
const attempt = (rel) => new Promise((done) => {
  // (its own process group, so that a suite that runs out of time takes its servers and its browser with it)
  const t0 = Date.now(), p = spawn(process.execPath, [...preload, rel], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env, detached: true });
  let out = '', late = false;
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const stop = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch { } };
  const kill = setTimeout(() => { late = true; stop(); }, TIMEOUT);
  p.on('exit', (code) => { clearTimeout(kill); stop();
    setTimeout(() => { const own = /^\s*skip(ped)?\b/im.test(out) && !/^\s*(# )?ok\b/m.test(out);
      done({ rel, secs: Math.round((Date.now() - t0) / 1000), state: late ? 'TIME' : code !== 0 ? 'FAIL' : own ? 'SKIP' : 'ok', out }); }, 200); });
});
console.log(`${run.length} suites, ${JOBS} at a time, ${TIMEOUT / 1000}s each${ONLINE ? '' : ', offline'} (${named.length ? 0 : SKIP.size} skipped)`);
const bad = [], queue = [...run];
await Promise.all(Array.from({ length: Math.min(JOBS, run.length) }, async () => {
  while (queue.length) {
    const rel = queue.shift(); let r = await attempt(rel), again = 0;
    while (r.state === 'FAIL' && again < RETRIES) { again++; r = await attempt(rel); }
    if (r.state !== 'ok') bad.push(r);
    console.log(`${r.state.padEnd(4)} ${String(r.secs).padStart(4)}s  ${rel}${r.state === 'ok' && again ? '  (on the second go)' : ''}`);
  }
}));
for (const r of bad.sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
  const lines = r.out.split('\n').map((l) => l.trim()).filter(Boolean), told = lines.filter((l) => /^(#\s*)?(FAIL|not ok|✖|×)|Error\b|stopped|^skip/i.test(l) && !/^(#\s*)?ok\b/.test(l));
  console.log(`\n── ${r.rel} (${{ TIME: 'ran out of time', SKIP: 'skipped itself: nothing was checked', FAIL: 'failed' }[r.state]})`);
  for (const l of (told.length ? told.slice(0, 15) : [])) console.log('   ' + l.slice(0, 260));
  console.log('   … its last lines:'); for (const l of lines.slice(-8)) console.log('   ' + l.slice(0, 260));
}
console.log(`\n${run.length - bad.length} passed, ${bad.length} did not`);
process.exit(bad.length ? 1 : 0);
