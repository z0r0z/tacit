// The stuck TAC loop (lib/stuck.mjs) in the daemon: what it reads and sends, made from what server.mjs holds and the page's own order-book and bridge code.
// Its notes are found from the provider's own records (the takes of its finished swaps, and what the loop bought), each read by its transaction: the
// provider's address is never listed, which explorers refuse once it has had many outputs.
import { resolve } from 'node:path';
import { makeFileStore, makeMemoryStore } from './store.mjs';
import { busyOutpoints, takeTxids } from './recycle.mjs';
import { stuckConfig, makeStuckLoop, keyOf, worstBps } from './stuck.mjs';
import { checkNote, review, begin, planSet, burnMaxRate, PLAN_KEY } from '../../dapp/bridge-in.js';
import { stepIn, IN_DONE, IN_HELD } from '../../dapp/bridge-tick.js';

const lc = (h) => String(h || '').replace(/^0x/, '').toLowerCase();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const isTxid = (t) => /^[0-9a-f]{64}$/.test(t);
const READS = 40, POOL_EXIT = 0x6d;

// A note paid to the key, opened from its transaction: a transfer (0x22, 0x23), or a purchase on the order book (0x26, 0x3c), which is made the same way
export function openNote(tacit, { tx, vout, asset }) {
  const env = tacit.txOutputEnvelope(tx), d = env && ({ 0x22: tacit.decodeCXferBppPayload, 0x23: tacit.decodeCXferPayload, 0x26: tacit.decodeAxferPayload, 0x3c: tacit.decodeAxferBppPayload })[env.opcode]?.(env.payload);
  const out = d?.outputs[vout], from = tx.vin?.[1];
  if (!out || !from || hex(d.assetId) !== asset) return null;
  const anchorBytes = new Uint8Array(36); anchorBytes.set(bytes(from.txid).reverse()); new DataView(anchorBytes.buffer).setUint32(32, from.vout >>> 0, true);
  const o = tacit.openTransferOutput({ priv: tacit.wallet.priv, pub: tacit.wallet.pub, senderPubHex: tacit.firstInputSenderKey(from), anchorBytes, vout, ct: out.encryptedAmount, commitment: out.commitment });
  return o && o.amount > 0n ? { txid: lc(tx.txid), vout, value: Number(tx.vout[vout].value), amount: BigInt(o.amount), blinding: BigInt(o.blinding), height: tx.status.block_height } : null;
}

export function makeStuckIo({ cfg, asset, tacit, key, pub, script, btc, swaps, kv, api, network, storage, maxFee = 20, fetchImpl = (...a) => fetch(...a), now = () => Math.floor(Date.now() / 1000) }) {
  const me = hex(pub), held = new Map(), raw = new Map(), odd = new Set();
  let gone = null, turn = 0, busy = new Set();
  const wallet = () => { tacit.wallet.priv = key; tacit.wallet.pub = pub; };
  const unsent = (m) => Object.assign(new Error(m), { unsent: true });
  // The wallet tells its notes from its plain coins by a scan of the whole address, which is too slow for a provider's (tools/fastbridge-lp-bridge-home.mjs).
  // While this sends, it is told the notes this holds; an output of note size is kept out of fees by the wallet's own dust rule.
  const paying = async (fn) => {
    wallet();
    const known = new Map([[asset, { assetIdHex: asset, utxos: [...held.values()].map((n) => ({ utxo: { txid: n.txid, vout: n.vout, value: n.value }, amount: n.amount })), balance: 0n, ghosts: [], pending: [], inflated: [], unverified: [] }]]);
    known.unclassified = new Set();
    tacit._testSetScanHoldingsOverride(() => known);
    try { return await fn(); } finally { tacit._testSetScanHoldingsOverride(null); }
  };
  async function look(txid) {
    const tx = await btc.fetchTx(txid);
    if (!tx?.status?.confirmed) return;
    let left = false;
    for (const [vout, o] of tx.vout.entries()) {
      if (lc(o.scriptpubkey) !== script) continue;
      const k = `${txid}:${vout}`, n = held.get(k) || openNote(tacit, { tx, vout, asset });
      if (!n) continue;
      if (await btc.outspend(txid, vout)) held.delete(k); else { held.set(k, n); left = true; }
    }
    if (!left) gone.add(txid);
  }
  async function notes(bought = []) {
    wallet();
    gone ||= new Set((await kv.get('gone'))?.txids || []);
    const recs = await swaps.list(), had = gone.size;
    busy = busyOutpoints(recs);
    const all = [...new Set([...bought, ...takeTxids(recs), ...[...held.values()].map((n) => n.txid)].map(lc))].filter((t) => isTxid(t) && !gone.has(t));
    for (let i = 0; i < Math.min(READS, all.length); i++) await look(all[(turn + i) % all.length]);
    turn = all.length ? (turn + READS) % all.length : 0;
    if (gone.size !== had) await kv.put({ id: 'gone', txids: [...gone] });
    return [...held.values()];
  }
  // What a note this holds is, told here and asked of no one: the bridge's whole public list of the notes its proof follows is read and looked through, so the
  // service is not told which note it is. One the list does not have is a pool exit's when the lock it was taken from spent one: the daemon read those same
  // transactions, from the same explorers, when it took the lock. For any other the list cannot say whether the bridge would carry it: 'untracked'.
  async function own(note) {
    const n = held.get(keyOf(note));
    if (!n) return null;
    const is = (await tacit.bridgeUx().noteTracking([n])).get(keyOf(n));
    if (is === 'tracked') return { cls: 'clean', hops: 0 };
    if (is === 'bound') return { cls: 'other', hops: null };
    if (is !== 'untracked') return null;   // newer than the proof: looked at again later
    const read = async (txid) => { const tx = await btc.fetchTx(txid); if (!tx) throw new Error('a transaction behind a held note could not be read'); return tx; };
    const lock = await read((await read(n.txid)).vin[1].txid);
    for (const i of lock.vin.slice(1)) if (tacit.txOutputEnvelope(await read(i.txid))?.opcode === POOL_EXIT) return { cls: 'pool', hops: null };
    return { cls: 'untracked', hops: null };
  }
  // Whether the regular bridge would carry a lot on the book from its seller's key: the bridge's own check before a burn (dapp/bridge-in.js), which reads the
  // lot's history when the proof does not follow it. Asked only of what others have for sale, never of a note this holds.
  async function trace(note) {
    const lot = raw.get(keyOf(note));
    if (!lot || lot.mine) return null;
    const { pf } = await checkNote(tacit, { note: { txid: lot.txid, vout: lot.vout, amount: lot.amount, blinding: lot.blinding }, walletPub: lot.seller });
    const at = (name) => pf.steps.find((s) => s.name === name), bad = pf.steps.find((s) => !s.ok), t = at('trace');
    // the proof follows it: it goes home whatever is behind it, unless it is bound to another deployment (no answer while that cannot be told). An older note form
    // ('old-leaf') is clean too: buying the lot is the one send that renews it
    if (at('reflected')?.ok) return !at('bound') ? null : at('bound').ok ? { cls: 'clean', hops: 0 } : { cls: 'other', hops: null };
    if (t) return t.ok ? { cls: 'clean', hops: pf.hops } : t.tooLong ? { cls: 'long', hops: t.hops } : t.unprovable ? { cls: t.through === 'shielded' ? 'pool' : 'other', hops: null } : null;
    if (bad?.name === 'cap') return { cls: 'other', hops: null };   // more than one bridge carries
    if (bad?.name === 'source-ownership') odd.add(lot.id);   // not the seller's to sell: not looked at again, and nothing is concluded about the note
    if (bad?.name === 'source-lookup' || bad?.name === 'reflection') throw new Error(bad.detail);
    return null;   // unconfirmed, or newer than the proof: asked again later
  }
  async function asks() {
    const r = await fetchImpl(`${api}/assets/${asset}/preauth-sales?network=${network}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`the order book answered ${r.status}`);
    const out = [];
    raw.clear();
    for (const s of (await r.json()).sales || []) {
      const o = s.asset_outpoint || {}, txid = lc(o.txid), amount = /^\d{1,20}$/.test(s.asset_opening?.amount) ? BigInt(s.asset_opening.amount) : 0n;
      if (s.expired || odd.has(String(s.sale_id)) || !isTxid(txid) || !Number.isInteger(o.vout) || amount <= 0n || !Number.isSafeInteger(s.min_price_sats) || s.min_price_sats < 546 || !Number.isInteger(s.expiry) || !/^0[23][0-9a-f]{64}$/i.test(s.seller_pubkey) || !/^[0-9a-f]{64}$/i.test(s.asset_opening.blinding)) continue;
      const a = { id: String(s.sale_id), txid, vout: o.vout, amount, sats: s.min_price_sats, expiry: s.expiry, mine: lc(s.seller_pubkey) === me };
      const seller = bytes(lc(s.seller_pubkey)), blinding = BigInt('0x' + s.asset_opening.blinding);
      out.push(a); raw.set(keyOf(a), { ...a, seller, blinding });
    }
    return out;
  }
  async function list({ note, sats, expiry }) {
    const n = held.get(keyOf(note));
    if (!n || (await btc.outspend(n.txid, n.vout))) throw new Error('the note is no longer held');
    wallet();
    await tacit.publishPreauthSale({ utxoTxid: n.txid, utxoVout: n.vout, minPriceSats: sats, expiry, preResolvedAssetIdHex: asset, preResolvedTarget: { utxo: { txid: n.txid, vout: n.vout, value: n.value }, amount: n.amount, blinding: n.blinding, ticker: 'TAC', decimals: 8 } });
  }
  async function unlist(note) { wallet(); const a = raw.get(keyOf(note)); if (a?.mine) await tacit.cancelPreauthSale({ assetIdHex: asset, saleIdHex: a.id }); }
  async function spend(txid, vout) {
    const by = await btc.outspend(txid, vout);
    if (!by) return null;
    const tx = await btc.fetchTx(by);
    if (!tx) throw new Error('the transaction that spent a note could not be read');
    return { txid: lc(by), confirmed: !!tx.status?.confirmed, vin: tx.vin.map((i) => ({ txid: lc(i.txid), vout: i.vout })), vout: tx.vout.map((o) => ({ script: lc(o.scriptpubkey), sats: Number(o.value) })) };
  }
  async function take(ask) {
    let sending = false;
    try {
      const sale = await tacit.fetchPreauthSale({ assetIdHex: asset, saleIdHex: ask.id });
      // the sale is read again to be signed for: it must still be the one that was priced and traced
      if (!sale || sale.min_price_sats !== ask.sats || String(sale.asset_opening?.amount) !== String(ask.amount) || lc(sale.asset_outpoint?.txid) !== ask.txid || sale.asset_outpoint.vout !== ask.vout) throw new Error('the sale is gone, or is not the one that was looked at');
      await paying(() => tacit.takePreauthSale({ assetIdHex: asset, saleIdHex: ask.id, sale, _skipApiFailurePrompt: true, onProgress: (s) => { if (s === 'commit-start') sending = true; } }));
    } catch (e) { throw sending ? e : unsent(String(e?.message || e)); } finally { storage.flush?.(); }
  }
  async function home(note) {
    const ux = tacit.bridgeUx(), id = keyOf(note), rec = () => ux.list(me).find((r) => r.id === id);
    const mem = { get: (k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } }, set: (k, v) => storage.setItem(k, JSON.stringify(v)) };
    if (!rec()) {
      const n = held.get(id);
      if (!n) return { stage: 'waiting for its confirmation' };
      const full = { ...n, sats: n.value, assetId: asset, confirmed: true, stealth: false, stealthTweakedSk: null, form: 'tacit', p2tr: false };
      await paying(async () => {
        const rv = await review(tacit, { note: full, walletPub: pub, coins: await tacit.pickSafeCommitSats(await tacit.getUtxos(tacit.wallet.address())) });
        if (!rv.ok) { const s = rv.pf.steps.find((x) => !x.ok); if (s?.name === 'not-tracked' || s?.reading) return; throw new Error(`the bridge did not take it: ${s?.name} ${s?.detail || ''}`); }
        const rate = rv.one ? rv.pf.burnFeeRate : rv.pf.migrateFeeRate;
        if (rate > maxFee) return;
        await begin(tacit, { review: rv, priv: key });
        planSet(mem, me, id, { at: Date.now(), burn: { maxRate: Math.min(maxFee, burnMaxRate(rv.pf)) } });
      });
    } else if (!IN_DONE.includes(rec().stage) && !IN_HELD.includes(rec().stage)) {
      // only this note's bridge is moved: one the operator began with the bridge-home tool is the operator's
      const only = Object.create(ux, { list: { value: (p) => ux.list(p).filter((r) => r.id === id) } });
      await paying(() => stepIn({ ux: only, pub: me, withKey: async (fn) => fn(tacit), priv: () => key, planOf: (r) => mem.get(PLAN_KEY)?.[me]?.[r.id] || null }));
    }
    storage.flush?.();
    const s = rec()?.stage;
    return { done: s === 'minted', held: !!s && s !== 'minted' && (IN_HELD.includes(s) || IN_DONE.includes(s)), stage: s || 'waiting for the proof or a lower fee' };
  }
  return { notes, own, trace, asks, list, unlist, spend, take, home, busy: (k) => busy.has(k), held: () => [...held.values()] };
}

// Started by server.mjs for a TAC provider. Off unless `stuck.mode` or FB_LP_STUCK says dry or on; --dry-run makes it dry.
export function startStuck({ C, dry = false, env = process.env, tacit, key, prims, btc, swaps, data, network, reverseOn = false, storage = globalThis.localStorage, openSwap = null, log, alert, every = setInterval }) {
  const { maxFee = 20, ...raw } = C.stuck || {}, cfg = stuckConfig(raw, env);
  if (cfg.mode === 'off') return null;
  if (!Number.isFinite(maxFee) || maxFee < 1 || maxFee > 1000) throw new Error('stuck.maxFee must be a fee rate from 1 to 1000 sat/vB');
  if (reverseOn) throw new Error('stuck TAC: the reverse side holds the wallet this signs with; run one or the other');
  if (dry) cfg.mode = 'dry';
  const kv = dry ? makeMemoryStore() : makeFileStore(resolve(data, 'stuck')), pub = prims.wallet.pub, script = hex(prims.p2wpkhScript(pub));
  const io = makeStuckIo({ cfg, asset: lc(C.btcAsset), tacit, key, pub, script, btc, swaps, kv, api: String(env.TACIT_WORKER_BASE || 'https://api.tacit.finance').replace(/\/$/, ''), network, storage, maxFee });
  let paid = [];
  const seen = (s) => { paid = s?.paid || []; return s; };
  if (cfg.viaEth && openSwap) io.swap = openSwap({ dry: cfg.mode === 'dry', ceiling: cfg.ceiling, held: io.held, paid: () => paid });
  const loop = makeStuckLoop({ cfg, io, script, load: async () => seen(await kv.get('loop')), save: (s) => kv.put({ ...seen(s), id: 'loop' }), log, alert });
  let busy = false;
  const go = async () => { if (busy) return; busy = true; try { await loop.step(); } catch (e) { log({ level: 'warn', msg: 'stuck TAC: a look failed', error: String(e?.message || e).slice(0, 200) }); } finally { busy = false; } };
  every(go, cfg.everySecs * 1000)?.unref?.();
  log({ level: 'info', msg: 'stuck TAC loop', mode: cfg.mode, floor: cfg.floor, ceiling: cfg.ceiling, worstBps: worstBps(cfg), maxHeldSats: cfg.maxHeldSats });
  const wrap = (handle) => async (req) => { const r = await handle(req); return req?.method === 'GET' && req.path === '/info' && r?.status === 200 && r.body && typeof r.body === 'object' ? { ...r, body: { ...r.body, stuckTac: loop.info() } } : r; };
  return { go, wrap, info: loop.info };
}
