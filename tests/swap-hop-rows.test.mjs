// The private hop's rows (dapp/swap/hop.js) over a stand-in wallet and relay: what ends a row, and what a row keeps watching.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

globalThis.walletRpcFetch = () => {}; globalThis.apiFetch = () => {}; globalThis.keep = () => {}; globalThis.recall = async () => ({ address: '0xabc', root: 'r' });
const source = readFileSync(new URL('../dapp/swap/hop.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const { makeHops } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const base = { owner: '0xabc', from: 1, units: '100000000', lands: '99000000', had: '0', floor: '1', bounty: '1', out: { token: '0x' + '22'.repeat(20), symbol: 'WBTC', decimals: 8 }, to: '0x' + 'dd'.repeat(20), at: Date.now() };
const sending = { stage: 'sending', escrow: '0x' + 'ee'.repeat(20) };
function make(row, { state = 'waiting', ask = async () => undefined, ran = false } = {}) {
  const kept = new Map([['tacit-swap-hops', JSON.stringify([{ ...base, id: 'a', ...row }])]]), chain = { seen: false, state, asked: [] };
  const wallet = { ready: Promise.resolve(), view: async () => ({ rows: [{ id: '7', state: chain.state }], balances: {} }), depositSeen: async () => chain.seen };
  const hops = makeHops({
    storage: { getItem: (k) => kept.get(k), setItem: (k, v) => kept.set(k, v) }, account: () => '0xabc', onChange: () => {}, provider: () => null, askYes: async () => true,
    load: async () => ({ evm: {}, factory: { forRoot: () => wallet }, swap: { swapAsk: ask }, v2: { V2_CONTRACTS: { calls: '0x' + 'cc'.repeat(20) } }, rpc: async (m, p) => { chain.asked.push(p[0].data); return '0x' + (ran ? '1' : '0').padStart(64, '0'); } }),
  });
  return { hops, chain, row: () => hops.rows()[0] };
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
console.log(`${n} checks passed`);
