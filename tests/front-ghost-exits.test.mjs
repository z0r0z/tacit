// Production home recovery scheduler and balance reader, with the real pool panel in a DOM.
// Wallet/chain responses are synthetic; real seed recovery is covered by btc-pool-exit-holdings.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';
import { makeTacPool } from '../dapp/tac/pool.js';
import { makePoolClient } from '../dapp/btc-pool-client.js';
const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const scheduler = src.slice(src.indexOf('const GHOST_RETRY_MS'), src.indexOf('function loadBtc('));
const reader = src.slice(src.indexOf('function loadBtc('), src.indexOf('\nload.btc ='));
const ghost = { utxo: { txid: 'cd'.repeat(32), vout: 0 } }, holding = { ghosts: [ghost] };
const tick = () => new Promise(r => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 15; i++) await tick(); };
function harness() {
  let time = 0, calls = 0, refreshes = 0, fail = '', release;
  const S = { key: { pubHex: 'aa' } };
  const tacPool = async () => {
    calls++;
    if (fail === 'load') throw Error('offline');
    if (fail === 'wait') await new Promise(r => { release = r; });
    return { refresh: async () => { refreshes++; if (fail === 'refresh') throw Error('offline'); } };
  };
  const recover = new Function('S', 'tacPool', 'Date', scheduler + ';return recoverGhostExits;')(S, tacPool, { now: () => time });
  return { S, recover, fail: f => { fail = f; }, advance: () => { time += 30001; }, release: () => release(), counts: () => [calls, refreshes] };
}
test('no ghosts or stale key starts no work', () => {
  const h = harness(); assert.equal(h.recover(null, 'aa'), null);
  assert.equal(h.recover(holding, 'bb'), null); assert.deepEqual(h.counts(), [0, 0]);
});
test('in-flight requests coalesce even for a user rescan', async () => {
  const h = harness(); h.fail('wait'); const p = h.recover(holding, 'aa'); await tick();
  assert.equal(h.recover(holding, 'aa', true), p); h.release(); await p;
  assert.deepEqual(h.counts(), [1, 1]);
});
for (const failure of ['load', 'refresh', 'zero']) test(`${failure}: cooldown then retry, or explicit user rescan`, async () => {
  const h = harness(); h.fail(failure); await h.recover(holding, 'aa');
  assert.equal(h.recover(holding, 'aa'), null);
  h.fail(''); await h.recover(holding, 'aa', true); assert.equal(h.counts()[0], 2);
  h.advance(); await h.recover(holding, 'aa'); assert.equal(h.counts()[0], 3);
});
test('wallet switch during loading permits recovery when the key returns', async () => {
  const h = harness(); h.fail('wait'); const p = h.recover(holding, 'aa'); await tick();
  h.S.key.pubHex = 'bb'; h.release(); await p; assert.deepEqual(h.counts(), [1, 0]);
  h.S.key.pubHex = 'aa'; h.fail(''); await h.recover(holding, 'aa'); assert.deepEqual(h.counts(), [2, 1]);
});
test('a changed ghost set bypasses the cooldown', async () => {
  const h = harness(); await h.recover(holding, 'aa');
  await h.recover({ ghosts: [ghost, { utxo: { txid: 'ef'.repeat(32), vout: 1 } }] }, 'aa');
  assert.deepEqual(h.counts(), [2, 2]);
});

test('real panel mount and home read recover after a swallowed outage without a refresh loop', async () => {
  const dom = new JSDOM('', { url: 'https://tacit.finance/' });
  for (const k of ['window', 'document', 'localStorage', 'Event', 'navigator', 'location'])
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
  globalThis.fetch = async () => ({ ok: false, json: async () => null });
  const asset = 'f0'.repeat(32), pub = 'aa', pw = { addressString: 'bp1fixture' };
  let recovered = false, offline = true, recoveryCalls = 0, mounted = 0, shown = 0n;
  const h = () => ({ assetIdHex: asset, decimals: 8, ticker: 'TAC', balance: recovered ? 400n : 0n,
    utxos: recovered ? [{ ...ghost, amount: 400n }] : [], ghosts: recovered ? [{ utxo: { txid: 'ef'.repeat(32), vout: 1 } }] : [ghost] });
  const T = { wallet: { address: () => 'bc1fixture' }, getUtxos: async () => ({ free: [], held: [] }),
    scanHoldings: async () => new Map([[asset, h()]]), loadSpCredits: () => ({}), invalidateHoldingsCache() {} };
  // Leave the routed relay info request pending throughout recovery. The note feed
  // must still use the replay API, and a balance read must never quote or submit.
  const relayCalls = [], reads = [];
  const client = makePoolClient({
    api: 'https://replay.test', relayApi: 'https://relay.test',
    fetchImpl: async (url) => { reads.push(url); return Response.json({ notes: [] }); },
    relayFetch: (url, init) => { relayCalls.push([init.method || 'GET', url]); return new Promise(() => {}); },
  });
  const secret = { TAC_ASSET_MAINNET: asset, pool: {}, poolWalletFor: () => pw,
    poolNotes: () => client.allNotes(), poolClientFor: () => client,
    pendingView: () => ({ live: [], settling: 0n, shields: [], refused: [] }),
    recoverExitOpenings: async () => { recoveryCalls++; if (offline || recovered) return 0; recovered = true; return 1; } };
  const state = { key: { pubHex: pub } }, BTC = { held: [], got: 0 };
  let api, home;
  const env = { S: state, BTC, withKey: async fn => fn(T), SATS_DUST: 546n, TAC_BTC_ID: asset,
    BTC_TOKENS: { [asset]: 'TAC' }, LOOKALIKE: new Set(), XT: { ids: new Set() },
    SPENT: new Set(), SPENT_LAST: new Map(), UNSPENT_AT: new Map(),
    assetById: () => ({ dec: 8 }), short: x => x, paintBtcFoot() {}, dashSoon() {},
    rerender: () => { shown = BTC.held?.find(x => x.id === asset)?.balance || 0n; },
    tacPool: async () => {
      if (!api) {
        // Use the production notification callback, including suppression of recursive recovery.
        const tac = readFileSync(new URL('../dapp/front/tac.js', import.meta.url), 'utf8');
        const callback = tac.slice(tac.indexOf('changed: (what) =>') + 'changed: '.length, tac.indexOf('      viewChanged:')).trim().replace(/,$/, '');
        const changed = new Function('S', 'ctx', 'loadBtc', 'rerender', 'dashSoon', `return (${callback});`)(state, { T }, (...args) => home.loadBtc(...args), env.rerender, env.dashSoon);
        api = makeTacPool({ key: () => state.key, priv: () => new Uint8Array(32).fill(1),
          ensureKey: async () => {}, withKey: async fn => fn(T), tacitAddress: () => 'tacit1fixture',
          toast() {}, changed, viewChanged() {}, usd: () => '', mods: { secret, claim: {} } });
        mounted++; api.mount(document.createElement('div')); // mounted, never shown/opened
      }
      return api;
    } };
  home = new Function('env', `with (env) { ${scheduler}\n${reader}\nreturn { loadBtc }; }`)(env);
  await home.loadBtc(true); await settle();
  assert.equal(mounted, 1); assert.equal(recoveryCalls, 1, 'mount and refresh share one recovery');
  assert.equal(shown, 0n);
  offline = false;
  for (let i = 0; i < 3; i++) { await home.loadBtc(true); await settle(); }
  assert.equal(recoveryCalls, 1, 'routine forced reads respect the recovery cooldown');
  await home.loadBtc(true, { userRescan: true }); await settle();
  assert.equal(recoveryCalls, 2); assert.equal(shown, 400n, 'notification re-reads and paints the home balance');
  await settle(); assert.equal(recoveryCalls, 2, 'notification cannot start another recovery even with an unresolved ghost');
  assert.deepEqual(relayCalls, [['GET', 'https://relay.test/btc-pool/relay/info']]);
  assert.equal(reads.length, 2);
  assert.ok(reads.every(url => url.startsWith('https://replay.test/btc-pool/notes?')));
  dom.window.close();
});

// Exercise the actual portfolio refresh path with unrelated data sources stubbed.
function portfolio(env) {
  const load = src.slice(src.indexOf('function pfLoad('), src.indexOf('function pfReads('));
  const refresh = src.slice(src.indexOf('function pfRefresh('), src.indexOf('const pfMark ='));
  const noop = () => {};
  const deps = {
    PFL: {}, FARM: {}, XA: {}, PFP: { on: false }, NFTG: {}, dashId: () => 'wallet', pvWho: () => env.S.key.pubHex,
    loadFarms: noop, loadTacPrice: noop, pvLoad: noop, vaultPeek: noop, scanPrivate: noop,
    refreshScan: noop, loadLocks: noop, loadHeld: async () => {}, chainOn: () => false,
    xbDiscover: noop, dashSoon: noop, paintWalletBal: noop, paintPortfolio: noop,
    sleep: () => new Promise(() => {}), ...env,
  };
  return new Function('deps', `with (deps) {
    let wbReading = false;
    ${load}
    ${refresh}
    return { pfLoad, pfRefresh };
  }`)(deps);
}

test('only the portfolio refresh button bypasses the retry cooldown', async () => {
  const h = harness();
  const pf = portfolio({ S: h.S, BTC: {}, loadBtc: async (force, opts) => {
    await h.recover(holding, 'aa', opts?.userRescan);
  } });
  await pf.pfLoad();
  await pf.pfLoad();
  await pf.pfLoad(true);
  assert.deepEqual(h.counts(), [1, 1], 'background and forced reads respect the cooldown');
  pf.pfRefresh();
  await tick();
  assert.deepEqual(h.counts(), [2, 2]);
});

test('an explicit rescan waiting on another read cannot move to a different wallet', async () => {
  const S = { key: { pubHex: 'aa' } }, BTC = { loading: Promise.resolve() };
  let reads = 0;
  const loadBtc = new Function('S', 'BTC', 'withKey', 'paintBtcFoot', reader + ';return loadBtc;')(S, BTC,
    () => { reads++; return Promise.resolve(); }, () => {});
  const queued = loadBtc(true, { userRescan: true });
  S.key = { pubHex: 'bb' };
  BTC.loading = null;
  await queued;
  assert.equal(reads, 0);
});

// Hold the first balance read open so subsequent calls exercise the real queue.
function queuedReader() {
  const h = harness(), BTC = {}, reads = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const env = {
    S: h.S, BTC, paintBtcFoot() {}, rerender() {}, TAC_BTC_ID: 'tac', BTC_TOKENS: {},
    LOOKALIKE: new Set(), recoverGhostExits: h.recover,
    withKey: async (fn, pub) => {
      reads.push(pub);
      if (reads.length === 1) await gate;
      return fn({
        wallet: { address: () => pub }, getUtxos: async () => ({}), loadSpCredits: () => ({}),
        scanHoldings: async () => new Map([['tac', { ...holding, ticker: 'TAC' }]]),
      });
    },
  };
  const loadBtc = new Function('env', 'with (env) {' + reader + ';return loadBtc;}')(env);
  return { ...h, BTC, reads, release, loadBtc };
}

test('a queued manual read for the same wallet still bypasses the cooldown', async () => {
  const h = queuedReader();
  await h.recover(holding, 'aa');
  const first = h.loadBtc();
  const retry = h.loadBtc(true, { userRescan: true });
  h.release();
  await Promise.all([first, retry]); await tick();
  assert.equal(h.BTC.err, null);
  assert.deepEqual(h.reads, ['aa', 'aa']);
  assert.deepEqual(h.counts(), [2, 2]);
});

test('a new wallet gets its own routine balance read without inheriting a queued retry', async () => {
  const h = queuedReader();
  h.S.key.pubHex = 'bb';
  await h.recover(holding, 'bb');
  h.S.key.pubHex = 'aa';
  const first = h.loadBtc();
  const retry = h.loadBtc(true, { userRescan: true });
  h.S.key.pubHex = 'bb';
  const next = h.loadBtc(), duplicate = h.loadBtc();
  h.release();
  await Promise.all([first, retry, next, duplicate]); await tick();
  assert.deepEqual(h.reads, ['aa', 'bb']);
  assert.equal(h.BTC.pub, 'bb');
  assert.equal(h.BTC.got, 3);
  assert.deepEqual(h.counts(), [1, 1], 'B keeps its cooldown');
});

test('routine reads for the same wallet share the in-flight promise', async () => {
  const h = queuedReader();
  const first = h.loadBtc();
  const second = h.loadBtc();
  h.release();
  await Promise.all([first, second]);
  assert.equal(second, first);
  assert.deepEqual(h.reads, ['aa']);
  assert.equal(h.BTC.got, 3);
});

test('a queued panel reread skips recovery even after the cooldown expires', async () => {
  const h = queuedReader();
  await h.recover(holding, 'aa');
  const first = h.loadBtc(true, { recoverGhosts: false });
  const queued = h.loadBtc(true, { recoverGhosts: false });
  h.advance();
  h.release();
  await Promise.all([first, queued]); await tick();
  assert.equal(h.BTC.err, null);
  assert.deepEqual(h.reads, ['aa', 'aa']);
  assert.deepEqual(h.counts(), [1, 1], 'panel notifications cannot restart recovery');
  await h.loadBtc(true); await tick();
  assert.deepEqual(h.counts(), [2, 2], 'a routine read can recover after the cooldown');
});
