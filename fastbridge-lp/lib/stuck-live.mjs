// Live adapters for stuck-loop. They reuse the dapp's signed order-book and bridge-home paths.
import { buildBook } from '../../dapp/btc-book.js';
import { review, checkNote, begin, planSet, burnMaxRate, PLAN_KEY } from '../../dapp/bridge-in.js';
import { stepIn, IN_DONE, IN_HELD } from '../../dapp/bridge-tick.js';

const clean = (h) => String(h || '').replace(/^0x/, '').toLowerCase();
const json = async (r, what) => { const j = await r.json().catch(() => null); if (!r.ok) throw new Error(`${what} answered ${r.status}${j?.error ? `: ${j.error}` : ''}`); return j; };

export async function fetchStuckBook({ base, assetId, network, myPubHex, fetchImpl = fetch, nowSec = Math.floor(Date.now() / 1000) }) {
  const root = String(base || '').replace(/\/$/, '');
  if (!/^https:\/\//.test(root)) throw new Error('stuckLoop.bookBase must be an https URL');
  const aid = clean(assetId);
  // the same key in another spelling (upper case, or x-only) is still mine
  const mine = String(myPubHex || '').toLowerCase(), xOnly = mine.length === 66 ? mine.slice(2) : mine;
  const asMine = (k) => { const v = typeof k === 'string' ? k.toLowerCase() : ''; return mine && (v === mine || v === xOnly) ? myPubHex : k; };
  const get = async (path, what) => json(await fetchImpl(`${root}${path}`, { signal: AbortSignal.timeout(15000) }), what);
  const [salesRaw, bidsRaw, marketRaw] = await Promise.all([
    get(`/assets/${aid}/preauth-sales?network=${encodeURIComponent(network)}&view=book`, 'preauth sales'),
    get(`/assets/${aid}/bid-intents?network=${encodeURIComponent(network)}`, 'bid intents'),
    get(`/market?network=${encodeURIComponent(network)}`, 'market').catch(() => ({ listings: [] })),
  ]);
  const sales = Array.isArray(salesRaw) ? salesRaw : salesRaw?.sales || salesRaw?.listings || [];
  const bids = Array.isArray(bidsRaw) ? bidsRaw : bidsRaw?.intents || bidsRaw?.bids || [];
  const intents = (marketRaw?.listings || []).filter((l) => l?.kind === 'intent' && clean(l.asset_id) === aid);
  return buildBook({ assetId: aid, decimals: 8, nowSec, myPubHex, listings: [...sales.map((x) => ({ ...x, asset_id: clean(x.asset_id || aid), kind: x.kind || 'preauth', seller_pubkey: asMine(x.seller_pubkey) })), ...intents.map((x) => ({ ...x, asset_id: clean(x.asset_id), maker_pubkey: asMine(x.maker_pubkey) }))], bids: bids.map((x) => ({ ...x, asset_id: clean(x.asset_id || aid), buyer_pubkey: asMine(x.buyer_pubkey) })) });
}

// What the regular bridge says about one of this provider's own notes, from the bridge's own preflight (dapp/bridge-in.js checkNote): the question
// bridge-home asks before it moves a note, asked earlier so the loop knows which of its notes the bridge takes. Only the history refusals make a note
// "stuck"; any other refusal (a read that failed, a fee estimate, a note in an older form) is no verdict, and the note is left alone.
export function verdictFromCheck(c) {
  if (c?.ok) return { cls: 'bridgeable', path: c.pf?.path || null };
  const s = (c?.pf?.steps || []).find((x) => x && x.ok === false);
  if (s?.name === 'trace' && s.tooLong) return { cls: 'too long', why: String(s.detail || ''), hops: s.hops ?? null };
  if (s?.name === 'trace' && s.unprovable) return s.through === 'shielded' ? { cls: 'shielded-pool exit', through: s.through } : { cls: 'other', through: s.through || null };
  return { cls: 'unknown', why: s ? `bridge preflight: ${s.name}` : 'bridge preflight gave no answer' };
}

const noteKey = (n) => `${clean(n.txid)}:${Number(n.vout)}`;
export function makeStuckLive({ cfg, C, tacit, key, prims, btc, inventory, network = 'mainnet', fetchImpl = fetch, storage, check = null, now = () => Math.floor(Date.now() / 1000) }) {
  const setWallet = () => { tacit.wallet.priv = key; tacit.wallet.pub = prims.wallet.pub; };
  const pubHex = Buffer.from(prims.wallet.pub).toString('hex');
  const mem = { get: (k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } }, set: (k, v) => storage.setItem(k, JSON.stringify(v)) };
  const planOf = (rec) => mem.get(PLAN_KEY)?.[pubHex]?.[rec.id] || null;
  const mainSpk = Buffer.from(prims.p2wpkhScript(prims.wallet.pub)).toString('hex').toLowerCase();

  const notes = async () => {
    setWallet();
    return (await inventory.notes()).map((n) => ({ ...n, sats: Number(n.sats ?? n.value ?? 546), assetId: clean(C.btcAsset), confirmed: true, stealth: false, stealthTweakedSk: null, form: n.form || 'tacit', p2tr: false }));
  };
  // the notes asked about are this provider's own inventory; the preflight itself refuses a note that does not pay this wallet
  const ask = check || ((n) => checkNote(tacit, { note: n, walletPub: prims.wallet.pub }));
  const verdicts = async (ns) => {
    const out = {};
    for (const n of ns) {
      const k = noteKey(n), cached = storage.getItem(`stuck-verdict:${k}`);
      if (cached) { try { out[k] = JSON.parse(cached); continue; } catch { /* ask again */ } }
      setWallet();
      let v;
      try { v = verdictFromCheck(await ask(n)); } catch (e) { v = { cls: 'unknown', why: String(e?.message || e).slice(0, 160) }; }
      out[k] = v;
      // only a settled answer is kept: a read that failed or a busy service is asked again next look
      if (v.cls !== 'unknown') storage.setItem(`stuck-verdict:${k}`, JSON.stringify(v));
    }
    storage.flush?.();
    return out;
  };
  // The book view (`view=book`) leaves out the outpoint and the signatures a buyer reads. The asks the loop could buy (other sellers' preauth sales at or
  // under maxBuyUnit, cheapest first) are read again in full, so a buy's journal names the note the take spends (an interrupted buy is told from the chain
  // by that outpoint) and the take gets the signed sale. An ask that cannot be read in full is left as it was, and buy refuses it before sending.
  const fullSale = async (id) => {
    const root = String(cfg.bookBase || '').replace(/\/$/, '');
    const j = await json(await fetchImpl(`${root}/assets/${clean(C.btcAsset)}/preauth-sales/${encodeURIComponent(id)}?network=${encodeURIComponent(network)}`, { signal: AbortSignal.timeout(15000) }), 'preauth sale');
    return j?.sale || null;
  };
  const book = async () => {
    const b = await fetchStuckBook({ base: cfg.bookBase, assetId: C.btcAsset, network, myPubHex: pubHex, fetchImpl });
    const want = (b.asks || []).filter((a) => !a.mine && a.kind === 'preauth' && a.raw?.sale_id && Number(a.unit) <= cfg.maxBuyUnit).slice(0, 3);
    const gone = new Set();
    for (const a of want) {
      try {
        const s = await fullSale(a.raw.sale_id);
        if (s && s.sale_id === a.raw.sale_id && /^[0-9a-f]{64}$/.test(clean(s.asset_outpoint?.txid))) a.raw = { ...a.raw, ...s, asset_id: a.raw.asset_id, seller_pubkey: a.raw.seller_pubkey };
      } catch { /* left as the book view gave it: buy refuses it */ }
      // The book keeps listing a sale after its note was spent (seen on signet: after a buy, the next look planned the same sale again, the take refused it
      // as stale, and that refusal halted the loop). A sale whose note is spent on the chain is not an ask any more. If the chain cannot be read, it stays.
      const op = a.raw?.asset_outpoint;
      if (/^[0-9a-f]{64}$/.test(clean(op?.txid)) && typeof btc?.outspend === 'function') {
        try { if (await btc.outspend(clean(op.txid), Number(op.vout))) gone.add(a); } catch { /* unknown: left as an ask */ }
      }
    }
    if (gone.size) b.asks = b.asks.filter((a) => !gone.has(a));
    return b;
  };

  const list = async (p) => {
    setWallet();
    const target = { ...p.note, utxo: { txid: p.note.txid, vout: Number(p.note.vout), value: Number(p.note.sats || p.note.value || 546) }, ticker: 'TAC', decimals: 8 };
    const r = await tacit.publishPreauthSale({ utxoTxid: p.note.txid, utxoVout: Number(p.note.vout), minPriceSats: p.sats, expiry: now() + cfg.listingTtlSecs, preResolvedTarget: target, preResolvedAssetIdHex: clean(C.btcAsset) });
    return { id: r.sale_id, saleId: r.sale_id, unit: p.unit, sats: p.sats };
  };
  // A hard cancel. Deleting the book's record alone (the worker's signed DELETE) is a soft cancel: anyone who saved the listing can still complete the
  // pre-signed sale. So the listed note is first spent to this wallet's own key (the dapp's own transfer, as its "Cancel" button does), which makes the
  // pre-signed spend invalid; the book's record is then deleted, and a 404 there changes nothing. Idempotent: a note that is already spent (taken by a buyer,
  // or cancelled by an earlier try whose reply was lost) is not spent again, and the loop's reconcile of the listing books whichever it was.
  const cancel = async (p) => {
    setWallet();
    const l = p.listing, txid = clean(l.txid), vout = Number(l.vout);
    let cancelTxid = null, spentBy = null;
    if (/^[0-9a-f]{64}$/.test(txid)) {
      spentBy = await btc.outspend(txid, vout);
      if (!spentBy) {
        const held = (await inventory.notes()).find((n) => noteKey(n) === `${txid}:${vout}`);
        if (!held) throw new Error('the listed note is unspent but not in the inventory yet: the cancel is tried again next look');
        const r = await tacit.buildAndBroadcastCXferMulti({ assetIdHex: clean(C.btcAsset), recipients: [{ pubHex, amount: BigInt(held.amount) }],
          forceUtxos: [{ utxo: { txid, vout, value: Number(held.value ?? held.sats ?? 546) }, amount: BigInt(held.amount), blinding: BigInt(held.blinding) }] });
        cancelTxid = clean(r?.revealTxid) || null;
      }
    }
    const saleId = l.saleId || l.id;
    if (saleId) { try { await tacit.cancelPreauthSale({ assetIdHex: clean(C.btcAsset), saleIdHex: saleId }); } catch { /* the record is gone or the listing is already spent: nothing to undo */ } }
    return { id: l.id, cancelTxid, spentBy: spentBy ? clean(spentBy) : null };
  };
  const buy = async (p) => {
    const f = p.plan.fills[0];
    // nothing was sent: a known refusal, not an uncertain broadcast
    if (!f || f.ask.kind !== 'preauth') throw Object.assign(new Error('stuck loop buys only an instant preauth sale'), { preflight: true });
    if (!/^[0-9a-f]{64}$/.test(clean(f.ask.raw?.asset_outpoint?.txid))) throw Object.assign(new Error('the ask was not read in full (no outpoint): nothing was sent'), { preflight: true });
    setWallet();
    const r = await tacit.takePreauthSale({ assetIdHex: clean(C.btcAsset), saleIdHex: f.ask.raw.sale_id, sale: f.ask.raw, _skipApiFailurePrompt: true });
    return { sats: f.sats, note: { txid: r.reveal_txid, vout: 0, amount: f.amount } };
  };
  const sell = async (p) => {
    if (p.plan.fills.length !== 1) throw Object.assign(new Error('a stuck note is never split across bids'), { preflight: true });
    const f = p.plan.fills[0];
    setWallet();
    const posted = await tacit.fulfilBidIntent({ bid: f.bid.raw, sellerUtxo: { utxo: { txid: p.note.txid, vout: Number(p.note.vout), value: Number(p.note.sats || 546) }, amount: BigInt(p.note.amount), blinding: BigInt(p.note.blinding) }, fillAmount: f.amount });
    // The claim is only an invitation to the watchtower. The loop waits for the note outpoint to be spent and the payout to confirm.
    return { pending: true, ref: { txid: p.note.txid, vout: Number(p.note.vout), amount: String(p.note.amount), expectedSats: f.sats, bidId: f.bid.raw.bid_id, offerId: posted.offer?.intent_id || null } };
  };
  // What spent a listed or sold note. A buyer's take pays exactly the planned sats to this wallet's script (the pre-signed spend binds that output). A
  // cancelled listing (cancelAt set) spent by this wallet's own transfer (its cancelTxid, or a spend that returns the note here and pays no planned sats) is
  // "cancelled"; anything else is "failed", which the loop halts on with the record kept.
  const paid = async ({ txid, vout, amount, expectedSats = null, cancelAt = null, cancelTxid = null }) => {
    const by = await btc.outspend(txid, vout);
    if (!by) return { status: 'waiting' };
    const tx = await btc.fetchTx(by);
    if (!tx?.status?.confirmed) return { status: 'waiting', spent: true }; // the buyer's payment (or the cancel) is in the mempool: the record must stay
    const own = (tx.vout || []).filter((o) => String(o.scriptpubkey || '').toLowerCase() === mainSpk).map((o) => Number(o.value || 0));
    const sats = expectedSats == null ? Math.max(0, ...own) : (own.includes(Number(expectedSats)) ? Number(expectedSats) : 0);
    if (cancelAt && (clean(by) === clean(cancelTxid) || (sats === 0 && own.length > 0))) return { status: 'cancelled', txid: by };
    if (!Number.isSafeInteger(sats) || sats < 546) return { status: 'failed', txid: by };
    const fillUnit = sats * 1e8 / Number(BigInt(amount));
    return { status: 'filled', sats, fillUnit, txid: by };
  };
  // A list begun before a restart: was its note listed (the book holds one live sale per outpoint), or spent already?
  const listedAs = async ({ ref }) => {
    if (!ref?.txid) return { status: 'failed' };
    if (await btc.outspend(ref.txid, ref.vout)) return { status: 'spent' };
    const aid = clean(C.btcAsset), root = String(cfg.bookBase || '').replace(/\/$/, '');
    const j = await json(await fetchImpl(`${root}/assets/${aid}/preauth-sales?network=${encodeURIComponent(network)}`, { signal: AbortSignal.timeout(15000) }), 'preauth sales');
    const sales = Array.isArray(j) ? j : j?.sales || j?.listings || [];
    const mine = pubHex.toLowerCase(), xOnly = mine.slice(2);
    const s = sales.find((x) => { const k = String(x?.seller_pubkey || '').toLowerCase(), o = x?.asset_outpoint || {};
      return (k === mine || k === xOnly) && clean(o.txid) === clean(ref.txid) && Number(o.vout) === Number(ref.vout); });
    return s ? { status: 'listed', id: s.sale_id } : { status: 'not-sent' };
  };
  // A buy begun before a restart: the sale's note unspent means nothing was taken; spent by a reveal whose first output (the bought note) pays this
  // wallet means the buy landed; spent otherwise, another buyer took it.
  const boughtAs = async ({ ref }) => {
    if (!ref?.txid) return { status: 'failed' };
    const by = await btc.outspend(ref.txid, ref.vout);
    if (!by) return { status: 'not-sent' };
    const tx = await btc.fetchTx(by);
    if (!tx?.status?.confirmed) return { status: 'waiting', spent: true };
    const first = (tx.vout || [])[0];
    if (String(first?.scriptpubkey || '').toLowerCase() === mainSpk) return { status: 'bought', sats: ref.sats ?? null, note: { txid: clean(by), vout: 0, amount: ref.amount } };
    return { status: 'lost' };
  };
  const reconcile = (pending) => {
    if (pending?.action === 'sell') return paid(pending.ref || {});
    if (pending?.action === 'list') return listedAs(pending);
    if (pending?.action === 'buy') return boughtAs(pending);
    return Promise.resolve({ status: 'failed' });
  };
  const reconcileOpen = (open) => paid(open);
  const bridgeHome = async (p) => {
    setWallet();
    const ux = tacit.bridgeUx(), id = noteKey(p.note);
    let rec = ux.list(pubHex).find((x) => x.id === id);
    if (!rec && p.resume) return { minted: false, stage: 'missing', missing: true };
    if (!rec) {
      const coins = await tacit.pickSafeCommitSats(await tacit.getUtxos(tacit.wallet.address()));
      const rv = await review(tacit, { note: p.note, walletPub: prims.wallet.pub, coins });
      if (!rv.ok) throw Object.assign(new Error('bridge-home preflight refused this note'), { preflight: true });
      const rate = rv.one ? rv.pf.burnFeeRate : rv.pf.migrateFeeRate;
      if (rate > cfg.maxFee) throw Object.assign(new Error(`bridge-home waits: ${rate} sat/vB is over ${cfg.maxFee}`), { wait: true });
      rec = await begin(tacit, { review: rv, priv: key });
      planSet(mem, pubHex, rec.id, { at: Date.now(), burn: { maxRate: Math.min(cfg.maxFee, burnMaxRate(rv.pf)) } });
      storage.flush?.();
    }
    if (!IN_DONE.includes(rec.stage) && !IN_HELD.includes(rec.stage)) await stepIn({ ux, pub: pubHex, withKey: async (fn) => fn(tacit), priv: () => key, planOf, alive: () => true });
    rec = ux.list(pubHex).find((x) => x.id === id) || rec;
    if (IN_HELD.includes(rec.stage)) throw Object.assign(new Error(`bridge-home halted at ${rec.stage}`), { held: true });
    return { minted: rec.stage === 'minted', stage: rec.stage };
  };
  return { notes, verdicts, book, list, cancel, buy, sell, bridgeHome, reconcile, reconcileOpen };
}
