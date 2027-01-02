// The private hop's rows (dapp/swap/hop.js) over a stand-in wallet and relay: what ends a row, and what a row keeps watching.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

globalThis.namesBox = () => false; globalThis.walletRpcFetch = () => {}; globalThis.apiFetch = () => {}; globalThis.keep = () => {}; globalThis.recall = async () => ({ address: '0xabc', root: 'r' });
const source = readFileSync(new URL('../dapp/swap/hop.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const { makeHops, amount, logsBySpans } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const codeNote = await import('data:text/javascript;base64,' + Buffer.from(readFileSync(new URL('../dapp/starfish/wallet/code-note.js', import.meta.url))).toString('base64'));

const base = { owner: '0xabc', from: 1, units: '100000000', lands: '99000000', had: '0', floor: '1', bounty: '1', out: { token: '0x' + '22'.repeat(20), symbol: 'WBTC', decimals: 8 }, to: '0x' + 'dd'.repeat(20), at: Date.now() };
const sending = { stage: 'sending', escrow: '0x' + 'ee'.repeat(20) };
function make(row, { state = 'waiting', ask = async () => undefined, ran = false, answer = null } = {}) {
  const kept = new Map([['tacit-swap-hops', JSON.stringify([{ ...base, id: 'a', ...row }])]]), chain = { seen: false, state, asked: [] }; let opened = 0;
  const wallet = { ready: Promise.resolve(), view: async () => ({ rows: [{ id: '7', state: chain.state }], balances: {} }), depositSeen: async () => chain.seen };
  const hops = makeHops({
    storage: { getItem: (k) => kept.get(k), setItem: (k, v) => kept.set(k, v) }, account: () => '0xabc', onChange: () => {}, provider: () => null, askYes: async () => true,
    load: async () => ({ evm: {}, factory: { forRoot: () => { opened++; return wallet; } }, swap: { swapAsk: ask }, v2: { V2_CONTRACTS: { calls: '0x' + 'cc'.repeat(20) } }, rpc: async (m, p) => { chain.asked.push(p[0].data); if (answer) return answer(m, p); return '0x' + (ran ? '1' : '0').padStart(64, '0'); } }),
  });
  return { hops, chain, row: () => hops.rows()[0], opened: () => opened };
}
let n = 0;
const check = async (name, fn) => { await fn(); n++; };

await check('a held-up deposit is watched until a block takes it', async () => {
  for (const state of ['held', 'reclaimable', 'refused']) {
    const s = make({ stage: 'waiting', body: '0x1', depositId: '7' }, { state });
    await s.hops.tick();
    assert.equal(s.row().stage, 'waiting', state); assert.match(s.row().why, /One still may/);
    s.chain.seen = true; await s.hops.tick();
    assert.equal(s.row().stage, 'ready', state); assert.equal(s.row().why, '');
  }
});
await check('a deposit given up on is still found if a block took it', async () => {
  const s = make({ stage: 'waiting', body: '0x1', depositId: '7' }, { state: 'notmade' });
  await s.hops.tick(); assert.equal(s.row().stage, 'failed');
  s.chain.seen = true; await s.hops.tick(); assert.equal(s.row().stage, 'ready');
});
await check('a send that never left the private balance ends, and offers no second send', async () => {
  const s = make({ ...sending, sentAt: Date.now() - 5 * 3600e3, refused: 'The node refused it' }, { ask: async () => ({ state: 'waiting', why: 'its exit has not landed' }) });
  await s.hops.tick();
  assert.equal(s.row().stage, 'unsent');
  assert.match(s.hops.html(), /never left your private balance/); assert.doesNotMatch(s.hops.html(), /data-hop-send/);
});
await check('a swap the relay has let go is read from Ethereum', async () => {
  const s = make({ ...sending, sentAt: Date.now() - 60 * 3600e3 }, { ask: async () => null, ran: true });
  await s.hops.tick();
  assert.equal(s.row().stage, 'done');
  assert.equal(s.chain.asked[0], '0xabbdf9af' + 'ee'.repeat(20).padStart(64, '0'));
  const t = make({ ...sending, sentAt: Date.now() - 60 * 3600e3 }, { ask: async () => null });
  await t.hops.tick();
  assert.equal(t.row().stage, 'sending'); assert.match(t.row().why, /no longer holds/);
  const u = make({ ...sending, sentAt: Date.now() - 60 * 3600e3 }, { ask: async () => null, answer: async () => { throw new Error('the route is down'); } });
  await u.hops.tick();
  assert.deepEqual([u.row().stage, u.row().why], ['sending', undefined], 'a chain that could not be read says nothing of it');
});
await check('a finished row whose figure could not be read has it filled in on a later look, with no wallet opened', async () => {
  let up = false;
  const log = (to) => ({ address: base.out.token, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x' + '0'.repeat(64), '0x' + to.slice(2).padStart(64, '0')], data: '0x5f5e100' });
  const s = make({ ...sending, sentAt: Date.now() }, { ask: async () => ({ state: 'ran', txHash: '0xrun' }), answer: async () => { if (!up) throw new Error('the route is down'); return { logs: [log('0x' + 'ab'.repeat(20)), log(base.to)] }; } });
  await s.hops.tick();
  assert.deepEqual([s.row().stage, s.row().got], ['done', null]); assert.match(s.hops.html(), /Done\. It went to/);
  up = true; await s.hops.tick();
  assert.equal(s.row().got, '100000000'); assert.match(s.hops.html(), /Done\. 1 WBTC went to/); assert.equal(s.opened(), 1, 'the wallet was opened for the swap, and not for the figure');
  const read = s.chain.asked.length; await s.hops.tick(); assert.equal(s.chain.asked.length, read, 'read once');
});
await check('a deposit the wallet may have sent keeps its row; one it refused does not', async () => {
  for (const [unsure, rows] of [[true, 1], [false, 0]]) {
    const kept = new Map(), token = base.out.token;
    const wallet = { ready: Promise.resolve(), view: async () => ({ rows: [], balances: {} }),
      deposit: async (from, units, { onStage }) => { onStage('wallet', { reclaim: { body: '0xb0' }, lands: '99000000' }); throw Object.assign(new Error('Your wallet did not answer'), unsure ? { unsure: true } : { dropped: true }); } };
    const hops = makeHops({
      storage: { getItem: (k) => kept.get(k), setItem: (k, v) => kept.set(k, v) }, account: () => '0xabc', onChange: () => {}, provider: () => null, askYes: async () => true,
      load: async () => ({ evm: {}, factory: { forRoot: () => wallet }, v2: { readV2Fee: async () => ({ assets: [{ asset: 1, depositFee: '1000000', fee: '1000000' }] }), V2_CONTRACTS: { liveRoute: '0xhelper' } },
        swap: { swapQuoteAny: async () => ({ helper: '0xhelper', relay: '0xr', bounty: 10n ** 15n }) }, wm: { anyOutCheck: async () => ({ floor: 1000n, quoted: 1100n, thin: false }) } }),
    });
    await assert.rejects(hops.start({ pay: '0x' + '00'.repeat(20), units: 10n ** 8n, out: { token, symbol: 'WBTC', decimals: 8 }, to: base.to, auto: false }), /did not answer/);
    assert.equal(hops.rows().length, rows, `unsure ${unsure}`);
    if (rows) { assert.equal(hops.rows()[0].stage, 'depositing'); assert.equal(hops.rows()[0].body, '0xb0'); }
  }
});
await check('an unfinished hop is shown however many finished ones follow it', async () => {
  const done = Array.from({ length: 6 }, (_, k) => ({ ...base, id: `d${k}`, stage: 'done' }));
  const kept = new Map([['tacit-swap-hops', JSON.stringify([{ ...base, id: 'a', stage: 'ready' }, ...done])]]);
  const hops = makeHops({ storage: { getItem: (k) => kept.get(k), setItem: () => {} }, account: () => '0xabc', onChange: () => {}, askYes: async () => true, load: async () => ({}) });
  assert.match(hops.html(), /data-hop-send="a"/);
  assert.equal((hops.html().match(/<section/g) || []).length, 4);
});
await check('figures shown while typing reuse the terms for half a minute; a send reads them again', async () => {
  const reads = { fee: 0, terms: 0 };
  const hops = makeHops({
    storage: { getItem: () => null, setItem: () => {} }, account: () => '0xabc', onChange: () => {}, askYes: async () => true,
    load: async () => ({ v2: { readV2Fee: async () => { reads.fee++; return { assets: [{ asset: 1, depositFee: '1000000', fee: '1000000' }] }; }, V2_CONTRACTS: { liveRoute: '0xhelper' } },
      swap: { swapQuoteAny: async () => { reads.terms++; return { helper: '0xhelper', relay: '0xr', bounty: 10n ** 15n }; } }, wm: { anyOutCheck: async () => ({ floor: 1000n, quoted: 1100n, thin: false }) } }),
  });
  await hops.warm(1);
  for (const units of [10n ** 8n, 2n * 10n ** 8n]) await hops.quote(1, units, base.out, { recent: true });
  assert.deepEqual(reads, { fee: 1, terms: 1 });
  await hops.quote(1, 10n ** 8n, base.out);
  assert.deepEqual(reads, { fee: 2, terms: 2 });
});
// a stand-in for the figures: `fees`, `terms`, `price` and `node` each answer or throw
const priced = ({ cap = null, most = null, fees = async () => ({ assets: [{ asset: 1, depositFee: '1000000', fee: '1000000' }] }), terms = async () => ({ helper: '0xhelper', relay: '0xr', bounty: 10n ** 15n }), price, node, load }) => makeHops({
  storage: { getItem: () => null, setItem: () => {} }, account: () => '0xabc', onChange: () => {}, askYes: async () => true,
  load: load || (async () => ({ v2: { readV2Fee: fees, V2_CONTRACTS: { liveRoute: '0xhelper' } }, swap: { swapQuoteAny: terms }, wm: { anyOutCheck: price, ...(most ? { anyOutMost: most } : {}), ...(cap ? { feeCap: cap } : {}) }, ...(node ? { rpc: node } : {}) })),
});
const down = async () => { throw new Error('Failed to fetch'); };
await check('a figure says what the swap should bring, and apart from it the least it is held to', async () => {
  const hops = priced({ price: async (_f, _t, wei) => ({ floor: wei * 97n / 10n ** 14n, quoted: wei / 10n ** 12n, thin: false }) });
  for (const recent of [false, true]) { const q = await hops.quote(1, 10n ** 8n, base.out, { recent }); assert.equal(q.about, 973_126n, 'of the 0.979 that the fees leave'); assert.equal(q.floor, 943_932n); }
});
await check('the price is asked with the fees and not after them, for the whole amount, and what they leave of it is its part of that', async () => {
  const asked = [], opts = []; let let_ = null; const gate = new Promise((ok) => { let_ = ok; });
  const hops = priced({ fees: async () => { await gate; return { assets: [{ asset: 1, depositFee: '1000000', fee: '1000000' }] }; }, price: async (_f, _t, wei, o) => { asked.push(wei); opts.push(o); return { floor: wei * 97n / 10n ** 14n, quoted: wei / 10n ** 12n, thin: false }; } });
  const got = hops.quote(1, 10n ** 8n, base.out, { recent: true }); for (let i = 0; i < 6; i++) await null;
  assert.deepEqual([asked, opts], [[10n ** 18n], [{ once: true }]], 'before the fees are in, in one look');
  let_(); assert.equal((await got).about, 973_126n); assert.equal(asked.length, 1, 'and nothing more');
  await hops.quote(1, 2n * 10n ** 8n, base.out, { recent: true }); assert.deepEqual(asked.slice(1), [1979n * 10n ** 15n], 'with the fees known, the very amount');
  await hops.quote(1, 10n ** 8n, base.out); assert.equal(asked[2], 10n ** 18n, 'a press reads the fees itself, and the price with them');
});
await check('the very amount is priced where the whole is refused or has no price, or the fees take a fifth of it', async () => {
  for (const [what, units, first] of [['too thin', 10n ** 8n, { floor: 970n, quoted: 1000n, thin: true }], ['no price', 10n ** 8n, { floor: 0n, quoted: 0n, thin: false }], ['a read that failed', 10n ** 8n, null], ['small', 10n ** 7n, { floor: 970n, quoted: 1000n, thin: false }]]) {
    const asked = [], hops = priced({ price: async (_f, _t, wei) => { asked.push(wei); if (asked.length > 1) return { floor: 9700n, quoted: 10_000n, thin: false }; if (!first) throw new Error('Failed to fetch'); return first; } });
    const q = await hops.quote(1, units, base.out); assert.deepEqual(asked, [units * 10n ** 10n, units * 10n ** 10n - 21n * 10n ** 15n], what); assert.equal(q.about, 9940n, what);
  }
});
await check('terms a minute old are shown by while they are read again behind the figure; older ones are waited for', async () => {
  const now = Date.now; let at = 1_000_000, n = 0, hold = null; Date.now = () => at;
  try {
    const fees = async () => { const fee = String(1_000_000 * ++n); if (hold) await hold; return { assets: [{ asset: 1, depositFee: fee, fee: '1000000' }] }; };
    const hops = priced({ fees, price: async (_f, _t, wei) => ({ floor: wei, quoted: wei, thin: false }) }), fee = async () => (await hops.quote(1, 10n ** 8n, base.out, { recent: true })).depositFee;
    assert.equal(await fee(), 1_000_000n); at += 29_000; assert.equal(await fee(), 1_000_000n); assert.equal(n, 1);
    let go = null; hold = new Promise((ok) => { go = ok; }); at += 31_000;
    assert.equal(await fee(), 1_000_000n, 'not waited for'); assert.equal(await fee(), 1_000_000n); assert.equal(n, 2, 'and asked once');
    go(); hold = null; await new Promise((r) => setTimeout(r)); assert.equal(await fee(), 2_000_000n, 'taken once it is in');
    at += 121_000; assert.equal(await fee(), 3_000_000n, 'two minutes on, the figure waits for it');
  } finally { Date.now = now; }
});
await check('a read that failed in passing says it can be asked again; an answer of no does not', async () => {
  const good = async () => ({ floor: 1000n, quoted: 1100n, thin: false });
  for (const [what, hops] of [['fees', priced({ fees: down, price: good })], ['terms', priced({ terms: down, price: good })], ['code', priced({ load: down })]])
    await assert.rejects(hops.quote(1, 10n ** 8n, base.out), (e) => e.again === true, what);
  await assert.rejects(priced({ price: async () => ({ floor: 1000n, quoted: 1100n, thin: true }) }).quote(1, 10n ** 8n, base.out), (e) => !e.again && /too thin/.test(e.message));
});
await check('an empty price is read twice, and is an answer of no only while a node is answering', async () => {
  const none = { floor: 0n, quoted: 0n, thin: false }, some = { floor: 1000n, quoted: 1100n, thin: false };
  let reads = 0;
  assert.equal((await priced({ price: async () => (++reads === 1 ? none : some), node: async () => '0x1' }).quote(1, 10n ** 8n, base.out)).floor, 994n);
  assert.equal(reads, 2);
  await assert.rejects(priced({ price: async () => none, node: async () => '0x1' }).quote(1, 10n ** 8n, base.out), (e) => !e.again && /^Uniswap has no price for WBTC to hold a private swap to\./.test(e.message));
  await assert.rejects(priced({ price: async () => none, node: down }).quote(1, 10n ** 8n, base.out), (e) => e.again === true && /could not be read/.test(e.message));
});
// Amounts refused for their size. `pool(quote)`: a market that pays `quote(wei)` for so much, held to the wallet's own rule (the rate within 2% of a tenth's).
const pool = (pays, asked = []) => async (_from, _token, wei) => { asked.push(wei); const quoted = pays(wei), tenth = pays(wei / 10n); return { quoted, tenth, floor: quoted * 97n / 100n, thin: quoted * 100n < tenth * 10n * 98n }; };
const why = (hops, units) => hops.quote(1, units, base.out).then(() => null, (e) => e), E18 = 10n ** 18n, eth = (n) => BigInt(Math.round(n * 1e8));
await check('an amount the pools do not carry is refused, and the most that they do is named in two figures, once it was priced in full', async () => {
  const R = 40n * E18, asked = [], looks = [], price = pool((wei) => 3000n * R * wei / (R + wei), asked);   // (carries R / 44, so 0.909 ETH after the fees of 0.021)
  const hops = priced({ price, most: async (from, token, wei, was) => { looks.push([from, token, wei, was]); return 903n * E18 / 1000n; } }), e = await why(hops, eth(5));
  assert.match(e.message, /^Uniswap’s WBTC pools are too thin to hold a private swap of this much to a fair price\.$/); assert.ok(!e.again);
  await hops.warm(1);   // (the card has the fees by then)
  asked.length = 0; assert.equal(await hops.fits(1, eth(5), base.out, e), eth(0.92), '0.903 and the fees, cut to two figures');
  assert.equal(looks.length, 1); assert.deepEqual(looks[0].slice(0, 3), [1, base.out.token, 4_979n * E18 / 1000n]); assert.equal(looks[0][3].thin, true); assert.ok(looks[0][3].tenth > 0n);
  assert.deepEqual(asked, [899n * E18 / 1000n], 'one look at the amount it names'); assert.equal(await why(hops, eth(0.92)), null, 'and a press of it is taken');
});
await check('an amount found along a few routes that a look along all of them refuses is looked for again from there', async () => {
  const R = 40n * E18, hops = (answers, looks = []) => Object.assign(priced({ price: pool((wei) => 3000n * R * wei / (R + wei)), most: async (_f, _t, wei) => { looks.push(wei); return answers.shift() ?? 0n; } }), { looks });
  const h = hops([2n * E18, 8n * E18 / 10n]), e = await why(h, eth(5));
  assert.equal(await h.fits(1, eth(5), base.out, e), eth(0.82)); assert.deepEqual(h.looks, [4_979n * E18 / 1000n, 1_979n * E18 / 1000n]);   // (2.021 is cut to 2)
  const never = hops([4n * E18, 3n * E18, 2n * E18, E18 / 10n]); assert.equal(await never.fits(1, eth(5), base.out, e), null, 'three looks and no more'); assert.equal(never.looks.length, 3);
});
await check('an amount named a minute ago is looked at first, and named again while it still goes through', async () => {
  let R = 40n * E18; const looks = [], hops = priced({ price: (...a) => pool((wei) => 3000n * R * wei / (R + wei))(...a), most: async (_f, _t, wei) => { looks.push(wei); return R / 50n; } }), e = await why(hops, eth(5));
  assert.equal(await hops.fits(1, eth(5), base.out, e, eth(0.92)), eth(0.92)); assert.equal(looks.length, 0);
  R = 20n * E18; assert.equal(await hops.fits(1, eth(5), base.out, await why(hops, eth(5)), eth(0.92)), eth(0.42)); assert.equal(looks.length, 1);
});
await check('an amount too little for its fees is refused, and the least at which they are under a tenth is named', async () => {
  const hops = priced({ price: pool((wei) => 3000n * wei) });   // (fees here: 0.01 to deposit, 0.01 to send, 0.001 to run)
  const e = await why(hops, eth(0.015)); assert.match(e.message, /^That is too little: the fees come to 0\.021 ETH right now\.$/);
  const u = await hops.fits(1, eth(0.015), base.out, e); assert.equal(u, eth(0.24)); assert.equal(await why(hops, u), null);
  // (a run dearer than the wallet pays on the amount: a twentieth of it, here)
  const dear = priced({ price: pool((wei) => 3000n * wei), cap: (_a, u2) => u2 / 20n, terms: async () => ({ helper: '0xhelper', relay: '0xr', bounty: 2n * 10n ** 16n }) });
  const d = await why(dear, eth(0.3)); assert.match(d.message, /running the swap costs 0\.02 ETH right now, more than the wallet pays/);
  const v = await dear.fits(1, eth(0.3), base.out, d); assert.equal(v, eth(0.47)); assert.equal(await why(dear, v), null);
});
await check('where the pools carry no amount that is worth its fees, that is the answer, whichever way the amount was refused', async () => {
  // (carries R / 44 = 0.227 of ETH 10; worth its fees of 0.021 from 0.21 on)
  const at = (R, most) => priced({ price: pool((wei) => 3000n * R * wei / (R + wei)), most: async () => most });
  const small = at(4n * E18, 9n * E18 / 100n), e = await why(small, eth(40)); assert.ok(e.pools); assert.equal(await small.fits(1, eth(40), base.out, e), 0n, '0.11 would go through, and a fifth of it in fees');
  const some = at(20n * E18, 45n * E18 / 100n); assert.equal(await some.fits(1, eth(40), base.out, await why(some, eth(40))), eth(0.47), 'a small part of a large amount is still named');
  const low = await why(small, eth(0.015)); assert.ok(low.worth && !low.pools); assert.equal(await small.fits(1, eth(0.015), base.out, low), 0n, 'nor does the least that would be worth them');
});
await check('no amount is named where none was seen to go through', async () => {
  const thin = pool((wei) => 3000n * (wei > 10n ** 12n ? 10n ** 12n : wei)), shut = priced({ price: thin, most: async () => null }), e = await why(shut, eth(1)); assert.ok(e.pools); assert.equal(await shut.fits(1, eth(1), base.out, e), null, 'the nodes did not say');
  let n = 0; const flaky = priced({ price: async (...a) => { if (n++ > 1) throw new Error('Failed to fetch'); return thin(...a); }, most: async () => 9n * E18 / 10n }), f = await why(flaky, eth(1)); await flaky.warm(1); assert.equal(await flaky.fits(1, eth(1), base.out, f), null, 'nor when the one found could not be priced'); assert.equal(n, 3);
});
// a deposit and a send over a stand-in wallet: `deposit(n, options)` and `exit(n, options)` are told which try they are, `view(n)` which read
function moving({ deposit = async () => {}, exit = async () => {}, view = async (n) => ({ rows: [], balances: { 1: n === 1 && !row ? '0' : '99000000' } }), swap = {}, code = '0x', account = () => '0xabc', asks = [], evm = {}, readAhead, priced: waits = async () => {} }, row = null) {
  const kept = new Map(row ? [['tacit-swap-hops', JSON.stringify([{ ...base, id: 'a', ...row }])]] : []), made = { deposit: 0, exit: 0, view: 0, stages: [] };
  const wallet = { ready: Promise.resolve(), view: async () => view(++made.view), depositSeen: async () => true, sendable: async () => ({ send: 99_000_000n }),
    deposit: async (from, units, options) => deposit(++made.deposit, options), exitToAny: async (from, value, out, to, options) => exit(++made.exit, options) };
  const hops = makeHops({
    pause: 0, storage: { getItem: (k) => kept.get(k), setItem: (k, v) => kept.set(k, v) }, account, onChange: () => { const r = JSON.parse(kept.get('tacit-swap-hops') || '[]')[0]; if (r && made.stages.at(-1) !== r.stage) made.stages.push(r.stage); }, provider: () => null, askYes: async (text) => { asks.push(text); return true; },
    load: async () => ({ evm, factory: { forRoot: () => wallet }, v2: { readV2Fee: async () => ({ assets: [{ asset: 1, depositFee: '1000000', fee: '1000000' }] }), V2_CONTRACTS: { liveRoute: '0xhelper' } },
      codeNote, rpc: async (method) => (method === 'eth_getCode' ? code : '0x1'), swap: { swapQuoteAny: async () => ({ helper: '0xhelper', relay: '0xr', bounty: 1n }), swapHand: async () => {}, swapAsk: async () => undefined, ...swap }, wm: { readAhead, anyOutCheck: async () => { await waits(); return { floor: 1000n, quoted: 1100n, thin: false }; } } }),
  });
  const press = (auto = false, onStep) => hops.start({ pay: '0x' + '00'.repeat(20), units: 10n ** 8n, out: base.out, to: base.to, auto, onStep });
  return { hops, made, press, row: () => hops.rows()[0] };
}
const TOO_FEW = 'Too few Ethereum endpoints agreed on a Starfish contract setting. Try again in a minute; nothing was prepared.';
const out = (options) => { options.onStage('wallet', { reclaim: { body: '0xb0' } }); options.onStage('sent', { id: 7, txHash: '0x7' }); };
await check('a deposit stopped by a read that failed in passing is made again by itself, once, before the wallet is asked', async () => {
  const s = moving({ deposit: async (n, options) => { if (n === 1) throw new Error(TOO_FEW); out(options); } });
  await s.press();
  assert.equal(s.made.deposit, 2); assert.equal(s.hops.rows().length, 1); assert.equal(s.row().stage, 'waiting'); assert.equal(s.row().body, '0xb0');
  const t = moving({ deposit: async () => { throw new Error(TOO_FEW); } });
  await assert.rejects(t.press(), /Too few Ethereum endpoints/);
  assert.equal(t.made.deposit, 2); assert.equal(t.hops.rows().length, 0);
});
await check('once the wallet has been asked for anything, or on an answer of no, a deposit is never made twice', async () => {
  for (const [why, deposit] of [
    ['an approval', async (n, o) => { o.onStage('approve', {}); throw new Error(TOO_FEW); }], ['a signature', async (n, o) => { o.onStage('sign', {}); throw new Error(TOO_FEW); }],
    ['the transaction', async (n, o) => { o.onStage('wallet', { reclaim: { body: '0xb0' } }); throw new Error(TOO_FEW); }],
    ['it may be out', async () => { throw Object.assign(new Error('Your wallet did not answer. Try again in a minute.'), { unsure: true }); }],
    ['an answer of no', async () => { throw new Error('That deposit is over the live ETH cap.'); }],
  ]) {
    const s = moving({ deposit });
    await assert.rejects(s.press()); assert.equal(s.made.deposit, 1, why);
  }
});
await check('an account changed between the two tries stops the second', async () => {
  let who = '0xabc';
  const s = moving({ account: () => who, deposit: async () => { who = '0xdef'; throw new Error(TOO_FEW); } });
  await assert.rejects(s.press(), /switched account/); assert.equal(s.made.deposit, 1);
});
await check('a press reads the private balance with the price, once, and says what it waits for', async () => {
  const steps = [], seen = []; let price = null;
  const s = moving({ view: async (n) => { seen.push([n, price]); return { rows: [], balances: { 1: '5' } }; }, deposit: async (n, options) => { options.onStage('sign', {}); out(options); }, priced: async () => { await new Promise((r) => setTimeout(r, 20)); price = 'in'; } });
  await s.press(false, (x) => steps.push(x));
  assert.deepEqual(seen, [[1, null]], 'begun before the price was in, and not read again'); assert.equal(s.row().had, '5');
  assert.deepEqual(steps, ['read', 'prove', 'permit', 'wallet'], 'its key is kept here: no message to sign');
});
await check('with no key kept for the account, a press has the chain\'s blocks read while the signature is asked for', async () => {
  const order = [], steps = [], s = moving({ account: () => '0xnew', evm: { deriveV2Root: async ({ onStep }) => { onStep('account'); onStep('sign-v2', { of: 1 }); order.push('sign'); return new Uint8Array(32); } }, readAhead: () => order.push('blocks'), view: async () => { order.push('balance'); return { rows: [], balances: {} }; }, deposit: async (n, options) => out(options) });
  await s.press(false, (x) => steps.push(x)); assert.deepEqual(order, ['blocks', 'sign', 'balance']); assert.deepEqual(steps, ['sign', 'read', 'prove', 'wallet']); assert.equal(s.row().stage, 'waiting');
});
await check('an account that opens its private balance here for the first time is asked twice, and each time it is said which of the two it is', async () => {
  const steps = [], s = moving({ account: () => '0xfirst', evm: { deriveV2Root: async ({ onStep }) => { onStep('account'); onStep('sign-v2', { of: 2 }); onStep('confirm', { of: 2 }); return new Uint8Array(32); } }, readAhead: () => {}, deposit: async (n, options) => out(options) });
  await s.press(false, (x) => steps.push(x)); assert.deepEqual(steps, ['sign1', 'sign2', 'read', 'prove', 'wallet']);
});
await check('"Sign in to carry on": why the private balance was not opened is thrown for the page to say, and the row still offers it; a look nobody asked for says nothing', async () => {
  const steps = []; let no = 'Cancelled in your wallet.', asked = 0;
  const s = moving({ account: () => '0xabc9', evm: { deriveV2Root: async ({ onStep }) => { asked++; onStep('sign-v2', { of: 1 }); if (no) throw new Error(no); return new Uint8Array(32); } } }, { owner: '0xabc9', stage: 'waiting', body: '0xb0', depositId: 7 });
  await s.hops.tick(); assert.equal(asked, 0, 'by itself it never asks the wallet'); assert.match(s.hops.html(), /data-hop-sign/);
  await assert.rejects(s.hops.tick(true, (x) => steps.push(x)), /^Error: Cancelled in your wallet\.$/); assert.deepEqual(steps, ['sign']); assert.match(s.hops.html(), /data-hop-sign/); assert.equal(s.row().stage, 'waiting');
  no = ''; await s.hops.tick(true); assert.equal(asked, 2); assert.equal(s.row().stage, 'ready'); assert.doesNotMatch(s.hops.html(), /data-hop-sign/);
});
await check('the private balance is read twice before a press is turned away for it', async () => {
  const s = moving({ view: async (n) => { if (n === 1) throw new Error('Failed to fetch'); return { rows: [], balances: {} }; }, deposit: async (n, options) => out(options) });
  await s.press();
  assert.equal(s.row().stage, 'waiting');
});
const handed = async (n, o) => { await o.confirm({ escrow: '0xe5', swap: { floor: 1000n, quoted: 1100n } }); await o.handOver({ intent: {}, escrow: '0xe5' }); o.onStage('accepted', {}); };
await check('a hop set to go by itself outlasts reads that fail in passing, and asks for a press only when they keep failing', async () => {
  const go = async (exit) => { const s = moving({ deposit: async (n, options) => out(options), exit }); await s.press(true); return s; };
  const s = await go(async (n, o) => { if (n <= 3) throw new Error(TOO_FEW); return handed(n, o); });
  await s.hops.tick();   // landed, and the first send: tried, and tried again, and put off
  assert.equal(s.made.exit, 2); assert.equal(s.row().stage, 'ready'); assert.equal(s.row().why, ''); assert.doesNotMatch(s.hops.html(), /data-hop-send/); assert.match(s.hops.html(), /Sending it on/);
  await s.hops.tick();
  assert.equal(s.made.exit, 4); assert.equal(s.row().stage, 'sending');
  const t = await go(async () => { throw new Error(TOO_FEW); });
  for (let k = 0; k < 5; k++) { await t.hops.tick(); assert.equal(t.row().why, '', `look ${k}`); }
  await t.hops.tick();
  assert.match(t.row().why, /Too few Ethereum endpoints/); assert.match(t.hops.html(), /data-hop-send/);
  const made = t.made.exit; await t.hops.tick(); assert.equal(t.made.exit, made, 'nothing more by itself');
});
await check('a send is never made again once the relay may have it, nor once its reader was asked', async () => {
  const held = moving({ exit: handed, swap: { swapHand: async () => { throw new Error('The private route is not answering, so nothing was sent. Try again in a minute.'); } } }, { stage: 'ready' });
  await held.hops.send('a', true);
  assert.equal(held.made.exit, 1); assert.equal(held.row().stage, 'ready'); assert.match(held.row().why, /private route/);
  const late = moving({ exit: async (n, o) => { await o.confirm({ escrow: '0xe5', swap: { floor: 1000n, quoted: 1100n } }); await o.handOver({ intent: {}, escrow: '0xe5' }); throw new Error(TOO_FEW); } }, { stage: 'ready' });
  await late.hops.send('a', true);
  assert.equal(late.made.exit, 1); assert.equal(late.row().stage, 'sending'); assert.match(late.row().refused, /Too few/);
  const early = moving({ exit: async (n, o) => { if (n === 1) throw new Error(TOO_FEW); return handed(n, o); } }, { stage: 'ready' });
  await early.hops.send('a', true);
  assert.equal(early.made.exit, 2); assert.equal(early.row().stage, 'sending');
});
await check('another address that runs code is said in the question, and holds a send set to go by itself; the account that paid does not', async () => {
  const asks = [], pressed = moving({ exit: handed, code: '0xef0100' + 'ab'.repeat(20), asks }, { stage: 'ready' });
  await pressed.hops.send('a', true);
  assert.match(asks[0], /This address runs code/); assert.equal(pressed.row().stage, 'sending');
  const byItself = async (to, code) => { const s = moving({ deposit: async (n, options) => out(options), exit: async (n, o) => { if (!(await o.confirm({ escrow: '0xe5', swap: { floor: 1000n, quoted: 1100n } }))) throw new Error('Cancelled. Nothing was sent.'); await o.handOver({ intent: {}, escrow: '0xe5' }); o.onStage('accepted', {}); }, code });
    await s.hops.start({ pay: '0x' + '00'.repeat(20), units: 10n ** 8n, out: base.out, to, auto: true }); await s.hops.tick(); return s.row(); };
  const held = await byItself(base.to, '0x6080');
  assert.equal(held.stage, 'ready'); assert.match(held.why, /has code on it/);
  assert.equal((await byItself(base.to, '0x')).stage, 'sending');
  assert.equal((await byItself('0xabc', '0xef0100' + 'ab'.repeat(20))).stage, 'sending');
});
await check('what names the address a hop pays, or its swap, is read by the reader that never leaves the private route', async () => {
  const open = [], own = [], row = { stage: 'ready' };
  const kept = new Map([['tacit-swap-hops', JSON.stringify([{ ...base, id: 'a', ...row }])]]);
  const wallet = { ready: Promise.resolve(), view: async () => ({ rows: [], balances: { 1: '99000000' } }), sendable: async () => ({ send: 99_000_000n }), exitToAny: async (from, value, token, to, o) => handed(1, o) };
  let ask = { state: 'ran', txHash: '0x7' };
  const hops = makeHops({ pause: 0, storage: { getItem: (k) => kept.get(k), setItem: (k, v) => kept.set(k, v) }, account: () => '0xabc', onChange: () => {}, provider: () => null, askYes: async () => true,
    load: async () => ({ evm: {}, factory: { forRoot: () => wallet }, v2: { readV2Fee: async () => ({ assets: [{ asset: 1, depositFee: '1000000', fee: '1000000' }] }), V2_CONTRACTS: { calls: '0x' + 'cc'.repeat(20) } }, codeNote,
      swap: { swapQuoteAny: async () => ({ helper: '0xhelper', relay: '0xr', bounty: 1n }), swapHand: async () => {}, swapAsk: async () => ask }, rpc: async (m) => { open.push(m); return '0x1'; }, own: async (m) => { own.push(m); return m === 'eth_getTransactionReceipt' ? { logs: [] } : '0x0'; } }) });
  await hops.send('a', true); assert.equal(hops.rows()[0].stage, 'sending');
  await hops.tick(); assert.equal(hops.rows()[0].stage, 'done');
  kept.set('tacit-swap-hops', JSON.stringify([{ ...base, id: 'a', ...sending, sentAt: Date.now() }])); ask = null;
  await hops.tick();
  assert.deepEqual([own, open], [['eth_getCode', 'eth_getTransactionReceipt', 'eth_call'], []]);
});
await check('the card is told while a hop is set to go by itself, so that it is looked at with the tab in the background', async () => {
  const s = moving({ deposit: async (n, options) => out(options), exit: handed });
  assert.equal(s.hops.goes(), false); await s.press(true); assert.equal(s.hops.goes(), true);
  await s.hops.tick(); assert.equal(s.row().stage, 'sending'); assert.equal(s.hops.goes(), false);
});
await check('what a press waits for is read while the figure is looked at: the private balance where the key is kept, else what is small of a first visit. Once, and with nothing asked of the wallet', async () => {
  let views = 0, signed = 0, who = '0xabc', down = false; const ahead = [];
  const wallet = { ready: Promise.resolve(), view: async () => { views++; if (down) throw new Error('the route is down'); return { rows: [], balances: {} }; } };
  const hops = makeHops({ storage: { getItem: () => null, setItem: () => {} }, account: () => who, onChange: () => {}, provider: () => null, askYes: async () => true,
    load: async () => ({ evm: { deriveV2Root: async () => { signed++; return 'r'; } }, factory: { forRoot: () => wallet }, wm: { readAhead: (o) => ahead.push(o) } }) });
  await hops.ready(); await hops.ready(); assert.deepEqual([views, ahead, signed], [1, [], 0], 'the balance, once');
  who = '0xdef'; await hops.ready(); await hops.ready(); assert.deepEqual([views, ahead, signed], [1, [{ blocks: false }], 0], 'an account whose key is not kept here: no signature is asked for');
  who = ''; await hops.ready(); assert.deepEqual([views, ahead.length], [1, 1], 'nobody is connected');
  who = '0xABC'; down = true; await hops.ready(); assert.equal(views, 1, 'the same account, however it is written');
  const again = makeHops({ storage: { getItem: () => null, setItem: () => {} }, account: () => '0xabc', onChange: () => {}, provider: () => null, askYes: async () => true, load: async () => ({ evm: {}, factory: { forRoot: () => wallet }, wm: {} }) });
  await again.ready(); await again.ready(); assert.equal(views, 3, 'a read that failed is made again, and says nothing');
});
await check('the logs of a long history are read 9,500 blocks at a time up to the chain\'s end; how high it is is looked at once in five minutes, and never for a range that names its end', async () => {
  const asked = []; let head = 26_670_000;
  const node = async (m, [f] = []) => { if (m === 'eth_blockNumber') { asked.push('head'); return '0x' + head.toString(16); } const r = [f.fromBlock, f.toBlock].map((x) => (x === 'latest' ? x : Number(x))); asked.push(r); return [r[0]]; };
  const logs = logsBySpans(node, (a) => (a === '0xaa' ? 26_645_808n : 26_599_069n)), from = (n, toBlock = 'latest') => ({ address: '0xAA', topics: [], fromBlock: '0x' + n.toString(16), toBlock }), said = () => asked.splice(0);
  assert.deepEqual(await logs({ address: '0xAA', topics: [], fromBlock: '0x0', toBlock: 'latest' }), [26645808, 26655308, 26664808]);
  assert.deepEqual(said(), ['head', [26645808, 26655307], [26655308, 26664807], [26664808, 'latest']]);
  head += 20; await logs(from(26_669_990)); assert.deepEqual(said(), [[26669990, 'latest']], 'near the end: one read');
  await logs(from(26_670_010)); assert.deepEqual(said(), ['head', [26670010, 'latest']], 'past the height it knew, it looks again');
  await logs(from(26_650_000, '0x' + (26_650_005).toString(16))); assert.deepEqual(said(), [[26650000, 26650005]]);
  const clock = Date.now; Date.now = () => clock() + 301_000; try { await logs(from(26_669_990)); } finally { Date.now = clock; } assert.deepEqual(said(), ['head', [26669990, 'latest']]);
});
await check('a figure is written as the public card writes one, and is never more than what it stands for: it also says the least a swap may bring', async () => {
  const E18 = 10n ** 18n;
  for (const [raw, dec, text] of [[1588503271n * 10n ** 12n, 18, '1,588.5'], [1540849999n, 6, '1,540.84'], [999996n, 6, '0.999996'], [1999999999n * 10n ** 9n, 18, '1.9999'], [84512345n, 8, '0.845123'], [12345n * E18, 18, '12,345'], [131457932021234n * 10n ** 12n, 18, '131,457,932.02'],
    [5123456789n, 18, '0.000000005123'], [1n, 18, '0.000000000000000001'], [0n, 18, '0'], ['1000000', '6', '1'], [7n, 0, '7'], [1234567n, 0, '1,234,567']]) {
    assert.equal(amount(raw, dec), text); assert.ok(Number(text.replace(/,/g, '')) <= Number(raw) / 10 ** Number(dec) * (1 + 1e-12), `${text} is over what it stands for`);
  }
  const card = readFileSync(new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
  assert.match(card, /sum = \(u\) => tidy\(amtFmt\(u, tokenOf\(S\.get\)\.dec\)\), fig = /, 'the private card writes its figures with the public card\'s own formatter, before and after its code is in');
});
console.log(`${n} checks passed`);
