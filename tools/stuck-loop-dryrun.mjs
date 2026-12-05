// Read-only PR evidence for the stuck-TAC loop. It fetches public book data, uses synthetic notes,
// supplies no keys, and proves dry mode never reaches a send adapter.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildBook } from '../dapp/btc-book.js';
import { makeStuckLoop, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';

const TAC = 100_000_000n;
const clean = (x) => String(x || '').replace(/^0x/, '').toLowerCase();
const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const kind = value('--book') || 'live';
const saveRaw = value('--save');
if (!['live', 'clearing'].includes(kind)) throw new Error('--book must be live or clearing');

const example = JSON.parse(readFileSync(new URL('../fastbridge-lp/config.example.json', import.meta.url), 'utf8'));
const exampleCfg = stuckLoopConfig(example, { FB_LP_STUCK_LOOP: 'dry' });
const assetId = clean(example.btcAsset);
const network = example.network || 'mainnet';
const root = exampleCfg.bookBase.replace(/\/$/, '');
const nowSec = Math.floor(Date.now() / 1000);

const getJson = async (path) => {
  const url = `${root}${path}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return { url, body };
};

async function liveInput() {
  const [sales, bids, market] = await Promise.all([
    getJson(`/assets/${assetId}/preauth-sales?network=${encodeURIComponent(network)}&view=book`),
    getJson(`/assets/${assetId}/bid-intents?network=${encodeURIComponent(network)}`),
    getJson(`/market?network=${encodeURIComponent(network)}`).catch((error) => ({ url: `${root}/market?network=${network}`, body: { listings: [], capture_error: error.message } })),
  ]);
  const salesRows = Array.isArray(sales.body) ? sales.body : sales.body?.sales || sales.body?.listings || [];
  const bidRows = Array.isArray(bids.body) ? bids.body : bids.body?.intents || bids.body?.bids || [];
  const intents = (market.body?.listings || []).filter((x) => x?.kind === 'intent' && clean(x.asset_id) === assetId);
  const active = (x) => !x.expired && Number(x.expiry || 0) > nowSec + 60;
  const compactSales = salesRows.filter(active).map((x) => ({ sale_id: x.sale_id, seller_pubkey: x.seller_pubkey, asset_id: clean(x.asset_id || assetId), min_price_sats: x.min_price_sats, expiry: x.expiry, created_at: x.created_at, expired: !!x.expired, asset_opening: { amount: x.asset_opening?.amount } }));
  const compactBids = bidRows.filter(active).map((x) => ({ bid_id: x.bid_id, buyer_pubkey: x.buyer_pubkey, asset_id: clean(x.asset_id || assetId), amount: x.amount, price_sats: x.price_sats, expiry: x.expiry, created_at: x.created_at, min_fill_amount: x.min_fill_amount, remaining_amount: x.remaining_amount, state: x.state, watchtower: x.watchtower, ...(x.claim ? { claim: { expires_at: x.claim.expires_at } } : {}) }));
  const compactIntents = intents.filter(active).map((x) => ({ intent_id: x.intent_id, maker_pubkey: x.maker_pubkey, asset_id: clean(x.asset_id), amount: x.amount, price_sats: x.price_sats, expiry: x.expiry, created_at: x.created_at, min_take_amount: x.min_take_amount, remaining_amount: x.remaining_amount, intended_buyer_h160: x.intended_buyer_h160, recipient_pubkey: x.recipient_pubkey, fulfilment_pending: x.fulfilment_pending, ...(x.claim ? { claim: { expires_at: x.claim.expires_at } } : {}), kind: 'intent' }));
  const raw = { captured_at: nowSec, asset_id: assetId, network, source_urls: [sales.url, bids.url, market.url], source_counts: { preauth_sales: salesRows.length, bid_intents: bidRows.length, market_asset_intents: intents.length }, active_orders_used: { preauth_sales: compactSales, bid_intents: compactBids, market_intents: compactIntents } };
  if (saveRaw) { const out = resolve(saveRaw); mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(raw) + '\n'); }
  return { raw, book: buildBook({ assetId, decimals: 8, nowSec, listings: [...compactSales.map((x) => ({ ...x, kind: 'preauth' })), ...compactIntents], bids: compactBids }) };
}

const bid = (amount = 100n * TAC, unit = exampleCfg.floorUnit + 20) => ({ id: 'synthetic-clearing-bid', mine: false, auto: true, kind: 'preauth', unit, amount, priceSats: Number(amount / TAC) * unit, fullAmount: amount, raw: { bid_id: 'synthetic-clearing-bid' } });
const ask = (amount = 500n * TAC, unit = exampleCfg.floorUnit - 10) => ({ id: 'synthetic-clearing-ask', mine: false, instant: true, whole: false, kind: 'preauth', unit, amount, sats: Number(amount / TAC) * unit, fullAmount: amount, fullSats: Number(amount / TAC) * unit, minTake: 1n * TAC, raw: { sale_id: 'synthetic-clearing-ask' } });
const clearingInput = () => {
  const bids = [bid()], asks = [ask()];
  return { raw: { synthetic: true, reason: 'bid at floorUnit and ask within maxBuyUnit', floorUnit: exampleCfg.floorUnit, bids, asks }, book: { decimals: 8, bids, asks, bestBid: bids[0].unit, bestAsk: asks[0].unit } };
};

const input = kind === 'live' ? await liveInput() : clearingInput();
const note = (label, verdict, amountTac = 100) => ({ label, txid: label.charCodeAt(0).toString(16).padStart(2, '0').repeat(32), vout: 0, amount: BigInt(amountTac) * TAC, verdict, synthetic: true });
const sellNote = note('sell-candidate', { cls: 'too long' });
const listNote = note('list-candidate', { cls: 'too long' });
const cleanNote = note('bridge-home-candidate', { cls: 'bridgeable' });
let sendCalls = 0;
async function run(cfg, label) {
  const withoutBids = { ...input.book, bids: [], bestBid: null };
  const eligibleAsk = input.book.asks.find((x) => !x.mine && x.unit <= cfg.maxBuyUnit);
  const proceedsSats = Math.max(Math.floor(cfg.floorUnit * 100), Number(eligibleAsk?.sats || 0));
  const scenarios = [
    { label: 'sell candidate', notes: [sellNote], book: input.book, state: {} },
    { label: 'list fallback', notes: [listNote], book: withoutBids, state: {}, reason: 'same asks; bids withheld to exercise listing fallback' },
    { label: 'expired listing', notes: [], book: input.book, state: { open: [{ id: 'synthetic-expired-listing', at: nowSec - cfg.listingTtlSecs - 1, amount: String(100n * TAC) }] } },
    { label: `sale proceeds (${proceedsSats} sats)`, notes: [], book: input.book, state: { proceedsSats } },
    { label: 'clean note', notes: [cleanNote], book: input.book, state: {} },
  ];
  const rows = [];
  for (const scenario of scenarios) {
    let state = structuredClone(scenario.state);
    const alerts = [];
    const forbidden = async () => { sendCalls++; throw new Error('dry run reached a send adapter'); };
    const loop = makeStuckLoop({ cfg, load: async () => state, save: async (next) => { state = structuredClone(next); }, notes: async () => scenario.notes, verdicts: async () => ({}), book: async () => scenario.book, sell: forbidden, list: forbidden, cancel: forbidden, buy: forbidden, bridgeHome: forbidden, now: () => nowSec, alert: (event) => alerts.push(event) });
    const result = await loop.step(), plan = result.plan || {};
    const amount = plan.note?.amount == null ? null : Number(BigInt(plan.note.amount)) / Number(TAC);
    rows.push({ input: scenario.label, action: plan.action || result.did, price_unit_sats_per_tac: plan.plan?.fills?.[0]?.bid?.unit ?? plan.plan?.fills?.[0]?.ask?.unit ?? plan.unit ?? null, size_tac: amount ?? (plan.plan?.amount == null ? null : Number(BigInt(plan.plan.amount)) / Number(TAC)), recovered_bps: plan.recovery?.bps ?? (/recovery (\d+) bps/.exec(plan.why || '')?.[1] ? Number(/recovery (\d+) bps/.exec(plan.why)[1]) : null), reason: scenario.reason || plan.why || alerts[0]?.msg || `would ${plan.action || result.did}` });
  }
  return { label, limits: { floorUnit: cfg.floorUnit, maxBuyUnit: cfg.maxBuyUnit, minRecoverBps: cfg.minRecoverBps }, rows };
}

const autoBids = input.book.bids.filter((x) => x.auto && !x.mine);
const usableAsks = input.book.asks.filter((x) => !x.mine);
const actionableBestBid = autoBids[0]?.unit ?? null, actionableBestAsk = usableAsks[0]?.unit ?? null;
const mid = actionableBestBid != null && actionableBestAsk != null ? (actionableBestBid + actionableBestAsk) / 2 : null;
const calibratedCfg = kind === 'live' && actionableBestBid != null && actionableBestAsk != null
  ? stuckLoopConfig({ ...example, stuckLoop: { ...example.stuckLoop, floorUnit: Number((actionableBestBid * 0.95).toFixed(6)), maxBuyUnit: Number((actionableBestAsk * 1.03).toFixed(6)) } }, { FB_LP_STUCK_LOOP: 'dry' })
  : exampleCfg;
const runs = [await run(calibratedCfg, kind === 'live' ? 'live-calibrated' : 'clearing-example')];
if (kind === 'live') runs.push(await run(exampleCfg, 'live-example-limits'));
if (sendCalls !== 0) throw new Error(`dry-run safety failure: ${sendCalls} send adapter calls`);
console.log(JSON.stringify({ book: kind, captured_at: nowSec, asset_id: assetId, safety: { send_adapter_calls: sendCalls, key_reads: 0, transactions: 0 }, market: { all_bids: input.book.bids.length, auto_bids: autoBids.length, asks: input.book.asks.length, generic_best_bid: input.book.bestBid, actionable_best_bid: actionableBestBid, actionable_best_ask: actionableBestAsk, actionable_mid: mid, crossed: actionableBestBid != null && actionableBestAsk != null && actionableBestBid > actionableBestAsk, excluded: input.book.excluded }, runs }, null, 2));
