// The private hop on the swap page: the coin goes into the wallet's private balance in Starfish beta, waits for a block, and leaves again to
// the address typed, as the same coin (a private withdrawal) or swapped on its way out (the relay runs the route, the wallet fixes the least it
// may pay). Each hop has a row kept on this device, so it is followed across a reload. Its money is never held here: a deposit is in the
// Starfish wallet, which /starfish/ opens too, and a swap on its way out is in an escrow that only its own intent can pay out of.
import { walletRpcFetch, apiFetch, namesBox } from '/private-route.js?cb=53826a94';
import { keep, recall } from '/starfish/wallet/remember.js?cb=e111c505';

const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
const KEY = 'tacit-swap-hops';
const UNIT = 10n ** 10n;                                  // one value unit (1e-8 of a coin) in wei
export const HOP_COINS = Object.freeze({ '0x0000000000000000000000000000000000000000': 1, '0x6b175474e89094c44da98b954eedeac495271d0f': 3, '0xa1313eb9f3a445606d9583bcac3ebeb56a858279': 2, '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 4 });
const SYM = { 1: 'ETH', 2: 'TAC', 3: 'DAI', 4: 'wstETH' };
const BAD_ROW = ['failed', 'notmade', 'returned', 'superseded', 'gone'];   // a deposit no block will take
const HELD_UP = ['held', 'reclaimable', 'refused'];                        // Ethereum may hold it and a block may still take it: the row keeps watching
const HELD_WHY = 'No block has taken the deposit yet. One still may; Starfish shows it and can take it back.';
// said, as on the Starfish page, to a wallet that cannot open one: it signs differently each time, or is a smart contract
const ONE_WAY = 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.';
const FINAL = ['done', 'returned', 'failed', 'unsent'];
const RAN = 'abbdf9af';                                                    // ran(address) on the Starfish swap router
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const lc = (a) => String(a || '').toLowerCase();
const short = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fig = (units) => { const n = Number(units) / 1e8; return n >= 1000 ? n.toFixed(2) : String(Number(n.toPrecision(5))); };

/// Can a hop take `pay` in and pay `get` out? Another coin than the one paid in, and not ETH (the swap on the way out pays a token).
export const hopFits = (pay, get) => !!HOP_COINS[lc(pay)] && /^0x[0-9a-f]{40}$/.test(lc(get)) && lc(get) !== lc(pay) && HOP_COINS[lc(get)] !== 1;

// `desk`: what the money buys on its way out, in place of a swap to a token (a vault's shares: shop/vault-starfish.js). { key (where its rows are kept), verb, runs, terms(from) -> { relay, bounty },
// price(from, wei) -> { floor, quoted, … }, fields({ from, terms, to, priced }) -> what exitAndCall is given, said }. Without one a hop is the swap page's, as it was.
// env: { desk, wallet (the page's Ethereum wallet: sendTx, ensureMainnet), provider() (the one it is connected through), account(), askYes(text, opts), onChange(), storage, load (for a test) }
export function makeHops(env) {
  const storage = env.storage || localStorage, desk = env.desk || null, KEPT = desk?.key || KEY;
  const read = () => { try { const v = JSON.parse(storage.getItem(KEPT) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const write = (rows) => { storage.setItem(KEPT, JSON.stringify(rows)); };
  const mine = () => read().filter((r) => r.owner === lc(env.account()));
  // `from`: the step the row must still be at, so a slow read never writes over what happened meanwhile
  const patch = (id, p, from = null) => { const rows = read(), r = rows.find((x) => x.id === id); if (!r || (from && r.stage !== from)) return null; Object.assign(r, p); write(rows); env.onChange(); return r; };
  const drop = (id) => { write(read().filter((r) => r.id !== id)); env.onChange(); };
  // rows to send by themselves, and rows this page is depositing: kept in memory only, so neither outlives the page
  const auto = new Set(), inflight = new Set(), getting = new Set(), roots = new Map();
  const again = new Map();                                 // how often a row set to go by itself has met a read that failed in passing
  let lib = null, busy = false, ticking = false, locked = false, asks = 0;   // `asks`: how many times the Ethereum wallet has been asked for a signature or a transaction
  const lockName = (id) => `tacit-hop-${id}`;
  const withLock = (id, fn) => (globalThis.navigator?.locks ? navigator.locks.request(lockName(id), { ifAvailable: true }, (l) => (l ? fn() : null)) : fn());

  function load() {
    if (env.load) return env.load();
    return (lib ||= Promise.all([
      import('/vendor/tacit-deps.min.js'), import('/evm-wallet.js?cb=ea13b67f'), import('/json-rpc.js?cb=56a2ec58'), import('/starfish/wallet/starfish-v2-wallet.js?cb=03de9bc9'),
      import('/starfish/wallet/starfish-v2.js?cb=edd504be'), import('/starfish/wallet/swap.js?cb=20f63ade'), import('/starfish/wallet/code-note.js?cb=411af89f'),
      // (what those import in their turn, asked for with them: found one level after another, each level is one more wait for the server)
      import('/starfish/wallet/tacit_wallet_v2.js'), import('/starfish/wallet/activity.js?cb=7c413636'), import('/starfish/wallet/scan-cache.js?cb=bace8f03'), import('/starfish/wallet/exodus-local.js?cb=ed8913cd'), import('/starfish/wallet/move.js?cb=760cc2a1'), import('/starfish/wallet/box-complete.js?cb=58f2353e'), import('/starfish/wallet/move-guard.js?cb=933eedef'), import('/starfish/wallet/points-link.js?cb=ce2e8bf3'),
    ]).then(([d, ew, jr, wm, v2, sw, cn]) => {
      // the Starfish node and the relay are asked through the private route or not at all
      (globalThis.__tacitV2 ||= {}).routeFetch ||= apiFetch({ fetchImpl: () => Promise.reject(new Error('The private route is not answering, so nothing was sent. Try again in a minute.')), ask: () => false });
      const rpc = jr.jsonRpc(URLS, walletRpcFetch(1)), logsRoute = walletRpcFetch(1);
      // (what names the address a hop pays, or its swap: kept to the private route, and not read at all when that is down)
      const own = jr.jsonRpc(URLS, walletRpcFetch(1, { sensitive: () => true }));
      const each = URLS.map((u, i) => jr.jsonRpc([u], walletRpcFetch(1, { voice: i + 1 }), { timeoutMs: 12_000 }));
      const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
      // the page's own wallet sends; the Starfish wallet's signatures are asked through this one, of the same provider
      const evm = ew.makeEvmWallet({ secp: d.secp, sha256: d.sha256, hmac: d.hmac, keccak256: d.keccak_256, bytesToHex: d.bytesToHex, hexToBytes: d.hexToBytes, prfBytesToScalar: (b) => b, netName: 'mainnet' });
      const provider = () => env.provider() || evm.provider();
      const host = {
        chainId: 1,
        exitAndCall: true,
        owner: () => lc(env.account()),
        keccak: d.keccak_256,
        read,
        readEach: jr.readEach(each, { alone: namesBox }),   // (a price is twenty reads: one request to a node, not twenty)
        readAt: (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]),
        getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
        logSpans: true,
        getLogs: logsBySpans(jr.jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], logsRoute, { timeoutMs: 8_000 }), (address) => (address === v2.V2_CONTRACTS.chain ? 26645808n : 26599069n)),
        // main's own reading of a receipt across the endpoints, as the Starfish page asks it
        txStatus: (hash) => wm.receiptStatus(each, hash),
        sendTx: ({ to, data, value = 0n }) => { asks++; return env.wallet.sendTx({ to, data, value: BigInt(value), from: env.account(), label: 'Deposit into Starfish' }); },
        signErc2612: async (p) => { asks++; const { v, r, s } = await evm.signErc2612({ ...p, provider: provider() }); return r + s.slice(2) + v.toString(16).padStart(2, '0'); },
        signTypedData: async (typed, who) => { asks++; return provider().request({ method: 'eth_signTypedData_v4', params: [who || env.account(), JSON.stringify(typed)] }); },
      };
      // (a page can have two of these, the shop's card buys among them, and the wallet has one host: each names its own when it opens it)
      const use = () => wm.configureV2Wallet(host);
      use();
      return { use, evm, wm, factory: wm.default, v2, swap: sw, codeNote: cn, rpc, own };
    }).catch((e) => { lib = null; throw e; }));
  }

  // The Starfish wallet of the connected account: the one this device keeps, else (`sign`) signed for now. An account that never opened one on this device is asked twice, to know that it opens the same one
  // every time: `onStep` says which of the two it is (see `start`).
  async function open(sign, onStep = () => {}) {
    const who = lc(env.account());
    if (!who) return null;
    const h = await load();
    h.use?.();
    let root = roots.get(who) || null;
    if (!root) {
      const kept = await recall(async () => h.evm).catch(() => null);
      if (kept && lc(kept.address) === who) root = kept.root;
    }
    if (!root && sign) {
      const pick = (list) => {
        const own = h.evm.available?.().find((x) => x.provider === env.provider())?.info?.uuid;
        return own && list.some((x) => x.uuid === own) ? own : import('/trade/sign-in.js?cb=569081b4').then((m) => m.pickWalletSheet(list));
      };
      root = await h.evm.deriveV2Root({ pick, expect: who, offer: ONE_WAY, onStep: (x, i) => { if (x === 'confirm') onStep('sign2'); else if (x === 'sign-v2') onStep(i?.of === 2 ? 'sign1' : 'sign'); } });
      keep(who, root);
    }
    if (!root) return null;
    roots.set(who, root);
    const w = h.factory.forRoot(root);
    await w.ready;
    if (lc(env.account()) !== who) throw new Error('The wallet switched account. Nothing was sent.');
    return { w, h, who };
  }

  // The leader's fees and the relay's terms, kept for the figures shown while an amount is typed: half a minute as they are, and up to two while they are read again behind the figure. Whatever sends money
  // reads them itself.
  const held = new Map();
  const soon = (key, read) => {
    const had = held.get(key), age = had ? Date.now() - had.at : Infinity;
    if (age < 30_000 || (age < 120_000 && had.next)) return had.value;
    const now = { at: Date.now(), value: read(), in: false, next: false };
    now.value.then(() => { now.in = true; held.set(key, now); }, () => { if (had) had.next = false; if (held.get(key) === now) held.delete(key); });
    if (age < 120_000 && had.in) { had.next = true; return had.value; }
    held.set(key, now);
    return now.value;
  };
  const known = (key) => !!held.get(key)?.in;
  const fresh = (_key, read) => read();
  // A read that failed in passing, as opposed to an answer of no: `again` tells the page to ask once more before it says a word of it.
  const passing = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { again: true });
  const passed = (e) => !e?.unsure && (!!e?.again || /try again in a minute|failed to fetch|load failed/i.test(String(e?.message || '')));
  // Makes a step again, once, when a read of it failed in passing and `clean()` says nothing has come of it yet: nobody was asked and nothing was handed over, so nothing can happen twice.
  async function twice(step, clean) {
    try { return await step(); } catch (e) {
      if (!passed(e) || !clean()) throw e;
      await new Promise((r) => setTimeout(r, env.pause ?? 1500));
      return step();
    }
  }
  const feeRead = (h) => () => h.v2.readV2Fee();
  const termsOf = (h, from) => (desk ? desk.terms(from) : h.swap.swapQuoteAny(from)), termsRead = (h, from) => () => termsOf(h, from);
  // Loads the wallet's code, and (with a coin) reads its terms, before they are needed. Nothing is signed or sent.
  async function warm(from = 0) {
    try {
      const h = await load();
      if (from) await Promise.all([soon('fee', feeRead(h)), soon(`terms:${from}`, termsRead(h, from))]);
    } catch { /* read again when it is needed */ }
  }

  // What a press waits for besides its price, read while the figures are looked at: the private balance, where this device keeps its key; else what of a first visit is small. Nothing is signed, and nothing
  // asked of the wallet. Once in five minutes for an account: a press reads on from there.
  const readied = new Map();
  async function ready() {
    const who = lc(env.account());
    if (!who || busy || ticking || Date.now() - (readied.get(who) ?? -Infinity) < 300_000) return;
    readied.set(who, Date.now());
    try {
      const s = await open(false);
      if (s) await s.w.view(); else (await load()).wm.readAhead?.({ blocks: false });
    } catch { readied.delete(who); /* (the press reads it) */ }
  }

  // What a hop of `units` of the coin `from` would pay out as `out`, and what it costs on the way. Asked before anything is sent: a coin that cannot
  // be priced, or a relay that is not taking swaps, is found here and not after the deposit.
  async function quote(from, units, out, { recent = false } = {}) {
    const h = await load().catch((e) => { throw passing(e); }), ask = recent ? soon : fresh;
    // (where the fees are still to be read, the whole amount is priced meanwhile. What they leave of it buys at that rate or a better one: see `got`)
    const whole = desk || (recent && known('fee') && known(`terms:${from}`)) ? null : Promise.resolve(h.wm.anyOutCheck(from, out.token, units * UNIT, { once: true })).catch(() => null);
    const [fees, terms] = await Promise.all([ask('fee', feeRead(h)).catch(() => null), ask(`terms:${from}`, termsRead(h, from)).catch((e) => { throw passing(e); })]);
    const entry = (fees?.assets || []).find((a) => Number(a.asset) === from);
    if (!entry) { held.delete('fee'); throw passing(new Error('The Starfish fees could not be read just now. Try again in a minute.')); }
    if (!desk && terms.helper !== lc(h.v2.V2_CONTRACTS.liveRoute)) throw new Error('The relay names another swap contract than this page does. Reload the page.');
    // the leader takes a fee twice: out of the deposit, and out of the private balance when it is sent on
    const run = terms.bounty / UNIT, sendFee = BigInt(entry.fee || 0), flat = BigInt(entry.depositFee || 0) + sendFee, lands = units - flat + sendFee;
    const spendOf = (u) => (u - flat) * UNIT - terms.bounty;
    // (the wallet pays a swap's fee only up to a share of what it sends: found here, not after the deposit)
    const capped = (u) => !!h.wm.feeCap && run > h.wm.feeCap(from, u - flat);
    // (`worth(u)`: `u` would be taken, and not a tenth of it or more would go in fees: the point from which the card stops warning of them)
    const worth = (u) => !capped(u) && (flat + run) * 10n < u, tooLittle = (why) => Object.assign(new Error(why), { worth });
    if (capped(units)) throw tooLittle(`That is too little: running the swap costs ${fig(run)} ${SYM[from]} right now, more than the wallet pays on this amount.`);
    const spend = spendOf(units);
    if (spend <= 0n) throw tooLittle(`That is too little: the fees come to ${fig(flat + run)} ${SYM[from]} right now.`);
    const price = () => (desk ? desk.price(from, spend) : h.wm.anyOutCheck(from, out.token, spend));
    // (its part of the price of the whole, never more than it would fetch by itself, and hardly less where the fees take under a fifth; anything but a good answer is asked for again, for the very amount)
    const near = whole && spend * 5n >= units * UNIT * 4n ? await whole : null, part = (x) => BigInt(x) * spend / (units * UNIT);
    let got = near?.floor > 0n && !near.thin ? { ...near, floor: part(near.floor), quoted: part(near.quoted ?? near.floor) } : await price();
    // (the pools' quotes come back empty when the nodes do not answer, too: read once more, and a coin is called one without a price only while a node is answering)
    if (got.floor <= 0n && !desk) {
      got = await price();
      if (got.floor <= 0n && h.rpc && !(await h.rpc('eth_blockNumber', []).then(() => true, () => false))) throw passing(new Error('The price could not be read just now. Try again in a minute.'));
    }
    if (got.floor <= 0n) throw new Error(desk ? `There is no price for ${out.symbol} to hold a swap to, so it cannot be received this way.` : `Uniswap has no price for ${out.symbol} to hold a private swap to. Swap to it publicly, or receive another coin.`);
    if (got.thin) throw Object.assign(new Error(desk ? `The ${out.symbol} pools are too thin for this much. Try less.` : `Uniswap’s ${out.symbol} pools are too thin to hold a private swap of this much to a fair price.`), { pools: { spend, worth, ...got } });
    // (the send later pays the leader's fee and keeps a little room, so the figure shown is held 0.6% under the floor of the whole deposit)
    // `about`: what it should bring at the price of now, with the same room kept; `floor`: the least the swap is held to
    return { lands, sendFee, depositFee: units - lands, bounty: run, floor: got.floor * 994n / 1000n, about: BigInt(got.quoted ?? got.floor) * 994n / 1000n, quoted: got.quoted };
  }

  // For an amount `quote` refused for its size (`e`: what it threw), a round one near it that does go through: the least that is worth its fees, or about the most the pools carry. It is priced in full
  // before it is named, so a press of it is not refused again. 0n when the pools carry none that is worth its fees, null when none was found or the nodes did not say. `was`: the one named when the
  // same amount was refused before, which is looked at first.
  const two = (u, up = false) => { const p = 10n ** BigInt(Math.max(0, String(u).length - 2)); return ((up ? u + p - 1n : u) / p) * p; };   // (two figures of it)
  async function fits(from, units, out, e, was = null) {
    const refused = (u) => quote(from, u, out, { recent: true }).then(() => null, (x) => x);
    if (was && !(await refused(was))) return was;
    if (e.worth) {
      let low = units, high = units * 2n;
      while (!e.worth(high)) { low = high; high *= 2n; if (high > 10n ** 18n) return null; }
      while (high - low > high / 1000n + 1n) { const mid = (low + high) / 2n; if (e.worth(mid)) high = mid; else low = mid; }
      const u = two(high + high / 10n, true), no = await refused(u);   // (a tenth over: what the run costs moves with gas)
      return !no ? u : no.pools ? 0n : null;
    }
    const { wm } = await load(), cost = units * UNIT - e.pools.spend;   // (what the fees take of any amount)
    for (let i = 0, at = units, pools = e.pools; i < 3 && pools; i++) {
      const most = await wm.anyOutMost(from, out.token, pools.spend, pools);
      if (most == null) return null;
      const u = two((most + cost) / UNIT);
      if (!pools.worth(u)) return 0n;
      if (u >= at) return null;
      const no = await refused(u);
      if (!no) return u;
      at = u; pools = no.pools;   // (every route was looked at for it, and it says which ones count here)
    }
    return null;
  }

  /// Puts `units` (1e-8) of coin `pay` into Starfish for a hop to `to`. Returns once the transaction is out.
  /// `onStep(step)`: what is being waited for, for the page to say: 'sign' (the Starfish message; 'sign1' and 'sign2' where it is asked twice), 'read' (the private balance), 'prove' (the deposit), 'approve' and 'permit' (a coin that needs them), 'wallet' (the transaction).
  async function start({ pay, units, out, to, auto: go, shown = null, onStep = () => {} }) {
    if (busy) throw new Error('Another hop is being worked on. Try again in a moment.');
    busy = true;
    const from = HOP_COINS[lc(pay)], owner = lc(env.account()), id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      const was = asks, clean = () => asks === was;
      // (what comes after the price is begun with it: the private balance is read, where this device keeps its key; where it does not, the chain's blocks are, the same for everyone, for the seconds the
      // reader takes to sign. Nothing is asked of the wallet by it.)
      const early = open(false).then(async (s) => { if (!s) { (await load()).wm.readAhead?.(); return null; } return { w: s.w, seen: await s.w.view() }; }).catch(() => null);
      const q = await twice(() => quote(from, units, out), clean);
      if (desk && shown && q.floor * 100n < BigInt(shown) * 98n) throw new Error('The price moved. Look at it again: nothing was sent.');
      const s = await open(true, onStep);
      onStep('read');
      if (!s || s.who !== owner || lc(env.account()) !== owner) throw new Error('The wallet switched account since you pressed. Nothing was sent.');
      // the chain is read before anything is deposited: a browser that has not read it would number this deposit as an earlier one was, and no block takes a repeat
      const first = await early, seen = (first?.w === s.w && first.seen) || await twice(async () => (await s.w.view().catch(() => null)) || Promise.reject(new Error('Your private balance could not be read, so nothing was sent. Try again in a minute.')), () => true);
      // (`floor` is the figure the reader was shown; `had` is what the private balance held before)
      write([...read(), { id, owner, from, units: String(units), lands: String(q.lands), had: String(seen.balances?.[from] ?? 0), floor: String(shown ?? q.floor), bounty: String(q.bounty), out, to: lc(to), stage: 'depositing', at: Date.now() }]);
      inflight.add(id);
      env.onChange();
      let sent = false;
      await twice(() => new Promise((ok, no) => {
        if (lc(env.account()) !== owner) throw new Error('The wallet switched account since you pressed. Nothing was sent.');
        onStep('prove');
        s.w.deposit(from, String(units), {
          onStage: (stage, info) => {
            if (stage === 'approve' || stage === 'sign' || stage === 'wallet') onStep(stage === 'sign' ? 'permit' : stage);
            if (stage === 'approve' || stage === 'sign' || stage === 'wallet') asks++;
            // (the deposit's body, which the block that takes it in publishes: saved before the wallet is asked, so it is known even if the page goes)
            if (stage === 'wallet') patch(id, { body: lc(info.reclaim?.body), ...(info.lands ? { lands: String(info.lands) } : {}) });
            if (stage !== 'sent') return;
            sent = true;
            if (go) auto.add(id);
            patch(id, { stage: 'waiting', depositTx: info.txHash, depositId: String(info.id) });
            ok();
          },
        }).then(() => ok(), (e) => {
          if (!sent) { no(e); return; }
          if (e?.dropped || e?.reverted) patch(id, { stage: 'failed', why: 'Ethereum refused the deposit, so nothing moved.' });
        });
      }), clean).catch((e) => {
        if (e?.unsure) patch(id, { why: String(e.message).slice(0, 240) });
        else drop(id);
        throw e;
      });
    } finally { busy = false; inflight.delete(id); env.onChange(); }
  }

  // Sends a landed hop on. A press asks first. One set to go by itself was agreed at the start: it goes only if the price and the fee still hold
  // what was shown then, and nothing about the address asks for a second look; else it waits for a press.
  async function send(id, asked) {
    return withLock(id, async () => {
      const r = read().find((x) => x.id === id);
      if (!r || r.stage !== 'ready' || r.owner !== lc(env.account()) || busy) return;
      busy = true;
      auto.delete(id);
      getting.add(id);
      patch(id, { why: '', refused: '' });
      let handed = false, gone = false, held = '', put = false;
      const go = async () => {
        const s = await open(asked);
        if (!s) return;
        const m = await s.w.sendable(r.from);
        // only what this deposit brought: the leader's fee for the send comes out of it too, not out of whatever else is held
        const fees = await s.h.v2.readV2Fee().catch(() => null);
        const entry = (fees?.assets || []).find((a) => Number(a.asset) === r.from);
        if (!entry) throw new Error('The fee to send could not be read just now. Nothing was sent: try again in a minute.');
        const own = BigInt(r.lands) - BigInt(entry.fee || 0);
        if (own <= 0n) throw new Error('The fee to send is more than this deposit right now. Wait for gas to ease.');
        const value = m.send < own ? m.send : own;
        if (value * 100n < own * 95n) throw new Error('The private balance cannot send this much in one go. Open Starfish to combine or withdraw it.');
        // by itself, only while the balance still holds what it held plus this deposit: money moved or added since is the reader's to send
        if (!asked && BigInt((await s.w.view()).balances?.[r.from] ?? 0) * 100n < (BigInt(r.had) + BigInt(r.lands)) * 99n) throw new Error('Your private balance changed since the deposit. Check it and send it yourself.');
        patch(id, { stage: 'proving', why: '', refused: '' });
        const terms = await termsOf(s.h, r.from);
        if (!asked && terms.bounty / UNIT > 2n * BigInt(r.bounty)) throw new Error('The fee to run the swap has more than doubled. Check it and send it yourself.');
        let escrow = null;
        await new Promise((ok, no) => {
          const options = {
            keeper: { relay: terms.relay, bounty: String(terms.bounty) },
            confirm: async (info) => {
              escrow = info.escrow; put = true;
              // (the account the hop was paid from is in its reader's hands: only another address is looked at)
              const code = r.to === r.owner ? {} : await s.h.codeNote.withCodeNote({ kind: 'exit-and-call', to: r.to }, (a) => (s.h.own || s.h.rpc)('eth_getCode', [a, 'latest'])).catch(() => ({}));
              if (!asked) {
                if (BigInt(info.swap.floor) * 100n < BigInt(r.floor) * 98n) held = 'The price has moved since you started. Check it and send it yourself.';
                else if (code.codeNote) held = 'The address has code on it. Check it and send it yourself.';
                return !held;
              }
              return env.askYes([`Send ${fig(value)} ${SYM[r.from]} on, received as ${r.out.symbol}`, `Token contract: ${r.out.token}`, `Paid to ${r.to}.`, `At least ${amount(info.swap.floor, r.out.decimals)} ${r.out.symbol}; ${desk ? desk.said : r.from === 2 || r.out.token.toLowerCase() === '0xa1313eb9f3a445606d9583bcac3ebeb56a858279' ? 'the TAC pool and Uniswap quote' : 'Uniswap quotes'} ${amount(info.swap.quoted, r.out.decimals)} now.`, '',
                `The relay runs the swap once the block has landed, for ${fig(terms.bounty / UNIT)} ${SYM[r.from]} out of this amount. If it has not run in 2 hours, your coin goes to that address instead.`, 'This swap is public on Ethereum.', ...(code.codeNote ? ['', code.codeNote] : []), '', 'Continue?'].join('\n'), { ok: 'Send' });
            },
            // (called just before the spend is posted: from here the row follows the relay, and is never sent a second time by itself)
            handOver: async ({ intent, escrow: own }) => { put = true; await s.h.swap.swapHand(intent); handed = true; patch(id, { stage: 'sending', escrow: own || escrow, sentAt: Date.now() }); },
            onStage: (stage) => { if (stage === 'accepted') { gone = true; ok(); } },
          };
          (desk ? buyOut(s, r, value, terms, options) : s.w.exitToAny(r.from, String(value), r.out, r.to, options)).then(() => { gone = true; ok(); }, (e) => { if (!gone) no(e); });
        });
      };
      try { await twice(go, () => !put); again.delete(id); } catch (e) {
        const why = held || (/cancelled/i.test(e?.message || '') ? '' : String(e?.message || e).slice(0, 240)), left = handed || gone;
        // one set to go by itself that only met a read that failed in passing goes at the next look, a few looks over, before its reader is asked to press
        const later = !asked && !left && !held && (passed(e) || /there is no price for/i.test(why)) && (again.get(id) || 0) < 5;
        if (later) { again.set(id, (again.get(id) || 0) + 1); auto.add(id); }
        // a refusal after the relay took it (the node did not take the spend): the wallet may still send it, so the row stays with the relay's account of it
        patch(id, left ? { refused: why } : { stage: 'ready', why: later ? '' : why });
      } finally { getting.delete(id); busy = false; env.onChange(); }
    });
  }

  // The last step of a hop with a desk: priced again, agreed as a swap is, and sent as one exit whose call is the desk's.
  async function buyOut(s, r, value, terms, options) {
    if (s.h.wm.feeCap && terms.bounty / UNIT > s.h.wm.feeCap(r.from, value)) throw new Error('Running the buy costs more than the wallet pays on this amount right now. Wait for gas to ease.');
    const spend = (value * UNIT * 994n) / 1000n - terms.bounty;
    if (spend <= 0n) throw new Error('The fees are more than this deposit right now. Wait for gas to ease.');
    const priced = await desk.price(r.from, spend);
    if (!(await options.confirm({ escrow: null, swap: { floor: priced.floor, quoted: priced.quoted } }))) throw new Error('Cancelled. Nothing was sent.');
    return s.w.exitAndCall(r.from, value, { ...desk.fields({ from: r.from, terms, to: r.to, priced }), refund: r.to, to: r.to, canceller: terms.relay }, { announce: false, handOver: (x) => options.handOver({ ...x, escrow: lc(x.escrow) }), onStage: options.onStage });
  }

  // Whether the swap sent to `escrow` ran, from Ethereum itself. Null when that could not be read.
  async function ranOnChain(h, escrow) {
    const data = `0x${RAN}${lc(escrow).slice(2).padStart(64, '0')}`;
    return (h.own || h.rpc)('eth_call', [{ to: h.v2.V2_CONTRACTS.calls, data }, 'latest']).then((x) => BigInt(x) !== 0n, () => null);
  }

  // What the swap's own transaction paid to the address, for the finished row. '' when it names no such payment; null when it could not be read, and it is asked again (`figures`).
  async function arrived(h, r, hash) {
    const rc = await (h.own || h.rpc)('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (!rc) return null;
    const to = '0x' + lc(r.to).slice(2).padStart(64, '0');
    const sum = (rc?.logs || []).reduce((n, l) => (lc(l.address) === lc(r.out.token) && l.topics?.[0] === TRANSFER && lc(l.topics[2]) === to ? n + BigInt(l.data) : n), 0n);
    return sum > 0n ? String(sum) : '';
  }
  const figured = new Map();
  async function figures() {
    for (const r of mine().filter((x) => x.stage === 'done' && x.runTx && x.got === null && (figured.get(x.id) || 0) < 20)) {
      figured.set(r.id, (figured.get(r.id) || 0) + 1);
      const got = await load().then((h) => arrived(h, r, r.runTx)).catch(() => null);
      if (got !== null) patch(r.id, { got }, 'done');
    }
  }

  /// Moves each row on as far as what can be read allows. `sign`: the reader asked, so the wallet may be opened with a signature (`onStep`, as in `start`), and why it was not is thrown.
  async function tick(sign = false, onStep) {
    if (busy || ticking) return;
    ticking = true;
    try {
      await figures();
      // (a deposit once given up on is still looked for: the block's own record of it is what counts)
      const rows = mine().filter((r) => (!FINAL.includes(r.stage) || (r.stage === 'failed' && r.body)) && !inflight.has(r.id));
      if (!rows.length) return;
      let no = null;
      const s = await open(sign, onStep).catch((e) => { no = e; return null; });
      locked = !s;
      if (!s) { env.onChange(); if (sign && no) throw no; return; }
      const view = await s.w.view().catch(() => null);
      for (const r of rows) {
        if ((r.stage === 'waiting' || r.stage === 'depositing' || r.stage === 'failed') && r.body) {
          // landed only on the block's own record of this deposit: a row or a balance that happens to be there says nothing about it
          const row = view?.rows?.find((x) => String(x.id) === String(r.depositId));
          if (await s.w.depositSeen(r.body).catch(() => false)) patch(r.id, { stage: 'ready', why: '' }, r.stage);
          else if (r.stage === 'failed') continue;
          else if (row && BAD_ROW.includes(row.state)) patch(r.id, { stage: 'failed', why: 'The deposit did not get into a block. Open Starfish to take it back.' }, r.stage);
          else if (row && HELD_UP.includes(row.state)) patch(r.id, { why: HELD_WHY }, r.stage);
          else if (r.why === HELD_WHY) patch(r.id, { why: '' }, r.stage);
        } else if (r.stage === 'proving') {
          // a send that stopped before it was handed to the relay (the page was closed): nothing left, so it can be pressed again
          await withLock(r.id, () => patch(r.id, { stage: 'ready' }, 'proving'));
        } else if (r.stage === 'sending' && r.escrow) {
          const got = await s.h.swap.swapAsk(r.escrow);
          if (got?.state === 'ran') patch(r.id, { stage: 'done', runTx: got.txHash, got: await arrived(s.h, r, got.txHash), why: '' }, 'sending');
          else if (got?.state === 'returned') patch(r.id, { stage: 'returned', runTx: got.txHash, why: '' }, 'sending');
          // past its deadline and nothing ever reached the swap's address: the send stopped at the Starfish node, and the coin never left
          else if (got?.state === 'waiting' && got.why === 'its exit has not landed') patch(r.id, { stage: 'unsent', why: '', refused: '' }, 'sending');
          else if (got === null) {
            // the relay lets a swap go two days after its deadline: whether it ran is read from Ethereum
            const ran = await ranOnChain(s.h, r.escrow);
            if (ran) patch(r.id, { stage: 'done', why: '' }, 'sending');
            else if (ran === false) patch(r.id, { why: 'The relay no longer holds this swap. Open Starfish to see where it stands.' }, 'sending');
          }
          else if (got) patch(r.id, { why: Date.now() - r.sentAt > 150 * 60_000 ? 'It has not run. Open Starfish to see where it stands.' : '' }, 'sending');
        }
      }
    } finally { ticking = false; }
    const next = mine().find((r) => r.stage === 'ready' && auto.has(r.id));
    if (next) await send(next.id, false);
  }

  async function remove(id) {
    const r = read().find((x) => x.id === id);
    if (!r) return;
    if (!FINAL.includes(r.stage) && !(await env.askYes('Stop following this hop here? Your money does not move: what is in your private balance stays there, and a swap already sent still runs.', { ok: 'Remove' }))) return;
    drop(id);
  }

  function html() {
    const all = mine(), over = all.filter((r) => FINAL.includes(r.stage)).slice(-3);
    return all.filter((r) => !FINAL.includes(r.stage) || over.includes(r)).reverse().map((r) => {
      const head = `${fig(r.units)} ${SYM[r.from]} → ${esc(r.out.symbol)}`;
      const step = { depositing: 0, waiting: 1, ready: 2, proving: 2, sending: 2, done: 3, returned: 3, failed: 1, unsent: 2 }[r.stage];
      const li = (n, label, more = '') => `<li class="${(r.stage === 'failed' && n === 1) || (r.stage === 'unsent' && n === 2) ? 'fail' : n < step || r.stage === 'done' ? 'done' : n === step ? 'now' : 'todo'}"><i class="mk" aria-hidden="true">${n + 1}</i><span>${label}${more ? `<small>${more}</small>` : ''}</span></li>`;
      const tx = (h) => (h ? ` <a href="https://etherscan.io/tx/${esc(h)}" target="_blank" rel="noopener">transaction</a>` : '');
      const lost = r.stage === 'depositing' && !inflight.has(r.id);
      const act = r.stage === 'ready' && !auto.has(r.id) && !getting.has(r.id) ? `<button type="button" class="btn" data-hop-send="${r.id}">${desk ? desk.verb : `Swap to ${esc(r.out.symbol)} and send`}</button>`
        : locked && !FINAL.includes(r.stage) ? '<button type="button" class="btn" data-hop-sign>Sign in to carry on</button>' : '';
      const end = r.stage === 'done' ? `Done. ${r.got ? `${amount(r.got, r.out.decimals)} ${esc(r.out.symbol)}` : 'It'} went to ${short(r.to)}.${tx(r.runTx)}`
        : r.stage === 'returned' ? `The ${desk ? 'buy' : 'swap'} did not run in time, so the ${SYM[r.from]} went to ${short(r.to)} instead.${tx(r.runTx)}`
        : r.stage === 'waiting' ? `Waiting for the next Starfish block, usually 20 to 60 minutes.${Date.now() - r.at >= 120_000 ? ` ${Math.floor((Date.now() - r.at) / 60_000)} minutes so far.` : ''} You can leave and come back.`
        : r.stage === 'unsent' ? `The send never left your private balance, so nothing was swapped. Send it again from Starfish. If it does land late, the ${SYM[r.from]} goes to ${short(r.to)}.`
        : r.stage === 'proving' ? 'Preparing the send. Keep this page open.'
        : r.stage === 'sending' ? `The relay ${desk ? 'buys' : 'swaps'} once the next block lands. You can close the page.`
        : r.stage === 'ready' ? (getting.has(r.id) ? 'Getting ready to send. This can take a minute; keep this page open.' : auto.has(r.id) ? 'Landed. Sending it on…' : 'Landed in your private balance. Send it on when you like: the longer it waits, the harder it is to link.')
        : r.stage === 'depositing' ? (lost ? 'The page closed before your wallet answered. If it sent the deposit, it shows as landed here after its block.' : 'Confirm in your wallet.') : '';
      const x = r.stage === 'proving' || (r.stage === 'depositing' && !lost) ? '' : `<button type="button" class="link" data-hop-drop="${r.id}" title="Remove this row">Remove</button>`;
      return `<section class="plan" aria-label="Private hop ${head}"><header><b>${head}</b><span>to ${short(r.to)}</span>${x}</header>`
        + `<ol class="st" aria-label="Progress">${li(0, 'Deposit', tx(r.depositTx))}${li(1, 'In your private balance')}${li(2, desk ? 'Buy and send' : 'Swap and send')}</ol>`
        + `<p>${end}${r.why || r.refused ? ` <span class="err">${esc(r.refused && r.stage === 'sending' ? `The send may not have gone out: ${r.refused}` : r.why)}</span>` : ''}${r.stage === 'failed' || r.stage === 'unsent' || r.why || r.refused || lost ? ' <a href="/starfish/">Open Starfish →</a>' : ''}</p>${act}</section>`;
    }).join('');
  }

  return { quote, fits, warm, ready, start, send, tick, remove, html, rows: mine, busy: () => busy, goes: () => auto.size > 0 };
}

/// A `getLogs` for a contract whose history is longer than a node reads at once: 9,500 blocks a read, from its first block (`bornOf(address)`) on, all asked for together.
/// How high the chain is only says how many reads that takes, the last of them being open-ended: one look at it does for five minutes, for a range that starts below it.
export function logsBySpans(node, bornOf) {
  let top = { at: 0, n: 0n };
  return async (filter) => {
    const born = bornOf(lc(filter.address)), given = BigInt(/^0x/.test(filter.fromBlock || '') ? filter.fromBlock : 0), last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, from = given > born ? given : born;
    if (last == null && (from > top.n || Date.now() - top.at > 300_000)) top = { at: Date.now(), n: BigInt(await node('eth_blockNumber', [])) };
    const head = last ?? top.n, asks = [];
    for (let a = from; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
    return (await Promise.all(asks)).flat();
  };
}

/// A raw token figure in its own decimals, written as the swap card writes one: its thousands apart, and cut, never rounded up, as it also says the least a swap may bring.
export function amount(raw, dec) {
  const v = BigInt(raw), d = Number(dec), n = Number(v) / 10 ** d;
  const dp = Math.min(d, n >= 1000 ? 2 : n >= 1 ? 4 : n >= 0.01 ? 6 : n > 0 ? Math.max(8, Math.ceil(-Math.log10(n)) + 3) : 0);
  const s = String(v / 10n ** BigInt(d - dp)).padStart(dp + 1, '0'), whole = s.slice(0, s.length - dp), part = s.slice(s.length - dp).replace(/0+$/, '');
  return whole.replace(/\B(?=(\d{3})+$)/g, ',') + (part ? `.${part}` : '');
}
