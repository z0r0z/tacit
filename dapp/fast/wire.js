// The fast bridge for a page that holds a Tacit key: the Bitcoin and pool sides built from the key and tacit.js, the client over
// them, the providers there are to bridge with, and the key's own provider. No DOM.
//
//   const s = await openFast({ T, withKey, ux, priv, pubHex, pins, wallet })            bridging, with any provider
//   -> { address, notes(), balance(), quoteAll(providers, units), start({ quotes }), records(), run(), recover() }
//   const p = await openProvider({ T, withKey, ux, priv, pubHex, boards, wallet })      providing, for anyone
//   -> { address, claimPub, inventory(), start(), stop(), status() }
//   const list = await discoverProviders({ providers, boards })                         who there is to bridge with
//   const t = await openTeth({ T, withKey, ux, priv, pubHex, wallet })                  tETH brought back to Ethereum through a provider
//   const r = await openReverse({ T, withKey, ux, priv, pubHex, wallet })               sending private TAC for TAC on Bitcoin, with a provider that sells that way
//   -> { address, available(), quote({ provider, units }), start({ provider, quote }), records(), pump(), run() }
//
//   T  tacit.js with the key's wallet open     withKey(fn)  a call under that key (tacit-session.js)     ux  the pool module (trade/poolux.js)

import { makeBtcWallet } from '/bitcoin-taproot-wallet.js';
import { makeAdaptorBtcTx, tacitKit } from '/adaptor-btc-tx.js';
import { makeEsploraBtcChain } from '/fastbridge-btc.js?cb=48dbdc90';
import { esploraBtcRoute, esploraRead } from '/esplora-route.js';   // (a transaction, an output or the address is read, and a transaction sent, through the private route: never to an explorer in the open)
import * as EN from '/eth-nodes.js';   // (a namespace: eth-nodes.js has no cache token)
import { makeFastBridgeEvm, makeTxTracer, makeNodeQuorum, TRACE_NODES } from '/fastbridge-evm.js?cb=d59ad786';
import { makeHttpCounter, makeCounter } from '/fastbridge-http.js';
import { makeFastBridgeMarket, makeFastBridgeClient, makeLocalStore } from '/fastbridge-client.js?cb=f41f5695';
import { makeLpService } from '/fastbridge-provider.js?cb=2e30ebbf';
import { makeMailboxCounter, makeMailboxCall, makeMailboxServer, makeAdPublisher, gatewayOf, defaultAdName } from '/fastbridge-mailbox.js?cb=ac593593';
import { makeReverseClient, makeReverseCounter, makeHttpCall } from '/fastbridge-reverse-client.js?cb=72cc9ce4';
import { makeBoardClient } from '/fastbridge-board-client.js?cb=b3c3ac03';
import { adLabel } from '/fastbridge-board.js';
import { signSchnorr } from '/bulletproofs.js';
import { makeBtcBind, openBoundNote, fastLaneNote, makePoolRoots } from '/btc-bind.js?cb=41030e63';
import { p2trAddress } from '/crossout-notes.js?cb=63153972';
import { TETH_ASSET, tethBtcTx, sortNotes, liveReader } from '/fastbridge-teth.js?cb=f20e803c';
import { secp, sha256, keccak_256, hmac, hexToBytes } from '/vendor/tacit-deps.min.js';
import { PROVIDER_DEFAULTS } from '/fast/discover.js?cb=3f214ca3';
import { splitAmount, assignNotes, reachable } from '/fast/sweep.js';   // the same URL ui.js, route.js and ladder.js reach: one instance
import { classOfVerdict, classOfLock, coversClass, stuckPolicyOf, STUCK_CLASSES } from '/stuck-tac.js';
export { discoverProviders, PROVIDER_DEFAULTS } from '/fast/discover.js?cb=3f214ca3';

export const TAC_ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
// four explorers, tried in turn: one busy or rate-limited explorer does not stop a swap (every page that uses this allows all four)
export const EXPLORERS = ['https://mempool.space/api', 'https://tacit-node-gw.onrender.com/btc/api', 'https://blockstream.info/api', 'https://mempool.bitaroo.net/api', 'https://mempool.ninja/api', 'https://btcscan.org/api', 'https://mempool.emzy.de/api'];
const enc = new TextEncoder();
const hmacSha256 = (k, m) => hmac(sha256, k, m);
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const TERMINAL = ['done', 'refunded', 'rejected', 'aborted', 'lost'];

// The key's confirmed TAC notes as the lock takes them: the ones at its own address. TAC received privately sits at an address of its
// own, which the lock does not sign for; it goes by the regular bridge.
export async function notesOf(T, asset = TAC_ASSET) {
  const h = await T.scanHoldings();
  const e = h instanceof Map ? h.get(asset) : null;
  return ((e && e.utxos) || [])
    .filter((x) => x.utxo && x.utxo.status && x.utxo.status.confirmed && !x.stealthTweakedSk)
    .map((x) => ({ txid: x.utxo.txid, vout: x.utxo.vout, value: x.utxo.value, amount: BigInt(x.amount), blinding: BigInt(x.blinding) }));
}

// The notes a swap may spend. TAC that Bitcoin's proof tracks (`tracks`, note id -> 'tracked' | ...) also bridges directly, so a swap
// spends the other notes (one out of the shielded pool, or with a history the bridge does not follow) whenever `covers` says they alone do.
export function untrackedFirst(notes, tracks, covers) {
  if (!tracks) return notes;
  const rest = notes.filter((n) => tracks.get(`${n.txid}:${n.vout}`) !== 'tracked');
  return rest.length < notes.length && rest.length && covers(rest) ? rest : notes;
}

// A provider that screens a lock refuses a note whose history the bridge's proof cannot follow back to the etch, and one made by an exit from
// the Bitcoin shielded pool is such a note. The lock is on Bitcoin by then: its fees are spent and its TAC waits out the timelock. So the notes
// a lock would spend are looked at before it is built.
//   tiers   sets of the key's notes, in the order they are tried
//   pick    (set) -> the notes a lock for the quote would spend from it, or null when it does not cover
//   vet     (notes) -> Map note id -> a verdict, by `state` (burndep-ux.js lineage): 'tracked', 'traced', 'long', 'unprovable', 'unread'
// Resolves to the first set whose pick is whole and has each note followed (the lock then picks the same notes from it). A note that cannot
// be followed is left out and the pick made again; when what is left covers nothing, the error says what was left out (code 'lineage'), and
// one the service could not tell about stops the lock too (code 'lineage_unread'), since a lock built on a guess costs the same.
export const noteId = (n) => `${n.txid}:${n.vout}`;
export async function followed(tiers, pick, vet, { refuseClasses = null, allowClass = null } = {}) {
  const refused = new Map();
  for (const tier of tiers) {
    let set = tier.filter((n) => !refused.has(noteId(n)));
    for (;;) {
      const p = await pick(set);
      if (!p) break;
      const verdicts = await vet(p);
      // By default only an unprovable note is left out, as it always was: a long one goes to a screening provider at the
      // ordinary fee. A caller that knows the provider prices classes names what else to leave out (`refuseClasses`), or
      // the one class its quote was priced for (`allowClass`: that class and every cheaper one may go, nothing dearer).
      const bad = p.filter((n) => { const v = verdicts.get(noteId(n)), cls = classOfVerdict(v);
        return allowClass ? cls !== 'unread' && STUCK_CLASSES.indexOf(cls) > STUCK_CLASSES.indexOf(allowClass)
          : v?.state === 'unprovable' || !!(refuseClasses && refuseClasses.includes(cls)); });
      if (bad.length) {
        for (const n of bad) refused.set(noteId(n), { txid: n.txid, vout: n.vout, amount: n.amount, ...verdicts.get(noteId(n)) });
        set = set.filter((n) => !refused.has(noteId(n)));
        continue;
      }
      const unread = p.filter((n) => { const v = verdicts.get(noteId(n)); return !v || v.state === 'unread'; });
      if (unread.length) throw Object.assign(new Error('fastbridge: lineage unread: the history of this TAC could not be read from Bitcoin just now'), { code: 'lineage_unread', unread: unread.map(noteId) });
      return set;
    }
  }
  if (refused.size) {
    const last = tiers[tiers.length - 1], left = last.filter((n) => !refused.has(noteId(n))).reduce((s, n) => s + BigInt(n.amount), 0n);
    throw Object.assign(new Error('fastbridge: lineage: a note this lock would spend has a history the bridge\'s proof does not follow'), { code: 'lineage', refused: [...refused.values()], left });
  }
  return tiers[tiers.length - 1];
}

// A provider that does not take TAC the bridge's proof cannot follow (a pool or farm trade, an exit from the shielded pool, TAC that came over
// from Ethereum) refuses a lock that spends such a note, as the bridge's own check does; one that takes any says so in its terms.
// `vet(notes)` is as for `followed`; the screen is the provider machine's `policy.screen`: { why, retry } to refuse a lock, null to go on.
export function lineageScreen(vet, policy = null) {
  const stuck = stuckPolicyOf(policy);
  // `lineage`: the quote the lock is for was priced for such a history (the provider's `lineageBps`), so a note the proof cannot follow is let through; one that could not be read is not
  return async (inputs, { lineage = false, lineageClass = null } = {}) => {
    const verdicts = await vet(inputs);
    const at = (n) => verdicts.get(noteId(n));
    const unread = inputs.some((n) => !at(n) || at(n).state === 'unread');
    if (stuck) {
      // A provider with a class policy takes a stuck lock only under a quote priced for the lock's own worst class, and
      // only a class it names: a long lock no longer slips through at the ordinary fee, and a cheaper class's quote (or
      // an old single-rate one, which names no class) does not settle a dearer lock. A definite refusal stands even
      // beside an unread note, as the old screen had it; unread alone asks again.
      const cls = classOfLock(inputs.map(at).filter((v) => v && v.state !== 'unread'));
      if (cls !== 'clean' && cls !== 'unread' && !(stuck.classes[cls] && coversClass(lineageClass, cls)))
        return { why: `a note this lock spends is ${cls} TAC, which this provider takes only at its ${cls} price` };
      if (unread) return { why: 'the history of a note could not be read just now', retry: true };
      return null;
    }
    if (!lineage && inputs.some((n) => at(n)?.state === 'unprovable')) return { why: 'a note this lock spends has a history the bridge\'s proof does not follow, which this provider does not take' };
    if (unread) return { why: 'the history of a note could not be read just now', retry: true };
    return null;
  };
}

// The counter of a provider from the reference kept with its swaps: one that serves HTTP, or one reached through a board.
export function counterFor(ref, { fetchImpl = (...a) => fetch(...a), call = {} } = {}) {
  if (ref && ref.kind === 'http') return makeHttpCounter({ base: ref.base, fetchImpl });
  if (ref && ref.kind === 'mailbox') return makeMailboxCounter({ board: makeBoardClient({ base: ref.boardBase, fetchImpl }), gateway: ref.gateway, claimPub: ref.claimPub || null, ...call });
  return makeCounter(async () => ({ status: 503, body: { error: 'the provider is not reachable from here' } }));
}

// A settle the relay proved but holds, sent from the Ethereum wallet the page is connected to: the wallet must be on mainnet (it is asked
// to switch), the settle is tried first so that one the pool would refuse costs nothing, and the send counts once its receipt is good.
// `wallet()` is the wallet's EIP-1193 provider, or null when there is none (then the relay is waited for).
// `ask(on)` is told while the wallet is being asked, so the page can say why it opened.
export function walletSettle({ ux, wallet, ask = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = 30 * 60e3, everyMs = 4000 }) {
  return async (x) => {
    const w = wallet();
    if (!w) throw new Error('no Ethereum wallet is connected to send it from');
    ask(true);
    try { return await send(w, x); } finally { ask(false); }
  };
  async function send(w, x) {
    if (Number(await w.request({ method: 'eth_chainId' })) !== 1) {
      await w.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
      if (Number(await w.request({ method: 'eth_chainId' })) !== 1) throw new Error('the wallet is not on Ethereum mainnet');
    }
    const [from] = await w.request({ method: 'eth_requestAccounts' });
    if (!from) throw new Error('the wallet gave no account');
    const to = ux.cfg.pool, data = ux.settleCalldata(x);
    await ux.rpc('eth_call', [{ from, to, data }, 'latest']);
    // The wait follows a speed-up or cancel in the wallet (activity.js waitMined, loaded when first wanted: a speed-up sends another transaction at the same nonce and the first
    // hash never confirms); where that cannot load, it is the plain wait it was. What is told the relay is the hash that landed.
    const A = await import('../activity.js').catch(() => null), ask = () => w.request({ method: 'eth_sendTransaction', params: [{ from, to, data }] });
    const txHash = A?.sendGuess ? await A.sendGuess({ read: (m, p) => ux.rpc(m, p), request: ask, from, to, data }) : await ask();   // (with the guess a wallet on a private mempool needs)
    let got;
    if (A?.waitMined) got = await A.waitMined({ read: (m, p) => ux.rpc(m, p), hash: txHash, timeoutMs: waitMs, every: everyMs, sleep });
    else for (const end = Date.now() + waitMs; !got && Date.now() < end; await sleep(everyMs)) { const rc = await ux.rpc('eth_getTransactionReceipt', [txHash]).catch(() => null); if (rc) got = { rc }; }
    if (got?.replaced) throw new Error(`the settle sent from your wallet was replaced there, by a cancel or another transaction, before it was mined, so it never ran (${txHash})`);
    if (!got?.rc) throw new Error(`the settle sent from your wallet has not landed yet (${txHash})`);
    if (got.rc.status !== '0x1') throw new Error(`the settle sent from your wallet failed (${txHash})`);
    return { txHash: got.rc.transactionHash || txHash };
  }
}

// What both roles need of a key: its Bitcoin wallet, which must be the one tacit.js reads, and the Bitcoin and pool sides.
function sides({ T, ux, priv, hrp, bases, fetchImpl, asset, seedTag, forNotes, wallet = null, ask, log = () => {}, builderOf = (prims) => makeAdaptorBtcTx({ prims, kit: tacitKit(T) }) }) {
  const { prims } = makeBtcWallet({ priv, hrp, fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 });
  // the lock spends notes at the wallet's own address: both must name the same one
  if (prims.wallet.address() !== T.wallet.address()) throw new Error('The Bitcoin address of this key is not the one the wallet reads. Nothing was done.');
  const builder = builderOf(prims);
  const btc = makeEsploraBtcChain({
    // the lock a bridge waits on goes out for the next block or two and not under 2 sat/vB (see fastbridge-btc.js minFeeRate)
    bases, prims, builder, fetchImpl, route: hrp === 'bc' ? esploraBtcRoute : null, feeTarget: '1', minFeeRate: 2,
    // a provider reads the notes it is locked to and whether they are spent on Ethereum
    ...(forNotes ? { tacit: T, pool: ux.pool, ethGetStorageAt: (to, slot, tag) => ux.rpc('eth_getStorageAt', [to, slot, tag]), poolAddress: ux.cfg.pool, binding: ux.chainBindingHex(), keccak256: keccak_256, secp } : {}),
  });
  const seed = hmac(sha256, priv, enc.encode(seedTag));
  const evm = makeFastBridgeEvm({ ux, secp, keccak256: keccak_256, hmacSha256, walletPriv: priv, seed, asset: asset.evmAsset, poolAddress: ux.cfg.pool, selfSettle: wallet ? walletSettle({ ux, wallet, ask }) : null, log, trace: makeTxTracer({ fetchImpl, nodes: TRACE_NODES.filter((u) => !/tatum/.test(u)), pool: ux.cfg.pool }), quorum: makeNodeQuorum({ fetchImpl, nodes: EN.browserAgreeNodes?.() }), ownRead: hrp === 'bc' && typeof ux.ownRpc === 'function' ? ux.ownRpc : null });
  return { prims, btc, seed, evm };
}

// The steps of a key's bridges are taken by one page at a time (the front page and /fast/ share the swaps kept in this browser): the others
// show what the one that tends them has stored, and the first of them takes over when that one closes.
const tendedRun = (market, lockName) => ({ everyMs = 15000, onChange = () => {} } = {}) => {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
  if (!locks || typeof locks.request !== 'function') return market.run({ everyMs, onChange });
  let stopTend = null, gone = false, release = () => {};
  const view = async () => { try { onChange(await market.records()); } catch { /* the next pass */ } };
  view();
  const timer = setInterval(() => { if (!stopTend) view(); }, everyMs);
  locks.request(lockName, () => new Promise((resolve) => { if (gone) return resolve(); release = resolve; stopTend = market.run({ everyMs, onChange }); })).catch(() => {});
  return () => { gone = true; clearInterval(timer); if (stopTend) stopTend(); release(); };
};

// `vet(notes, { onProgress })` says whether each note's history can be followed (see `followed`); the default asks the bridge's own trace,
// which reads a long history in parts and says how many transfers it has read so far.
export async function openFast({ T, withKey, ux, priv, pubHex, pins = {}, wallet = null, ask, fetchImpl = (...a) => fetch(...a), bases = EXPLORERS, hrp = 'bc', now, call = {}, counterFor: counterOf = (ref) => counterFor(ref, { fetchImpl, call }), vet = (ns, o) => withKey((t) => t.bridgeUx().lineage(ns, o)) }) {
  const asset = { btcAsset: TAC_ASSET, evmAsset: TAC_ASSET, ...pins };
  const { prims, btc, seed, evm } = sides({ T, ux, priv, hrp, bases, fetchImpl, asset, seedTag: 'tacit-fastbridge-user-seed', wallet, ask });
  const store = makeLocalStore(`tacit-fastbridge-v1:mainnet:${pubHex}:`);
  // a note the regular bridge holds (a bridge of its own in progress on it) is not one a fast bridge takes, and the other way round
  const taken = (txid, vout) => { try { return !!T.bridgeUx().isReserved(txid, vout); } catch { return false; } };
  const market = makeFastBridgeMarket({ btc, evm, store, seed, pins: asset, counterFor: counterOf, makeClient: (a) => makeFastBridgeClient({ ...a, taken }), ...(now ? { now } : {}) });
  const notes = () => withKey((t) => notesOf(t, asset.btcAsset));
  const balance = async () => (await notes()).reduce((s, n) => s + n.amount, 0n);
  const fastFirst = async (all, quotes) => untrackedFirst(all, await withKey((t) => t.bridgeUx().noteTracking(all)).catch(() => null),
    (rest) => quotes.length > 0 && quotes.every(({ provider, quote }) => market.clientFor(provider.ref).pickNotes(rest, quote.btcValue)));
  const run = tendedRun(market, `tacit-fastbridge-tend:${pubHex}`);
  // `only` ([{ txid, vout }]) names the notes a bridge may spend, for a form that picks a note; otherwise the key's notes, the ones the
  // bridge does not track first. A provider that screens a lock (it says nothing of it in its terms) is given only notes the bridge's proof
  // follows: the notes the lock would spend are looked at first (`followed`) and one it would refuse is left out. A provider that takes any
  // TAC (`terms.anyTac`) is given whatever covers the amount, with no look at all. So a holder never picks a kind of TAC: the lock goes
  // to the best provider that takes what it must spend.
  const takesAny = (x) => !!(x.quote && x.quote.lineage === true) || !!(x.provider && x.provider.terms && x.provider.terms.anyTac);
  // What notes a quote may spend: 'any' for a provider that takes any TAC or a single-rate lineage quote, the quote's
  // own class for a class-priced one (that class and cheaper, never dearer), and null for a screening provider.
  const modeOf = (x) => (x.quote && x.quote.lineageClass) || (takesAny(x) ? 'any' : null);
  const pool = async (quotes, only, mode = null, onProgress = null) => {
    const all = await notes();
    let tiers;
    if (only) {
      const want = new Set(only.map((o) => `${o.txid}:${o.vout}`));
      tiers = [all.filter((n) => want.has(`${n.txid}:${n.vout}`))];
    } else {
      const first = await fastFirst(all, quotes);
      tiers = first === all ? [all] : [first, all];
    }
    if (!quotes.length || (!vet && !mode)) return tiers[0];
    const client = market.clientFor(quotes[0].provider.ref), amount = quotes[0].quote.btcValue;
    const pick = async (set) => { const p = client.pickNotes(await client.freeNotes(set), amount); return p && p.notes; };
    // A screening provider that prices classes (`stuckBps` in its terms) is not given a note of a priced class under a
    // plain quote: that note is left out here, the refusal names its class, and the page asks for that class's quote.
    const priced = quotes[0].provider?.terms?.stuckBps ? Object.keys(quotes[0].provider.terms.stuckBps) : null;
    return followed(tiers, pick, mode === 'any' ? async (ns) => new Map(ns.map((n) => [noteId(n), { state: 'tracked' }])) : (ns) => vet(ns, { onProgress }),
      mode && mode !== 'any' ? { allowClass: mode } : priced ? { refuseClasses: priced } : {});
  };
  // The quotes are tried best first, each with the notes its provider takes; one whose notes the bridge's proof cannot follow is passed
  // over for a provider that takes any TAC, and when there is none the holder is told (code 'lineage') and nothing is locked.
  async function begin(quotes, only, onProgress) {
    const plans = new Map();
    const planFor = (mode) => { if (!plans.has(mode)) plans.set(mode, pool(quotes, only, mode, onProgress).then((notes) => ({ notes }), (error) => ({ error }))); return plans.get(mode); };
    let refused = null, last = null;
    for (const x of quotes) {
      const plan = await planFor(modeOf(x));
      if (plan.error) { if (plan.error.code === 'lineage') { refused ||= plan.error; continue; } throw plan.error; }
      try { return await market.start({ quotes: [x], notes: plan.notes }); } catch (e) {
        last = e;
        if (!/cannot hold that amount/.test(String((e && e.message) || e))) throw e;
      }
    }
    throw last || refused || new Error('the provider cannot hold that amount');
  }
  // A bridge no one provider can take, split across several (fast/sweep.js). The parts are planned from the providers' terms and the key's notes,
  // each part is quoted by its own provider, and what the lot costs on Bitcoin is priced. Only providers that take any TAC are asked: a part is not
  // looked at note by note. `exclude` holds provider ids left out. Resolves to { ok: true, legs, fee, receive, minConfs, cost, high } or
  // { ok: false, why }: 'size' (the providers hold less together), 'notes' (the key's notes cannot be shared out, one lock to a note), 'busy'
  // (a provider did not quote its part, and no other split is left).
  async function sweepOffer(providers, units, { exclude = new Set() } = {}) {
    const amount = BigInt(units), client = market.clientFor(null), all = await notes(), free = await client.freeNotes(all), skip = new Set(exclude);
    let busy = null;
    for (let round = 0; round < 3; round++) {
      const plans = splitAmount({ amount, providers, exclude: skip });
      if (!plans.length) return busy || { ok: false, why: 'size' };
      let chosen = null;
      for (const plan of plans.slice(0, 12)) {
        const funded = assignNotes(plan.legs.map((l) => l.amount), free, client.pickNotes);
        if (funded) { chosen = { plan, funded }; break; }
      }
      // `fit`: the most that these notes and providers can carry now (one part, or a split they can be shared out for), so the page can say what to bridge instead
      if (!chosen) return { ok: false, why: 'notes', parts: plans[0].legs.length, notes: free.length, held: free.reduce((s, n) => s + BigInt(n.amount), 0n), fit: reachable({ providers, notes: free, pick: client.pickNotes, exclude: skip }) };
      const legs = await Promise.all(chosen.plan.legs.map(async (l, i) => {
        const r = await market.quoteAll([l.provider], l.amount);
        return { provider: l.provider, amount: l.amount, notes: chosen.funded[i].notes, quote: r.quotes[0] ? r.quotes[0].quote : null, error: r.failed[0] ? r.failed[0].error : null };
      }));
      const bad = legs.filter((l) => !l.quote);
      if (bad.length) { for (const b of bad) skip.add(b.provider.id); busy = { ok: false, why: 'busy', error: bad[0].error }; continue; }
      // priced part by part as they are locked; a cost that cannot be read (an explorer is down) is left unsaid, as for a single bridge
      const priced = await market.sweepCost({ legs, notes: all }).catch(() => null);
      const sats = (k) => (priced ? priced.legs.reduce((s, c) => s + (c && c[k] ? c[k] : 0), 0) : 0);
      const stuck = priced && !priced.ok ? priced.legs[priced.at] : null;
      return {
        ok: true, amount, legs,
        fee: legs.reduce((s, l) => s + (l.quote.btcValue - l.quote.evmAmount), 0n), receive: legs.reduce((s, l) => s + l.quote.evmAmount, 0n),
        minConfs: Math.max(...legs.map((l) => Number(l.quote.minConfs) || 1)),
        cost: priced ? { total: sats('total'), take: sats('take'), short: !!(stuck && stuck.short), at: priced.ok ? null : priced.at, need: stuck ? stuck.need || null : null, have: stuck ? stuck.have || null : null } : null,
        high: { fee: legs.some((l) => l.quote.highFee), take: legs.some((l) => l.quote.highTake) },
      };
    }
    return busy || { ok: false, why: 'busy' };
  }
  // The most this key can bridge now, as far as its notes reach (fast/sweep.js reachable): what Max fills in.
  const maxNow = async (providers) => { const client = market.clientFor(null); return reachable({ providers, notes: await client.freeNotes(await notes()), pick: client.pickNotes }); };
  const startSweep = async (offer) => market.sweep({ legs: offer.legs.map(({ provider, quote, notes: legNotes }) => ({ provider, quote, notes: legNotes })), notes: await notes() });
  return {
    address: prims.wallet.address(), notes, balance, market,
    quoteAll: (providers, units, o) => market.quoteAll(providers, units, o),
    sweepOffer, startSweep, maxNow,
    // what the lock would cost on Bitcoin for a quote and whether the address can pay it (nothing is stored or sent)
    cost: async ({ quote, provider, only, onProgress }) => {
      const ref = provider ? provider.ref : null, p = provider || { ref };
      return market.clientFor(ref).cost({ quote, notes: await pool([{ provider: p, quote }], only, modeOf({ provider: p, quote }), onProgress) });
    },
    start: async ({ quotes, only, onProgress }) => begin(quotes, only, onProgress),
    // Which providers could take a lock for `units` of this key's TAC: 'all' (it can be built from notes the bridge's proof follows, so any
    // provider takes it), 'any' (it must spend some the proof does not follow, so only a provider that takes any TAC does), or 'none' (the
    // notes do not cover it). A history that could not be read throws (code 'lineage_unread').
    reach: async (units) => {
      const client = market.clientFor(null), all = await notes();
      const pick = async (set) => { const p = client.pickNotes(await client.freeNotes(set), units); return p && p.notes; };
      if (!vet || !(await pick(all))) return vet ? 'none' : 'all';
      try { await followed([all], pick, (ns) => vet(ns)); return 'all'; } catch (e) { if (e && e.code === 'lineage') return 'any'; throw e; }
    },
    records: market.records, run, recover: market.recover,
  };
}

// ── tETH brought back to Ethereum through a provider (fastbridge-teth.js): the same market, with bound transfers, the pool's ether paid, and
// stores, a tending lock and a key derivation of its own, so neither bridge ever takes up the other's swaps. ──
//
//   const t = await openTeth({ T, withKey, ux, priv, pubHex, wallet })
//   -> { address, notes() ({ ok, held }: what a lock may spend now, and the rest with why), quoteAll(providers, units), cost, start, records, run, recover }
export const TETH_PAIR = { btcAsset: TETH_ASSET, evmAsset: TETH_ASSET, named: true };
export const tethSwapPrefix = (pubHex) => `tacit-fastbridge-teth-v1:mainnet:${pubHex}:`;
export async function openTeth({ T, withKey, ux, priv, pubHex, wallet = null, ask, fetchImpl = (...a) => fetch(...a), bases = EXPLORERS, hrp = 'bc', now, call = {}, counterFor: counterOf = (ref) => counterFor(ref, { fetchImpl, call }), live = liveReader({ fetchImpl }), returnedNotes = returnedNotesOf }) {
  const { prims, btc, seed, evm } = sides({ T, ux, priv, hrp, bases, fetchImpl, asset: TETH_PAIR, seedTag: 'tacit-fastbridge-user-teth-seed', wallet, ask, builderOf: (p) => tethBtcTx({ prims: p, kit: tacitKit(T), binding: ux.chainBindingHex() }) });
  const store = makeLocalStore(tethSwapPrefix(pubHex));
  const taken = (txid, vout) => { try { return !!T.bridgeUx().isReserved(txid, vout) || !!T.noteJustSpent?.(txid, vout); } catch { return false; } };
  const market = makeFastBridgeMarket({ btc, evm, store, seed, pins: TETH_PAIR, counterFor: counterOf, makeClient: (a) => makeFastBridgeClient({ ...a, taken }), ...(now ? { now } : {}) });
  // the key's tETH at its trading address and where it arrived from Ethereum (Taproot), each once
  const all = async () => {
    const mine = [...(await withKey((t) => notesOf(t, TETH_ASSET))), ...(await withKey((t) => returnedNotes(t, TETH_ASSET)))];
    const seen = new Set();
    return mine.filter((n) => !seen.has(noteId(n)) && seen.add(noteId(n)) && !T.noteJustSpent?.(n.txid, n.vout));
  };
  const notes = async () => { const mine = await all(); return mine.length ? sortNotes(mine, await live()) : { ok: [], held: [] }; };
  const spendable = async () => {
    const { ok } = await notes();
    if (!ok.length) throw new Error('none of this key\'s tETH can be locked yet');
    return ok;
  };
  const clientOf = (provider) => market.clientFor(provider ? provider.ref : null);
  return {
    address: prims.wallet.address(), notes, market,
    quoteAll: (providers, units, o) => market.quoteAll(providers, units, o),
    // the most one lock can carry: the largest notes together, as many as a lock spends
    most: async (list) => {
      const free = await clientOf(null).freeNotes(list || (await notes()).ok);
      const sum = free.map((n) => BigInt(n.amount)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)).reduce((acc, v) => {
        const next = acc + v;
        return clientOf(null).pickNotes(free, next) ? next : acc;
      }, 0n);
      return sum;
    },
    cost: async ({ quote, provider }) => clientOf(provider).cost({ quote, notes: await spendable() }),
    start: async ({ quotes }) => market.start({ quotes, notes: await spendable() }),
    records: market.records, recover: market.recover,
    run: tendedRun(market, `tacit-fastbridge-teth-tend:${pubHex}`),
  };
}

// ── private TAC sent for TAC on Bitcoin: the other direction, with a provider whose ad has `reverse` terms (fastbridge-reverse-client.js) ──
// The provider locks a Bitcoin note first; the key locks its private TAC in the pool for the provider; the provider claims it, which gives the key
// what it needs to take the Bitcoin note. One client for each provider (its quotes and swaps are kept apart), and the providers a key has asked are
// remembered, so a swap that outlasts the page is tended again when the page opens. `clientOf(provider)` is for a test.
export async function openReverse({ T, withKey, ux, priv, pubHex, pins = {}, wallet = null, ask, fetchImpl = (...a) => fetch(...a), bases = EXPLORERS, hrp = 'bc', now, call = {}, storage = globalThis.localStorage, clientOf = null }) {
  const asset = { btcAsset: TAC_ASSET, evmAsset: TAC_ASSET, ...pins };
  // the user reads the notes the provider locks (it is the Ethereum locker here), so its Bitcoin side reads the pool as a provider's does (forNotes)
  const { btc, seed, evm } = sides({ T, ux, priv, hrp, bases, fetchImpl, asset, seedTag: 'tacit-fastbridge-user-reverse-seed', forNotes: true, wallet, ask });
  const prefix = `tacit-fastbridge-reverse-v1:mainnet:${pubHex}:`;
  const callOf = (ref) => (ref && ref.kind === 'mailbox'
    ? makeMailboxCall({ board: makeBoardClient({ base: ref.boardBase, fetchImpl }), gateway: ref.gateway, claimPub: ref.claimPub || null, ...(now ? { now } : {}), ...call })
    : makeHttpCall({ base: ref && ref.base, fetchImpl }));
  const readIndex = () => { try { const j = JSON.parse(storage.getItem(prefix + 'providers') || '[]'); return Array.isArray(j) ? j.filter((p) => p && typeof p.id === 'string' && p.ref && typeof p.ref === 'object') : []; } catch { return []; } };
  const writeIndex = (list) => { try { storage.setItem(prefix + 'providers', JSON.stringify(list)); } catch { /* not kept: the swap is still in its own store */ } };
  const clients = new Map();
  const clientFor = (p) => {
    if (!clients.has(p.id)) {
      clients.set(p.id, clientOf ? clientOf(p) : makeReverseClient({
        lp: makeReverseCounter(callOf(p.ref)), btc, evm, seed, ...(now ? { now } : {}),
        store: makeLocalStore(`${prefix}${p.id}:swaps:`, storage), quoteStore: makeLocalStore(`${prefix}${p.id}:quotes:`, storage),
        pins: { btcAsset: asset.btcAsset, evmAsset: asset.evmAsset },
      }));
    }
    return clients.get(p.id);
  };
  const remember = (p) => { const list = readIndex(); if (!list.some((x) => x.id === p.id)) writeIndex([...list, { id: p.id, name: p.name || 'Provider', ref: p.ref }].slice(-20)); };
  const newest = (a, b) => (b.created || 0) - (a.created || 0);
  const clock = () => (now ? now() : Math.floor(Date.now() / 1000));
  // A swap the key asked a provider for has no record of its own until the provider has locked and its offer is taken: until then (and if the provider never locks)
  // it is only in the quote store. The panel lists it from there, so a press is never followed by nothing on the page.
  const asked = async (p) => {
    const swaps = makeLocalStore(`${prefix}${p.id}:swaps:`, storage), out = [];
    for (const q of await makeLocalStore(`${prefix}${p.id}:quotes:`, storage).list()) {
      if (!q.swapId || (q.settled && !q.gaveUp) || await swaps.get(q.swapId)) continue;
      if (q.gaveUp && clock() - (q.startedAt || 0) > 7 * 86400) continue;
      out.push({
        id: q.swapId, phase: q.gaveUp ? 'aborted' : 'asked', title: q.gaveUp ? 'Stopped' : 'Asking the provider', ended: !!q.gaveUp,
        detail: q.gaveUp ? `${String(q.gaveUp).replace(/\.$/, '')}. Nothing of yours was locked.` : 'The provider is being asked to lock its Bitcoin. Your TAC is not locked until it has.',
        amount: String(q.evmAmount ?? '0'), receive: String(q.btcValue ?? '0'), created: q.startedAt || 0, provider: p.name,
      });
    }
    return out;
  };
  const gather = async (p, swapsOf) => [...(await swapsOf(p)).map((r) => ({ ...r, provider: p.name })), ...(await asked(p).catch(() => []))];
  const records = async () => {
    const out = [];
    for (const p of readIndex()) { try { out.push(...(await gather(p, (x) => clientFor(x).records()))); } catch { /* a store that cannot be read shows nothing */ } }
    return out.sort(newest);
  };
  // one pass over every provider asked (a provider that does not answer is tried again next pass)
  const pump = async () => {
    const out = [];
    for (const p of readIndex()) {
      try { out.push(...(await gather(p, (x) => clientFor(x).pump()))); }
      // a pass that fails (an explorer that refuses, a provider that does not answer) still shows what is kept for this provider, so a swap does not vanish from the list while it goes on: the next pass tries again
      catch { try { out.push(...(await gather(p, (x) => clientFor(x).records()))); } catch { /* a store that cannot be read shows nothing */ } }
    }
    return out.sort(newest);
  };
  // Tended by one page at a time, as the other direction's swaps are (the others show what is stored, and the first of them takes over when it closes)
  const run = ({ everyMs = 15000, onChange = () => {} } = {}) => {
    let stopped = false, busy = false;
    const once = async () => { if (busy || stopped) return; busy = true; try { onChange(await pump()); } catch { /* the next pass */ } finally { busy = false; } };
    const view = async () => { try { onChange(await records()); } catch { /* the next pass */ } };
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
    if (!locks || typeof locks.request !== 'function') { once(); const t = setInterval(once, everyMs); return () => { stopped = true; clearInterval(t); }; }
    let tending = false, release = () => {};
    view();
    const timer = setInterval(() => { if (tending) once(); else view(); }, everyMs);
    locks.request(`tacit-fastbridge-reverse-tend:${pubHex}`, () => new Promise((resolve) => { if (stopped) return resolve(); tending = true; release = resolve; once(); })).catch(() => {});
    return () => { stopped = true; clearInterval(timer); release(); };
  };
  return {
    address: btc.address,
    // the private TAC the key can send now (its pool balance less what a lock's note cut costs)
    available: () => evm.available(),
    quote: async ({ provider, units }) => clientFor(provider).quote(units),
    start: async ({ provider, quote }) => { const r = await clientFor(provider).start({ quote }); remember(provider); return r; },
    records, pump, run,
  };
}

// ── TAC made ready for Ethereum: bound notes and the fast lane ──

// A bind is opt-in and small while the fast lane is new: at most this much at a time, and at least what a move's fee leaves worth moving.
export const BIND_MIN = 10n * 10n ** 8n, BIND_MAX = 1000n * 10n ** 8n;
// reflection takes blocks 24 deep, then its proof lands
const REFLECT_DEPTH = 24, REFLECT_LAG_MINS = 40;
const NULLIFIER_SPENT_SLOT = 70n;

//   const b = await openBound({ T, withKey, ux, priv, pubHex, witnessBase, asset, ticker, feeTicker, min, max })      (asset: TAC unless named)
//   -> { notes(), balance(), bound(), bind({ amount }), move(note), unbind(note) }
// notes() are what a bind spends: the key's notes of the asset at its trading address and those back from Ethereum at its Taproot address; bound() the bound notes there, each
// { txid, vout, amount, state: 'waiting' | 'ready' | 'moved' | 'spent', etaMins }; move() spends one into the key's private balance,
// the relay settling it for a fee taken from the note (`feeTicker` null: no fee, for tETH, out of which the pool takes none). unbind() puts a bound note back at the trading address as an ordinary note (for any asset but TAC, as a bound
// transfer: only TAC folds an unbound one).
// TAC that came back from Ethereum: cross-out mints at the Taproot address, opened from the key (tacit.js crossoutNotes), the ones
// the worker says were minted. A bind spends them where they are, by key path, with no move to the trading address first.
export async function returnedNotesOf(t, asset = TAC_ASSET) {
  const known = {};
  try { for (const r of t.crossoutUx().list(hex(t.wallet.pub))) if (r.settle && r.settle.claimId) known[String(r.settle.claimId).toLowerCase()] = { amount: BigInt(r.source.amount ?? r.source.value), nullifier: r.id }; } catch { /* opened from the chain instead */ }
  const found = await t.crossoutNotes().discover({ walletPriv: t.wallet.priv, assetIds: [asset], known });
  return found.filter((n) => n.confirmed && n.credited === true && n.amount != null && n.blinding != null)
    .map((n) => ({ txid: n.txid, vout: n.vout, value: n.sats, amount: BigInt(n.amount), blinding: BigInt(n.blinding), taproot: true }));
}

export async function openBound({ T, withKey, ux, priv, pubHex, witnessBase = 'https://api.tacit.finance', fetchImpl = (...a) => fetch(...a), bases = EXPLORERS, hrp = 'bc', returnedNotes = returnedNotesOf,
  asset = TAC_ASSET, ticker = 'TAC', feeTicker = 'cTAC', min = BIND_MIN, max = BIND_MAX }) {
  const { prims } = makeBtcWallet({ priv, hrp, fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 });
  if (prims.wallet.address() !== T.wallet.address()) throw new Error('The Bitcoin address of this key is not the one the wallet reads. Nothing was done.');
  const binding = ux.chainBindingHex();
  const btc = makeEsploraBtcChain({ bases, prims, builder: null, fetchImpl, route: hrp === 'bc' ? esploraBtcRoute : null });
  const binder = makeBtcBind({ prims, kit: tacitKit(T), target: binding });
  const getStorageAt = (to, slot) => ux.rpc('eth_getStorageAt', [to, slot, 'latest']);
  const roots = makePoolRoots({ pool: ux.cfg.pool, getStorageAt, keccak256: keccak_256 });
  const authKey = '0x' + hex(prims.wallet.xonly());
  const taproot = p2trAddress(prims.wallet.xonly(), hrp);
  const witnessFor = async (body) => {
    const r = await fetchImpl(`${witnessBase.replace(/\/$/, '')}/reflection/note-witness?network=mainnet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`the relay could not say whether the note is ready (${r.status})`);
    return r.json();
  };
  const spentOnEthereum = async (nu) => {
    const slot = '0x' + hex(keccak_256(hexToBytes(String(nu).replace(/^0x/, '').padStart(64, '0') + NULLIFIER_SPENT_SLOT.toString(16).padStart(64, '0'))));
    return BigInt(await getStorageAt(ux.cfg.pool, slot)) !== 0n;
  };
  const utxosAt = async (address) => {
    const routed = hrp === 'bc' ? esploraRead(`/address/${address}/utxo`, { signal: AbortSignal.timeout(20000) }) : null;
    if (routed) {   // (through the private route; it is not asked of the explorers in the open when the road fails)
      const r = await routed;
      if (!r.ok) throw new Error(`the Taproot address could not be read (${r.status})`);
      return r.json();
    }
    for (const b of bases) {
      try { const r = await fetchImpl(`${b}/address/${address}/utxo`, { signal: AbortSignal.timeout(20000) }); if (r.ok) return r.json(); } catch { /* the next explorer */ }
    }
    throw new Error('no explorer answered for the Taproot address');
  };

  // what a bind can spend: the trading address's notes and the returned ones
  const notes = async () => [...(await withKey((t) => notesOf(t, asset))), ...(await withKey((t) => returnedNotes(t, asset)).catch(() => []))];
  const balance = async () => (await notes()).reduce((s, n) => s + n.amount, 0n);

  async function bound() {
    const [utxos, tip] = await Promise.all([utxosAt(taproot), btc.tip()]);
    const out = [];
    for (const u of utxos) {
      const tx = await btc.fetchTx(u.txid);
      const o = tx && openBoundNote({ tacit: T, priv: prims.wallet.priv, pub: prims.wallet.pub, tx, vout: u.vout });
      if (!o || '0x' + o.target !== binding.toLowerCase() || o.asset !== asset) continue;
      const note = { txid: u.txid, vout: u.vout, value: u.value, amount: o.amount, blinding: o.blinding, asset: '0x' + o.asset };
      const height = u.status && u.status.confirmed ? u.status.block_height : null;
      const lane = height ? await fastLaneNote({ pool: ux.pool, roots, witnessFor, note, authKey, chainBinding: binding }) : { ready: false, why: 'reflecting' };
      const moved = lane.nullifier ? await spentOnEthereum(lane.nullifier) : false;
      const left = height ? Math.max(0, height + REFLECT_DEPTH - tip) * 10 + REFLECT_LAG_MINS : REFLECT_DEPTH * 10 + REFLECT_LAG_MINS + 10;
      const state = moved ? 'moved' : lane.ready ? 'ready' : lane.why === 'spent' ? 'spent' : 'waiting';
      out.push({ ...note, state, etaMins: state === 'waiting' ? left : 0, lane });
    }
    return out.sort((a, b) => (a.state === b.state ? (a.amount > b.amount ? -1 : 1) : a.state === 'ready' ? -1 : 1));
  }

  // The notes the reflection tracks (its live set, keyed keccak(txid ‖ vout) in internal byte order). The reflection folds a bind
  // only when every note it spends is tracked; a bind of any other note would make a bound note that never becomes ready.
  async function tracked() {
    const r = await fetchImpl(`${witnessBase.replace(/\/$/, '')}/reflection/live?network=mainnet`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`the relay could not list the notes it tracks (${r.status})`);
    const j = await r.json();
    if (!Array.isArray(j.liveTriples)) throw new Error('the relay could not list the notes it tracks');
    return new Set(j.liveTriples.map((t) => String(t[0]).toLowerCase()));
  }
  const keyOf = (n) => {
    const b = new Uint8Array(36);
    b.set(hexToBytes(n.txid).reverse(), 0);
    new DataView(b.buffer).setUint32(32, n.vout >>> 0, true);
    return '0x' + hex(keccak_256(b));
  };

  // BIND: `amount` of the key's tracked notes, from its largest, into a bound note of that size (and the rest, bound too, when a note is larger)
  const units = (v) => `${v / 10n ** 8n}${v % 10n ** 8n ? `.${String(v % 10n ** 8n).padStart(8, '0').replace(/0+$/, '')}` : ''}`;
  async function bind({ amount }) {
    const want = BigInt(amount);
    if (want < min || want > max) throw new Error(`make ready between ${units(min)} and ${units(max)} ${ticker} at a time`);
    const [mine, live] = await Promise.all([notes(), tracked()]);
    const all = mine.filter((n) => live.has(keyOf(n))).sort((a, b) => (a.amount > b.amount ? -1 : 1));
    const held = all.reduce((s, n) => s + n.amount, 0n);
    if (held < want) throw new Error(held < mine.reduce((s, n) => s + n.amount, 0n) ? `only ${units(held)} ${ticker} of yours can be made ready now: the rest is newer than the bridge's last check, or older than it tracks (bridge that from the front page)` : 'your TAC on Bitcoin does not cover that amount');
    const picked = [];
    let sum = 0n;
    for (const n of all) { if (sum >= want || picked.length >= 8) break; picked.push(n); sum += n.amount; }
    if (sum < want) throw new Error(`your ${ticker} on Bitcoin does not cover that amount in one go`);
    const pair = binder.bindTransfer({ asset: hexToBytes(asset), notes: picked, sizes: sum > want ? [want, sum - want] : [want], satsUtxos: await btc.satsUtxos(), feeRate: await btc.feeRate() });
    await btc.broadcast(pair);
    T.markNotesSpent?.(picked);      // the wallet's own lists drop them at once
    return { txid: pair.revealTxid, rest: sum > want ? sum - want : 0n };
  }

  // MOVE: one ready bound note into the key's private balance, the relay settling it for a fee from the note. Out of an escrow-backed asset leaving Bitcoin this way
  // (tETH) the pool takes no fee (it refuses the op, BtcHomedValueExitMustBridge): with `feeTicker` null the whole note arrives and the relay sends it on its free
  // settles, unsealed so the API can see there is no fee (a fee-less move shows no amounts either way).
  async function move(n) {
    const lane = await fastLaneNote({ pool: ux.pool, roots, witnessFor, note: n, authKey, chainBinding: binding });
    if (!lane.ready) throw new Error(lane.why === 'reflecting' ? 'this note is not ready yet' : lane.why === 'spent' ? 'this note is already spent' : 'the relay and the pool differ for now: try again in a few minutes');
    const fee = feeTicker ? await ux.quoteTransferFee(BigInt(n.amount), feeTicker) : 0n;
    if (feeTicker && fee >= BigInt(n.amount)) throw new Error('this note is smaller than the fee of moving it');
    return ux.fastlaneExit({ walletPriv: priv, notes: [lane.input], authPriv: '0x' + hex(prims.wallet.priv), spendRoot: lane.spendRoot, bitcoinSpentRoot: lane.bitcoinSpentRoot, fee, selfRelay: false,
      ...(feeTicker ? {} : { waitOpts: { viaRelay: true } }) });
  }

  // UNBIND: one bound note back to an ordinary note at the trading address (usable on Bitcoin once the reflection passes it)
  async function unbind(n) {
    const back = asset === TAC_ASSET ? binder.unbindTransfer : binder.returnTransfer;
    const pair = back({ asset: hexToBytes(asset), note: n, satsUtxos: await btc.satsUtxos(), feeRate: await btc.feeRate() });
    await btc.broadcast(pair);
    T.markNotesSpent?.([n]);
    return { txid: pair.revealTxid };
  }

  return { notes, balance, bound, bind, move, unbind, taproot };
}

// ── the key's own provider ──

// Whether the one who provides is at the page: a tab that has been in the background for a while (a laptop closing, another tab) may not be
// there to finish what it takes on, so it takes on nothing new until it is back. Swaps already under way are tended and answered all the same.
const AWAY_AFTER_MS = 30000;
function presence(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.addEventListener !== 'function') return () => true;
  let hiddenAt = doc.hidden ? Date.now() : null;
  doc.addEventListener('visibilitychange', () => { hiddenAt = doc.hidden ? (hiddenAt ?? Date.now()) : null; });
  return () => hiddenAt == null || Date.now() - hiddenAt < AWAY_AFTER_MS;
}

export async function openProvider({ T, withKey, ux, priv, pubHex, boards = [], name = null, wallet = null, ask, fetchImpl = (...a) => fetch(...a), bases = EXPLORERS, hrp = 'bc', now = () => Math.floor(Date.now() / 1000), tickSecs = 15, pollMs = 3000, present = presence(), vet = (ns) => withKey((t) => t.bridgeUx().lineage(ns)) }) {
  const asset = { btcAsset: TAC_ASSET, evmAsset: TAC_ASSET };
  let evmLog = () => {};
  const { prims, btc, seed, evm } = sides({ T, ux, priv, hrp, bases, fetchImpl, asset, seedTag: 'tacit-fastbridge-lp-seed', forNotes: true, wallet, ask, log: (o) => evmLog(o) });
  const claimPub = hex(prims.wallet.pub);
  const adName = name || defaultAdName(claimPub);
  // What the last post of the ad did, on each board: the ad that stands (until when, under what name) or why it was not taken. This is what
  // tells the one who provides whether bridgers can see them: `status().listed` while an ad stands, `adError` when the boards turn it away.
  const posted = new Map();
  const swaps = makeLocalStore(`tacit-fastlp-v1:mainnet:${pubHex}:swaps:`), quoteStore = makeLocalStore(`tacit-fastlp-v1:mainnet:${pubHex}:quotes:`);
  const keys = gatewayOf(priv);
  // more Bitcoin confirmations for a larger amount
  const confs = (v) => (BigInt(v) >= 10_000n * 10n ** 8n ? 3 : BigInt(v) >= 1_000n * 10n ** 8n ? 2 : 1);
  let service = null, stops = [], running = false, starting = false, accepting = false, lastError = null, busy = false;

  async function status() {
    const recs = await swaps.list();
    const done = recs.filter((r) => r.phase === 'done');
    // `taking`: new bridges are being answered now (a tab left in the background answers none, and posts no ad). `listed`: an ad of this
    // provider stands on a board. `adError`: the boards turned the last post away, and no earlier one stands.
    const t = now(), seen = [...posted.values()], live = seen.find((p) => p.until && p.until > t), failed = seen.find((p) => p.error);
    return {
      running, accepting, open: recs.filter((r) => !TERMINAL.includes(r.phase)).length, done: done.length,
      earned: done.reduce((a, r) => a + (BigInt(r.offer.btc.value) - BigInt(r.offer.evm.amount)), 0n), lastError,
      lastTake: done.filter((r) => r.take).sort((a, b) => (b.updated || 0) - (a.updated || 0))[0]?.take.txid ?? null,
      held: service && service.held ? await service.held().catch(() => null) : null,
      taking: running && accepting && present(),
      listed: running && accepting && live ? { name: live.name, until: live.until } : null,
      adError: running && accepting && !live && failed ? failed.error : null,
    };
  }
  async function inventory() {
    return { pool: await evm.available(), address: btc.address, claimPub };
  }
  const configOf = (s) => ({
    claimPub, csvBlocks: 144, alertSecs: 3600, anyTac: s.anyTac !== false && !s.stuckBps && !s.stuckPolicy,
    quote: { btcAsset: asset.btcAsset, evmAsset: asset.evmAsset, minAmount: s.minAmount, maxAmount: s.maxAmount, feeBps: s.feeBps, flatFee: s.flatFee, validSecs: 600, ...(s.anyTac === false && Number.isInteger(s.lineageBps) && s.lineageBps > 0 ? { lineageBps: s.lineageBps } : {}), ...(s.anyTac === false && s.stuckBps ? { stuckBps: s.stuckBps } : {}) },
    policy: {
      minCsv: 72, evmWindowSecs: 4 * 3600, minClaimSecs: 3600, claimSlackSecs: 7200, roundSecs: 600, refundMarginSecs: 600, maxOfferAgeSecs: 3600,
      minAmount: s.minAmount, maxAmount: s.maxAmount, minConfsFor: confs, ...(s.anyTac === false ? { screen: lineageScreen(vet, s.stuckPolicy || (s.stuckBps ? { classes: Object.fromEntries(Object.entries(s.stuckBps).map(([k, v]) => [k, { bps: v }])) } : null)) } : {}),
    },
  });
  // Starts the swaps that are open on their way (the takes and the refunds are not to be left), and, when `accept` is set, answers
  // requests and posts the ad on every board. Settings: { feeBps, flatFee, minAmount, maxAmount } in base units, and `anyTac` (taken unless false: see `screen`).
  async function start({ settings = {}, accept = true } = {}) {
    // a start is not running until it has read the holds it keeps and the Bitcoin lock of each; a second start in that time would step the
    // same swaps twice, so there is one at a time
    if (running || starting) return;
    starting = true;
    // what the service finds wrong is said in the panel (a lock it could not check, a request that failed), not kept from the one who provides
    const said = (o) => { if (o.level === 'error' || o.level === 'warn') lastError = `${o.msg}${o.error ? `: ${o.error}` : ''}`.slice(0, 200); };
    evmLog = said;
    service = makeLpService({ seed, btc, evm, swaps, quoteStore, config: configOf({ ...PROVIDER_DEFAULTS, ...settings }), now, log: said });
    try { await service.start(); } finally { starting = false; }
    running = true; accepting = !!accept; lastError = null;
    const note = (o) => { lastError = o.error || o.msg || null; };
    // what is new is taken on only while the one who provides is at the page: a quote, a reservation, or an offer for a swap not stored yet
    const away = { status: 200, body: { ok: false, retry: true, why: 'the provider is away from its page right now: try again shortly, or another provider' } };
    const isNew = async (req) => req.method === 'POST' && (req.path === '/quote' || req.path === '/reserve' || (req.path === '/offer' && !(req.body && req.body.offer && (await swaps.get(String(req.body.offer.swapId || '').toLowerCase().replace(/^0x/, ''))))));
    // a provider that only finishes (accept false) answers what is open and takes on nothing new, as one away from its page does
    const taking = () => accept && present();
    const handle = async (req) => (!taking() && (await isNew(req)) ? (req.path === '/quote' ? { status: 503, body: { error: away.body.why } } : away) : service.handle(req));
    // The ad is posted while it is at the page, or while a bridge it took on is open: the board carries a user's requests only to a provider
    // whose ad stands, and a user whose bridge is open must still reach it for the pool lock's offer. New bridges are declined while away.
    const openSwap = async () => (await swaps.list()).some((r) => !TERMINAL.includes(r.phase));
    const adHandle = async (req) => (taking() || (await openSwap()) ? service.handle(req) : { status: 503, body: null });
    // on the board whether it takes new bridges or only finishes open ones: a user whose bridge is open reaches it only through the board
    {
      posted.clear();
      const publishers = [];
      for (const base of boards) {
        const board = makeBoardClient({ base, fetchImpl });
        // the ad's own board client records each post, so the panel can say whether bridgers see this provider (and the board's reason when they do not)
        const adBoard = { ...board, async putAd(ad) {
          try { const r = await board.putAd(ad); posted.set(base, { at: ad.at, until: ad.until, name: adLabel(ad) }); return r; }
          catch (e) { posted.set(base, { error: String((e && e.message) || e).slice(0, 120) }); throw e; }
        } };
        const mail = makeMailboxServer({ board, keys, handle, signReply: (d) => signSchnorr(d, priv), now, pollMs, log: note });
        const ads = makeAdPublisher({ board: adBoard, handle: adHandle, claimPriv: priv, claimPub, keys, name: adName, now, everySecs: 60, log: note });
        mail.start(); ads.start();
        publishers.push(ads);
        stops.push(() => { mail.stop(); ads.stop(); });
      }
      // a tab that comes back is listed again at once, not at the next minute's post
      const doc = typeof document !== 'undefined' && document && typeof document.addEventListener === 'function' ? document : null;
      if (doc && publishers.length) {
        const back = () => { if (!doc.hidden) for (const p of publishers) p.publish().catch(() => { /* recorded in `posted`, and the next post tries again */ }); };
        doc.addEventListener('visibilitychange', back);
        stops.push(() => doc.removeEventListener('visibilitychange', back));
      }
    }
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await service.tick(); } catch (e) { lastError = String((e && e.message) || e).slice(0, 160); } finally { busy = false; }
    }, tickSecs * 1000);
    stops.push(() => clearInterval(timer));
  }
  function stop() { for (const f of stops) f(); stops = []; running = false; accepting = false; }
  return { address: btc.address, claimPub, inventory, start, stop, status, present, service: () => service };
}
