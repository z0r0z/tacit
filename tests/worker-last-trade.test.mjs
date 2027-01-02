// The API's last trade and mark price follow the newest real fill. TAC on Bitcoin stood at 999.99 sats with a 1,931-sat fill on its list: the recorder judged a fill against the
// median of the whole history (253 sats, from before the asset repriced), so seven of the nine newest fills were taken for outliers and never became the last trade; and a fill
// recorded late could take the place of a newer one.
//
// Run: `node tests/worker-last-trade.test.mjs`
import { _recordSettledTradeVolume, _newestTrade, _unitSatsFn, _computeMarkPriceFromTrades } from '../worker/src/index.js';

let pass = 0, fail = 0;
const ok = (c, s) => { if (c) { pass++; console.log(`  ok   ${s}`); } else { fail++; console.log(`  FAIL ${s}`); } };
const DAY = 86400, NOW = Math.floor(Date.now() / 1000), AID = 'ab'.repeat(32), NET = 'mainnet';
const LAST = `lasttrade:${NET}:${AID}`;
const kv = (init = {}) => { const m = new Map(Object.entries(init)); return { m, get: async (k, as) => { const v = m.get(k) ?? null; return v != null && as === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { m.set(k, String(v)); }, delete: async (k) => { m.delete(k); }, list: async () => ({ keys: [], list_complete: true }) }; };
let id = 0;
// `unit` sats a token, one token, `ago` seconds ago
const fill = (unit, ago) => ({ txid: (++id).toString(16).padStart(64, '0'), price_sats: unit, amount: '100000000', ts: NOW - ago, fill_count: 1, source: 'sweep-chain' });
// As TAC's list is: hundreds of old fills near 250, then the prices it trades at now, newest first.
const old = Array.from({ length: 200 }, (_, i) => fill(250, (60 + i) * DAY)), dear = Array.from({ length: 20 }, (_, i) => fill(1700, (10 + i) * DAY));
const unit = _unitSatsFn(8);

async function record(fills, { ring = [...dear, ...old] } = {}) {
  const env = { REGISTRY_KV: kv({ [`asset:${NET}:${AID}`]: JSON.stringify({ asset_id: AID, decimals: 8 }) }) };
  for (const t of ring.slice().reverse()) await _recordSettledTradeVolume(env, NET, AID, t);
  for (const t of fills) await _recordSettledTradeVolume(env, NET, AID, t);
  return env.REGISTRY_KV;
}

{ // the recorder
  const real = fill(1931, 2 * DAY), k = await record([fill(1000, 3 * DAY), real]), last = await k.get(LAST, 'json');
  ok(last?.txid === real.txid, `a fill at the price the market trades at now becomes the last trade, whatever the price was months ago (${last?.price_sats})`);
}
{
  const newer = fill(1800, DAY), late = fill(1000, 5 * DAY), k = await record([newer, late]), last = await k.get(LAST, 'json');
  ok(last?.txid === newer.txid, `an older fill recorded late does not take the place of a newer one (${last?.price_sats})`);
  ok([...k.m.values()].some((v) => v.startsWith('[') && v.includes(late.txid)), 'and it is on the list of trades all the same');
}
{
  const good = fill(1800, 2 * DAY), dust = fill(20, DAY), k = await record([good, dust]), last = await k.get(LAST, 'json'), out = await k.get(`${LAST}:outlier`, 'json');
  ok(last?.txid === good.txid && out?.txid === dust.txid, 'a dust print is still kept apart as an outlier');
}
{ // the reads, with the pointer as the old recorder left it
  const stuck = fill(1000, 3 * DAY), real = fill(1931, 2 * DAY), ring = [real, stuck, ...dear, ...old];
  const t = _newestTrade({ pointer: stuck, ring, unitFn: unit, nowSec: NOW }), m = _computeMarkPriceFromTrades({ lastTrade: t, ring, unitFn: unit, nowSec: NOW });
  ok(t?.txid === real.txid && m?.source === 'last_trade' && m.unit === 1931 && m.ts === real.ts, `a pointer left behind is passed over for the newest fill, with no write (mark ${m?.unit})`);
  const shuffled = [stuck, ...dear, real, ...old];
  ok(_newestTrade({ pointer: stuck, ring: shuffled, unitFn: unit, nowSec: NOW })?.txid === real.txid, 'by its time, not by its place on the list');
  const wild = [fill(90000, 60), fill(3, 30), ...ring];
  ok(_newestTrade({ pointer: stuck, ring: wild, unitFn: unit, nowSec: NOW })?.txid === real.txid, 'and one freak print, far above or below, is not it');
  const fresh = fill(1900, 10);
  ok(_newestTrade({ pointer: fresh, ring, unitFn: unit, nowSec: NOW }) === fresh, 'a pointer newer than the list stands');
  ok(_newestTrade({ pointer: null, ring: [], unitFn: unit, nowSec: NOW }) === null && _newestTrade({ pointer: stuck, ring: null, unitFn: unit, nowSec: NOW }) === stuck, 'no trades is no last trade, and a list that could not be read leaves the pointer');
  ok(_newestTrade({ pointer: null, ring: [{ txid: 'x' }, null, { price_sats: 5, amount: 'no', ts: NOW }], unitFn: unit, nowSec: NOW }) === null, 'a broken entry is no trade');
}
console.log(`\n${fail ? `${fail} FAILED, ` : ''}${pass} last-trade checks passed`);
process.exit(fail ? 1 : 0);
