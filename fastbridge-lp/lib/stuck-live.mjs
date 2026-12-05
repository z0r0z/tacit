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
  const book = () => fetchStuckBook({ base: cfg.bookBase, assetId: C.btcAsset, network, myPubHex: pubHex, fetchImpl });

  const list = async (p) => {
    setWallet();
    const target = { ...p.note, utxo: { txid: p.note.txid, vout: Number(p.note.vout), value: Number(p.note.sats || p.note.value || 546) }, ticker: 'TAC', decimals: 8 };
    const r = await tacit.publishPreauthSale({ utxoTxid: p.note.txid, utxoVout: Number(p.note.vout), minPriceSats: p.sats, expiry: now() + cfg.listingTtlSecs, preResolvedTarget: target, preResolvedAssetIdHex: clean(C.btcAsset) });
    return { id: r.sale_id, saleId: r.sale_id, unit: p.unit, sats: p.sats };
  };
  const cancel = async (p) => { setWallet(); await tacit.cancelPreauthSale({ assetIdHex: clean(C.btcAsset), saleIdHex: p.listing.saleId || p.listing.id }); return { id: p.listing.id }; };
  const buy = async (p) => {
    const f = p.plan.fills[0];
    // nothing was sent: a known refusal, not an uncertain broadcast
    if (!f || f.ask.kind !== 'preauth') throw Object.assign(new Error('stuck loop buys only an instant preauth sale'), { preflight: true });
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
  const paid = async ({ txid, vout, amount, expectedSats = null }) => {
    const by = await btc.outspend(txid, vout);
    if (!by) return { status: 'waiting' };
    const tx = await btc.fetchTx(by);
    if (!tx?.status?.confirmed) return { status: 'waiting', spent: true }; // the buyer's payment is in the mempool: the record must stay
    const own = (tx.vout || []).filter((o) => String(o.scriptpubkey || '').toLowerCase() === mainSpk).map((o) => Number(o.value || 0));
    const sats = expectedSats == null ? Math.max(0, ...own) : (own.includes(Number(expectedSats)) ? Number(expectedSats) : 0);
    if (!Number.isSafeInteger(sats) || sats < 546) return { status: 'failed' };
    const fillUnit = sats * 1e8 / Number(BigInt(amount));
    return { status: 'filled', sats, fillUnit, txid: by };
  };
  const reconcile = (pending) => pending?.action === 'sell' ? paid(pending.ref || {}) : Promise.resolve({ status: 'failed' });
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
