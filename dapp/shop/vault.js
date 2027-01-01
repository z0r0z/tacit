// The Vault view of a collection (#habit/vault), loaded when it is first opened: put NFTs in for a token that stands for any one of them, take any out, trade that token for TAC or ETH, and add to
// or leave the pool it trades in, beside that pool's price and chart, what is inside, and how far the fees are from the next TAC buyback. The arithmetic and the calls are shop/vault-core.js's;
// this file reads the chain, draws, and sends. Everything is worked out from one reading of the vault, the pool and the wallet, taken again right before a send, and every send carries floors: a
// price that moved past them is refused by the contracts, and nothing is taken.
import { VAULTS, LISTER, BUYBACK, POOLS, TAC, TAC_ETH, ETH, SEEDER, SIDE, MOST, E18, same, num, addressAt, addressesIn, wordsIn, tapeData, vaultCalls, poolCalls, poolFrom, pickPool, otherPool, routeData, pairData, balanceData, allowanceData, allowedAllData, ethBalanceData, ownerData, NAME, noncesData, textAt,
  sharesFor, costOf, toSell, coveredBy, priceOf, ethPerTac, ZROUTER, quoteRemove, less, planTake, planBuyShares, planPut, planSellShares, planAdd, planRemove, planOpen, text, percent, refusal, linePoints, SWAPPED, tradesOf, planStar, STAR_MOST } from '/shop/vault-core.js?cb=762f416a';
import { vaultSaid } from '/shop/book-core.js?cb=7c532643';
import { MULTICALL3, encodeBatch, decodeBatch } from '/trade/batch.js';
import { parseUnits } from '/trade/util.js?cb=d4b2bf29';

const FRESH = 12e3, WAIT = 1800, ROOM = 60, FEW = 12;      // how old a reading may be (ms), how long a sent call stands (s), how many tiles are drawn at a time, and how many of the vault's beside another task
const FAR = 0.05, ASK = 0.15;                             // the part of its worth a trade may lose to the fee and the price before it is coloured, and asked about
const ACTIVITY = 'https://api.tacit.finance/shop/vault/activity?v=', LOG = 30e3, LINES = 8;      // what has happened in the vault, read once by the API (worker/src/shop-vault-activity.js), never by a visitor
const GAS = 2n * 10n ** 15n;                              // what "all my ETH" leaves for the network fee
const BLOCK = '0x42cbb15c', LOOK = 14400n;                // the block a reading was made at; how many blocks of a pool's trades are read one by one (two days)
const EASE = 5;                                           // the price is held through a quiet stretch, and curves to a trade over the last five points of 120
const DAY = 86400, RANGES = [['1D', 1], ['1W', 7], ['1M', 30], ['6W', 42]], ORANGE = '#f7931a';       // (a pool keeps six weeks of its trades)
const VISITOR = { shares: 0n, tac: 10n ** 30n, eth: 10n ** 30n, lp: 0n, allow: {}, nfts: {} };        // no wallet yet: everything is priced, and nothing is short

// kind: the collection's, as in vault-core.js VAULTS; K: { address, ids (every id it has) }; D: the page's own helpers (shop/cards-app.js drawVault)
export function makeVault(kind, K, D) {
  const { conn, rpc, esc, put, state: C } = D, W = conn.W, name = VAULTS[kind];
  const V = { S: null, me: null, at: 0, bad: false, inside: null, sig: '', tape: null, tapeSig: '', lib: null, chart: null, chartSig: '', hover: null, range: null, few: FEW, copied: null, mode: 'buy', what: 'token', pay: 'eth', get: 'tac', more: false, pool: 'add', add: 'eth', side: 'both', nfts: false, own: true, slip: 10, pc: 100,
    amount: '', price: '', tac: '', eth: '', shares: '', ok: false, star: false, src: '', starSlip: 50, to: '', terms: {}, sent: [], picks: { in: new Set(), my: new Set() }, room: ROOM, who: null, opened: false, shown: null, want: null, early: null };
  let root = null, reading = null;
  // buying with coin held in Starfish (shop/vault-starfish.js, loaded when a buy is first looked at): offered only while the relay says it takes such a buy
  let sf = null, sfLoad = null, asking = false, watching = null;
  const starfish = () => (sfLoad ||= (D.starfish ? D.starfish() : import('/shop/vault-starfish.js?cb=0e8084b2').then((m) => ({ ...m.makeVaultStarfish({ conn }), starQuote: m.starQuote, starFees: m.starFees, planHop: m.planHop, hopDesk: m.hopDesk }))).then((x) => (sf = x), (e) => { sfLoad = null; throw e; }));
  // privately: with coin already in Starfish, or (`hopping`, for the token) from this wallet through Starfish, a hop as the swap page makes one (swap/hop.js)
  const priv = () => V.mode === 'buy' && V.star && !!V.terms[V.pay], src = () => V.src || (W.account ? 'wallet' : 'balance'), hopping = () => priv() && V.what === 'token' && src() === 'wallet', starry = () => priv() && !hopping();
  const HOPS = `tacit-vault-hops-${kind}`, hopsKept = () => { try { return (JSON.parse(localStorage.getItem(HOPS) || '[]')).length > 0; } catch { return false; } };
  let hp = null, hpLoad = null, hopAt = 0;
  const askYes = (text, opts) => import('/ask.js?cb=34b00aa3').then((m) => m.ask(text, opts));
  const hops = () => (hpLoad ||= Promise.all([starfish(), import('/swap/hop.js?cb=caf41f3d')]).then(([x, m]) => (hp = m.makeHops({ wallet: conn.wallet, provider: () => W.prov, account: () => W.account || '', askYes, onChange: () => { if (root?.isConnected) paintSum(); },
    desk: x.hopDesk({ kind, name, slip: () => V.starSlip, state: async () => { const S = await readChain(null); if (!S.pool) throw new Error('There is no pool to buy from right now.'); return S; } }) })), (e) => { hpLoad = null; throw e; }));
  // each hop on its way is moved on while the page is looked at: found in its block, then bought with (which this page starts by itself if it was here when the coin went in)
  function hopTick(sign = false) {
    if (!W.account || (!sign && (C.busy || Date.now() - hopAt < 15e3 || !hopsKept()))) return;
    hopAt = Date.now(); const was = (hp?.rows() || []).filter((r) => r.stage === 'done').length;
    hops().then((h) => h.tick(sign).then(() => { if (h.rows().filter((r) => r.stage === 'done').length > was) { V.at = 0; read(); } if (root?.isConnected) paintSum(); })).catch(() => {});
  }
  function starRead() {
    if (asking || V.mode !== 'buy' || !V.S?.pool) return;
    asking = true;
    starfish().then(async (x) => {
      // (a buy from an earlier visit is asked about before it is shown: it may have run since)
      const [eth, tac, fees, sent] = await Promise.all([x.starQuote('eth'), x.starQuote('tac'), x.starFees?.(), x.check(kind).catch(() => x.rows(kind))]); V.fees = fees || {};
      V.asked = true; V.terms = { eth, tac }; V.sent = sent; if (eth || tac || V.sent.length) paint(true); watch();
    }).catch(() => {}).finally(() => { if (!V.asked) { V.asked = true; paint(); } setTimeout(() => { asking = false; }, FRESH); });      // (until the relay has answered the way to buy privately holds its place, and cannot be pressed)
  }
  // where each buy that is on its way stands, asked while the page is looked at
  function watch() {
    if (watching || !V.sent.some((r) => r.state !== 'ran' && r.state !== 'returned')) return;
    watching = setTimeout(async () => {
      watching = null;
      if (root?.isConnected) { const was = JSON.stringify(V.sent); V.sent = await sf.check(kind).catch(() => V.sent); if (JSON.stringify(V.sent) !== was) { V.at = 0; read(); paint(true); } watch(); }
    }, 20_000);
  }
  const stands = (r) => (r.state === 'ran' ? 'done' : r.state === 'returned' ? 'not bought: the money went back to that address' : r.state === 'sending' ? 'buying now' : r.why === 'waiting for its block' || !r.why ? 'waiting for Starfish’s next block' : r.why);
  const sentHtml = () => (V.sent.length && V.mode === 'buy' ? `<ul class="vt-sent">${V.sent.slice(-3).reverse().map((r) => `<li>${esc(r.ids.length ? r.ids.map((i) => `#${i}`).join(', ') : name.symbol)} to ${esc(r.to.slice(0, 6))}…${esc(r.to.slice(-4))}: ${esc(stands(r))}${r.state === 'ran' || r.state === 'returned' ? ` <button class="linkbtn" type="button" data-vt-forget="${esc(r.escrow)}">Clear</button>` : ''}</li>`).join('')}</ul>` : '');
  const q = (s) => root.querySelector(s), one = (n) => (n === 1 ? name.one : name.many), Many = name.title || name.many[0].toUpperCase() + name.many.slice(1);
  const many = async (calls) => (calls.length ? decodeBatch(await rpc('eth_call', [{ to: MULTICALL3, data: encodeBatch(calls) }, 'latest']), calls.length) : []);
  const first = BigInt(name.vault) < BigInt(TAC);          // whether the shares are a pool's token0: a pool orders its two by address

  // ── reading ──
  let libs = null; const lib = () => (libs ||= Promise.all([import('/trade/tape.js?cb=337da1f0'), import('/trade/chart.js?cb=e5459ce5')]).catch((e) => { libs = null; throw e; })); lib().catch(() => {});      // (fetched while the first reading is under way)
  async function readChain(who) {
    const vault = name.vault, own = name.pool ? [...poolCalls(name.pool), { to: name.pool, data: balanceData(who || ETH) }] : [], got = await many([...own, ...vaultCalls(vault), { to: vault, data: balanceData(LISTER) }, { to: POOLS, data: first ? pairData(vault, TAC) : pairData(TAC, vault) }, { to: LISTER, data: routeData(vault) }, ...poolCalls(TAC_ETH)]), [supply, held, saved, list, route, ...te] = got.slice(own.length);
    // (the pool the lister prices by, and ours, are read even when a hundred others were opened before them; one it prices through the TAC/ETH pool is against TAC)
    const at = addressesIn(list), named = [same(addressAt(route, 1), TAC_ETH) ? addressAt(route) : null, name.pool].filter(Boolean); for (const x of named) if (!at.some((p) => same(p, x))) at.push(x);
    const rest = at.filter((p) => !same(p, name.pool)), more = await many(rest.flatMap((p) => [...poolCalls(p), { to: p, data: balanceData(who || ETH) }]));      // (our own pool came with the first question; others are asked about if there are any)
    const pools = at.map((p) => { const i = 9 * rest.indexOf(p), o = i < 0 ? got.slice(0, 9) : more.slice(i, i + 9), x = poolFrom(p, first, o.slice(0, 8)); return x && { ...x, mine: who ? num(o[8]) ?? 0n : 0n }; });
    const S = { nft: K.address, vault: { address: vault, supply: num(supply), held: num(held) }, saved: num(saved), pool: pickPool(pools, named, name.deep), te: poolFrom(TAC_ETH, false, te) };
    if (S.vault.supply === null || S.vault.held === null || !S.te || list === null) throw new Error('unread');
    return { ...S, left: otherPool(pools, S.pool) };
  }
  async function readMe(S, who) {
    const p = S.pool?.address || ETH, l = S.left?.address || ETH, v = S.vault.address, o = (await many([{ to: v, data: balanceData(who) }, { to: TAC, data: balanceData(who) }, { to: MULTICALL3, data: ethBalanceData(who) },
      { to: v, data: allowanceData(who, SEEDER) }, { to: v, data: allowanceData(who, p) }, { to: TAC, data: allowanceData(who, SEEDER) }, { to: p, data: allowanceData(who, SEEDER) }, { to: l, data: allowanceData(who, SEEDER) },
      { to: K.address, data: allowedAllData(who, v) }, { to: K.address, data: allowedAllData(who, SEEDER) }, { to: v, data: allowanceData(who, ZROUTER) }])).map((x) => num(x) ?? 0n);
    return { address: who, shares: o[0], tac: o[1], eth: o[2], lp: S.pool?.mine || 0n, allow: { sharesSeeder: o[3], sharesPool: o[4], tacSeeder: o[5], lpSeeder: o[6], leftSeeder: o[7], sharesRouter: o[10] }, nfts: { vault: o[8] === 1n, seeder: o[9] === 1n } };
  }
  const indexed = async () => (await D.holdings(name.vault, K.address))?.map((c) => String(c.tokenId)) ?? null;
  // which NFTs are inside: our node's index (it agrees with the collection, or it is not used), otherwise every id is asked who holds it. Read again only when the vault has changed.
  async function readInside(S, early = null) {
    const sig = `${S.vault.supply}:${S.vault.held}`;
    if (sig === V.sig && V.inside) return;
    let ids = S.vault.held === 0n ? [] : (await early) || await indexed();
    if (!ids || BigInt(ids.length) < S.vault.held) {
      const parts = Array.from({ length: Math.ceil(K.ids.length / 250) }, (_, i) => K.ids.slice(250 * i, 250 * (i + 1))), out = await Promise.all(parts.map((p) => many(p.map((id) => ({ to: K.address, data: ownerData(id) })))));
      ids = parts.flatMap((p, i) => p.filter((_, k) => same(addressAt(out[i][k]), S.vault.address))).map(String);
    }
    V.inside = ids; V.sig = sig;
    for (const id of [...V.picks.in]) if (!ids.includes(id)) V.picks.in.delete(id);
  }
  // The trades the pool itself has on record, read again when it has traded. Anyone can write one bar of it with a trade of dust, so it is only drawn: no price here is taken from it.
  async function readTape(p) {
    if (V.tapeSig === `${p.address}:${p.r0}:${p.r1}`) return;
    const [[T, chart], got] = await Promise.all([lib(), many([...[300, 14400].map((x) => ({ to: p.address, data: tapeData(x) })), ...poolCalls(p.address).slice(0, 2), { to: MULTICALL3, data: BLOCK }])]), [r0, r1] = [num(got[2]), num(got[3])];
    if (got.slice(0, 4).some((x) => !x)) return;
    const [fine, old] = got.slice(0, 2).map((x, i) => T.decodeTape(wordsIn(x), [300, 14400][i]).map((b) => (p.first ? b : T.invert(b))));
    // (the pool adds a five-minute bar to its four-hour ones when the next begins: the newest is not among them yet)
    const tape = { fine, coarse: T.rollup([...old, ...fine.slice(-1)], 14400) }, head = { r0, r1, fee: p.fee, block: num(got[4]) };
    // Signed by the reserves read with it: from a node a block behind it does not match, and is read again.
    const use = (x) => { V.tape = x; V.chartSig = ''; V.lib = { ...T, ...chart }; V.tapeSig = `${p.address}:${r0}:${r1}`; V.chart ||= chart.mountChart(q('.vt-chart'), (at) => { V.hover = at?.b || null; put(q('.vt-tick'), ticker()); }); };
    const exact = readTrades(p, head, tape, T).catch(() => null);
    if (V.tape) use((await exact) || tape);
    else { use(tape); exact.then((x) => { if (x && V.tape === tape) { use(x); D.redraw(); } }); }      // (the first drawing does not wait for them)
  }
  // The last two days, from the pool's own events: the price each trade left, where the record has the average it was made at. Asked for once, then only what is new. Null when they and the record do not agree.
  async function readTrades(p, head, tape, T) {
    if (!p.plain || !head.block || !tape.fine.length) return null;
    const had = V.logs?.pool === p.address && V.logs.to <= head.block ? V.logs : null, from = had ? had.to + 1n : head.block - LOOK, ask = (x) => '0x' + x.toString(16);
    const news = from > head.block ? [] : await rpc('eth_getLogs', [{ address: p.address, topics: [SWAPPED], fromBlock: ask(from), toBlock: ask(head.block) }]), all = [...(had?.all || []), ...news], trades = tradesOf(all, head, p.first), last = tape.fine.at(-1);
    if (!trades?.length || Math.abs(trades.at(-1).paid / last.close - 1) > 0.001) return null;
    V.logs = { pool: p.address, to: head.block, all };
    const start = Math.ceil((had?.start ?? Date.now() / 1000 - Number(LOOK) * 12) / 14400) * 14400, young = tape.coarse[0].n > 0 && tape.coarse.reduce((n, b) => n + b.n, 0) === trades.length, cut = young ? 0 : start; V.logs.start = start;
    const join = (bars, period) => [...bars.filter((b) => b.t < cut), ...T.rollup(trades.filter((x) => x.t >= cut), period)];
    return { fine: join(tape.fine, 300), coarse: join(tape.coarse, 14400) };
  }
  // ── activity ──
  // The API's own record, asked again every half minute while this is looked at. One it does not give leaves what was there, and before the first there is no section.
  let acts = null, actAt = 0, actWait = null, actAll = false;
  async function readActs() {
    if (!root?.isConnected || Date.now() - actAt < LOG) return;
    actAt = Date.now(); clearTimeout(actWait); actWait = setTimeout(readActs, LOG);
    if (document.hidden) return;
    try { const r = await fetch(ACTIVITY + kind, { signal: AbortSignal.timeout(8000) }), j = r.ok ? await r.json() : null; if (Array.isArray(j?.rows)) { acts = j.rows; paintActs(); } } catch { /* asked again */ }
  }
  const ago = (ts) => { const s = Math.max(0, Date.now() / 1000 - ts); return s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < DAY ? `${Math.round(s / 3600)} h ago` : s < 2 * DAY ? 'yesterday' : `${Math.round(s / DAY)} days ago`; };
  const figure = (x) => { const v = BigInt(x); return text(v, v >= 100n * E18 ? 0 : v >= E18 ? 2 : 4); };
  function actLine(r) {
    const ids = r.in || r.out, n = ids && esc(D.nameOf(K.address, ids[0])), said = vaultSaid(r, kind, figure), tac = said.find((x) => x.tac)?.tac, words = said.map((x) => x.text).join(' · ');
    return `<li>${ids ? `<a class="vt-pic" href="#${kind}/${ids[0]}" aria-label="${n}" title="${n}">${D.artSlot(K.address, ids[0])}</a>` : `<span class="vt-pic">${D.face}</span>`}<span><b>${esc(words[0].toUpperCase() + words.slice(1))}</b><a href="https://etherscan.io/tx/${/^0x[0-9a-f]{64}$/i.test(r.tx) ? r.tx : ''}" target="_blank" rel="noopener noreferrer" title="See it on Etherscan">${ago(Number(r.ts))}</a></span>${tac ? `<span class="vt-paid">${D.marks.tac}${figure(tac)} TAC</span>` : ''}</li>`;
  }
  function paintActs() {
    if (!root?.isConnected || !acts) return;
    put(q('.vt-log'), acts.length ? `<div class="vt-h"><h3>Activity</h3></div><ul>${acts.slice(0, actAll ? acts.length : LINES).map(actLine).join('')}</ul>${!actAll && acts.length > LINES ? `<div class="cmore"><button class="btn ghost" type="button" data-vt-acts="1">Show more <small>${acts.length - LINES}</small></button></div>` : ''}` : '');
  }
  // `force`: a reading begun now, not one already under way. What a node does not answer leaves the page as it was, and is asked again.
  async function read(force = false) {
    if (reading) { if (!force) return; await reading; }
    if (!force && Date.now() - V.at < FRESH) return;
    reading = (async () => {
      try {
        const who = W.account, early = V.sig ? null : indexed().catch(() => null), soon = who && name.pool ? readMe({ vault: { address: name.vault }, pool: { address: name.pool } }, who).catch(() => null) : null;
        early?.then((ids) => { if (ids && !V.S) { V.early = ids; paint(); } });      // (their pictures are on their way while the prices are read)
        const S = await readChain(who), ours = soon && S.pool && same(S.pool.address, name.pool) && !S.left ? await soon : null, me = !who ? null : ours ? { ...ours, lp: S.pool.mine } : await readMe(S, who);
        if (who !== W.account) return;
        V.S = S; V.me = me; V.at = Date.now(); V.bad = false;
        if (!V.opened) { V.opened = true; if (S.vault.held <= 1n) { V.mode = 'sell'; V.what = 'nft'; } if (!S.pool) V.get = 'token'; }        // nothing to take out yet: it opens on selling
        D.redraw();
        await Promise.all([readInside(S, early).then(() => D.redraw()), S.pool && readTape(S.pool).catch(() => {}).then(() => { V.drawn = true; D.redraw(); })]);      // (each is shown as it comes; without its chart the page is whole)
      } catch { V.at = Date.now(); V.bad = !V.S; }
    })();
    await reading; reading = null; D.redraw();
  }
  setInterval(() => { if (root?.isConnected && C.tab === 'cards' && !document.hidden && !C.busy) { read(); hopTick(); } }, 3e3);

  // ── what is chosen, and what it comes to ──
  const me = () => V.me || VISITOR, myIds = () => (Array.isArray(C.mine) ? C.mine.filter((m) => same(m.collection, K.address)).map((m) => String(m.tokenId)) : null);
  const leaving = () => V.mode === 'pool' && V.pool !== 'add', from = () => (V.pool === 'left' ? V.S.left : V.S.pool);
  // the side the pictures show: the vault's own when something is taken out, this wallet's when something goes in; '' when nothing is picked
  // what goes into the pool, one kind at a time, and the fields each takes: ETH or TAC alone is enough
  const ADDS = { eth: ['eth'], tac: ['tac'], token: ['shares', 'tac'], nft: ['tac', 'eth'] }, adding = () => ADDS[V.add], given = (key) => (adding().includes(key) ? amount(key) : 0n);
  const shelf = () => (V.mode === 'pool' ? (!leaving() ? (!V.S.pool || V.add === 'nft' ? 'my' : '') : V.nfts && V.side !== 'tac' ? 'in' : '') : V.what !== 'nft' ? '' : V.mode === 'buy' ? 'in' : 'my');
  const idsOf = (side) => (side === 'in' ? V.inside : myIds()), inOrderOf = (ids) => [...ids].sort((x, y) => Number(x) - Number(y)), inOrder = (side) => inOrderOf(idsOf(side) || []);
  const never = () => (V.mode === 'pool' ? 0.25 : 0.5);     // …and not offered: in the pool sooner, as the other side beside it costs nothing
  const picked = (side = shelf()) => (side ? [...V.picks[side]] : []), amount = (key) => parseUnits(V[key]) ?? 0n;
  // a wallet's own shares go first when something is taken out, unless they are only dust: that would cost a signature and save nothing
  const spare = (n) => n >= 10n ** 14n, ownFirst = () => V.own && spare(me().shares);
  const lpOut = () => ((from()?.mine || 0n) * BigInt(V.pc)) / 100n, sideOut = () => (V.side === 'tac' ? SIDE.quote : V.side === 'token' ? SIDE.shares : SIDE.both);
  // how many can be picked: all but one of the vault's, or as many as what comes out of the pool pays for
  const most = (side) => Math.min(starry() ? STAR_MOST : MOST, side === 'my' ? myIds()?.length || 0 : Math.max(0, Number(V.S.vault.held) - 1), leaving() ? coveredBy(V.S.vault, less(quoteRemove(from(), lpOut(), sideOut())?.shares || 0n, V.slip)) : MOST);
  function plan(deadline = 0n, seen = null) {
    const S = V.S, m = me(), ids = picked().map(BigInt), o = { slip: V.slip, deadline, seen, name };
    // (an amount that cannot be read is said, never taken for nothing: NFTs would go into the pool without the TAC typed beside them)
    if ((V.mode !== 'pool' ? (V.what === 'token' ? ['amount'] : []) : leaving() ? [] : S.pool ? adding() : ['price']).some((k) => V[k].trim() && parseUnits(V[k]) === null)) return { error: 'That amount cannot be read. Write it like 1000 or 0.5.' };
    if (hopping()) return sf ? sf.planHop(S, { pay: V.pay, amount: amount('amount'), slip: V.starSlip, name, terms: V.terms[V.pay], fees: V.fees }) : { error: 'Reading the fees.' };
    if (starry()) return planStar(S, { what: V.what, pay: V.pay, ids, amount: amount('amount'), slip: V.starSlip, name });
    if (V.mode === 'buy') return V.what === 'nft' ? planTake(S, m, { ids, pay: V.pay, own: ownFirst(), ...o }) : planBuyShares(S, m, { amount: amount('amount'), pay: V.pay, ...o });
    if (V.mode === 'sell') return V.what === 'nft' ? planPut(S, m, { ids, sell: V.get !== 'token', pay: V.get, ...o }) : planSellShares(S, m, { amount: amount('amount'), pay: V.get, fresh: !V.me, ...o });
    if (leaving()) return from() ? planRemove({ ...S, pool: from() }, { ...m, lp: from().mine, allow: { lpSeeder: V.pool === 'left' ? m.allow.leftSeeder : m.allow.lpSeeder } }, { lp: lpOut(), side: sideOut(), ids, ...o }) : { error: 'Nothing of yours is in that pool.' };
    if (S.pool && !ids.length && adding().every((k) => !V[k].trim())) return { error: V.add === 'nft' ? `Pick ${name.a || 'a'} ${name.one} to add.` : 'Name an amount.' };
    return S.pool ? planAdd(S, m, { ids, shares: given('shares'), tac: given('tac'), eth: given('eth'), ...o }) : planOpen(S, m, { ids, price: amount('price'), ...o });
  }

  // ── words ──
  const worth = (v, cur) => { const u = v > 0n && D.usd(v, cur); return u ? ` <em>${esc(u)}</em>` : ''; };
  const nearest = (v, dp) => v + 5n * 10n ** BigInt(17 - dp);       // (a price is rounded to the nearest; text() cuts, as for an amount someone is to get)
  const inTac = (v, dp = null) => `${D.marks.tac}${text(v, dp)} TAC`, inEth = (v) => `${D.marks.eth}${text(v, v >= E18 ? 4 : 5)} ETH`, tok = (v, dp = null) => `${text(v, dp)} ${name.symbol}`;
  const rows = (l, cls = '') => `<dl class="vt-kv ${cls}">${l.filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  // the picked ones by name, each the way to its own page
  const names = (ids, link = false) => (ids.length > 6 ? `${ids.length} ${name.many}` : ids.map((x) => (link ? `<button class="linkbtn" type="button" id="vt-see${x}" data-any="${esc(K.address)}:${x}">#${x}</button>` : `#${x}`)).join(', '));
  const inside = (p, exit = false) => { const l = [exit ? '5% vault' : '', p.lost >= 0.001 ? `<span class="${p.lost >= FAR ? 'far' : ''}">${percent(p.lost)}${exit ? ' trading' : ''}</span>` : ''].filter(Boolean); return l.length ? ['Fees and price move', l.join(', ')] : null; };
  // what a sale pays, in the coin asked for; selling for ETH goes through TAC, and the little that is over comes back as TAC
  const paid = (p) => `about ${V.get === 'eth' ? inEth(p.eth) + worth(p.eth, 'eth') : inTac(p.tac) + worth(p.tac, 'tac')}`, floor = (p) => (V.get === 'eth' ? inEth(p.leastEth) : inTac(p.least)), over = (p) => (V.get === 'eth' && p.tac > 10n ** 14n ? ['And back to you', `about ${inTac(p.tac)}`] : null);
  // for an amount of the token the cost is one line, and what is behind it a press away
  const folded = (p, l) => `<button class="vt-more" type="button" id="vt-more" data-vt-more="1" aria-expanded="${V.more}"><span>Fees and price move</span><span class="${p.lost >= FAR ? 'far' : ''}">${percent(p.lost)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></span></button>${V.more ? rows(l, 'even') : ''}`;
  // the same thing for less on the shelf, said where it is bought here
  function cheaper(p, n) {
    const f = D.floor(), rate = ethPerTac(V.S.te), here = (p.eth ? (p.eth * E18) / rate : p.tac) / BigInt(n), there = f && (f.eth ? (f.price * E18) / rate : f.price);
    return f && here * 100n > there * 102n ? `<p class="hint">One is on the shelf for less: ${f.eth ? inEth(f.price) : inTac(f.price)}. <button class="linkbtn" type="button" id="vt-shelved" data-pane="items">See it</button></p>` : '';
  }
  function summary(p) {
    if (p.error !== undefined) return !W.account && ((V.mode === 'sell' && V.what === 'nft') || /^(Pick|Name) /.test(p.error)) || (V.what === 'token' && p.error === 'Name an amount.' && V.mode !== 'pool') ? '' : `<p class="hint">${esc(p.error)}</p>`;
    const ids = picked(), n = ids.length, S = V.S, out = [];
    if (hopping()) {
      const sum = amount('amount'), money = (v) => (V.pay === 'eth' ? inEth(v) + worth(v, 'eth') : inTac(v) + worth(v, 'tac')), part = Number((p.fees * 1000n) / sum) / 1000;
      return rows([['Leaves your wallet', money(sum)], ['Fees', `about ${money(p.fees)}`], ['At least', tok(p.least)], inside(p)]) + (part > 0.1 ? `<p class="hint warn">The fees are mostly flat: ${percent(part)} of this amount. A larger buy loses less to them.</p>` : '')
        + `<p class="hint">It goes into Starfish, waits for a block, and buys to that address in the next: often 1 to 2 hours. Keep this page open, or come back to finish it. The deposit and the buy are both public, so an amount others use too is harder to link.</p>`;
    }
    if (starry()) {
      const paid = (v) => (V.pay === 'eth' ? inEth(v) + worth(v, 'eth') : inTac(v) + worth(v, 'tac'));
      return rows([['From Starfish', `${paid(p.spend + V.terms[V.pay].bounty)}`], ['Starfish fee', V.fees?.[V.pay] != null ? `about ${paid(V.fees[V.pay])}` : 'charged on top'], p.what === 'nft' ? ['You get', `${names(ids, true)}${p.over > 0n ? `<br>and about ${tok(p.over)}` : ''}`] : ['You get', `about ${tok(p.got)}`], p.what === 'token' ? ['At least', tok(p.least)] : null, inside(p, p.what === 'nft')])
        + `<p class="hint">It takes a Starfish block or two, often 20 to 60 minutes, and you can close the page. If it cannot be bought within 2 hours, what was paid goes to the address above.</p>`;
    }
    if (V.mode === 'buy' && V.what === 'nft') out.push(rows([p.eth ? ['You pay', inEth(p.eth) + worth(p.eth, 'eth')] : p.tac ? ['You pay', inTac(p.tac) + worth(p.tac, 'tac')] : null, p.use ? [p.need ? 'And' : 'You pay', tok(p.use)] : null, ['You get', names(ids, true)], p.over > 0n ? ['Back to you', `about ${tok(p.over)}`] : null, inside(p, true)]), p.need && !p.use ? cheaper(p, n) : '');
    else if (V.mode === 'buy') out.push(folded(p, [['At least', tok(p.least)]]));
    else if (V.mode === 'sell' && (V.what === 'token' || V.get !== 'token')) out.push(V.what === 'token' ? folded(p, [['At least', floor(p)], over(p)]) : rows([['You get', paid(p)], over(p), ['At least', floor(p)], inside(p)]));
    else if (V.mode === 'sell') out.push(rows([['You get', tok(p.shares)], ['To take one out again', tok(costOf({ supply: 2n * (S.vault.supply + p.shares), held: 2n * (S.vault.held + BigInt(n)) }, 1))]]));
    else if (leaving()) out.push(rows([['You get', [n ? names(ids, true) : '', p.shares > 0n ? `about ${tok(p.shares)}` : '', p.tac > 0n ? `about ${inTac(p.tac)}${worth(p.tac, 'tac')}` : ''].filter(Boolean).join('<br>')], inside(p, n > 0)]));
    else if (!S.pool) out.push(rows([['Goes in', `${names(ids)}<br>${inTac(p.tac)}${worth(p.tac, 'tac')}`], [`One ${name.one}`, `${inTac(amount('price'))}<br>${inEth((amount('price') * ethPerTac(S.te)) / E18)}${worth(amount('price'), 'tac')}`], ['The pool charges', '1% a trade, for whoever is in it']]));
    else out.push(rows([['Goes in', [n ? names(ids, true) : '', given('shares') > 0n ? tok(given('shares')) : '', given('tac') > 0n ? inTac(given('tac')) : '', given('eth') > 0n ? inEth(given('eth')) : ''].filter(Boolean).join('<br>')], ['Your part of the pool', percent(Number(((me().lp + p.lp) * 1000000n) / (S.pool.supply + p.lp)) / 1e6)], Math.abs(p.move) >= 0.01 ? ['Moves the price', `${p.move > 0 ? 'up' : 'down'} ${percent(Math.abs(p.move))}`] : null, inside(p)]));
    if (n && shelf() === 'my') out.push(`<p class="hint">Anyone can take ${n === 1 ? 'it' : 'these'} out again. Sell a rare one on the shelf instead.</p>`);
    return out.join('');
  }
  function goText(p) {
    if (hopping()) return W.account ? 'Buy privately' : 'Connect a wallet';
    if (starry()) return 'Buy from Starfish';
    if (!W.account) return 'Connect a wallet';
    const n = picked().length, some = n ? ` ${n} ${one(n)}` : '';
    if (V.mode !== 'pool' && V.what === 'token' && !V.amount.trim()) return 'Enter an amount';
    if (V.mode === 'buy') return V.what === 'token' ? `Buy ${name.symbol}` : p.error === undefined && !p.need ? `Take out${some}` : `Buy${some}`;
    if (V.mode === 'sell') return V.what === 'token' ? `Sell ${name.symbol}` : `${V.get === 'token' ? 'Put in' : 'Sell'}${some}`;
    return leaving() ? 'Take out' : V.S.pool ? 'Add to the pool' : 'Open the pool';
  }

  // ── drawing ──
  const SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z"/><path d="M9 12l2.2 2.2L15.5 10"/></svg>';      // what is paid privately
  const seg = (key, label, opts) => `<div class="seg wide" role="group" aria-label="${label}">${opts.filter(Boolean).map(([v, t]) => `<button type="button" id="vt-${key}-${v}" data-vt="${key}" data-v="${v}" aria-pressed="${String(V[key]) === String(v)}">${t}</button>`).join('')}</div>`;
  const part = (label, html) => `<div class="fld"><p class="sf-label">${label}</p>${html}</div>`;
  const field = (key, label, mark, sym, all = null) => `<div class="fld"><p class="sf-label">${label}${all ? `<button class="linkbtn" type="button" id="vt-all-${key}" data-vt-fill="${key}" data-v="${all[0]}">${all[1]}</button>` : ''}</p><label class="pricein">${mark ? `<span class="pfx">${mark}</span>` : ''}<input id="vt-${key}" data-vt-in="${key}" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="${label}" value="${esc(V[key])}"><span class="sfx">${sym}</span></label></div>`;
  const tick = (key, words, cls = '') => `<label class="vt-chk ${cls}"><input type="checkbox" id="vt-${key}" data-vt-chk="${key}" ${V[key] ? 'checked' : ''}><span>${words}</span></label>`;
  const tidy = (v) => ((v + 10n ** 14n - 1n) / 10n ** 14n) * 10n ** 14n;       // up to four decimals: what is over comes back
  const plain = (v) => text(v, 18).replace(/,/g, ''), have = (v, sym, spare = 0n) => (V.me && v > spare ? [plain(v - spare), `You have ${text(v)} ${sym}`, v - spare] : null);
  // the two halves of a trade: what goes, with its coin beside it and parts of what the wallet holds under it (or the usual sizes, before that is known), and what comes back
  const coin = (face, sym) => `<span class="vt-coin">${face}${sym}</span>`;
  const swap = (label, all, coins, sizes) => { const v = all ? all[2] : 0n, cut = (n) => plain(((v * n) / 100n / 10n ** 12n) * 10n ** 12n), list = v >= 10n ** 14n ? [['25', '25%', cut(25n)], ['50', '50%', cut(50n)], ['max', 'Max', all[0]]] : sizes.map((x) => [x.replace('.', '_'), x, x]);
    return `<div class="vt-box"><p><label for="vt-amount">${label}</label>${list.length ? `<span class="vt-sizes">${list.map(([id, words, x]) => `<button type="button" id="vt-size-${id}" data-vt-fill="amount" data-v="${x}" aria-pressed="${V.amount === x}">${words}</button>`).join('')}</span>` : ''}</p><div class="vt-swap"><input id="vt-amount" data-vt-in="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(V.amount)}">${coins}</div>${all ? `<p><button class="linkbtn" type="button" id="vt-all-amount" data-vt-fill="amount" data-v="${all[0]}">${all[1]}</button></p>` : ''}</div>`; };
  const comes = (coins) => `<div class="vt-box get"><p><span>You get about</span><span class="vt-note"></span></p><div class="vt-swap">${OUT}${coins}</div></div>`;
  // the TAC that goes in beside the picked ones, or the token, without moving the price
  const matching = () => { const n = picked().length; return tidy((((n ? sharesFor(V.S.vault, n) : 0n) + given('shares')) * priceOf(V.S.pool)) / E18); };
  // what the amount comes to, right under it (paintSum fills it in as one types), and what the token is
  const OUT = '<div class="vt-out"></div>';
  function comesTo(p) {
    const one1 = costOf(two(), 1), buy = V.mode === 'buy', got = p.error === undefined && (buy ? p.got : V.get === 'eth' ? p.eth : p.tac), whole = buy && got ? coveredBy(V.S.vault, got) : 0;
    return [`<b${got ? '' : ' class="none"'}>${!got ? '0' : text(got, got >= E18 ? 4 : 5)}</b>${got && !buy ? worth(got, V.get) : ''}`,
!buy ? '' : !got ? `1 ${name.one} = ${tok(one1)}` : whole ? `Enough for ${whole} ${one(whole)}` : `${percent(Number((got * 10000n) / one1) / 1e4)} of ${name.a || 'a'} ${name.one}`];
  }
  function form() {
    const S = V.S, m = me(), out = [], T = D.marks.tac, E = D.marks.eth;
    const token = V.what === 'token';
    const paySeg = () => seg('pay', 'Pay with', [['eth', `${E}ETH`], ['tac', `${T}TAC`]]);
    if (V.mode === 'buy') {
      if (token) out.push(swap('You pay', starry() ? null : V.pay === 'eth' ? have(m.eth, 'ETH', GAS) : have(m.tac, 'TAC'), paySeg(), V.pay === 'eth' ? ['0.01', '0.05', '0.1'] : ['25', '100', '500']), comes(coin(face('tok'), name.symbol)));
      else if (S.pool) out.push(part('Pay with', paySeg()), picked().length ? '' : `<p class="hint">Pick the ${name.one} you want from the pictures. ${each('buy') || `The ${tok(costOf(two(), 1))} it takes is bought for you.`}</p>`);
      if (S.pool && (V.terms[V.pay] || !V.asked)) out.push(`<label class="vt-priv${V.terms[V.pay] ? '' : ' wait'}">${SHIELD}<span><b>${token ? 'Buy privately' : 'Pay from my Starfish balance'}</b><small>${token ? 'Through Starfish, to a fresh address' : 'So nothing ties it to me'}</small></span><input type="checkbox" id="vt-star" data-vt-chk="star" ${V.star ? 'checked' : ''} ${V.terms[V.pay] ? '' : 'disabled'}></label>`);
      if (priv() && token) out.push(part('Pay from', `<div class="seg wide" role="group" aria-label="Pay from">${[['wallet', 'This wallet'], ['balance', 'Starfish balance']].map(([v, t]) => `<button type="button" id="vt-src-${v}" data-vt="src" data-v="${v}" aria-pressed="${src() === v}">${t}</button>`).join('')}</div>`));
      if (priv()) out.push(`<div class="fld"><p class="sf-label">Send it to${W.account && !hopping() && V.to !== W.account ? `<button class="linkbtn" type="button" id="vt-all-to" data-vt-fill="to" data-v="${esc(W.account)}">Use my wallet</button>` : ''}</p><label class="pricein vt-addr"><textarea id="vt-to" data-vt-in="to" rows="1" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="A fresh address, 0x…" aria-label="Send it to">${esc(V.to)}</textarea></label></div>`);
      else if (!token && spare(m.shares) && S.pool) out.push(tick('own', `Use my ${tok(m.shares)} first`));
    } else if (V.mode === 'sell') {
      const coins = [['tac', `${T}TAC`], ['eth', `${E}ETH`]];
      if (token) out.push(swap('You sell', have(m.shares, name.symbol), coin(face('tok'), name.symbol), []), comes(seg('get', 'What you get', coins)));
      else {
        if (S.pool) out.push(part('You get', seg('get', 'What you get', [['token', name.symbol], ...coins])));
        if (V.get === 'token') out.push(`<p class="hint">One ${name.one} in gives you ${tok(sharesFor(S.vault, 1))}: a token you can ${S.pool ? 'trade, add to the pool' : 'pair with TAC'} or put towards any ${name.one} in the vault.</p>`);
        else if (!picked().length && each('sell')) out.push(`<p class="hint">${each('sell')}</p>`);
      }
    } else {
      const ways = [['add', S.pool ? 'Add' : 'Open'], S.pool && m.lp > 0n && ['out', 'Take out'], S.left && ['left', 'Other pool']].filter(Boolean);
      if (ways.length > 1) out.push(seg('pool', 'Add or take out', ways));
      const p = V.pool === 'left' ? S.left : S.pool, held = p?.mine > 0n && quoteRemove(p, p.mine);
      if (held) out.push(`<p class="hint">Yours: ${percent(Number((p.mine * 1000000n) / p.supply) / 1e6)} of ${V.pool === 'left' ? 'a pool this page does not trade in' : 'the pool'}, ${tok(held.shares)} and ${text(held.tac)} TAC.</p>`);
      if (leaving()) out.push(part('How much', seg('pc', 'How much', [25, 50, 75, 100].map((x) => [x, `${x}%`]))), part('As', seg('side', 'What you get', [['both', 'Both'], ['tac', `${T}TAC`], ['token', name.symbol]])), V.side === 'tac' ? '' : tick('nfts', `Turn the ${name.symbol} into ${name.many}`));
      else if (!S.pool) out.push(`<p class="hint">There is no pool yet. Whoever opens it sets the price, and pays for it if that is off: the first to trade takes the difference.</p>`, field('price', `Price of one ${name.one}`, T, 'TAC'));
      else {
        const beside = matching(), has = (key) => adding().includes(key);
        out.push(part('Add with', seg('add', 'What to add', [['eth', `${E}ETH`], ['tac', `${T}TAC`], ['token', name.symbol], ['nft', Many]])));
        out.push(has('shares') ? field('shares', name.symbol, '', name.symbol, have(m.shares, name.symbol)) : '', has('tac') ? field('tac', V.add === 'tac' ? 'Amount' : 'TAC beside it', T, 'TAC', have(m.tac, 'TAC')) : '', beside > 0n && given('tac') !== beside && !given('eth') ? `<p class="hint">${text(beside)} TAC keeps the price where it is. <button class="linkbtn" type="button" id="vt-beside" data-vt-fill="tac" data-v="${plain(beside)}">Match it</button></p>` : '',
          has('eth') ? field('eth', V.add === 'eth' ? 'Amount' : 'Or ETH, which buys the TAC', E, 'ETH', have(m.eth, 'ETH', GAS)) : '', V.add === 'token' && V.me && !m.shares ? `<p class="hint">This wallet holds no ${name.symbol}. <button class="linkbtn" type="button" id="vt-getsome" data-vt-do="trade">Buy some</button>, or add with ${Many}.</p>` : '', `<p class="hint">${V.add === 'eth' || V.add === 'tac' ? `Part of it buys ${name.symbol}, and both go in. ` : V.add === 'token' ? `Part of it is traded for TAC, and both go in. ` : ''}You earn from every trade, and can take it out any time.</p>`);
      }
    }
    return `${token && V.mode !== 'pool' ? seg('mode', 'Buy or sell', [['buy', 'Buy'], ['sell', 'Sell']]) : ''}<div class="vt-form">${out.filter(Boolean).join('')}${chosen()}</div>`;
  }
  // the picked ones, beside what they come to; a press lets one go (on a phone the pictures themselves are right there)
  function chosen() {
    const ids = picked(), l = ids.slice(0, ids.length > 6 ? 5 : 6);
    return ids.length ? `<div class="vt-got" role="group" aria-label="Picked">${l.map((id) => `<button type="button" id="vt-drop${id}" data-vt-drop="${id}" aria-label="Let go of #${id}" title="Let go of #${id}">${D.artSlot(K.address, id)}</button>`).join('')}${ids.length > l.length ? `<span>+${ids.length - l.length}</span>` : ''}</div>` : '';
  }
  // whether a whole one is more than the pool has: said before one is picked, and the token is offered in its place
  function scarce() {
    const S = V.S, p = S.pool; if (V.mode !== 'buy' || V.what !== 'nft' || !p || S.vault.held <= 1n || (W.account && !V.me)) return false;
    return costOf(S.vault, 1) - (!starry() && ownFirst() ? me().shares : 0n) >= (p.first ? p.r0 : p.r1);
  }
  // What one costs or sells for through the pool, every fee in it. Not while the pool is so small that a whole one moves the price as far as the page asks about: that is no price.
  function each(way) {
    const S = V.S, o = { slip: 0, deadline: 0n, name, ids: [1n] }; if (!S.pool) return '';
    const p = way === 'buy' ? planTake(S, VISITOR, { pay: V.pay, ...o }) : planPut(S, VISITOR, { sell: true, pay: V.get, ...o }); if (p.error !== undefined || p.lost >= ASK) return '';
    const v = (way === 'buy' ? V.pay : V.get) === 'eth' ? `${text(nearest(p.eth, 4), 4)} ETH` : `${text(nearest(p.tac, 1), 1)} TAC`;
    return way === 'buy' ? `Each is about ${v}, every fee in it.` : `${name.a === 'an' ? 'An' : 'A'} ${name.one} sells for about ${v}, every fee taken off.`;
  }
  // (the last one never leaves: with one or none inside, taking one out is priced as if there were two)
  const two = () => { const v = V.S.vault; return v.held > 1n ? v : { supply: v.held ? 2n * v.supply : 2n * E18, held: 2n }; };
  const face = (cls) => `<i class="${cls}">${D.face}</i>`, tacMark = '<svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>', arrow = (d) => `<svg class="ar" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  // What can be done here, as three pictures with this vault's own figures. A square is an NFT and a circle is the token.
  function steps() {
    const to = arrow('M4 12h15M13 6l6 6-6 6'), both = arrow('M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4');
    const step = (key, pic, title, words, on) => `<li><button type="button" id="vt-do-${key}" data-vt-do="${key}" aria-current="${!!on}"><span class="vt-p" aria-hidden="true">${pic}</span><span class="vt-w"><b>${title}</b><span>${words}</span></span></button></li>`;
    const pool = !!V.S.pool, token = V.what === 'token';
    return `<ol class="vt-steps">${step('trade', tacMark + both + face('tok'), pool ? 'Buy or sell' : 'Open the pool', pool ? `${name.symbol} for ETH or TAC` : 'No pool yet', pool ? token && V.mode !== 'pool' : V.mode === 'pool')}${pool ? step('earn', tacMark + to + face('tok'), 'Earn fees', 'Share 1% of every trade', V.mode === 'pool') : ''}${step('in', face('nft') + to + face('tok'), `Put ${name.a || 'a'} ${name.one} in`, pool ? `For ${name.symbol}, ETH or TAC` : `Get ${tok(sharesFor(V.S.vault, 1))}`, V.mode === 'sell' && !token)}${step('out', face('tok') + to + face('nft'), `Take any ${name.one} out`, pool ? `ETH, TAC or ${name.symbol}` : `For ${tok(costOf(two(), 1))}`, V.mode === 'buy' && !token)}</ol>`;
  }
  // how far the fees are from the next buyback
  function goal() {
    const { saved } = V.S; if (saved === null) return '';
    const part = Number((saved * 10000n) / toSell(two())) / 1e4, full = Math.min(1, part);
    return `${tacMark}<div><p><b>Next TAC buyback</b>${part > 0 ? `<span>${percent(full)}</span>` : ''}</p><span class="vt-bar" role="progressbar" aria-label="Saved for the next TAC buyback" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.floor(full * 100)}">${part > 0 ? `<i style="width:${full * 100}%"></i>` : ''}</span><p>${part >= 1 ? `${name.a ? 'An' : 'A'} ${name.one} goes on sale next, and the ETH buys TAC.` : `Every ${name.one} taken out adds to it.`}</p></div>`;
  }
  // ── the pool's price and its chart ──
  const priceAt = (t) => { const { fine, coarse } = V.tape || {}; return !V.tape ? null : fine.length && t >= fine[0].t ? V.lib.closeAt(fine, t) : V.lib.closeAt(coarse, t); };
  // the ranges the record fills, and the one after them, which holds all of it
  const ranges = () => { const t = V.tape?.coarse[0]?.t ?? V.tape?.fine[0]?.t, days = t ? (Date.now() / 1000 - t) / DAY : 0; return RANGES.slice(0, 1 + RANGES.filter(([, d]) => d < days).length); };
  const range = (l = ranges()) => (l.some(([, d]) => d === V.range) ? V.range : l.at(-1)[1]);
  function ticker() {
    const b = V.hover, now = priceOf(V.S.pool), at = b ? BigInt(Math.round(b.close * 1e6)) * 10n ** 12n : now, was = b ? null : priceAt(Date.now() / 1000 - DAY), by = was ? Number(now) / 1e18 / was - 1 : 0, l = ranges(), on = range(l);
    const beside = b ? `${V.lib.fmtLocalStamp(b.t)}${b.n ? `, ${b.n} trade${b.n === 1 ? '' : 's'}` : ''}` : Math.abs(by) >= 0.0005 ? `<span class="${by > 0 ? 'up' : 'down'}">${by > 0 ? '▲' : '▼'} ${percent(Math.abs(by))}</span> past day` : '';
    return `<div><p class="sf-label">1 ${name.symbol}</p><p class="vt-now"><b>${D.marks.tac}${text(nearest(at, 2), 2)} TAC</b>${worth(at, 'tac')}${beside ? ` <em>${beside}</em>` : ''}</p></div>${l.length > 1 ? `<div class="seg" role="group" aria-label="Range">${l.map(([t, d]) => `<button type="button" id="vt-range-${d}" data-vt="range" data-v="${d}" aria-pressed="${d === on}">${t}</button>`).join('')}</div>` : ''}`;
  }
  // (a young pool, whose every trade is in the finer record, is drawn from that one over any range)
  // The trades as a line: the last price is held through a quiet stretch, and the line ends at the price now.
  function drawChart() {
    if (!V.chart || !V.tape) return;
    const days = range(), now = Date.now() / 1000, old = now - (V.tape.fine[0]?.t ?? 0) > DAY / 4, whole = V.tape.fine.length > 0 && V.tape.fine[0].t < (V.tape.coarse[0]?.t ?? Infinity) + 14400, tf = days > 1 && !whole ? 14400 : old ? 900 : 300, sig = [V.tapeSig, days, tf, Math.floor(now / tf)].join();
    if (sig === V.chartSig) return; V.chartSig = sig;
    const bars = V.lib.chartBars(V.tape, tf), start = now - days * DAY, before = priceAt(start), spot = Number(priceOf(V.S.pool)) / 1e18, out = [], fmt = (v) => v.toFixed(v >= 1000 ? 0 : v >= 100 ? 1 : 2);
    const from = before === null ? Math.max(start, bars[0]?.t ?? now) : start, step = Math.max(1, (Math.max(now, from + 600) - from) / 119);
    out.push(...linePoints(bars, from, Math.max(now, from + 600), before, spot));
    const seen = out.map((b) => b.close), box = q('.vt-chart'); box.classList.toggle('at-hi', Math.max(...seen) <= spot * 1.001); box.classList.toggle('at-lo', Math.min(...seen) >= spot * 0.999); box.style.setProperty('--tag', `${fmt(spot).length * 6 + 11}px`);      // (the highest or lowest that is also the price now is said once)
    V.chart.update({ series: [{ id: 'price', name: name.symbol, color: ORANGE, kind: 'line', area: true, smooth: true, bars: out.filter((b, i) => !i || i === out.length - 1 || b.n > 0 || (out[i + EASE]?.n > 0 && !out.slice(i + 1, i + EASE).some((x) => x.n > 0))), fmt, tickFmt: (step) => { const d = (String(+step.toPrecision(2)).split('.')[1] || '').length; return (v) => v.toFixed(d); } }], tags: [{ y: spot, label: fmt(spot), color: ORANGE }], period: step, minSpan: 0.04, readout: true, label: `The price of 1 ${name.symbol} in TAC`, empty: 'No trades yet.' });
  }
  const address = (label, key, a) => { const did = V.copied === key; return `<span>${label} <a href="https://etherscan.io/address/${a}" target="_blank" rel="noopener noreferrer" title="${a}">${a.slice(0, 6)}…${a.slice(-4)}</a><button type="button" class="vt-cp" id="vt-copy-${key}" data-vt-copy="${a}" data-v="${key}" aria-label="${did ? 'Copied' : `Copy the ${key}’s address`}" title="${did ? 'Copied' : 'Copy the address'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${did ? 'M5 12.5l4.5 4.5L19 7.5' : 'M9 9h11v11H9zM5 15V4h11'}"/></svg></button></span>`; };
  // the low, the high and the trades of the range on show, the price now among the prices
  function stats() {
    if (!V.tape) return '';
    const on = range(), step = on > 1 ? 14400 : 300, from = Date.now() / 1000 - on * DAY, bars = V.lib.chartBars(V.tape, step).filter((b) => b.t + step > from), n = bars.reduce((a, b) => a + (b.n || 0), 0), spot = Number(priceOf(V.S.pool)) / 1e18;
    if (!n) return '';
    const low = Math.min(spot, ...bars.map((b) => (b.low > 0 ? b.low : b.close))), high = Math.max(spot, ...bars.map((b) => b.high || b.close)), at = (v) => v.toFixed(v >= 1000 ? 0 : v >= 100 ? 1 : 2);
    return `<span class="vt-stats">${on > 1 ? 'This week' : 'Past day'}: low ${at(low)}, high ${at(high)}, ${n} trade${n === 1 ? '' : 's'}</span>`;
  }
  function where() {
    const p = V.S.pool, [s, t] = p.first ? [p.r0, p.r1] : [p.r1, p.r0];
    return `${stats()}<span><a href="/chat/?share=/vault/${kind}">Share in chat</a></span>${address('Pool', 'pool', same(p.address, name.pool) ? name.pool : p.address)}${address(name.symbol, 'token', name.vault)}<span>${text(s, s >= 100n * E18 ? 0 : 2)} ${name.symbol} and ${text(t, t >= 100n * E18 ? 0 : 2)} TAC inside</span>`;
  }
  // one picture: a press picks it, or, beside another task, goes to taking it out
  const tile = (id, press) => { const t = `${press ? '' : 'Buy '}${esc(D.nameOf(K.address, id))}`, on = V.picks[press]?.has(id); return `<li class="card${on ? ' on' : ''}"><button class="artlink" type="button" id="vt-n${id}" ${press ? `data-vt-id="${id}" aria-pressed="${!!on}"` : `data-vt-take="${id}"`} aria-label="${t}" title="${t}">${D.artSlot(K.address, id)}<span class="ctag" aria-hidden="true">#${id}</span></button></li>`; };
  const tiles = (ids, room, press) => tilesTo(ids, ids.length - room < 4 ? ids.length : room, press), tilesTo = (ids, room, press) => `<ul class="cards sz-s vt-cards${ids.length <= 4 ? ' few' : ''}">${ids.slice(0, room).map((id) => tile(id, press)).join('')}</ul>${ids.length > room ? `<div class="cmore"><button class="btn ghost" type="button" id="vt-more-${press || 'all'}" data-vt-room="${press ? 'room' : 'few'}">Show more <small>${ids.length - room}</small></button></div>` : ''}`;
  // what is inside, while the pictures above it are the wallet's own
  const gallery = () => (V.inside?.length && shelf() !== 'in' ? `<div class="vt-h"><h3>In the vault <small>${V.inside.length}</small></h3></div>${tiles(inOrder('in'), V.few)}` : '');
  function shelfHtml(side) {
    const nothing = (b, more) => `<div class="nothing"><p><b>${b}</b></p>${more}</div>`;
    if (side === 'my' && !W.account) return nothing(`Your ${name.many} show here.`, '<p>Connect the wallet that holds them.</p>');
    const ids = idsOf(side), n = V.picks[side].size;
    if (!ids) return side === 'my' && C.mine === 'failed' ? `<p class="hint">Your ${name.many} could not be read. <button class="linkbtn" type="button" id="vt-again" data-vt-again="mine">Try again</button></p>` : `<p class="hint" role="status">${side === 'in' ? 'Reading the vault…' : `Finding your ${name.many}…`}</p>`;
    if (!ids.length) return side === 'in' ? nothing('The vault is open, and empty.', `<button class="btn ghost" type="button" data-vt="mode" data-v="sell">Put the first ${name.one} in</button>`) : nothing(`No ${name.many} in this wallet.`, '<button class="btn ghost" type="button" data-pane="items">See what is for sale</button>');
    const top = most(side), alone = side === 'in' && V.S.vault.held <= 1n;
    return `<div class="vt-h"><h3>${side === 'in' ? 'In the vault' : `Your ${name.many}`} <small>${ids.length}</small></h3><div class="vt-n" role="group" aria-label="How many"><button type="button" id="vt-fewer" data-vt-step="-1" aria-label="One fewer" ${n ? '' : 'disabled'}>−</button><input id="vt-count" data-vt-count="1" inputmode="numeric" autocomplete="off" aria-label="How many" value="${n}"><button type="button" id="vt-more" data-vt-step="1" aria-label="One more" ${n < top ? '' : 'disabled'}>+</button></div></div>
      ${alone ? `<p class="hint">One ${name.one} always stays in. Once another is put in, one can be taken out.</p>` : leaving() ? `<p class="hint">What you take out pays for ${top}.</p>` : ''}
      ${tiles(inOrder(side), V.room, side)}`;
  }
  function how() {
    const { vault: v, pool } = V.S, scan = (a, t) => `<a href="https://etherscan.io/address/${a}#code" target="_blank" rel="noopener noreferrer">${t}</a>`, now = v.supply ? (v.held * E18 * E18) / v.supply : E18;
    return `<ul>
      <li>${name.symbol} is worth any one ${name.one} in the vault. Every ${name.one} counts the same: anyone can take yours, and you can take any other.</li>
      <li>Putting one in is free. Taking one out costs 5% over its worth, and one always stays in.</li>
      <li>4% goes to everyone who holds ${name.symbol}, so it stands for more over time${now > E18 ? `: 1 ${name.symbol} is ${text(nearest(now, 3), 3)} ${name.many} now` : ''}.</li>
      <li>1% is saved. Once it adds up to a whole ${name.one}, that one is sold and the ETH buys TAC.</li>
      ${pool ? `<li>The pool charges ${percent(Number(pool.fee) / 1e6)} a trade, shared by whoever is in it. They end up with more of whichever falls, ${name.symbol} or TAC.</li>` : ''}
      <li>The vault has no owner, and nobody can change or stop it.</li></ul>
    <p>${scan(name.vault, 'Vault')} · ${pool ? `${scan(pool.address, 'Pool')} · ` : ''}${scan(SEEDER, 'Pool helper')} · ${scan(LISTER, 'Lister')} · ${scan(BUYBACK, 'TAC buyback')}</p>`;
  }
  // What the page's address asked for (book-core.js askOf): the form at once, and what needs the wallet once it has been read. A press or a key before that is the person's own choice, and ends it.
  function fill() {
    const w = V.want, S = V.S; if (!w || C.busy) return false;
    const began = !w.begun;      // (a wallet already read is filled in on the same pass)
    if (began) {
      w.begun = true; V.picks.in.clear(); V.picks.my.clear(); V.tac = V.eth = V.shares = V.price = ''; V.ok = false;
      if (w.mode === 'take') start({ mode: 'buy', what: 'nft' });
      else if (w.mode) { start(w.mode === 'buy' ? { mode: 'buy', what: 'nft', pay: 'tac' } : { mode: 'sell', what: 'nft', get: 'tac' }); if (!w.n) { V.want = null; return true; } }
      else {
        start({ mode: 'pool', pool: 'add', add: w.add === 'token' ? 'eth' : w.add });
        if (w.add === 'eth' || w.add === 'tac') { V[w.add] = w.n; V.want = null; return true; }
      }
    }
    if (w.mode === 'take') { if (!V.inside) return began; V.want = null; if (V.inside.includes(w.n) && most('in') > 0) V.picks.in.add(w.n); return true; }      // (needs no wallet)
    if (!W.account || !V.me) return began;
    if (w.mode) { if (!myIds()?.includes(w.n)) return began; V.want = null; V.picks.my.add(w.n); return true; }      // (kept until the wallet's list has it)
    if (w.add === 'token') { V.want = null; if (S.pool && V.me.shares > 0n) { V.add = 'token'; V.shares = w.n; } return true; }
    if (!myIds()) return began;
    V.want = null; count('my', Number(w.n)); if (S.pool && picked().length) V.tac = plain(matching());
    return true;
  }
  // `force`: a redraw the person asked for. Any other leaves a field alone while someone types in it.
  function paint(force = false) {
    if (!root?.isConnected) return;
    if (!V.S) {
      root.classList.toggle('solo', V.bad); root.classList.toggle('wait', !V.bad); q('.vt-px').hidden = V.bad;
      if (V.bad) { put(q('.vt-end'), '<p class="hint">The vault could not be read. <button class="linkbtn" type="button" data-vt-again="vault">Try again</button></p>'); return; }
      const wide = root.clientWidth >= 860, sk = (a, b = a) => `<div class="vt-sk" style="height:${wide ? a : b}px"></div>`;      // (each as tall as what comes in its place)
      put(q('.vt-how'), sk(109, 102)); put(q('.vt-tick'), sk(57, 95)); put(q('.vt-at'), sk(82, 120)); put(q('.vt-top'), sk(333, 305)); put(q('.vt-end'), '<p class="vt-hid" role="status">Reading the vault…</p>' + sk(50));
      put(q('.vt-in'), `<div class="vt-h"><h3>In the vault</h3></div><ul class="cards sz-s vt-cards">${(V.early?.length ? inOrderOf(V.early).slice(0, V.few) : Array(5).fill(null)).map((id) => `<li class="card">${id === null ? '<div class="art wait"></div>' : D.artSlot(K.address, id)}</li>`).join('')}</ul>`);
      return;
    }
    if (fill()) force = true;
    if (V.mode === 'pool' && ((V.pool === 'out' && !(me().lp > 0n)) || (V.pool === 'left' && !V.S.left))) V.pool = 'add';
    if (!V.S.pool) V.what = 'nft'; if (V.what === 'token' && V.get === 'token') V.get = 'tac';
    const side = shelf(), at = root.contains(document.activeElement) ? document.activeElement.dataset : {};
    root.classList.remove('solo', 'wait');
    const was = q('.vt-steps'), at0 = was?.scrollLeft || 0; put(q('.vt-how'), steps()); put(q('.vt-goal'), goal());
    const strip = q('.vt-steps'), on = strip.querySelector('[aria-current="true"]');
    if (strip !== was) strip.scrollLeft = at0;      // (drawn again, it stays where it was moved to)
    if (on && on.id !== V.card) { V.card = on.id; const x = on.parentElement.getBoundingClientRect(), y = strip.getBoundingClientRect(); if (x.left < y.left || x.right > y.right) strip.scrollLeft += x.left - y.left - (y.width - x.width) / 2; }
    q('.vt-px').hidden = !V.S.pool;
    if (V.S.pool) { put(q('.vt-tick'), ticker()); put(q('.vt-at'), where()); q('.vt-chart').classList.toggle('wait', !V.tape && !V.drawn); drawChart(); }
    if (force || !at.vtIn) put(q('.vt-top'), form());
    if (force || !at.vtCount) put(q('.vt-shelf'), side ? shelfHtml(side) : '');
    put(q('.vt-in'), gallery());
    put(q('.vt-foot > div'), how());
    paintSum();
  }
  // what is typed redraws only what it comes to
  function paintSum() {
    const to = q('#vt-to'); if (to?.scrollHeight) { to.style.height = 'auto'; to.style.height = `${to.scrollHeight}px`; }      // the whole address shows, on as many lines as it takes
    for (const s of ['.vt-how', '.vt-top', '.vt-shelf', '.vt-in']) q(s).inert = !!C.busy; root.classList.toggle('busy', !!C.busy);
    const p = V.shown = plan(), bad = p.error === undefined ? p.lost || 0 : 0, no = bad >= never(), ask = bad >= ASK && !no, off = !!C.busy || ((!!W.account || starry()) && (p.error !== undefined || no || (ask && !V.ok) || (priv() && !/^0x[0-9a-f]{40}$/i.test(V.to)) || (hopping() && !!W.account && same(V.to, W.account))));
    q('.vt-swap input')?.classList.toggle('long', V.amount.length > 9);      // (all of a balance can be 18 decimals long)
    const out = q('.vt-out'); if (out) { const [sum, about] = comesTo(p); put(out, sum); put(q('.vt-note'), about); }
    const signed = !!W.account || starry();      // (a buy from Starfish needs no wallet connected: Starfish opens its own)
    const few = scarce(), none = !few && signed && !picked().length && !!shelf() && /^Pick /.test(p.error || '') && most(shelf()) > 0;      // nothing picked yet: the button picks the next one
    const keep = no && V.mode === 'sell' && V.what === 'nft';      // the pool is too small for it: the token is offered, to sell or use later
    const act = keep && W.account ? ['data-vt="get" data-v="token"', `Take ${name.symbol} instead`] : few && W.account ? ['data-vt="what" data-v="token"', `Buy ${name.symbol} instead`] : none ? ['data-vt-step="1"', esc(p.error.replace(/\.$/, ''))] : ['data-vt-go="1"', esc(goText(p))];
    const trades = V.S.pool && p.error === undefined && (V.mode === 'buy' ? V.what === 'token' || p.need > 0n : V.mode === 'sell' ? V.what === 'token' || V.get !== 'token' : true) && (V.what !== 'token' || V.mode === 'pool' || V.more || priv());
    put(q('.vt-end'), `${!W.account && V.want?.n && V.want.add === 'nft' ? `<p class="hint">Connect your wallet, and ${V.want.n === '1' ? `${name.a || 'a'} ${name.one}` : `${V.want.n} ${name.many}`} and the TAC to match are filled in.</p>` : few ? `<p class="hint">The pool holds less than a whole ${name.one} right now. You can still buy part of one, as ${name.symbol}.</p>` : none ? '' : summary(p)}${no ? `<p class="hint warn">The change in price would take ${percent(bad)} of it. ${keep ? `Put ${picked().length === 1 ? 'it' : 'them'} in for ${name.symbol}, and sell when the pool is bigger.` : V.mode !== 'pool' ? 'Try less.' : leaving() ? 'Take out both, or less at a time.' : 'Add both sides, or less.'}</p>` : ''}${ask ? tick('ok', `Go ahead, and lose ${percent(bad)} to the change in price`, 'warn') : ''}
      ${trades ? `<p class="vt-slip"><label for="vt-slip">Slippage allowed</label><span class="sel"><select id="vt-slip">${(priv() ? [30, 50, 100] : [5, 10, 30]).map((s) => `<option value="${s}" ${(priv() ? V.starSlip : V.slip) === s ? 'selected' : ''}>${s / 10}%</option>`).join('')}</select></span></p>` : ''}
      <button class="btn${C.busy === 'vault' ? ' working' : ''}" type="button" id="vt-go" ${C.busy === 'vault' ? 'aria-busy="true" ' : ''}${act[0]} ${(few || none || keep ? !!C.busy : off) ? 'disabled' : ''}>${act[1]}</button>${hopping() && W.account && same(V.to, W.account) ? '<p class="hint warn">That is the wallet it is paid from. Name a fresh address, or this hides nothing.</p>' : ''}${C.noteAt === 'vault' ? D.NOTE : ''}${sentHtml()}${W.account && hp ? `<div class="vt-hops">${hp.html()}</div>` : ''}`);
    root.classList.toggle('bare', V.mode === 'buy' && V.what === 'nft' && !V.S.vault.held && !C.busy && C.noteAt !== 'vault' && !sentHtml() && !(W.account && hp?.html()));      // nothing to take out of an empty vault, so no form and no button for it
    D.paintNote(); starRead();
  }

  // ── sending ──
  const stop = (words) => Object.assign(new Error(words), { shown: true }), nap = (ms) => new Promise((r) => setTimeout(r, ms));
  // The call, as a read, before the wallet is asked: one the chain would refuse is not sent. (Right after an earlier call of the same send, a node may be a block behind: it is asked again.)
  async function tryFirst(c, who, tries) {
    for (let i = 1; ; i++) {
      try { await rpc('eth_call', [{ from: who, to: c.to, data: c.data, ...(c.value ? { value: '0x' + c.value.toString(16) } : {}) }, 'latest']); return; }
      catch (e) { if (!e?.revert) return; if (i >= tries) throw stop(`${refusal(e.data) || 'The chain would refuse this now.'} It was not sent.`); }
      await nap(2500);
    }
  }
  // what a wallet has to hold for it, said before it is asked to sign
  function short(p, m) {
    const value = p.calls.reduce((s, c) => s + (c.value || 0n), 0n);
    if (value > 0n && m.eth <= value) return `You hold ${text(m.eth)} ETH. This takes ${text(value)}, and the network fee comes on top.`;
    return V.mode === 'buy' && V.pay === 'tac' && p.tac > m.tac ? `You hold ${text(m.tac)} TAC, and this takes ${text(p.tac)}. <a href="/?from=ETH&amp;to=TAC">Buy TAC</a>` : '';
  }
  // The first step of a hop: the coin goes into Starfish from this wallet. The rest is its row's, under the button.
  async function goHop() {
    if (!W.account) { await D.connect(); return; }
    const seen = V.shown, who = W.account, pay = V.pay, sum = amount('amount'), to = V.to.trim();
    C.noteAt = 'vault'; C.note = ''; C.bad = false; C.busy = 'vault'; paintSum(); D.say('Checking the price.');
    try {
      const h = await hops(), m = await readMe(V.S, who);
      if (pay === 'eth' ? m.eth <= sum : m.tac < sum) throw stop(pay === 'eth' ? `You hold ${text(m.eth)} ETH. This takes ${text(sum)}, and the network fee comes on top.` : `You hold ${text(m.tac)} TAC, and this takes ${text(sum)}.`);
      if (!same(who, W.account)) throw stop('The wallet’s account changed. Nothing was sent.');
      D.say('Confirm in your wallet: the Starfish sign-in if it asks, then the deposit.');
      await h.start({ pay: pay === 'eth' ? ETH : TAC, units: sum / 10n ** 10n, out: { symbol: name.symbol, token: name.vault, decimals: 18 }, to, auto: true, shown: seen?.least ?? null });
      V.amount = ''; D.say('Your deposit is on its way. Follow it below.');
    } catch (e) { C.bad = true; D.say(e?.shown ? e.message : e?.code === 4001 || e?.userStopped || /cancel|reject|denied/i.test(e?.message || '') ? 'Cancelled. Nothing was sent.' : esc(String(e?.message || e).slice(0, 240))); }
    finally { C.busy = null; V.at = 0; paint(true); }
  }
  async function goStar() {
    const seen = V.shown, ids = picked(), o = { what: V.what, pay: V.pay, ids, amount: amount('amount'), slip: V.starSlip, name }, to = V.to.trim();
    C.noteAt = 'vault'; C.note = ''; C.bad = false; C.busy = 'vault'; paintSum(); D.say('Checking the price.');
    try {
      const S = await readChain(W.account || null); V.S = S;
      const x = await starfish();
      // (what was on the screen is what is sent for: a price that has moved past it is shown first)
      const plan = () => { const p = planStar(S, o); if (p.error === undefined && seen?.spend && p.spend > seen.spend + seen.spend / 100n) return { error: 'The price moved. Look at it again.' }; return p; };
      await x.buy({ S, kind, plan, to, say: D.say });
      V.sent = x.rows(kind); V.picks.in.clear(); V.amount = '';
      D.say('Sent. It is bought once Starfish’s next block lands. You can close this page.');
      watch();
    } catch (e) {
      C.bad = true; D.say(e?.shown || e?.said || e?.quiet ? e.message : e?.code === 4001 || e?.userStopped ? 'Cancelled. Nothing was sent.' : `It did not go through: ${String(e?.message || e).slice(0, 160)}`);
    } finally { C.busy = null; paint(true); }
  }
  async function go() {
    if (C.busy) return;
    if (hopping()) { await goHop(); return; }
    if (starry()) { await goStar(); return; }
    const seen = V.shown;                                  // (what was read since the press began is not on the screen yet)
    C.noteAt = 'vault'; C.note = ''; C.bad = false; paintSum();
    if (!W.account) { await D.connect(); return; }
    C.busy = 'vault'; paintSum(); D.say('Checking the price.');
    const who = W.account, side = shelf(), ids = picked(side), at = { mode: V.mode, what: V.what, get: V.get, leaving: leaving(), open: V.mode === 'pool' && !V.S.pool };
    let hash = null, went = null;
    try {
      const S = await readChain(who), m = await readMe(S, who);
      if (!same(who, W.account)) throw stop('The wallet’s account changed. Nothing was sent.');
      const was = V.S.pool?.address; V.S = S; V.me = m; V.at = Date.now();
      if (was !== S.pool?.address && !at.leaving) throw stop('The pool has just changed. Look at the price again.');
      const gone = ids.length ? (await many(ids.map((id) => ({ to: K.address, data: ownerData(id) })))).flatMap((x, i) => (same(addressAt(x), side === 'in' ? S.vault.address : who) ? [] : [ids[i]])) : [];
      if (gone.length) { for (const id of gone) V.picks[side].delete(id); V.sig = ''; throw stop(`${names(gone)} ${gone.length === 1 ? 'is' : 'are'} no longer ${side === 'in' ? 'in the vault' : 'in this wallet'}. Pick again.`); }
      const p = plan(BigInt(Math.floor(Date.now() / 1000) + WAIT), seen);
      if (p.error !== undefined) throw stop(esc(p.error));
      if (p.lost >= never() || (p.lost >= ASK && !V.ok)) throw stop('The price has moved. Look at it again.');
      const few = short(p, m); if (few) throw stop(few);
      const calls = p.calls.map((c, i) => ({ ...c, check: c.step ? null : () => tryFirst(c, who, i ? 4 : 1) })), put1 = at.mode === 'sell' && at.what === 'nft' && at.get !== 'token' && calls.find((c) => !c.step);
      if (put1) put1.done = () => { went = p.shares; D.moved(K.address, ids, false); };      // (in, and not sold yet: said if the sale then does not go through)
      hash = await D.sendAll(await signed(calls, who), who);
      if (ids.length) D.moved(K.address, ids, side === 'in');
      const is = ids.length === 1 ? 'is' : 'are';
      D.say(`<b>${at.leaving ? 'Taken out.' : at.mode === 'pool' ? (at.open ? 'The pool is open.' : 'Added. Your part of the fees starts now.') : at.mode === 'buy' ? (at.what === 'nft' ? `${names(ids)} ${is} yours.` : `Bought about ${tok(p.got)}.`) : at.what === 'nft' && at.get === 'token' ? `${names(ids)} ${is} in the vault, and you hold ${tok(p.shares)} for ${ids.length === 1 ? 'it' : 'them'}.` : `Sold for about ${at.get === 'eth' ? `${text(p.eth, 5)} ETH` : `${text(p.tac)} TAC`}.`}</b>${D.txLink(hash)}`);
      went = null; V.picks.in.clear(); V.picks.my.clear(); V.amount = V.tac = V.eth = V.shares = V.price = ''; V.ok = false;
    } catch (e) {
      const why = e?.shown ? e.message : hash && !e?.replaced ? `Sent, not confirmed yet.${D.txLink(hash)} Check it there before trying again.` : esc(e?.message || 'It did not go through.');
      D.say(went ? `The ${one(ids.length)} went in, but the sale did not go through. You hold ${tok(went)} for ${ids.length === 1 ? 'it' : 'them'}: sell that here, or take ${ids.length === 1 ? 'a' : 'any'} ${one(ids.length)} back out.` : why, true);
      if (went) { V.picks.my.clear(); V.what = 'token'; V.amount = plain(went); }
    }
    C.busy = null; D.redraw(true); await read(true);      // (the page is free at once: every send reads the chain again before anything else)
  }

  // A wallet that cannot send several calls in one confirmation is asked to sign, in place of an approval sent on its own. One that cannot sign that way (a contract
  // wallet, or one that does not offer it) approves as before.
  async function signed(calls, who) {
    const i = calls.findIndex((c) => c.permit);
    if (i < 0 || (await conn.wallet.canBatch().catch(() => false))) return calls;
    const P = calls[i].permit, act = calls.at(-1), deadline = P.deadline ?? BigInt(Math.floor(Date.now() / 1000) + WAIT);
    let sig;
    try {
      const [code, nonce, named] = await Promise.all([rpc('eth_getCode', [who, 'latest']), rpc('eth_call', [{ to: P.token, data: noncesData(who) }, 'latest']), rpc('eth_call', [{ to: P.token, data: NAME }, 'latest'])]);
      if (code !== '0x' && !code.startsWith('0xef0100')) return calls;      // (an account that only delegates still signs with its own key)
      D.say(`Sign in your wallet: ${calls[i].what}. Signing costs nothing.`);
      sig = await conn.wallet.signPermit({ token: P.token, name: textAt(named), spender: P.spender, value: P.value, deadline, nonce: BigInt(nonce), owner: who });
    } catch (e) {
      if (e?.userStopped || e?.code === 4001 || /reject|denied|cancel/i.test(e?.message || '')) throw stop(e?.quick ? esc(e.message) : 'You didn’t sign. Nothing was sent.');      // (a refusal stops here: it is not turned into an approval)
      return calls;
    }
    const swapped = P.use(act, sig, deadline);
    return [...calls.slice(0, i), ...calls.slice(i + 1, -1), { ...swapped, check: () => tryFirst(swapped, who, i ? 4 : 1) }];
  }

  // ── presses ──
  // `n` picked in all: the best of the rest are added, or the last picked let go
  function count(side, n) {
    const set = V.picks[side], to = Math.max(0, Math.min(most(side), n));
    while (set.size > to) set.delete([...set].pop());
    for (const id of inOrder(side)) { if (set.size >= to) break; set.add(id); }
  }
  // another task: the amount typed for the last one goes, and so does what was said about it
  function start(to, anew = true) { Object.assign(V, to); V.room = ROOM; if (anew) V.amount = ''; if (C.noteAt === 'vault') { C.noteAt = null; C.note = ''; } }
  const copy = (a, key) => navigator.clipboard?.writeText(a).then(() => { V.copied = key; paint(); setTimeout(() => { V.copied = null; paint(); }, 1600); }).catch(() => {});
  function wire() {
    root.addEventListener('click', (e) => {
      const d = e.target.closest('button')?.dataset, side = V.S && shelf(); if (!d) return;
      if (d.vtGo) { go(); return; }
      if (d.vtActs) { actAll = true; paintActs(); return; }
      if (d.vtAgain === 'mine') { D.scan(); return; }
      if (d.vtAgain) { V.at = 0; V.bad = false; read(); paint(true); return; }
      if (d.hopSend || d.hopDrop || 'hopSign' in d) { if (d.hopDrop) hops().then((h) => h.remove(d.hopDrop)); else if (d.hopSend) hops().then((h) => h.send(d.hopSend, true)); else hopTick(true); return; }
      if (d.vtMore) { V.more = !V.more; paintSum(); return; }
      if (d.vtCopy) { copy(d.vtCopy, d.v); return; }
      if (d.vtForget) { sf.forget(d.vtForget); V.sent = sf.rows(kind); paint(true); return; }
      if (d.vt === 'range') { V.range = Number(d.v); V.hover = null; paint(); return; }
      if (d.vtRoom === 'few') { V.few += ROOM; paint(); return; }
      if (C.busy) return;
      V.want = null;
      if (d.vtDo || d.vtTake) {
        V.picks.in.clear(); V.picks.my.clear();
        start(d.vtDo === 'in' ? { mode: 'sell', what: 'nft', get: 'token' } : d.vtDo === 'earn' ? { mode: 'pool', pool: 'add', add: 'eth' } : d.vtDo === 'trade' ? (V.S.pool ? { mode: 'buy', what: 'token' } : { mode: 'pool', pool: 'add' }) : { mode: 'buy', what: 'nft' });
        if (d.vtTake && most('in') > 0) V.picks.in = new Set([d.vtTake]);
        V.ok = false; paint(true); q('.vt-top').scrollIntoView({ block: 'nearest' }); return;
      }
      if (d.vt === 'add' && d.v !== V.add) { V.picks.my.clear(); V.tac = V.eth = V.shares = ''; }
      if (d.vt === 'mode' && d.v !== V.mode) { V.picks.in.clear(); V.picks.my.clear(); }       // (nothing picked for one task goes into another unseen)
      if (d.vt) start({ [d.vt]: d.vt === 'pc' ? Number(d.v) : d.v }, ['mode', 'what', 'pay'].includes(d.vt));
      else if (d.vtId) { const s = V.picks[side]; if (!s.delete(d.vtId) && s.size < most(side)) s.add(d.vtId); }
      else if (d.vtDrop) V.picks[side].delete(d.vtDrop);
      else if (d.vtStep) count(side, V.picks[side].size + Number(d.vtStep));
      else if (d.vtFill) V[d.vtFill] = d.v;
      else if (d.vtRoom) V.room += ROOM;
      else return;
      V.ok = false; paint(true);
    });
    root.addEventListener('input', (e) => { const k = e.target.dataset.vtIn; if (k) { V.want = null; V[k] = k === 'to' ? e.target.value.replace(/\s/g, '') : e.target.value; V.ok = false; paintSum(); } });
    // (leaving a field redraws the words beside the others, once the press that left it has ended and the next field has the focus: neither a button nor a field is taken away in between)
    const after = () => setTimeout(() => D.redraw());
    root.addEventListener('change', (e) => {
      const d = e.target.dataset;
      if (d.vtIn) { after(); return; }
      if (d.vtCount) { V.want = null; count(shelf(), Number(e.target.value.replace(/\D/g, '').slice(0, 4))); V.ok = false; q('.vt-shelf')._sig = null; after(); return; }
      if (d.vtChk) V[d.vtChk] = e.target.checked; else if (e.target.id === 'vt-slip') V[priv() ? 'starSlip' : 'slip'] = Number(e.target.value);
      if (d.vtChk === 'star' && V.star) { while (V.picks.in.size > STAR_MOST) V.picks.in.delete([...V.picks.in].pop()); }
      paint(true);
    });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input:not([type="checkbox"]), textarea')) { e.preventDefault(); e.target.blur(); } });
  }
  function draw(view, force = false) {
    if (!root) {
      root = Object.assign(document.createElement('div'), { className: 'vt', innerHTML: '<section class="vt-how" aria-label="How it works"></section><div class="vt-side"><div class="vt-act"><section class="vt-top" aria-label="What to do"></section><section class="vt-end" aria-label="What it comes to"></section></div><section class="vt-goal" aria-label="Next TAC buyback"></section></div><section class="vt-shelf" aria-label="Pick"></section><section class="vt-px" aria-label="Price" hidden><div class="vt-tick"></div><div class="vt-chart"></div><p class="vt-at"></p></section><section class="vt-in" aria-label="In the vault"></section><section class="vt-log" aria-label="Activity"></section><details class="vt-foot"><summary>How it works</summary><div></div></details><svg class="vt-defs" width="0" height="0" aria-hidden="true"><linearGradient id="vt-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7931a" stop-opacity=".2"/><stop offset="1" stop-color="#f7931a" stop-opacity="0"/></linearGradient></svg>' });
      wire();
    }
    if (root.parentElement !== view) view.replaceChildren(root);
    if (C.ask && !C.busy) { V.want = C.ask; C.ask = null; }
    const who = W.account || null;
    if (who !== V.who) { if (V.who) { V.amount = V.tac = V.eth = V.shares = V.price = ''; V.picks.my.clear(); } V.who = who; V.me = null; V.at = 0; }      // (a first connect keeps what a link picked)
    paint(force); paintActs(); read(); readActs();
  }
  return { draw };
}
