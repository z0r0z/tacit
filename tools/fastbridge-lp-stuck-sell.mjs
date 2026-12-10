#!/usr/bin/env node
// Puts the fast bridge provider's stuck Bitcoin TAC back to work: the notes the regular bridge cannot carry home (out of the Bitcoin shielded pool, or a history
// longer than the burn's proof folds) are listed on the Bitcoin order book at a price never under the floor in the config, and what they fetch, and only
// that, buys TAC on the same book that the bridge's own trace says it can carry. Those notes are added to the inventory that tools/fastbridge-lp-bridge-home.mjs
// reads, which brings them to the pool. The rules are tools/fastbridge-lp-stuck-sell-rules.mjs; docs/STUCK-TAC-SELL.md says what it does and assumes.
//
//   FB_LP_KEY=$(security find-generic-password -s tacit-fastbridge-lp -w) \
//   EXPECT_ADDRESS=bc1q8c9uen node --no-experimental-global-navigator tools/fastbridge-lp-stuck-sell.mjs <mode> [options]
//
//   plan     (default) what it would list, lower and buy now: reads the chain and the book, signs nothing
//   tick     one look: settles what was taken, then (with --send) lists, lowers, and buys at most one ask. --watch keeps going every --every minutes
//   status   what is listed, sold and bought, from the state file alone
//   resolve  <sale id> bought <reveal txid> | nothing | lost     settles by hand a buy that did not finish (buying is held until then)
//
//   --config FILE     a JSON file with a `stuckSell` block (fastbridge-lp/config.stuck-sell.example.json). Nothing is signed without a floor in it
//   --send            sign, publish and buy. Without it nothing leaves the tool
//   --inventory FILE  tools/fastbridge-lp-inventory.mjs's results (default $TMPDIR/fastbridge-lp-inventory.json): the class of each note comes from there
//   --home DIR        where it keeps its state (default ~/.tacit-lp-stuck-sell)
//   --network NAME    mainnet (default) or signet, to try the selling on a test asset of one's own first. On signet nothing is bought: the bridge's
//                     trace that buying rests on reads mainnet only
//   --asset HEX       the asset whose notes are sold (default TAC); on mainnet only TAC
//   EXPECT_ADDRESS    refuse to run unless the key's Bitcoin address starts with this (a wrong key moves nothing)
//
// The key is read from the environment and never printed. Node 22, from the repository root.

import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stuckSellConfig, makeStuckSeller, newState, resolveBuy, exposureOf, budgetOf, fmtTac, classifyTrace, planBuys, perTacOf } from './fastbridge-lp-stuck-sell-rules.mjs';
import { openHeldNote } from '../fastbridge-lp/lib/note-open.mjs';

export const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
export const API = 'https://api.tacit.finance';
// the explorers the chain is read from, by network
export const EXPLORERS = {
  mainnet: ['https://mempool.bitaroo.net/api', 'https://mempool.emzy.de/api', 'https://blockstream.info/api'],
  signet: ['https://mempool.space/signet/api', 'https://blockstream.info/signet/api'],
};

// The `stuckSell` block of a config file (or the file itself when it is only that block)
export function readConfigFile(path) {
  if (!path) return stuckSellConfig({});
  const j = JSON.parse(readFileSync(path, 'utf8'));
  return stuckSellConfig(j && typeof j.stuckSell === 'object' ? j.stuckSell : j);
}
// A JSON file written whole or not at all
export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, path);
}
// Adds a bought note to the inventory as one the bridge can carry, once (the bridge-home tool takes its candidates from there)
export function addToInventory(path, rec) {
  const inv = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
  if (inv.some((r) => r.txid === rec.txid && Number(r.vout) === Number(rec.vout))) return false;
  inv.push(rec);
  writeJsonAtomic(path, inv);
  return true;
}
// What publishPreauthSale is given for a note this tool opened: the note as the chain has it (its output's value is signed over), its opening, and the price
export function publishArgs({ note, opened, priceSats, expiry, assetIdHex = TAC }) {
  if (!Number.isInteger(priceSats) || priceSats < 546) throw new Error('a price must be whole sats, at least dust');
  return {
    utxoTxid: note.txid, utxoVout: note.vout, minPriceSats: priceSats, expiry,
    preResolvedTarget: { utxo: { txid: note.txid, vout: note.vout, value: opened.value }, amount: opened.amount, blinding: opened.blinding, ticker: assetIdHex === TAC ? 'TAC' : 'TEST', decimals: 8 }, preResolvedAssetIdHex: assetIdHex,
  };
}
export function parseArgs(argv) {
  const args = argv.slice();
  const mode = ['plan', 'tick', 'status', 'resolve'].includes(args[0]) ? args[0] : 'plan';
  const flag = (n, d = null) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] != null ? args[i + 1] : d; };
  const o = {
    mode, send: args.includes('--send'), watch: args.includes('--watch'), every: Number(flag('--every', 15)),
    config: flag('--config'), home: resolve(flag('--home', join(homedir(), '.tacit-lp-stuck-sell'))),
    inventory: resolve(flag('--inventory', join(tmpdir(), 'fastbridge-lp-inventory.json'))), rest: mode === 'resolve' ? args.slice(1, 4) : [],
    network: flag('--network', 'mainnet'), asset: String(flag('--asset', TAC)).toLowerCase(),
  };
  if (!EXPLORERS[o.network]) throw new Error('--network is mainnet or signet');
  if (!/^[0-9a-f]{64}$/.test(o.asset)) throw new Error('--asset is an asset id: 64 hex characters');
  if (o.network === 'mainnet' && o.asset !== TAC) throw new Error('on mainnet this sells TAC only');
  if (!(o.every >= 5 && o.every <= 24 * 60)) throw new Error('--every must be 5 to 1440 minutes');
  if (o.send && mode !== 'tick') throw new Error('--send goes with tick only');
  if (o.send && !o.config) throw new Error('--send needs --config: the floor it never sells under is read from there');
  return o;
}

function printPlan(did, cfg) {
  const p = did.plan || { actions: [], skipped: [] };
  console.log(`book: the lowest other ask of ${fmtTac(cfg.minRefUnits)} TAC or more is ${p.ref == null ? 'none' : p.ref + ' sats for one TAC'}; floor ${cfg.floorSatsPerTac ?? 'NOT SET'}`);
  for (const a of p.actions) console.log(`  ${a.kind.padEnd(9)} ${a.note.txid.slice(0, 10)}…:${a.note.vout} ${fmtTac(a.note.amount).padStart(12)} TAC  ${a.note.cls.padEnd(18)} at ${a.satsPerTac} sats/TAC = ${a.priceSats} sats${a.was ? ` (was ${a.was})` : ''}`);
  const why = {}; for (const s of p.skipped) why[s.why] = (why[s.why] || 0) + 1;
  for (const [w, n] of Object.entries(why)) console.log(`  left alone: ${n} — ${w}`);
  if (did.buys) console.log(`buying: ${cfg.canBuy ? `${did.buys.candidates} asks at or under ${cfg.buy.ceilingSatsPerTac} sats/TAC within a budget of ${did.buys.budget} sats` : 'off'}`);
}
function printStatus(state) {
  const by = {}; for (const e of Object.values(state.notes)) { const b = (by[e.status] ||= { n: 0, u: 0n }); b.n++; b.u += BigInt(e.amount); }
  console.log(Object.entries(by).map(([k, b]) => `${b.n} ${k} (${fmtTac(b.u)} TAC)`).join(', ') || 'nothing listed yet');
  const ex = exposureOf(state);
  console.log(`on offer: ${fmtTac(ex.units)} TAC, which brings at least ${ex.sats} sats if all of it is taken; sold for ${state.proceedsSats} sats; spent on buys ${state.spentSats}; budget ${budgetOf(state)}`);
  for (const e of Object.values(state.notes)) console.log(`  ${e.status.padEnd(6)} ${e.txid.slice(0, 10)}…:${e.vout} ${fmtTac(e.amount).padStart(12)} TAC  lowest offer ${e.signedLow} sats/TAC${e.soldFor ? `  sold for ${e.soldFor} sats` : ''}${e.why ? `  (${e.why})` : ''}`);
  for (const [id, b] of Object.entries(state.buys || {})) console.log(`  buy ${id.slice(0, 10)}… ${b.stage} ${fmtTac(b.amount)} TAC for ${b.sats} sats${b.tx ? ` tx ${b.tx.slice(0, 10)}…` : ''}${b.error ? `  ! ${b.error.slice(0, 80)}` : ''}`);
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.log(e.message); process.exit(1); }
  const STATE = join(o.home, 'state.json');
  const load = async () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : null);
  const save = async (s) => writeJsonAtomic(STATE, s);
  if (o.mode === 'status') { printStatus((await load()) || newState()); return; }
  let cfg;
  try { cfg = readConfigFile(o.config); } catch (e) { console.log(e.message); process.exit(1); }
  if (o.mode === 'resolve') {
    const [saleId, outcome, tx] = o.rest, state = await load();
    if (!state) { console.log('no state yet'); process.exit(1); }
    const rec = resolveBuy(state, saleId, outcome, { tx, now: Math.floor(Date.now() / 1000) });
    await save(state);
    if (rec) console.log(addToInventory(o.inventory, rec) ? 'resolved; the note is in the inventory for the bridge-home tool' : 'resolved; the note was already in the inventory');
    else console.log('resolved');
    return;
  }
  if (!existsSync(o.inventory)) { console.log(`no inventory at ${o.inventory}: run tools/fastbridge-lp-inventory.mjs first (or point --inventory at its results)`); process.exit(1); }
  if (o.mode === 'tick' && !o.send) console.log('(no --send: this only says what it would do)');
  if (o.network !== 'mainnet' && cfg.canBuy) { console.log(`buying rests on the bridge's trace, which reads mainnet only: on ${o.network} the config must set no buying`); process.exit(1); }
  if (o.send && !cfg.canSell && !cfg.canBuy) { console.log('the config sets no floor and no buying: nothing to do'); process.exit(1); }

  const keyHex = String(process.env.FB_LP_KEY || '').trim().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) { console.log('FB_LP_KEY must be 64 hex characters (set it in the environment)'); process.exit(1); }
  delete process.env.FB_LP_KEY;                                                     // not left in the environment of anything this process starts

  const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { JSDOM } = await import(pathToFileURL(join(REPO, 'tests/_jsdom.mjs')).href);
  const dom = new JSDOM('', { url: 'https://tacit.finance/' });
  const { makeFileStorage } = await import(pathToFileURL(join(REPO, 'fastbridge-lp/lib/storage.mjs')).href);
  const store = makeFileStorage(join(o.home, 'storage.json'));
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: store, location: dom.window.location, __TACIT_NO_INIT__: true, __TACIT_CHAIN_VIA_WORKER__: true });
  if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
  // the wallet asks before a take whose listing it could not check: here that is always no (nothing is spent on a guess)
  globalThis.confirm = dom.window.confirm = () => false; globalThis.prompt = dom.window.prompt = () => null; globalThis.alert = dom.window.alert = () => {};
  store.setItem('tacit-network-v1', o.network);
  const { secp, bytesToHex } = await import(pathToFileURL(join(REPO, 'dapp/vendor/tacit-deps.min.js')).href);
  const T = await import(pathToFileURL(join(REPO, 'dapp/tacit.js')).href);
  const priv = Uint8Array.from(keyHex.match(/../g).map((x) => parseInt(x, 16)));
  T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true);
  const addr = T.wallet.address(), ourPub = bytesToHex(T.wallet.pub), payoutScriptHex = bytesToHex(T.p2wpkhScript(T.wallet.pub));
  if (process.env.EXPECT_ADDRESS && !addr.startsWith(process.env.EXPECT_ADDRESS)) { console.log('the key\'s Bitcoin address is not the one expected: nothing done'); process.exit(1); }
  console.log(`${o.network}${o.asset === TAC ? '' : ` asset ${o.asset.slice(0, 12)}…`}; key's address starts ${addr.slice(0, 10)}…; inventory ${o.inventory}; state ${STATE}`);

  const BASES = EXPLORERS[o.network], ASSET = o.asset;
  let turn = 0;
  const ex = async (path) => {
    for (let pass = 0; pass < 4; pass++) {
      for (let k = 0; k < BASES.length; k++) {
        const b = BASES[(turn + k) % BASES.length];
        try { const r = await fetch(b + path, { signal: AbortSignal.timeout(25000) }); if (r.ok) { turn++; return await r.json(); } if (r.status === 404) return null; } catch { /* the next explorer */ }
        await new Promise((x) => setTimeout(x, 400));
      }
      await new Promise((x) => setTimeout(x, 4000 * (pass + 1)));
    }
    throw new Error('explorers unreachable for ' + path.slice(0, 40));
  };
  const api = async (path) => { const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}network=${o.network}`, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r.json(); };
  const opened = new Map();                                                         // outpoint -> { value, amount, blinding }

  const io = {
    async heldNotes() {
      const inv = JSON.parse(readFileSync(o.inventory, 'utf8'));
      const state = (await load()) || newState();
      // the outpoints the book holds under any other kind of listing are in use (a maker's opening listing or atomic intent)
      const busy = new Map();
      const mark = (rows, kind) => { for (const l of rows || []) { const u = l.asset_utxo || l; if (!l.expired && /^[0-9a-f]{64}$/.test(String(u.txid || ''))) busy.set(`${u.txid}:${Number(u.vout)}`, kind); } };
      try {
        mark((await api(`/assets/${ASSET}/listings`)).listings, 'an opening listing');
        // the intents come in pages: every page is read, or none is listed
        let cursor = null, pages = 0;
        do {
          const j = await api(`/assets/${ASSET}/atomic-intents?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
          mark(j.intents, 'an atomic intent');
          cursor = j.next_cursor || null;
          if (++pages > 40) throw new Error('more than 40 pages of intents');
        } while (cursor);
      } catch (e) { throw new Error(`the book's other listings could not be read, so no note is listed on a guess (${e.message})`); }
      const want = inv.filter((r) => cfg.classes.includes(r.cls) || state.notes[`${r.txid}:${r.vout}`]);
      const out = [];
      for (const r of want) {
        const k = `${r.txid}:${Number(r.vout)}`;
        const os = await ex(`/tx/${r.txid}/outspend/${r.vout}`);
        if (!os || os.spent) continue;
        let got = opened.get(k);
        if (!got) {
          const tx = await ex('/tx/' + r.txid);
          if (!tx || !(tx.status && tx.status.confirmed)) continue;
          const n = openHeldNote(T, { priv, pub: T.wallet.pub, tx, vout: Number(r.vout) });
          if (n.why) { console.log(`  ${k.slice(0, 12)}…: not opened (${n.why})`); continue; }
          if (n.amount !== BigInt(r.amount)) { console.log(`  ${k.slice(0, 12)}…: opens to a different amount than the inventory says; left alone`); continue; }
          got = { value: tx.vout[Number(r.vout)].value, amount: n.amount, blinding: n.blinding };
          opened.set(k, got);
        }
        out.push({ txid: r.txid, vout: Number(r.vout), amount: got.amount, cls: r.cls, ...(busy.has(k) ? { busy: busy.get(k) } : {}) });
      }
      return out;
    },
    async sales() { return (await api(`/assets/${ASSET}/preauth-sales`)).sales || []; },
    outspend: (txid, vout) => ex(`/tx/${txid}/outspend/${vout}`),
    fetchTx: (txid) => ex('/tx/' + txid),
    async publish({ note, priceSats, expiry }) {
      const got = opened.get(`${note.txid}:${note.vout}`);
      if (!got) throw new Error('the note was not opened this run');
      const r = await T.publishPreauthSale(publishArgs({ note, opened: got, priceSats, expiry, assetIdHex: ASSET }));
      return r.sale_id;
    },
    cancel: (saleIdHex) => T.cancelPreauthSale({ assetIdHex: ASSET, saleIdHex }),
    async trace(note) {
      for (let a = 0; a < 8; a++) {
        let r;
        try { r = await fetch(`${API}/reflection/burndep/trace`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note, assetId: ASSET, maxDepth: 256 }), signal: AbortSignal.timeout(120000) }); }
        catch { return null; }
        const j = await r.json().catch(() => ({}));
        const c = classifyTrace(r.status, j);
        if (c) return c;
        await new Promise((x) => setTimeout(x, Math.min(60, Math.max(2, Number(j.retryAfter) || 5)) * 1000));
      }
      return null;
    },
    take: (sale) => T.takePreauthSale({ assetIdHex: ASSET, saleIdHex: sale.sale_id, sale }),
    addBridgeable: async (rec) => addToInventory(o.inventory, rec),
  };
  const logLine = (x) => console.log(`${new Date().toISOString()} ${x.level} ${x.msg}${Object.keys(x).length > 2 ? ' ' + JSON.stringify(Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'level' && k !== 'msg'))) : ''}`);
  const seller = makeStuckSeller({ cfg, io, ourPub, payoutScriptHex, load, save, log: logLine, alert: logLine });
  do {
    try {
      const did = await seller.tick({ send: o.mode === 'tick' && o.send });
      printPlan(did, cfg);
      if (o.mode === 'plan' && cfg.canBuy) {
        const pb = planBuys({ sales: await io.sales(), ourPub, state: (await load()) || newState(), cfg, now: Math.floor(Date.now() / 1000) });
        for (const s of pb.asks.slice(0, 5)) console.log(`  could buy ${fmtTac(s.asset_opening.amount)} TAC at ${perTacOf(s)} sats/TAC (${s.min_price_sats} sats), once the bridge's trace says it can carry it`);
      }
    } catch (e) { logLine({ level: 'error', msg: 'stuck-sell: the look stopped', error: String((e && e.message) || e).slice(0, 200) }); if (!o.watch) process.exit(2); }
    if (o.watch) await new Promise((x) => setTimeout(x, o.every * 60_000));
  } while (o.watch);
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
