// The block scan reads a block again whenever a tick stops before the cursor moves past it. A pool must take each op once.
// The fixture is mainnet: the real add (978393) and a real swap (978339), each in a one-transaction copy of its block,
// with the parent transactions the scan looks up.
//
// Run: node tests/amm-reread-worker.test.mjs

import { readFileSync } from 'node:fs';

const W = await import(process.env.WORKER || '../worker/src/index.js');
const { scanForEtches, ammPoolGet, ammPoolPut, ammPairAppend, ammSwapAcceptedGet } = W;
const FIX = JSON.parse(readFileSync(new URL('./fixtures/amm-reread-mainnet.json', import.meta.url), 'utf8'));

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };
const state = (p) => `${p.reserve_a}/${p.reserve_b}/${p.lp_total_shares}`;

function setup(c) {
  const m = new Map(), fail = new Set();
  const kv = {
    async get(k, t) { if (!m.has(k)) return null; const v = m.get(k); return (t === 'json' || t?.type === 'json') ? JSON.parse(v) : v; },
    async put(k, v) { for (const f of fail) if (k.startsWith(f)) { fail.delete(f); throw new Error(`write failed: ${k}`); } m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
  };
  globalThis.fetch = async (input) => {
    const path = String(input?.url ?? input).replace('https://esplora.test/api', '');
    if (path === '/blocks/tip/height') return new Response(String(c.h));
    if (path === `/block-height/${c.h}`) return new Response(c.blockHash);
    if (path === `/block/${c.blockHash}/raw`) return new Response(Buffer.from(c.miniBlock, 'hex'));
    const g = c.got[path];
    return g ? new Response(g.body, { status: g.status }) : new Response('not found', { status: 404 });
  };
  const env = { REGISTRY_KV: kv, MAINNET_API: 'https://esplora.test/api' };
  const P = c.pool.pool_id;
  const rewind = () => kv.put('meta:last_scanned:mainnet', String(c.h - 1));
  const scan = () => scanForEtches(env, 'mainnet');
  const pool = () => ammPoolGet(env, 'mainnet', P);
  const seed = async (rec = c.pool) => {
    await ammPoolPut(env, 'mainnet', P, rec);
    await ammPairAppend(env, 'mainnet', c.pool.asset_a, c.pool.asset_b, P);
    await rewind();
  };
  return { env, kv, fail, seed, scan, rewind, pool };
}

for (const [name, c] of Object.entries(FIX)) {
  const want = state(c.after);

  {
    const t = setup(c);
    await t.seed();
    await t.scan();
    ok(state(await t.pool()) === want, `${name}: the block moves the pool once`, state(await t.pool()));
    const rec = name !== 'add' ? JSON.stringify(await ammSwapAcceptedGet(t.env, 'mainnet', c.txid)) : null;
    for (let i = 0; i < 3; i++) { await t.rewind(); await t.scan(); }
    ok(state(await t.pool()) === want, `${name}: reading the block again leaves the pool as it was`, state(await t.pool()));
    if (rec) ok(JSON.stringify(await ammSwapAcceptedGet(t.env, 'mainnet', c.txid)) === rec, `${name}: and the swap's record too`);
  }
  {
    const t = setup(c);
    await t.seed();
    t.fail.add('meta:last_scanned:mainnet');
    await t.scan().catch(() => {});
    await t.scan();
    ok(state(await t.pool()) === want, `${name}: a tick that stops before the cursor moves does not apply twice`, state(await t.pool()));
  }
  if (name !== 'add') {
    const t = setup(c);
    await t.seed();
    t.fail.add('ammswapok:');
    await t.scan().catch(() => {});
    ok((await ammSwapAcceptedGet(t.env, 'mainnet', c.txid)) === null, `${name}: the tick stops after the pool write, before the record`);
    await t.scan();
    const rec = await ammSwapAcceptedGet(t.env, 'mainnet', c.txid);
    ok(state(await t.pool()) === want && rec?.outcome === 'execute' && rec.h === c.h,
      `${name}: the next tick writes the missing record and leaves the pool`, `${state(await t.pool())} ${JSON.stringify(rec)}`);
  }
  {
    // a pool record from before the applied list: its last op is already in
    const t = setup(c);
    const key = name === 'add' ? 'last_lp_add' : 'last_swap';
    await t.seed({ ...c.pool, ...c.after, [`${key}_txid`]: c.txid, [`${key}_height`]: c.h });
    await t.scan();
    ok(state(await t.pool()) === want, `${name}: a record from before this change is not moved again`, state(await t.pool()));
  }
}

// The one pool that took its add twice.
if (W.ammRepairDoubledAdd) {
  const { ammRepairDoubledAdd, AMM_REPAIR_1: R, ammSettled, ammMarkApplied, AMM_APPLIED_MAX } = W;
  const c = FIX.add;
  const doubled = { ...c.pool, ...R.from, k_last: '8977746451950', last_lp_add_txid: R.txid, last_lp_add_height: R.h, last_swap_txid: FIX.swap.txid, last_swap_height: FIX.swap.h };
  {
    const t = setup(c);
    await t.seed(doubled);
    ok(await ammRepairDoubledAdd(t.env, 'signet') === false, 'repair: mainnet only');
    ok(await ammRepairDoubledAdd(t.env, 'mainnet') === true, 'repair: the doubled record is put right');
    const p = await t.pool();
    ok(state(p) === '228275/26465329/2447694' && p.k_last === String(228275n * 26465329n), 'repair: the chain replay\'s reserves, shares and k', state(p));
    ok(await ammRepairDoubledAdd(t.env, 'mainnet') === false && state(await t.pool()) === '228275/26465329/2447694', 'repair: once');
    await t.scan();
    ok(state(await t.pool()) === '228275/26465329/2447694', 'repair: and reading block 978393 again does not add it back', state(await t.pool()));
  }
  {
    const t = setup(c);
    await t.seed(doubled);
    await t.scan();                       // the scan itself runs the repair
    ok(state(await t.pool()) === '228275/26465329/2447694', 'repair: runs at the start of a scan', state(await t.pool()));
  }
  {
    const t = setup(c);
    const moved = { ...doubled, reserve_a: '278000' };
    await t.seed(moved);
    ok(await ammRepairDoubledAdd(t.env, 'mainnet') === false && (await t.pool()).reserve_a === '278000', 'repair: any other state is left alone');
  }
  {
    // the two fills whose records a re-read turned into refunds
    for (const [k, c2] of [['swapTac', FIX.swapTac], ['swap', FIX.swap]]) {
      const t = setup(c2);
      const bad = { h: c2.h, pool_id: R.pool, outcome: 'passthrough', pass_reason: 'slippage: delta_out_actual < max(1, min_out)', refund_amount: '1', receipt: c2.rec.receipt, change: c2.rec.change };
      await t.kv.put(`ammswapok:mainnet:${c2.txid}`, JSON.stringify(bad));
      await ammRepairDoubledAdd(t.env, 'mainnet');
      const got = await ammSwapAcceptedGet(t.env, 'mainnet', c2.txid);
      const same = got && ['h', 'pool_id', 'outcome', 'delta_out_actual', 'quoted_delta_out', 'change'].every((f) => String(got[f]) === String(c2.rec[f]))
        && got.receipt.asset_id === c2.rec.receipt.asset_id && got.receipt.commitment === c2.rec.receipt.commitment;
      ok(same, `repair: ${k}'s record is the one a clean read of the chain writes`, JSON.stringify(got));
      await t.kv.put(`ammswapok:mainnet:${c2.txid}`, JSON.stringify({ ...bad, h: c2.h + 1 }));
      await ammRepairDoubledAdd(t.env, 'mainnet');
      ok((await ammSwapAcceptedGet(t.env, 'mainnet', c2.txid)).outcome === 'passthrough', `repair: ${k} at another height is left alone`);
    }
  }
  {
    // 12-02 01ced38af3: filled, then rewritten as a refund by a second scanner without the guard. The record put back is the pool's own applied entry.
    const t = setup(FIX.swap), s3 = R.swaps[2];
    await t.kv.put(`ammswapok:mainnet:${s3.txid}`, JSON.stringify({ h: s3.h, pool_id: R.pool, outcome: 'passthrough', pass_reason: 'slippage', refund_amount: '2000', receipt: { asset_id: 'x', commitment: 'y' }, change: null }));
    await ammRepairDoubledAdd(t.env, 'mainnet');
    const got = await ammSwapAcceptedGet(t.env, 'mainnet', s3.txid);
    ok(got.outcome === 'execute' && got.h === 978462 && got.delta_out_actual === '228618' && got.quoted_delta_out === '228618' && got.receipt.asset_id === s3.asset && got.receipt.commitment === s3.commitment && got.change === null,
      'repair: the canary swap of block 978462 reads filled again', JSON.stringify(got));
  }
  {
    let p = { last_swap_height: 100, last_swap_txid: 'old' };
    ok(ammSettled(p, 'x', 99) && !ammSettled(p, 'x', 100) && ammSettled(p, 'old', 500), 'older ops of an unlisted record count as taken in');
    for (let i = 0; i < AMM_APPLIED_MAX + 5; i++) p = { ...p, ...ammMarkApplied(p, `t${i}`, 100 + i) };
    ok(p.applied.length === AMM_APPLIED_MAX && ammSettled(p, 't0', 100) && ammSettled(p, `t${AMM_APPLIED_MAX + 4}`, 100 + AMM_APPLIED_MAX + 4) && !ammSettled(p, 'new', 100 + AMM_APPLIED_MAX + 5),
      'a long list keeps its length, and what falls off stays settled');
    ok(!ammSettled({ applied: [{ t: 'a', h: 10 }] }, 'b', 5), 'a reorg\'s new op at an earlier height is still taken');
    const q = ammMarkApplied(ammMarkApplied({}, 'a', 1, { rec: { h: 1 } }), 'b', 2);
    ok(q.applied[0].rec === undefined && q.applied[1].t === 'b', 'only the newest entry carries what a re-read needs');
  }
} else ok(false, 'the repair is exported');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
