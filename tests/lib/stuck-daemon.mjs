// The stuck TAC loop's daemon side on the simulated chain, order book and bridge of stuck-chain.mjs, for the tests/fastbridge-lp-stuck-{cycle,retry,live}.test.mjs files:
// people, notes, sales, a provider, and one whole cycle.
// Not covered: the buyer's check of a lot's whole history (the lots are marked as proved), the Ethereum proof (a recorded burn counts as minted) and real fees.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secp } from '../../dapp/vendor/tacit-deps.min.js';
import { makeBtcWallet } from '../../dapp/bitcoin-taproot-wallet.js';
import { useRoute, sim, realNow, sha256, hex, bytes, rev, cat, te, le, addressOf, scripts, chain, view, voutOf, coinsOf, pool, bridge, follow, mine, book, unhandled } from './stuck-chain.mjs';

const TRACE = !!process.env.TRACE, ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b', TAC = 100_000_000n, DUST = 546;

globalThis.__TACIT_WORKER_BASE__ = 'https://api.tacit.finance'; globalThis.__TACIT_CHAIN_VIA_WORKER__ = true;
await import('../../fastbridge-lp/lib/page-imports.mjs');   // as server.mjs does
const { loadTacit } = await import('../../worker-relay/src/lib/btc-pool-transparent.js');
const tacit = await loadTacit('mainnet', { livePool: true });
useRoute((await import('../../dapp/private-route.js')).ROUTE);
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(String(k), String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
delete globalThis.location;
const { makeNodeBtcChain } = await import('../../fastbridge-lp/lib/btc-chain.mjs');
const { makeFileStore, makeMemoryStore } = await import('../../fastbridge-lp/lib/store.mjs');
const { startStuck, openNote } = await import('../../fastbridge-lp/lib/stuck-live.mjs');

// ── people, coins and notes
const person = (name) => { const priv = sha256(te('stuck-cycle/' + name)), { prims } = makeBtcWallet({ priv, hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => {}, fetchFeeRate: async () => 1 }), script = prims.p2wpkhScript(prims.wallet.pub); scripts.set(prims.wallet.address(), hex(script)); addressOf.set(hex(script), prims.wallet.address()); return { name, priv, prims, pub: prims.wallet.pub, script }; };
let serial = 0; const made = (o) => { chain.txs.set(o.txid, { height: chain.tip, fee: 300, ...o }); return o.txid; }, fresh = () => hex(sha256(te('stuck-cycle/tx' + serial++)));
const fund = (who, value) => made({ txid: fresh(), vin: [{ txid: fresh(), vout: 0, witness: ['30'.repeat(71), hex(who.pub)], prevout: { scriptpubkey: hex(who.script), scriptpubkey_type: 'v0_p2wpkh', value } }], vout: [voutOf({ value, script: who.script })] });
// a note as the provider's own take makes it: a transfer from its key to its key, opened from the chain alone
function note(who, tac, proved = true, from = { txid: fresh(), vout: 0 }) {
  const amount = BigInt(tac) * TAC / 1n, anchor = cat(bytes(rev(from.txid)), le(0, 4)), blinding = tacit.deriveChangeBlinding(who.priv, anchor, 0);
  const payload = tacit.encodeCXferPayload({ assetId: bytes(ASSET), kernelSig: new Uint8Array(64), rangeproof: new Uint8Array(0), outputs: [{ commitment: tacit.pointToBytes(tacit.pedersenCommit(amount, blinding)), encryptedAmount: tacit.encryptAmount(amount, tacit.deriveAmountKeystreamSelf(who.priv, anchor, 0)) }] });
  const txid = made({ txid: fresh(), vin: [{ txid: fresh(), vout: 0, witness: ['00', hex(tacit.encodeEnvelopeScript(who.pub.slice(1), payload)), '00'] }, { ...from, witness: ['30'.repeat(71), hex(who.pub)] }], vout: [voutOf({ value: DUST, script: who.script })] });
  if (proved) tacit.rememberValidated([`${txid}:0`]);
  return { txid, vout: 0, value: DUST, amount, blinding };
}
// the lock a note was taken from, spending what the bridger had: a note of the real pool exit of 2026-11-07, or a plain transfer's
const EXIT = JSON.parse(Object.values(JSON.parse(readFileSync(new URL('../fixtures/pool-exit-tx-2026-11-07.json', import.meta.url), 'utf8')))[0].json);
const lockOf = (kinds) => ({ txid: made({ txid: fresh(), vin: [{ txid: fresh(), vout: 0, witness: ['00', '00', '00'] }, ...kinds.map((k) => ({ txid: k === 'exit' ? made({ txid: fresh(), vin: EXIT.vin, vout: EXIT.vout }) : note(person('bridger'), 1).txid, vout: 0, witness: [] }))], vout: [voutOf({ value: DUST, script: new Uint8Array(34).fill(0x51, 0, 1).fill(0x20, 1, 2) })] }), vout: 0 });
const as = async (who, fn, holds = []) => {
  const was = [tacit.wallet.priv, tacit.wallet.pub]; tacit.wallet.priv = who.priv; tacit.wallet.pub = who.pub;
  const h = new Map([[ASSET, { assetIdHex: ASSET, utxos: holds.map((n) => ({ utxo: { txid: n.txid, vout: n.vout, value: n.value }, amount: n.amount })), balance: 0n, ghosts: [], pending: [], inflated: [], unverified: [] }]]); h.unclassified = new Set();
  tacit._testSetScanHoldingsOverride(() => h);
  try { return await fn(); } finally { tacit._testSetScanHoldingsOverride(null); [tacit.wallet.priv, tacit.wallet.pub] = was; }
};
const sell = (who, n, unit) => as(who, () => tacit.publishPreauthSale({ utxoTxid: n.txid, utxoVout: n.vout, minPriceSats: Number(n.amount * BigInt(unit) / TAC), expiry: Math.floor(Date.now() / 1000) + 25 * 86400, preResolvedAssetIdHex: ASSET, preResolvedTarget: { utxo: { txid: n.txid, vout: n.vout, value: n.value }, amount: n.amount, blinding: n.blinding, ticker: 'TAC', decimals: 8 } }));
const buy = (who, s) => as(who, () => tacit.takePreauthSale({ assetIdHex: ASSET, saleIdHex: s.sale_id, sale: s, _skipApiFailurePrompt: true }));

// ── a provider with notes it took, and the daemon's side of the loop
const settings = { mode: 'on', floor: 1500, ceiling: 2400, start: 1900, maxListedTac: 3000, maxOfferedPerDayTac: 3000, everySecs: 600 };
async function provider(name, { stuck, sats = 60_000, cfg = {}, behind = () => ['exit'] }) {
  const who = person(name), dir = mkdtempSync(join(tmpdir(), 'stuck-')), swaps = makeMemoryStore(), alerts = [], logs = [];
  fund(who, sats);
  const took = stuck.map((tac, i) => note(who, tac, true, lockOf(behind(i))));
  for (const [i, n] of took.entries()) await swaps.put({ id: 'swap' + i, phase: 'done', take: { txid: n.txid } });
  const p = { who, dir, swaps, took, alerts, logs };
  p.start = () => {
    const btc = makeNodeBtcChain({ bases: ['https://mempool.space/api', 'https://blockstream.info/api'], tacit, prims: who.prims, builder: {}, pool, secp, log: () => {} });
    p.loop = startStuck({ C: { btcAsset: '0x' + ASSET, stuck: { ...settings, ...cfg } }, env: {}, tacit, key: who.priv, prims: who.prims, btc, swaps, data: dir, network: 'mainnet', storage: globalThis.localStorage, log: (o) => { logs.push(o); if (TRACE) console.log('   ', name, JSON.stringify(o)); }, alert: (o) => { alerts.push(o); if (TRACE) console.log('    ALERT', name, JSON.stringify(o)); }, every: () => null });
  };
  p.state = async () => makeFileStore(join(dir, 'stuck')).get('loop');
  p.bridges = () => tacit.bridgeUx().list(hex(who.pub));
  p.start();
  return p;
}
const mySales = (p) => [...book.values()].filter((s) => s.seller_pubkey === hex(p.who.pub) && !chain.spends.has(`${s.asset_outpoint.txid}:${s.asset_outpoint.vout}`) && s.expiry > Date.now() / 1000);
async function turn(p, { buyer = null, restart = false } = {}) {
  await p.loop.go();
  if (buyer) { const s = mySales(p).sort((a, b) => a.min_price_sats - b.min_price_sats)[0]; if (s) { tacit.rememberValidated([`${s.asset_outpoint.txid}:${s.asset_outpoint.vout}`]); await buy(buyer, s); buyer.bought = (buyer.bought || 0n) + BigInt(s.asset_opening.amount); } }
  mine(1);
  if (restart) p.start();
}

let n = 0, failed = 0;
const only = process.env.ONLY;
const test = async (name, fn) => { if (only && !new RegExp(only).test(name)) return; const t0 = realNow(); try { await fn(); n++; console.log(`  ok - ${name} (${((realNow() - t0) / 1000).toFixed(1)}s)`); } catch (e) { failed++; console.error(`  FAIL - ${name}\n${e.stack}`); } };

const refuse = (f) => { sim.refuseSend = f; };

const TOTAL = (p) => p.bridges().filter((r) => r.stage === 'minted').reduce((a, r) => a + BigInt(r.source.amount), 0n);
const cycle = async ({ name, route, restart, cfg, before = () => {}, tick = () => {} }) => {
  const seller = person(name + '-seller'), buyer = person(name + '-buyer'); for (let i = 0; i < 8; i++) fund(buyer, 500_000);
  const lot = note(seller, 600), bad = note(seller, 600);
  bridge.verdict.set(`${lot.txid}:0`, 40); if (route === 'followed') follow(lot);
  bridge.verdict.set(`${bad.txid}:0`, 'burndep-live-tracer: ' + 'ab'.repeat(32) + " classified as 'swap_var', which is not a cxfer");
  await sell(seller, bad, 1700); await sell(seller, lot, 1800);
  const p = await provider(name, { stuck: [100, 100, 100, 100, 100, 100, 100], cfg }); before(p, lot);
  for (let i = 0; i < 80 && TOTAL(p) === 0n; i++) {
    const quiet = tick({ p, lot });
    await turn(p, { buyer: i % 2 && !quiet ? buyer : null, restart });
    // the bridge follows a bought note when it followed the lot
    const by = chain.spends.get(`${lot.txid}:0`), t = by && chain.txs.get(by);
    if (route === 'followed' && t?.height != null && !bridge.followed.has(`${by}:0`)) { const r = openNote({ ...tacit, wallet: { priv: p.who.priv, pub: p.who.pub } }, { tx: view(t), vout: 0, asset: ASSET }); if (r) follow(r); }
  }
  if (TRACE) { const r = p.bridges()[0]; console.log('COINS', JSON.stringify(coinsOf(hex(p.who.script)).map((u) => [u.txid.slice(0, 8), u.vout, u.value, u.status.confirmed, tacit.bridgeUx().isReserved(u.txid, u.vout)])), 'MIG', r?.migrate?.commitTxid?.slice(0, 8), r?.migrate?.revealTxid?.slice(0, 8)); for (const t of chain.txs.values()) if (t.hex && t.vin.some((i) => i.prevout.scriptpubkey === hex(p.who.script))) console.log('TX', t.txid.slice(0, 8), t.height, 'in', t.vin.map((i) => `${i.txid.slice(0, 8)}:${i.vout}=${i.prevout.value}`).join(' '), 'out', t.vout.map((o) => `${o.scriptpubkey.slice(0, 8)}=${o.value}`).join(' '), 'fee', t.fee); }
  return { p, buyer, lot, bad };
};

const done = () => {
  if (unhandled.size && TRACE) console.log('  not simulated:', [...unhandled].join(', '));
  if (TRACE) console.log('peak MB', Math.round(process.resourceUsage().maxRSS / 1024));
  console.log(`\n${n} passed, ${failed} failed`);
  process.exit(failed || !n ? 1 : 0);   // (nothing run is not a pass)
};

export { ASSET, TAC, tacit, person, note, fund, sell, settings, provider, mySales, turn, test, refuse, TOTAL, cycle, startStuck, makeNodeBtcChain, makeMemoryStore, done };
