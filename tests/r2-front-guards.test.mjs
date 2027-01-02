// Front-page guards, each cut out of dapp/front/main.js and run against stand-ins:
//  - background proof-pool voucher requests go through the route fetch, never a bare fetch, and never direct
//  - the points service is named an address only for a key that joined
//  - the "let anyone send it" fee takes the middle of several nodes' gas prices, and refuses above a ceiling
//  - a fast return starts only the offer that was confirmed, or one no worse
//  - making a bridged note public holds to about twice the fee seen at opt-in, waiting up to two days
//  - a redeem's signed pair is kept before the commit goes out, a saved reveal is sent again, and a new build waits on it
// Run: node tests/r2-front-guards.test.mjs
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const TAC = readFileSync(new URL('../dapp/front/tac.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const test = async (label, fn) => { try { await fn(); console.log(`  PASS  ${label}`); pass++; } catch (e) { console.log(`  FAIL  ${label}: ${e.message}`); fail++; } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const between = (src, from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length);
  if (a < 0 || b < 0) throw new Error(`cannot find ${JSON.stringify(from)} .. ${JSON.stringify(to)}`);
  return src.slice(a, b);
};
const scoped = (scope) => new Proxy(scope, { has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)), get: (t, k) => (k in t ? t[k] : (k === Symbol.unscopables ? undefined : () => null)) });
const run = (src, scope, expose) => new Function('scope', `with (scope) { ${src}\nreturn { ${expose} }; }`)(scoped(scope));
const memStore = () => { const m = new Map(); return { m, get: (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), set: (k, v) => (v == null ? m.delete(k) : m.set(k, JSON.stringify(v))) }; };
const fmt = (v, dec = 18) => (Number(v) / 10 ** dec).toString();

await test('poolPost and poolCollectOnce use the route fetch, never a bare fetch', async () => {
  const post = between(SRC, 'async function poolPost(', '\nfunction poolCollect()');
  const coll = between(SRC, 'async function poolCollectOnce()', '\nconst poolMaking');
  for (const [name, s] of [['poolPost', post], ['poolCollectOnce', coll]]) {
    ok(!/(^|[^.\w])fetch\(/.test(s), `${name} has a bare fetch`);
    ok(/quietRelayFetch\(/.test(s), `${name} does not use the route fetch`);
  }
  ok(/const quietRelayFetch = apiFetch\(\{ ask: async \(\) => false, fetchImpl: noDirect \}\)/.test(SRC), 'the route fetch for vouchers never asks to go direct');
});

await test('the page has its sealed reader before its first read: the route is imported with the page\'s other modules, under the one plain URL', async () => {
  const at = SRC.indexOf("import { apiFetch, keeperFetch, walletRpcFetch } from '/private-route.js';"), set = SRC.indexOf('globalThis.__tacitRelayFetch ||= apiFetch();');
  ok(at > 0 && set > at, 'a static import, then the reader');
  ok(SRC.indexOf('\nresumeActivity();') > set, 'and only then the first look at what was under way (it asks after the jobs of the last visit by their ids)');
  ok(!/import\('\/private-route\.js'\)/.test(SRC), 'no later import that the first reads would run ahead of');
});

await test('the voucher route fetch has a direct path that always fails', async () => {
  const src = between(SRC, 'const noDirect = ', '\nconst quietRelayFetch');
  const lib = run(src, {}, 'noDirect');
  let err = null;
  try { await lib.noDirect('https://x/prover/pool/result?ids=1', {}); } catch (e) { err = e; }
  ok(err, 'a direct request is refused');
  const route = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
  ok(/const direct = \(\) => fetchImpl\(url, init\);/.test(between(route, 'function routedFetch(', '\n}\n')) && /export const apiFetch = \(opts\) => \{\s*const f = routedFetch\('api', API_PATHS, opts\);/.test(route), 'apiFetch goes direct only through fetchImpl (routedFetch)');
});

await test('poolPost sends nothing while the route fetch is not loaded', async () => {
  const src = between(SRC, 'async function poolPost(', '\nfunction poolCollect()');
  let calls = 0;
  const lib = run(`let quietRelayFetch = null;\n${src}`, { VOUCH: {}, sealMods: async () => { calls++; return [{}]; }, fetch: () => { calls++; } }, 'poolPost');
  let err = null;
  try { await lib.poolPost({ memos: [] }); } catch (e) { err = e; }
  ok(err && calls === 0, 'expected a refusal before any work or request');
});

await test('the points service gets an address only for a joined key', async () => {
  const src = between(SRC, 'const tbpOf = (pub)', '\nfunction tbpRead(');
  const store = memStore(), S = { key: { pubHex: 'aa' }, acct: { address: '0xacct' }, wallet: '0xwallet' };
  const lib = run(src, { store, S, TBP_STORE: 'tbp' }, 'tbpAddress, tbpPut');
  ok(lib.tbpAddress() === null, 'a key that never joined names no address');
  lib.tbpPut('aa', { address: '0xjoined', sent: [], pending: [] });
  ok(lib.tbpAddress() === '0xjoined', 'a joined key names the address it joined with');
});

await test('anyoneGas: the middle of the nodes, refused above the ceiling', async () => {
  const src = between(SRC, 'const ANYONE_MAX_GAS', '\nasync function anyoneFee(');
  const mk = (answers) => run(src, { RPCS: ['a', 'b', 'c'], sleep: () => new Promise(() => {}), rpc: async (m, p, [u]) => { const v = answers[u]; if (v instanceof Error) throw v; return '0x' + v.toString(16); } }, 'anyoneGas');
  const g = 10n ** 9n;
  ok(await mk({ a: 5n * g, b: 6n * g, c: 9000n * g }).anyoneGas() === 6n * g, 'one wild node does not set it');
  let high = null;
  try { await mk({ a: 500n * g, b: 400n * g, c: 450n * g }).anyoneGas(); } catch (e) { high = e; }
  ok(high?.said && /gas is high right now/i.test(high.message) && /try later/.test(high.message), 'a real spike refuses instead of lowering the fee');
  ok(await mk({ a: 60n * g, b: 60n * g, c: 70n * g }).anyoneGas() === 60n * g, 'at the ceiling it still sets the fee');
  ok(await mk({ a: new Error('x'), b: 7n * g, c: 9n * g }).anyoneGas() === 7n * g, 'two answers: the lower');
  let err = null;
  try { await mk({ a: new Error('x'), b: new Error('x'), c: new Error('x') }).anyoneGas(); } catch (e) { err = e; }
  ok(err?.said, 'no answer refuses, with nothing sent');
});

await test('devAnyoneNow shows the fee and proves only on a second press', async () => {
  const src = between(SRC, 'async function devAnyoneNow(', '\ndocument.addEventListener(');
  const said = [];
  let proved = 0, fee = 1000n;
  const scope = { devProver: async () => ({ prove() {}, proveBatch() {} }), getUx: async () => ({ relay: {} }), walletPriv: () => 'p', anyoneFee: async () => fee, anyoneUnit: () => 'tETH', fmt: (v) => String(v),
    say: (st, v) => said.push(String(v?.s ?? v)), html: (s, ...v) => ({ s: s.reduce((a, x, i) => a + v[i - 1] + x) }), spApply() {}, spTell: () => ({}), nostrMod: async () => { throw new Error('stop'); } };
  const lib = run(src, scope, 'devAnyoneNow');
  const spec = { id: '7', status: () => ({}), anyoneAmt: 100000n, anyone: async () => { proved++; throw new Error('proved'); } };
  const runObj = { take() {}, wait: () => ({}) };
  await lib.devAnyoneNow(runObj, spec);
  ok(proved === 0 && /Prove and post it with this fee/.test(said.at(-1)) && /1000/.test(said.at(-1)), 'first press only shows the fee');
  fee = 1500n;
  await lib.devAnyoneNow(runObj, spec);
  ok(proved === 0, 'a fee above the one shown asks again');
  fee = 1400n;
  await lib.devAnyoneNow(runObj, spec).catch(() => {});
  ok(proved === 1, 'a fee at or under the one shown proves');
  fee = 30000n; spec.anyoneAsk = null;
  await lib.devAnyoneNow(runObj, spec);
  await lib.devAnyoneNow(runObj, spec);
  ok(proved === 1 && /more than a quarter/.test(said.at(-1)), 'a fee over a quarter of the amount is refused');
});

await test('fast return: the confirmed offer, or one no worse', async () => {
  const lib = run(between(SRC, 'const tfPin = ', '\nconst tfWords'), {}, 'tfPin, tfNoWorse');
  const o = { provider: { id: 'p1' }, amount: 100n, quote: { evmAmount: '90', takeSats: 1000 } }, pin = lib.tfPin(o);
  ok(lib.tfNoWorse(o, pin), 'same offer');
  ok(lib.tfNoWorse({ ...o, quote: { evmAmount: '95', takeSats: 900 } }, pin), 'better offer');
  ok(!lib.tfNoWorse({ ...o, quote: { evmAmount: '80', takeSats: 1000 } }, pin), 'less ETH');
  ok(!lib.tfNoWorse({ ...o, quote: { evmAmount: '90', takeSats: 5000 } }, pin), 'larger Bitcoin take');
  ok(!lib.tfNoWorse({ ...o, amount: 120n }, pin), 'another amount');
  ok(!lib.tfNoWorse({ ...o, provider: { id: 'p2' } }, pin), 'another provider');
  ok(!lib.tfNoWorse(null, pin), 'no offer');
  const go = between(SRC, 'async function tfGo(', '\nfunction ');
  ok(/await s\.start\(\{ quotes: \[go\] \}\)/.test(go) && !/TF\.offer \|\| o/.test(go), 'tfGo starts only the checked offer');
  ok(/if \(!force && TF\.sure && Date\.now\(\) - TF\.sure < 180e3\) return/.test(between(SRC, 'function tfLoad(', '\nconst tfAmt')), 'a background reload leaves the offer being confirmed');
});

async function publishWorld({ value, minFeeNow, planFee, extra = {} }) {
  const src = between(SRC, 'async function brPublish(', '\nasync function brChainDue(');
  const saved = [], toasts = [], unwraps = [];
  const t = { quoteOpFee: async () => minFeeNow, quoteUnwrapFee: (v, tk, { minFee }) => ({ fee: minFee > v ? v : minFee }), unwrap: async (a) => { unwraps.push(a.feeOpts.minFee); } };
  const note = { leaf: '0xl', value: String(value) };
  const scope = { BR: {}, S: { key: { pubHex: 'aa' } }, newRun: () => ({ take() {}, go() {}, wait: () => ({}) }), endRun() {}, brUx: async () => ({ destLeaf: () => '0xl' }), scanPrivate: async () => ({ tac: { notes: [note] } }),
    freeNotes: (n) => n, getUx: async () => t, walletPriv: () => 'p', fmt, short: (x) => x, toast: (m) => toasts.push(m), $: () => null, kNote: () => 'k', brPlanSet: (p, id, plan) => saved.push({ ...plan }), relayRefused: () => false, loadTacHoldings: async () => {} };
  const lib = run(src, scope, 'brPublish');
  const plan = { publicTo: '0xto', ...(planFee != null ? { publicMinFee: String(planFee) } : {}), ...extra };
  const r = await lib.brPublish('aa', { id: 'r1', mintedAt: Date.now() }, plan);
  return { r, plan, toasts, unwraps };
}
await test('make public on arrival holds to about twice the fee seen at opt-in', async () => {
  const fine = await publishWorld({ value: 10000n * 10n ** 8n, minFeeNow: 3n * 10n ** 8n, planFee: 2n * 10n ** 8n });
  ok(fine.r === true && fine.unwraps.length === 1 && fine.unwraps[0] === 3n * 10n ** 8n, 'a fee under twice the shown one withdraws at that fee');
  const high = await publishWorld({ value: 10000n * 10n ** 8n, minFeeNow: 50n * 10n ** 8n, planFee: 2n * 10n ** 8n });
  ok(high.r === false && high.unwraps.length === 0 && high.plan.publicNote === 'fee' && !high.plan.publicDone && high.plan.publicFeeSince > 0 && high.plan.publicAt > 0 && high.toasts.length === 1, 'a fee over twice the shown one waits, retried later, and says so once');
  const again = await publishWorld({ value: 10000n * 10n ** 8n, minFeeNow: 50n * 10n ** 8n, planFee: 2n * 10n ** 8n, extra: { publicNote: 'fee', publicFeeSince: Date.now() - 3600e3 } });
  ok(!again.plan.publicDone && again.toasts.length === 0, 'a later high fee keeps waiting without another toast');
  const fell = await publishWorld({ value: 10000n * 10n ** 8n, minFeeNow: 3n * 10n ** 8n, planFee: 2n * 10n ** 8n, extra: { publicNote: 'fee', publicFeeSince: Date.now() - 3600e3 } });
  ok(fell.r === true && fell.unwraps.length === 1 && fell.plan.publicDone && fell.plan.publicNote === null, 'once the fee falls it is made public');
  const old2 = await publishWorld({ value: 10000n * 10n ** 8n, minFeeNow: 50n * 10n ** 8n, planFee: 2n * 10n ** 8n, extra: { publicNote: 'fee', publicFeeSince: Date.now() - 49 * 3600e3 } });
  ok(old2.r === false && old2.plan.publicDone && old2.plan.publicNote === 'fee' && old2.unwraps.length === 0, 'after two days of high fees it stays private');
  const old = await publishWorld({ value: 100n * 10n ** 8n, minFeeNow: 30n * 10n ** 8n, planFee: null });
  ok(old.r === false && old.unwraps.length === 0, 'a plan with no fee kept is held to a quarter of the note');
  ok(/publicMinFee: String\(BR\.pubMin\.v\)/.test(TAC), 'tac.js keeps the fee floor shown at opt-in in the plan');
});

await test('redeem: the signed pair is kept before the commit, and a saved reveal is sent again', async () => {
  const src = between(SRC, 'const redeemPendKey = ', '\nconst redeemStep = ');
  const store = memStore(), sent = [], S = { key: { pubHex: 'aa' } };
  let commitSeen = true;
  const scope = { store, S, REDEEM: {}, redeemSentKey: () => `tacit-cbtc-redeem-v1:${S.key.pubHex}`, esplora: async () => { if (!commitSeen) throw new Error('404'); return { confirmed: false }; },
    withKey: async (fn) => fn({ broadcastWithRetry: async (h) => { sent.push(h); } }), toast() {}, loadBonds: async () => {}, rerender() {} };
  const lib = run(src, scope, 'redeemPendSet, redeemResume, redeemPendKey');
  lib.redeemPendSet('op1', { commitHex: 'c', revealHex: 'r', commitTxid: 'ct', revealTxid: 'rt', at: Date.now() });
  commitSeen = false;
  ok(await lib.redeemResume() === false && sent.length === 0 && store.get(lib.redeemPendKey()).op1, 'a commit not seen on Bitcoin keeps the pair and sends nothing');
  commitSeen = true;
  ok(await lib.redeemResume() === true && sent[0] === 'r', 'a commit on Bitcoin gets its reveal sent');
  ok(!store.get(lib.redeemPendKey()) && store.get('tacit-cbtc-redeem-v1:aa').op1.reveal === 'rt', 'and the redeem moves to sent');
  const send = between(SRC, 'async function redeemSend(', '\nasync function takeBond(');
  ok(send.indexOf('redeemPendSet(op, { commitHex') < send.indexOf('R.send({'), 'the pair is stored before the commit is broadcast');
});

await test('redeem: a second resume joins the running one, and a key switch mid-send writes nothing', async () => {
  const src = between(SRC, 'const redeemPendKey = ', '\nconst redeemStep = ');
  const store = memStore(), S = { key: { pubHex: 'aa' } }, REDEEM = {};
  let release, sends = 0;
  const gate = new Promise((r) => { release = r; });
  const scope = { store, S, REDEEM, redeemSentKey: () => `tacit-cbtc-redeem-v1:${S.key.pubHex}`, esplora: async () => ({ confirmed: false }),
    withKey: async (fn) => fn({ broadcastWithRetry: async () => { sends++; await gate; } }), toast() {}, loadBonds: async () => {}, rerender() {} };
  const lib = run(src, scope, 'redeemPendSet, redeemResume, redeemPendKey');
  lib.redeemPendSet('op1', { revealHex: 'r', commitTxid: 'ct', revealTxid: 'rt', at: Date.now() });
  const a = lib.redeemResume(), b = lib.redeemResume();
  ok(a === b && REDEEM.resuming === a, 'the running resume is shared');
  await new Promise((r) => setTimeout(r, 0));
  S.key = { pubHex: 'bb' };
  release();
  ok(await a === false && sends === 1, 'one send only');
  ok(!store.get('tacit-cbtc-redeem-v1:bb') && !store.get('tacit-cbtc-redeem-pending-v1:bb'), 'nothing written to the other key');
  ok(store.get('tacit-cbtc-redeem-pending-v1:aa').op1, 'the first key keeps its pair');
  ok(REDEEM.resuming == null, 'the guard clears when done');
});

await test('redeem: a new build waits for the resume and refuses while a kept pair may still land', async () => {
  const build = between(SRC, 'async function redeemBuild(', '\nasync function redeemSend(');
  const wait = build.indexOf('if (REDEEM.resuming) await REDEEM.resuming');
  ok(wait >= 0 && wait < build.indexOf('redeemRead(op)'), 'the running resume is awaited before reading');
  ok(build.indexOf('redeemCommitGone(kept)') >= 0 && build.indexOf('redeemCommitGone(kept)') < build.indexOf('redeemRead(op)'), 'a kept pair is refused unless its commit is known gone');
  const src = between(SRC, 'async function redeemCommitGone(', '\nconst redeemStep = ');
  const mk = (fail) => run(src, { esplora: async () => { if (fail) throw new Error(`Bitcoin explorers are unreachable (${fail})`); return {}; } }, 'redeemCommitGone');
  const old = { commitTxid: 'ct', at: Date.now() - 2 * 3600e3 }, fresh = { commitTxid: 'ct', at: Date.now() };
  ok(await mk('404').redeemCommitGone(old) === true, 'an old pair whose commit an explorer does not know is gone');
  ok(await mk('404').redeemCommitGone(fresh) === false, 'a fresh pair is not');
  ok(await mk('network').redeemCommitGone(old) === false, 'an unreachable explorer proves nothing');
  ok(await mk(null).redeemCommitGone(old) === false, 'a commit an explorer knows is not gone');
});

await test('fast return says the offer changed only when it did', async () => {
  const go = between(SRC, 'async function tfGo(', '\nfunction ');
  ok(/const again = !!\(TF\.pin && !tfNoWorse\(o, TF\.pin\)\);/.test(go), 'again compares the new offer with the pinned one');
});

await test('a part of the page is asked for by its id, never by a bare name that finds nothing; a wallet left takes its Private receive sheet with it', async () => {
  // (`$` is document.querySelector in the page's own files: a dashed name with no # or . in front would be a tag nobody wrote)
  for (const f of ['front/main.js', 'front/sheets.js', 'front/tac.js', 'swap/card.js']) {
    const bare = readFileSync(new URL(`../dapp/${f}`, import.meta.url), 'utf8').match(/\$\((['"`])[a-z]+(?:-[a-z0-9]+)+\1/g);
    ok(!bare, `${f}: ${bare}`);
  }
  ok(between(SRC, 'function resetPrivate() {', '\n  pvReset();').includes("$('#sheet-stealth')?.remove();"), 'the sheet goes with the keys');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
