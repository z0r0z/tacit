// A Bitcoin pool op that confirms after the pool has moved is decided as reflection decides it (fold_lp_add / fold_lp_remove): a stale or expired add
// is refunded, an add the pool can pay more for mints what the pool computes, and the notes the pool minted can be spent. The add is the mainnet one.
//
// Run: node tests/amm-stale-lp-worker.test.mjs

import { readFileSync } from 'node:fs';
import * as secp from '@noble/secp256k1';

const W = await import('../worker/src/index.js');
W.AMM_HELD_POOLS?.clear();   // these sections replay the pool's own blocks with no pool held
if (W.AMM_MAINNET_FOLLOW) W.AMM_MAINNET_FOLLOW.all = false;
const { scanForEtches, ammPoolGet, ammPoolPut, ammPairAppend, ammOpAcceptedGet, ammLpRefundGet, ammCollectAssetInputs } = W;
const C = JSON.parse(readFileSync(new URL('./fixtures/amm-reread-mainnet.json', import.meta.url), 'utf8')).add;

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };
const state = (p) => `${p.reserve_a}/${p.reserve_b}/${p.lp_total_shares}`;
const DA = 50000n, DB = 5796809n, DECLARED = 536128n;

// The block holding the add, read at height `h` (later than it was mined, for the expiry case).
function setup(pool, h = C.h) {
  const m = new Map();
  const kv = {
    async get(k, t) { if (!m.has(k)) return null; const v = m.get(k); return (t === 'json' || t?.type === 'json') ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
  };
  const extra = {};
  globalThis.fetch = async (input) => {
    const path = String(input?.url ?? input).replace('https://esplora.test/api', '');
    if (path === '/blocks/tip/height') return new Response(String(h));
    if (path === `/block-height/${h}`) return new Response(C.blockHash);
    if (path === `/block/${C.blockHash}/raw`) return new Response(Buffer.from(C.miniBlock, 'hex'));
    const g = extra[path] || C.got[path];
    return g ? new Response(g.body, { status: g.status }) : new Response('not found', { status: 404 });
  };
  const env = { REGISTRY_KV: kv, MAINNET_API: 'https://esplora.test/api' };
  const P = C.pool.pool_id;
  const rewind = () => kv.put('meta:last_scanned:mainnet', String(h - 1));
  return {
    env, kv, rewind, extra,
    seed: async () => { await ammPoolPut(env, 'mainnet', P, { ...C.pool, ...pool }); await ammPairAppend(env, 'mainnet', C.pool.asset_a, C.pool.asset_b, P); await rewind(); },
    scan: () => scanForEtches(env, 'mainnet'),
    pool: () => ammPoolGet(env, 'mainnet', P),
    accepted: () => ammOpAcceptedGet(env, 'mainnet', C.txid),
    refund: () => ammLpRefundGet(env, 'mainnet', C.txid),
  };
}
const TX = readFileSync(new URL('./fixtures/amm-add-tx-79f7.json', import.meta.url), 'utf8');
const resolve = async (t, vouts) => {
  t.extra[`/tx/${C.txid}`] = { status: 200, body: TX };
  const m = await ammCollectAssetInputs(t.env, { vin: [{}, ...vouts.map((vout) => ({ txid: C.txid, vout }))] }, 'mainnet', 1);
  return [...m].flatMap(([asset, e]) => e.inputs.map((x, i) => ({ asset, vout: x.vout, c: Buffer.from(e.commitments[i]).toString('hex') })));
};

console.log('as signed');
{
  const t = setup({});
  await t.seed(); await t.scan();
  const p = await t.pool(), rec = await t.accepted();
  const got = await resolve(t, [0, 1, 2]);
  ok(got.length === 1 && got[0].vout === 0 && got[0].asset === C.pool.lp_asset_id && got[0].c === rec.outputs[0].commitment, 'a later op resolves the share note, and nothing at the unused refund outputs', JSON.stringify(got));
  // a record from before outputs were kept
  await t.kv.put(`ammopok:mainnet:${C.txid}`, JSON.stringify({ h: C.h, op: 'lp_add', pool_id: C.pool.pool_id }));
  const old = await resolve(t, [0]);
  ok(old.length === 1 && old[0].c === got[0].c, 'and the same note from a record that keeps no outputs', JSON.stringify(old));
  ok(state(p) === state(C.after) && rec?.outputs?.length === 1 && rec.outputs[0].amount === String(DECLARED) && !(await t.refund()), 'the add is taken and its record says what it minted', `${state(p)} ${JSON.stringify(rec)}`);
}

console.log('a swap got in first');
{
  // the pool's ratio moved: fewer shares than the add signed for
  const moved = { reserve_a: String(BigInt(C.pool.reserve_a) * 11n / 10n) };
  const t = setup(moved);
  await t.seed(); const before = state(await t.pool()); await t.scan();
  const rf = await t.refund();
  ok(state(await t.pool()) === before && !(await t.accepted()), 'the add is not taken: the pool is unchanged and there is no accepted record', state(await t.pool()));
  ok(rf && rf.op === 'lp_add_refund' && rf.outputs.map((o) => `${o.vout}:${o.amount}`).join() === `1:${DA},2:${DB}` && rf.outputs[0].asset_id === C.pool.asset_a && rf.outputs[1].asset_id === C.pool.asset_b,
    'both tokens are recorded as returned at outputs 1 and 2', JSON.stringify(rf));
  const got = await resolve(t, [0, 1, 2]);
  ok(got.map((x) => `${x.vout}:${x.asset}:${x.c}`).sort().join() === rf.outputs.map((o) => `${o.vout}:${o.asset_id}:${o.commitment}`).sort().join(), 'a later op resolves the two returned notes, and no share', JSON.stringify(got));
  // the same block read again, by when the pool has moved back: the decision stands
  await ammPoolPut(t.env, 'mainnet', C.pool.pool_id, { ...C.pool }); await t.rewind(); await t.scan();
  ok(state(await t.pool()) === state(C.pool) && !(await t.accepted()), 'reading the block again does not take an add it already returned', state(await t.pool()));
}

console.log('the pool can pay more than was signed for');
{
  const t = setup({ lp_total_shares: String(BigInt(C.pool.lp_total_shares) + 1000n) });
  await t.seed(); await t.scan();
  const p = await t.pool(), rec = await t.accepted();
  const S = BigInt(C.pool.lp_total_shares) + 1000n, a = DA * S / BigInt(C.pool.reserve_a), b = DB * S / BigInt(C.pool.reserve_b), minted = a < b ? a : b;
  ok(minted > DECLARED && BigInt(p.lp_total_shares) === S + minted && BigInt(p.reserve_a) === BigInt(C.pool.reserve_a) + DA, 'it is taken, minting what the pool computes', `${state(p)} want +${minted}`);
  ok(rec?.outputs?.[0]?.amount === String(minted), 'and the record carries that share count', JSON.stringify(rec?.outputs));
}

console.log('it confirmed after it expired');
{
  const t = setup({}, C.h + 1000);
  await t.seed(); await t.scan();
  ok(state(await t.pool()) === state(C.pool) && !(await t.accepted()) && (await t.refund())?.outputs?.length === 2, 'it is returned, not taken', state(await t.pool()));
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
