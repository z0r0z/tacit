// The Vault view of a collection (#habit/vault), loaded when it is first opened: put NFTs in for a token that stands for any one of them, take any out, trade that token for TAC or ETH, and add to
// or leave the pool it trades in. The arithmetic and the calls are shop/vault-core.js's; this file reads the chain, draws, and sends. Everything is worked out from one reading of the vault, the
// pool and the wallet, taken again right before a send, and every send carries floors: a price that moved past them is refused by the contracts, and nothing is taken.
import { VAULTS, LISTER, POOLS, TAC, TAC_ETH, ETH, SEEDER, SIDE, MOST, E18, same, num, addressAt, addressesIn, vaultCalls, poolCalls, poolFrom, pickPool, otherPool, routeData, pairData, balanceData, allowanceData, allowedAllData, ethBalanceData, ownerData,
  sharesFor, costOf, coveredBy, priceOf, ethPerTac, quoteRemove, less, planTake, planBuyShares, planPut, planSellShares, planAdd, planRemove, planOpen, text, percent, refusal } from '/shop/vault-core.js?cb=e96a47ea';
import { MULTICALL3, encodeBatch, decodeBatch } from '/trade/batch.js';
import { parseUnits } from '/trade/util.js?cb=d4b2bf29';

const FRESH = 12e3, WAIT = 1800, ROOM = 60;                // how old a reading may be (ms), how long a sent call stands (s), and how many tiles are drawn at a time
const FAR = 0.05, ASK = 0.15;                             // the part of its worth a trade may lose to the fee and the price before it is coloured, and asked about
const GAS = 2n * 10n ** 15n;                              // what "all my ETH" leaves for the network fee
const VISITOR = { shares: 0n, tac: 10n ** 30n, eth: 10n ** 30n, lp: 0n, allow: {}, nfts: {} };        // no wallet yet: everything is priced, and nothing is short

// kind: the collection's, as in vault-core.js VAULTS; K: { address, ids (every id it has) }; D: the page's own helpers (shop/cards-app.js drawVault)
export function makeVault(kind, K, D) {
  const { conn, rpc, esc, put, state: C } = D, W = conn.W, name = VAULTS[kind];
  const V = { S: null, me: null, at: 0, bad: false, inside: null, sig: '', mode: 'buy', what: 'nft', pay: 'eth', get: 'tac', pool: 'add', side: 'both', nfts: false, own: true, slip: 10, pc: 100,
    amount: '', price: '', tac: '', eth: '', shares: '', ok: false, picks: { in: new Set(), my: new Set() }, room: ROOM, who: null, opened: false, shown: null };
  let root = null, reading = null;
  const q = (s) => root.querySelector(s), one = (n) => (n === 1 ? name.one : name.many), Many = name.many[0].toUpperCase() + name.many.slice(1);
  const many = async (calls) => (calls.length ? decodeBatch(await rpc('eth_call', [{ to: MULTICALL3, data: encodeBatch(calls) }, 'latest']), calls.length) : []);
  const first = BigInt(name.vault) < BigInt(TAC);          // whether the shares are a pool's token0: a pool orders its two by address

  // ── reading ──
  async function readChain(who) {
    const vault = name.vault, [supply, held, list, route, ...te] = await many([...vaultCalls(vault), { to: POOLS, data: first ? pairData(vault, TAC) : pairData(TAC, vault) }, { to: LISTER, data: routeData(vault) }, ...poolCalls(TAC_ETH)]);
    // (the pool the lister prices by, and ours, are read even when a hundred others were opened before them; one it prices through the TAC/ETH pool is against TAC)
    const at = addressesIn(list), named = [same(addressAt(route, 1), TAC_ETH) ? addressAt(route) : null, name.pool].filter(Boolean); for (const x of named) if (!at.some((p) => same(p, x))) at.push(x);
    const each = who ? 9 : 8, out = await many(at.flatMap((p) => [...poolCalls(p), ...(who ? [{ to: p, data: balanceData(who) }] : [])]));
    const pools = at.map((p, i) => { const o = out.slice(each * i, each * (i + 1)), x = poolFrom(p, first, o.slice(0, 8)); return x && { ...x, mine: num(o[8]) ?? 0n }; });
    const S = { nft: K.address, vault: { address: vault, supply: num(supply), held: num(held) }, pool: pickPool(pools, named), te: poolFrom(TAC_ETH, false, te) };
    if (S.vault.supply === null || S.vault.held === null || !S.te || list === null) throw new Error('unread');
    return { ...S, left: otherPool(pools, S.pool) };
  }
  async function readMe(S, who) {
    const p = S.pool?.address || ETH, l = S.left?.address || ETH, v = S.vault.address, o = (await many([{ to: v, data: balanceData(who) }, { to: TAC, data: balanceData(who) }, { to: MULTICALL3, data: ethBalanceData(who) },
      { to: v, data: allowanceData(who, SEEDER) }, { to: v, data: allowanceData(who, p) }, { to: TAC, data: allowanceData(who, SEEDER) }, { to: p, data: allowanceData(who, SEEDER) }, { to: l, data: allowanceData(who, SEEDER) },
      { to: K.address, data: allowedAllData(who, v) }, { to: K.address, data: allowedAllData(who, SEEDER) }])).map((x) => num(x) ?? 0n);
    return { address: who, shares: o[0], tac: o[1], eth: o[2], lp: S.pool?.mine || 0n, allow: { sharesSeeder: o[3], sharesPool: o[4], tacSeeder: o[5], lpSeeder: o[6], leftSeeder: o[7] }, nfts: { vault: o[8] === 1n, seeder: o[9] === 1n } };
  }
  // which NFTs are inside: our node's index (it agrees with the collection, or it is not used), otherwise every id is asked who holds it. Read again only when the vault has changed.
  async function readInside(S) {
    const sig = `${S.vault.supply}:${S.vault.held}`;
    if (sig === V.sig && V.inside) return;
    let ids = S.vault.held === 0n ? [] : (await D.holdings(S.vault.address))?.filter((c) => same(c.collection, K.address)).map((c) => String(c.tokenId)) ?? null;
    if (!ids || BigInt(ids.length) < S.vault.held) {
      const parts = Array.from({ length: Math.ceil(K.ids.length / 250) }, (_, i) => K.ids.slice(250 * i, 250 * (i + 1))), out = await Promise.all(parts.map((p) => many(p.map((id) => ({ to: K.address, data: ownerData(id) })))));
      ids = parts.flatMap((p, i) => p.filter((_, k) => same(addressAt(out[i][k]), S.vault.address))).map(String);
    }
    V.inside = ids; V.sig = sig;
    for (const id of [...V.picks.in]) if (!ids.includes(id)) V.picks.in.delete(id);
  }
  // `force`: a reading begun now, not one already under way. What a node does not answer leaves the page as it was, and is asked again.
  async function read(force = false) {
    if (reading) { if (!force) return; await reading; }
    if (!force && Date.now() - V.at < FRESH) return;
    reading = (async () => {
      try {
        const who = W.account, S = await readChain(who), me = who ? await readMe(S, who) : null;
        if (who !== W.account) return;
        V.S = S; V.me = me; V.at = Date.now(); V.bad = false;
        if (!V.opened) { V.opened = true; if (S.vault.held <= 1n) V.mode = 'sell'; if (!S.pool) V.get = 'token'; }        // nothing to take out yet: it opens on putting one in
        D.redraw();
        await readInside(S);
      } catch { V.at = Date.now(); V.bad = !V.S; }
    })();
    await reading; reading = null; D.redraw();
  }
  setInterval(() => { if (root?.isConnected && C.tab === 'cards' && !document.hidden && !C.busy) read(); }, 3e3);

  // ── what is chosen, and what it comes to ──
  const me = () => V.me || VISITOR, myIds = () => (Array.isArray(C.mine) ? C.mine.filter((m) => same(m.collection, K.address)).map((m) => String(m.tokenId)) : null);
  const leaving = () => V.mode === 'pool' && V.pool !== 'add', from = () => (V.pool === 'left' ? V.S.left : V.S.pool);
  // the side the pictures show: the vault's own when something is taken out, this wallet's when something goes in; '' when nothing is picked
  const shelf = () => (V.mode === 'pool' ? (!leaving() ? 'my' : V.nfts && V.side !== 'tac' ? 'in' : '') : V.what !== 'nft' ? '' : V.mode === 'buy' ? 'in' : 'my');
  const idsOf = (side) => (side === 'in' ? V.inside : myIds()), inOrder = (side) => [...(idsOf(side) || [])].sort((x, y) => Number(x) - Number(y));
  const never = () => (V.mode === 'pool' ? 0.25 : 0.5);     // …and not offered: in the pool sooner, as the other side beside it costs nothing
  const picked = (side = shelf()) => (side ? [...V.picks[side]] : []), amount = (key) => parseUnits(V[key]) ?? 0n;
  const lpOut = () => ((from()?.mine || 0n) * BigInt(V.pc)) / 100n, sideOut = () => (V.side === 'tac' ? SIDE.quote : V.side === 'token' ? SIDE.shares : SIDE.both);
  // how many can be picked: all but one of the vault's, or as many as what comes out of the pool pays for
  const most = (side) => Math.min(MOST, side === 'my' ? myIds()?.length || 0 : Math.max(0, Number(V.S.vault.held) - 1), leaving() ? coveredBy(V.S.vault, less(quoteRemove(from(), lpOut(), sideOut())?.shares || 0n, V.slip)) : MOST);
  function plan(deadline = 0n, seen = null) {
    const S = V.S, m = me(), ids = picked().map(BigInt), o = { slip: V.slip, deadline, seen, name };
    // (an amount that cannot be read is said, never taken for nothing: NFTs would go into the pool without the TAC typed beside them)
    if ((V.mode !== 'pool' ? (V.what === 'token' ? ['amount'] : []) : leaving() ? [] : S.pool ? ['tac', 'eth', 'shares'] : ['price']).some((k) => V[k].trim() && parseUnits(V[k]) === null)) return { error: 'That amount cannot be read. Write it like 1000 or 0.5.' };
    if (V.mode === 'buy') return V.what === 'nft' ? planTake(S, m, { ids, pay: V.pay, own: V.own, ...o }) : planBuyShares(S, m, { amount: amount('amount'), pay: V.pay, ...o });
    if (V.mode === 'sell') return V.what === 'nft' ? planPut(S, m, { ids, sell: V.get === 'tac', ...o }) : planSellShares(S, m, { amount: amount('amount'), fresh: !V.me, ...o });
    if (leaving()) return from() ? planRemove({ ...S, pool: from() }, { ...m, lp: from().mine, allow: { lpSeeder: V.pool === 'left' ? m.allow.leftSeeder : m.allow.lpSeeder } }, { lp: lpOut(), side: sideOut(), ids, ...o }) : { error: 'Nothing of yours is in that pool.' };
    return S.pool ? planAdd(S, m, { ids, shares: m.shares > 0n ? amount('shares') : 0n, tac: amount('tac'), eth: amount('eth'), ...o }) : planOpen(S, m, { ids, price: amount('price'), ...o });
  }

  // ── words ──
  const worth = (v, cur) => { const u = v > 0n && D.usd(v, cur); return u ? ` <em>${esc(u)}</em>` : ''; };
  const nearest = (v, dp) => v + 5n * 10n ** BigInt(17 - dp);       // (a price is rounded to the nearest; text() cuts, as for an amount someone is to get)
  const inTac = (v, dp = null) => `${D.marks.tac}${text(v, dp)} TAC`, inEth = (v) => `${D.marks.eth}${text(v, v >= E18 ? 4 : 5)} ETH`, tok = (v, dp = null) => `${text(v, dp)} ${name.symbol}`;
  const rows = (l) => `<dl class="vt-kv">${l.filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  // the picked ones by name, each the way to its own page
  const names = (ids, link = false) => (ids.length > 6 ? `${ids.length} ${name.many}` : ids.map((x) => (link ? `<button class="linkbtn" type="button" id="vt-see${x}" data-any="${esc(K.address)}:${x}">#${x}</button>` : `#${x}`)).join(', '));
  const inside = (p, exit = false) => { const l = [exit ? '5% vault fee' : '', p.lost >= 0.001 ? `<span class="${p.lost >= FAR ? 'far' : ''}">${percent(p.lost)} pool fee and price move</span>` : ''].filter(Boolean); return l.length ? ['Included', l.join(', ')] : null; };
  // the same thing for less on the shelf, said where it is bought here
  function cheaper(p, n) {
    const f = D.floor(), rate = ethPerTac(V.S.te), here = (p.eth ? (p.eth * E18) / rate : p.tac) / BigInt(n), there = f && (f.eth ? (f.price * E18) / rate : f.price);
    return f && here * 100n > there * 102n ? `<p class="hint">One is on the shelf for less: ${f.eth ? inEth(f.price) : inTac(f.price)}. <button class="linkbtn" type="button" id="vt-shelved" data-pane="items">See it</button></p>` : '';
  }
  function summary(p) {
    if (p.error !== undefined) return !W.account && V.mode === 'sell' && V.what === 'nft' ? '' : `<p class="hint">${esc(p.error)}</p>`;
    const ids = picked(), n = ids.length, S = V.S, out = [];
    if (V.mode === 'buy' && V.what === 'nft') out.push(rows([p.eth ? ['You pay', inEth(p.eth) + worth(p.eth, 'eth')] : p.tac ? ['You pay', inTac(p.tac) + worth(p.tac, 'tac')] : null, p.use ? [p.need ? 'And' : 'You pay', tok(p.use)] : null, ['You get', names(ids, true)], p.over > 0n ? ['Back to you', `about ${tok(p.over)}`] : null, inside(p, true)]), p.need && !p.use ? cheaper(p, n) : '');
    else if (V.mode === 'buy') out.push(rows([['You get', `about ${tok(p.got)}`], ['At least', tok(p.least)], inside(p)]));
    else if (V.mode === 'sell' && (V.what === 'token' || V.get === 'tac')) out.push(rows([['You get', `about ${inTac(p.tac)}${worth(p.tac, 'tac')}`], ['At least', inTac(p.least)], inside(p)]));
    else if (V.mode === 'sell') out.push(rows([['You get', tok(p.shares)], ['To take one out again', tok(costOf({ supply: 2n * (S.vault.supply + p.shares), held: 2n * (S.vault.held + BigInt(n)) }, 1))]]));
    else if (leaving()) out.push(rows([['You get', [n ? names(ids, true) : '', p.shares > 0n ? `about ${tok(p.shares)}` : '', p.tac > 0n ? `about ${inTac(p.tac)}${worth(p.tac, 'tac')}` : ''].filter(Boolean).join('<br>')], inside(p, n > 0)]));
    else if (!S.pool) out.push(rows([['Goes in', `${names(ids)}<br>${inTac(p.tac)}${worth(p.tac, 'tac')}`], [`One ${name.one}`, `${inTac(amount('price'))}<br>${inEth((amount('price') * ethPerTac(S.te)) / E18)}${worth(amount('price'), 'tac')}`], ['The pool charges', '1% a trade, for whoever is in it']]));
    else out.push(rows([['Your part of the pool', percent(Number(((me().lp + p.lp) * 1000000n) / (S.pool.supply + p.lp)) / 1e6)], Math.abs(p.move) >= 0.01 ? ['Moves the price', `${p.move > 0 ? 'up' : 'down'} ${percent(Math.abs(p.move))}`] : null, inside(p)]));
    if (n && shelf() === 'my') out.push(`<p class="hint">Every ${name.one} counts the same here, and anyone can take ${n === 1 ? 'it' : 'these'} out. One worth more to you belongs on the shelf.</p>`);
    return out.join('');
  }
  function goText(p) {
    if (!W.account) return 'Connect a wallet';
    const n = picked().length, some = n ? ` ${n} ${one(n)}` : '';
    if (V.mode === 'buy') return V.what === 'token' ? `Buy ${name.symbol}` : p.error === undefined && !p.need ? `Take out${some}` : `Buy${some}`;
    if (V.mode === 'sell') return V.what === 'token' ? `Sell ${name.symbol}` : `${V.get === 'tac' ? 'Sell' : 'Put in'}${some}`;
    return leaving() ? 'Take out' : V.S.pool ? 'Add to the pool' : 'Open the pool';
  }

  // ── drawing ──
  const seg = (key, label, opts) => `<div class="seg wide" role="group" aria-label="${label}">${opts.filter(Boolean).map(([v, t]) => `<button type="button" id="vt-${key}-${v}" data-vt="${key}" data-v="${v}" aria-pressed="${String(V[key]) === String(v)}">${t}</button>`).join('')}</div>`;
  const part = (label, html) => `<div class="fld"><p class="sf-label">${label}</p>${html}</div>`;
  const field = (key, label, mark, sym, all = null) => `<div class="fld"><p class="sf-label">${label}${all ? `<button class="linkbtn" type="button" id="vt-all-${key}" data-vt-fill="${key}" data-v="${all[0]}">${all[1]}</button>` : ''}</p><label class="pricein">${mark ? `<span class="pfx">${mark}</span>` : ''}<input id="vt-${key}" data-vt-in="${key}" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="${label}" value="${esc(V[key])}"><span class="sfx">${sym}</span></label></div>`;
  const tick = (key, words, cls = '') => `<label class="vt-chk ${cls}"><input type="checkbox" id="vt-${key}" data-vt-chk="${key}" ${V[key] ? 'checked' : ''}><span>${words}</span></label>`;
  const tidy = (v) => ((v + 10n ** 14n - 1n) / 10n ** 14n) * 10n ** 14n;       // up to four decimals: what is over comes back
  const plain = (v) => text(v, 18).replace(/,/g, ''), have = (v, sym, spare = 0n) => (V.me && v > spare ? [plain(v - spare), `You have ${text(v)} ${sym}`] : null);
  function form() {
    const S = V.S, m = me(), out = [], T = D.marks.tac, E = D.marks.eth, both = [['nft', Many], ['token', name.symbol]];
    if (V.mode === 'buy') {
      if (S.pool) out.push(`<div class="fld2">${part('What', seg('what', 'What to buy', both))}${part('Pay with', seg('pay', 'Pay with', [['eth', `${E}ETH`], ['tac', `${T}TAC`]]))}</div>`);
      if (V.what === 'token') out.push(V.pay === 'eth' ? field('amount', 'Amount', E, 'ETH', have(m.eth, 'ETH', GAS)) : field('amount', 'Amount', T, 'TAC', have(m.tac, 'TAC')));
      else if (m.shares > 0n && S.pool) out.push(tick('own', `Use my ${tok(m.shares)} first`));
    } else if (V.mode === 'sell') {
      if (S.pool) out.push(`<div class="fld2">${part('What', seg('what', 'What to sell', both))}${V.what === 'nft' ? part('For', seg('get', 'What you get', [['tac', `${T}TAC`], ['token', name.symbol]])) : ''}</div>`);
      if (V.what === 'token') out.push(field('amount', 'Amount', '', name.symbol, have(m.shares, name.symbol)));
      else if (V.get === 'token') out.push(`<p class="hint">One ${name.one} in gives you ${tok(sharesFor(S.vault, 1))}: a token you can ${S.pool ? 'trade, add to the pool' : 'pair with TAC'} or hand back for any ${name.one} in the vault.</p>`);
    } else {
      const ways = [['add', S.pool ? 'Add' : 'Open'], S.pool && m.lp > 0n && ['out', 'Take out'], S.left && ['left', 'Other pool']].filter(Boolean);
      if (ways.length > 1) out.push(seg('pool', 'Add or take out', ways));
      const p = V.pool === 'left' ? S.left : S.pool, held = p?.mine > 0n && quoteRemove(p, p.mine);
      if (held) out.push(`<p class="hint">Yours: ${percent(Number((p.mine * 1000000n) / p.supply) / 1e6)} of ${V.pool === 'left' ? 'a pool this page does not trade in' : 'the pool'}, ${tok(held.shares)} and ${text(held.tac)} TAC.</p>`);
      if (leaving()) out.push(part('How much', seg('pc', 'How much', [25, 50, 75, 100].map((x) => [x, `${x}%`]))), part('As', seg('side', 'What you get', [['both', 'Both'], ['tac', `${T}TAC`], ['token', name.symbol]])), V.side === 'tac' ? '' : tick('nfts', `Turn the ${name.symbol} into ${name.many}`));
      else if (!S.pool) out.push(`<p class="hint">There is no pool yet. Whoever opens it sets the price, and pays for it if that is off: the first to trade takes the difference.</p>`, field('price', `Price of one ${name.one}`, T, 'TAC'));
      else {
        const n = picked().length, beside = tidy((((n ? sharesFor(S.vault, n) : 0n) + amount('shares')) * priceOf(S.pool)) / E18);
        out.push(field('tac', 'TAC', T, 'TAC', have(m.tac, 'TAC')), beside > 0n && amount('tac') !== beside && !V.eth ? `<p class="hint">${text(beside)} TAC beside ${n ? `${n} ${one(n)}` : 'that'} leaves the price where it is. <button class="linkbtn" type="button" id="vt-beside" data-vt-fill="tac" data-v="${plain(beside)}">Use it</button></p>` : '',
          field('eth', 'ETH, bought into TAC', E, 'ETH', have(m.eth, 'ETH', GAS)), m.shares > 0n ? field('shares', name.symbol, '', name.symbol, have(m.shares, name.symbol)) : '');
      }
    }
    return `${seg('mode', 'What to do', [['buy', 'Buy'], ['sell', 'Sell'], ['pool', 'Pool']])}<div class="vt-form">${out.filter(Boolean).join('')}</div>`;
  }
  function stats() {
    const S = V.S, out = [], cell = (l, b, s) => out.push(`<div><dt>${l}</dt><dd>${b}</dd><dd class="s">${s || '&nbsp;'}</dd></div>`);
    if (!S.pool && S.vault.held === 0n) return '';
    if (S.pool) {
      const at = priceOf(S.pool), o = { slip: 0, deadline: 0n, name }, buy = planTake(S, VISITOR, { ids: [1n], pay: 'eth', ...o }), sell = planPut(S, VISITOR, { ids: [1n], sell: true, ...o }), tac = S.pool.first ? S.pool.r1 : S.pool.r0;
      if (buy.eth) cell(`Buy a ${name.one}`, inEth(nearest(buy.eth, buy.eth >= E18 ? 4 : 5)), worth(buy.eth, 'eth'));
      if (sell.tac) cell(`Sell a ${name.one}`, inTac(nearest(sell.tac, 1), 1), worth(sell.tac, 'tac'));
      cell(`1 ${name.symbol}`, inTac(nearest(at, 1), 1), worth(at, 'tac')); cell('In the pool', inTac(nearest(2n * tac, 0), 0), worth(2n * tac, 'tac'));
    }
    if (S.vault.held > 0n) cell('In the vault', `${S.vault.held}`, one(Number(S.vault.held)));
    const f = D.floor(); if (f) cell('Cheapest on the shelf', f.eth ? inEth(f.price) : inTac(f.price, 1), worth(f.price, f.eth ? 'eth' : 'tac'));
    return `<dl class="mk-stats">${out.join('')}</dl>`;
  }
  function shelfHtml(side) {
    const nothing = (b, more) => `<div class="nothing"><p><b>${b}</b></p>${more}</div>`;
    if (side === 'my' && !W.account) return nothing(`Your ${name.many} show here.`, '<p>Connect the wallet that holds them.</p>');
    const ids = idsOf(side), n = V.picks[side].size;
    if (!ids) return side === 'my' && C.mine === 'failed' ? `<p class="hint">Your ${name.many} could not be read. <button class="linkbtn" type="button" id="vt-again" data-vt-again="mine">Try again</button></p>` : `<p class="hint" role="status">${side === 'in' ? 'Reading the vault…' : `Finding your ${name.many}…`}</p>`;
    if (!ids.length) return side === 'in' ? nothing('The vault is open, and empty.', `<button class="btn ghost" type="button" data-vt="mode" data-v="sell">Put the first ${name.one} in</button>`) : nothing(`No ${name.many} in this wallet.`, '<button class="btn ghost" type="button" data-pane="items">See what is for sale</button>');
    const top = most(side), show = inOrder(side).slice(0, V.room), tile = (id) => {
      const on = V.picks[side].has(id), t = esc(D.nameOf(K.address, id));
      return `<li class="card${on ? ' on' : ''}"><button class="artlink" type="button" id="vt-n${id}" data-vt-id="${id}" aria-pressed="${on}" aria-label="${t}" title="${t}">${D.artSlot(K.address, id)}<span class="ctag" aria-hidden="true">#${id}</span></button></li>`;
    };
    return `<div class="vt-h"><h3>${side === 'in' ? 'In the vault' : `Your ${name.many}`} <small>${ids.length}</small></h3><div class="vt-n" role="group" aria-label="How many"><button type="button" id="vt-fewer" data-vt-step="-1" aria-label="One fewer" ${n ? '' : 'disabled'}>−</button><input id="vt-count" data-vt-count="1" inputmode="numeric" autocomplete="off" aria-label="How many" value="${n}"><button type="button" id="vt-more" data-vt-step="1" aria-label="One more" ${n < top ? '' : 'disabled'}>+</button></div></div>
      <p class="hint">Pick any, or press + for the next one.${leaving() ? ` What you take out pays for ${top}.` : ''}</p>
      <ul class="cards sz-s vt-cards">${show.map(tile).join('')}</ul>${ids.length > show.length ? `<div class="cmore"><button class="btn ghost" type="button" id="vt-room" data-vt-room="1">Show more <small>${ids.length - show.length}</small></button></div>` : ''}`;
  }
  function how() {
    const p = V.S.pool?.address, scan = (a, t) => `<a href="https://etherscan.io/address/${a}#code" target="_blank" rel="noopener noreferrer">${t}</a>`;
    return `<h3>How it works</h3>
    <p><b>In.</b> Put a ${name.one} in and get ${name.symbol}, a token that stands for any one ${name.one} in the vault. It is free.</p>
    <p><b>Out.</b> Any ${name.one} costs what one is worth in ${name.symbol}, and 5% on top: 4% stays with everyone who holds ${name.symbol}, 1% goes to Tacit, which sells it here and buys TAC with the proceeds.</p>
    <p><b>Pool.</b> ${name.symbol} trades against TAC in a pool anyone can add to. Whoever is in it earns the fee of each trade, and holds more of whichever of the two falls.</p>
    <p><b>Know before.</b> Your own ${name.one} is not kept for you: anyone can take it, and you can take any other. One always stays in. The vault has no owner, and nobody can change or stop it.</p>
    <p>${scan(name.vault, 'Vault')} · ${p ? `${scan(p, 'Pool')} · ` : ''}${scan(SEEDER, 'Pool helper')}</p>`;
  }
  // `force`: a redraw the person asked for. Any other leaves a field alone while someone types in it.
  function paint(force = false) {
    if (!root?.isConnected) return;
    if (!V.S) { root.classList.add('solo'); put(q('.vt-end'), V.bad ? '<p class="hint">The vault could not be read. <button class="linkbtn" type="button" data-vt-again="vault">Try again</button></p>' : '<p class="hint" role="status">Reading the vault…</p>'); return; }
    if (V.mode === 'pool' && ((V.pool === 'out' && !(me().lp > 0n)) || (V.pool === 'left' && !V.S.left))) V.pool = 'add';
    if (!V.S.pool) V.what = 'nft';
    const side = shelf(), at = root.contains(document.activeElement) ? document.activeElement.dataset : {};
    root.classList.toggle('solo', !side);
    put(q('.vt-stats'), stats());
    if (force || !at.vtIn) put(q('.vt-top'), form());
    if (force || !at.vtCount) put(q('.vt-shelf'), side ? shelfHtml(side) : '');
    put(q('.vt-foot'), how());
    paintSum();
  }
  // what is typed redraws only what it comes to
  function paintSum() {
    const p = V.shown = plan(), bad = p.error === undefined ? p.lost || 0 : 0, no = bad >= never(), ask = bad >= ASK && !no, off = !!C.busy || (!!W.account && (p.error !== undefined || no || (ask && !V.ok)));
    const trades = V.S.pool && p.error === undefined && (V.mode === 'buy' ? V.what === 'token' || p.need > 0n : V.mode === 'sell' ? V.what === 'token' || V.get === 'tac' : true);
    put(q('.vt-end'), `${summary(p)}${no ? `<p class="hint warn">The change in price would take ${percent(bad)} of it. ${V.mode !== 'pool' ? 'Try less.' : leaving() ? 'Take out both, or less at a time.' : 'Add both sides, or less.'}</p>` : ''}${ask ? tick('ok', `Go ahead, and lose ${percent(bad)} to the change in price`, 'warn') : ''}
      <button class="btn" type="button" id="vt-go" data-vt-go="1" ${off ? 'disabled' : ''}>${esc(goText(p))}</button>${C.noteAt === 'vault' ? D.NOTE : ''}
      ${trades ? `<p class="vt-slip"><label for="vt-slip">Refuse if the price moves by more than</label><span class="sel"><select id="vt-slip">${[5, 10, 30].map((s) => `<option value="${s}" ${V.slip === s ? 'selected' : ''}>${s / 10}%</option>`).join('')}</select></span></p>` : ''}`);
    D.paintNote();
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
  async function go() {
    if (C.busy) return;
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
      const calls = p.calls.map((c, i) => ({ ...c, check: c.step ? null : () => tryFirst(c, who, i ? 4 : 1) })), put1 = at.mode === 'sell' && at.what === 'nft' && at.get === 'tac' && calls.find((c) => !c.step);
      if (put1) put1.done = () => { went = p.shares; D.moved(K.address, ids, false); };      // (in, and not sold yet: said if the sale then does not go through)
      hash = await D.sendAll(calls, who);
      if (ids.length) D.moved(K.address, ids, side === 'in');
      const is = ids.length === 1 ? 'is' : 'are';
      D.say(`<b>${at.leaving ? 'Taken out.' : at.mode === 'pool' ? (at.open ? 'The pool is open.' : 'Added. Your part of the fees starts now.') : at.mode === 'buy' ? (at.what === 'nft' ? `${names(ids)} ${is} yours.` : `Bought about ${tok(p.got)}.`) : at.what === 'nft' && at.get === 'token' ? `${names(ids)} ${is} in the vault, and you hold ${tok(p.shares)} for ${ids.length === 1 ? 'it' : 'them'}.` : `Sold for about ${text(p.tac)} TAC.`}</b>${D.txLink(hash)}`);
      went = null; V.picks.in.clear(); V.picks.my.clear(); V.amount = V.tac = V.eth = V.shares = V.price = ''; V.ok = false;
    } catch (e) {
      const why = e?.shown ? e.message : hash && !e?.replaced ? `Sent, not confirmed yet.${D.txLink(hash)} Check it there before trying again.` : esc(e?.message || 'It did not go through.');
      D.say(went ? `The ${one(ids.length)} went in, but the sale did not go through. You hold ${tok(went)} for ${ids.length === 1 ? 'it' : 'them'}: sell that here, or take ${ids.length === 1 ? 'a' : 'any'} ${one(ids.length)} back out.` : why, true);
      if (went) { V.picks.my.clear(); V.what = 'token'; V.amount = plain(went); }
    }
    await read(true); C.busy = null; D.redraw(true);
  }

  // ── presses ──
  // `n` picked in all: the best of the rest are added, or the last picked let go
  function count(side, n) {
    const set = V.picks[side], to = Math.max(0, Math.min(most(side), n));
    while (set.size > to) set.delete([...set].pop());
    for (const id of inOrder(side)) { if (set.size >= to) break; set.add(id); }
  }
  function wire() {
    root.addEventListener('click', (e) => {
      const d = e.target.closest('button')?.dataset, side = V.S && shelf(); if (!d) return;
      if (d.vtGo) { go(); return; }
      if (d.vtAgain === 'mine') { D.scan(); return; }
      if (d.vtAgain) { V.at = 0; V.bad = false; read(); paint(true); return; }
      if (C.busy) return;
      if (d.vt) {
        V[d.vt] = d.vt === 'pc' ? Number(d.v) : d.v; V.room = ROOM;
        if (['mode', 'what', 'pay'].includes(d.vt)) V.amount = '';
        if (C.noteAt === 'vault') { C.noteAt = null; C.note = ''; }
      } else if (d.vtId) { const s = V.picks[side]; if (!s.delete(d.vtId) && s.size < most(side)) s.add(d.vtId); }
      else if (d.vtStep) count(side, V.picks[side].size + Number(d.vtStep));
      else if (d.vtFill) V[d.vtFill] = d.v;
      else if (d.vtRoom) V.room += ROOM;
      else return;
      V.ok = false; paint(true);
    });
    root.addEventListener('input', (e) => { const k = e.target.dataset.vtIn; if (k) { V[k] = e.target.value; V.ok = false; paintSum(); } });
    // (leaving a field redraws the words beside the others, once the press that left it has ended and the next field has the focus: neither a button nor a field is taken away in between)
    const after = () => setTimeout(() => D.redraw());
    root.addEventListener('change', (e) => {
      const d = e.target.dataset;
      if (d.vtIn) { after(); return; }
      if (d.vtCount) { count(shelf(), Number(e.target.value.replace(/\D/g, '').slice(0, 4))); V.ok = false; q('.vt-shelf')._sig = null; after(); return; }
      if (d.vtChk) V[d.vtChk] = e.target.checked; else if (e.target.id === 'vt-slip') V.slip = Number(e.target.value);
      paint(true);
    });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input:not([type="checkbox"])')) { e.preventDefault(); e.target.blur(); } });
  }
  function draw(view, force = false) {
    if (!root) {
      root = Object.assign(document.createElement('div'), { className: 'vt', innerHTML: '<div class="vt-stats"></div><section class="vt-top" aria-label="What to do"></section><section class="vt-shelf" aria-label="Pick"></section><section class="vt-end" aria-label="What it comes to"></section><section class="vt-foot" aria-label="How it works"></section>' });
      wire();
    }
    if (root.parentElement !== view) view.replaceChildren(root);
    const who = W.account || null;
    if (who !== V.who) { if (V.who) V.amount = V.tac = V.eth = V.shares = V.price = ''; V.who = who; V.me = null; V.at = 0; V.picks.my.clear(); }
    paint(force); read();
  }
  return { draw };
}
