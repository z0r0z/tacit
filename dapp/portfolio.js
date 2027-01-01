// What a key and its wallet hold, as the Portfolio groups it. The front page keeps one row for each thing held (its "Your Tacit"
// items); this sorts those rows into the places they are held, splits TAC into its private and its public part, and counts a pool's
// liquidity once whether it is farming or not. Pure: no DOM and no network, so it runs in a test.
export const PLACES = [['starfish', 'Starfish'], ['tide', 'Tide Pool'], ['private', 'V1 pool'], ['pay', 'Pay pool'], ['lp', 'Liquidity'], ['public', 'Public'], ['bitcoin', 'On Bitcoin'], ['earned', 'Rewards'], ['owed', 'Loans']];
const EARNED = new Set(['pts', 'air', 'farm', 'rtac']);
const ON_BITCOIN = /^(btc|btc-.+|sats-.+|tethbtc|usdtbtc|tacbridged|xbtc-.+)$/;
// The order of a group's rows: the asset a place is known for first, the rest as the page lists them.
const FIRST = ['teth', 'tac', 'ctac', 'dev', 'devtac', 'tacpub', 'btc', 'pts', 'farm', 'rtac', 'air'];
const rank = (r) => { const i = FIRST.indexOf(r.key); return i < 0 ? FIRST.length + (/^(tethbtc|usdtbtc|tacbridged|xbtc-.+)$/.test(r.key) ? 1 : 0) : i; };

export function placeOf(it) {
  const k = it.key;
  if (/^(?:(?:lpf?|publ|tidelp)-|lpx0x)/.test(k) || k === 'pubf') return 'lp';
  if (k.startsWith('sf-')) return 'starfish';
  if (k.startsWith('tide-')) return 'tide';
  if (EARNED.has(k)) return 'earned';
  if (k === 'loans' || k.startsWith('vault-')) return 'owed';
  if (ON_BITCOIN.test(k)) return 'bitcoin';
  if (/^dev/.test(k)) return 'pay';
  return typeof it.meta === 'string' && /^(public|on Ethereum)/.test(it.meta) ? 'public' : 'private';
}

// A row's own line under its name: where it is held is its group's name, so only what that does not say is kept.
function noteOf(it, place) {
  if (it.where != null) return it.where;
  const m = it.meta;
  if (typeof m !== 'string') return m || '';
  if (place === 'bitcoin') return m.replace(/^Secret Sats, private on Bitcoin$/, 'Secret Sats').replace(/^(?:bridged to|on) Bitcoin(?: · )?/, '');
  return m.replace(/^(?:private|public)(?: on this device)?(?:,\s*|\s+(?=on )|$)/, '');
}

// The liquidity a wallet holds in a vault token's markets, the Precision pools the vault page lists (dapp/vault/pools.js): one row for each pool it
// has shares in, worth its part of both sides in the pool's quote, the vault's token counted at its peg (one of the quote), the way the page counts
// that token held loose. `pools`: what was read of each, { pool, vault: 'usd' | 'eth' | 'tac', synthIs0, r0, r1, supply, mine }. A row's key is `publ-`
// and the pool's address, so it is liquidity and never a public token; a pool whose vault tracks no asset here has no peg and is left out. The TAC / ETH
// pool ('tac', r0 its ether) is one row, `publ-tac`, worth twice its ether: the shares the wallet keeps out of the farm.
const MARKET = {
  usd: { label: 'TACD / USDC', icons: ['tk-tacd', 'tk-usdc'], kind: 'usd', unit: 'USDC', dec: 6, max: 2 },
  eth: { label: 'TACE / ETH', icons: ['tk-tace', 'tk-eth'], kind: 'eth', unit: 'ETH', dec: 18, max: 4 },
  // the TAC / ETH pool: worth twice its ether. Season 2 pays its holders points for being a liquidity provider (no staking), so the row says so; it opens the farm page
  tac: { label: 'TAC / ETH', icons: ['tk-tac', 'tk-eth'], kind: 'eth', unit: 'ETH', dec: 18, max: 4, key: 'publ-tac', open: 'farm/public', meta: 'public, earning points', where: 'public, earning points' },
};
export function marketRows(pools) {
  const out = [];
  for (const p of pools || []) {
    const m = MARKET[p.vault];
    if (!m || !(p.supply > 0n) || !(p.mine > 0n)) continue;
    if (p.vault === 'tac') { out.push({ key: m.key, icons: m.icons, label: m.label, kind: m.kind, unit: m.unit, dec: m.dec, max: m.max, v: p.mine * p.r0 * 2n / p.supply, noDelta: true, show: true, open: m.open, meta: m.meta, where: m.where }); continue; }
    const [tok, quote] = p.synthIs0 ? [p.r0, p.r1] : [p.r1, p.r0], scale = 10n ** BigInt(18 - m.dec);
    out.push({ key: `publ-${p.pool.toLowerCase()}`, icons: m.icons, label: m.label, kind: m.kind, unit: m.unit, dec: m.dec, max: m.max,
      v: p.mine * (quote * scale + tok) / (p.supply * scale), noDelta: true, show: true, href: `/vault/#v=${p.vault}&pools`, meta: 'public', where: 'public' });
  }
  return out;
}

// What the private chains hold, as the read worker sends it (spx/read-worker.js): Starfish's assets, and the Tide Pool's slots, whose liquidity is worth twice its ether.
// `sealed`: those chains keep what they scan sealed on the device, so the page keeps none of these amounts in its own record of what was last seen.
const STARFISH = { 1: { k: 'eth', label: 'ETH', icon: 'tk-eth', kind: 'eth', max: 6 }, 2: { k: 'tac', label: 'TAC', icon: 'tk-tac', kind: 'tac', max: 2 }, 3: { k: 'dai', label: 'DAI', icon: 'tk-dai', kind: 'usd', max: 2 }, 4: { k: 'wsteth', label: 'wstETH', icon: 'tk-wsteth', max: 6 } };
const TIDE = { 1: { k: 'spx', label: 'SPX / ETH', icons: ['tk-spx', 'tk-eth'], href: '/spx/' }, 2: { k: 'pepe', label: 'PEPE / ETH', icons: ['tk-pepe', 'tk-eth'], href: '/pepe/' }, 3: { k: 'bold', label: 'BOLD', icon: 'tk-bold', href: '/bold/' }, 4: { k: 'tac', label: 'TAC / ETH', icons: ['tk-tac', 'tk-eth'], href: '/tac/tide/' } };
export function starfishRows(rows, { wstUsd = null } = {}) {
  return (rows || []).filter((r) => STARFISH[r.asset] && (BigInt(r.units) > 0n || BigInt(r.coming) > 0n)).map((r) => {
    const { k, ...a } = STARFISH[r.asset], coming = BigInt(r.coming);
    return { ...a, key: `sf-${k}`, dec: 8, v: BigInt(r.units), ...(coming > 0n ? { pending: coming } : {}), ...(a.kind ? {} : { usdPer: wstUsd }), meta: 'private', where: '', href: `/starfish/?asset=${k}`, sealed: true, noDelta: true, show: true };
  });
}
export function tideRows(rows) {
  return (rows || []).filter((r) => TIDE[r.asset] && (BigInt(r.units) > 0n || BigInt(r.coming) > 0n)).map((r) => {
    const { k, ...a } = TIDE[r.asset], coming = BigInt(r.coming), base = { ...a, sealed: true, noDelta: true, show: true, meta: 'private' };
    if (!a.icons) return { ...base, key: `tide-${k}`, kind: 'usd', dec: 8, max: 2, v: BigInt(r.units), ...(coming > 0n ? { pending: coming } : {}), where: '' };
    return { ...base, key: `tidelp-${k}`, kind: 'eth', unit: 'ETH', dec: 18, max: 4, v: r.eth == null ? null : BigInt(r.eth) * 2n, err: r.eth == null, where: `Tide Pool, private${coming > 0n ? ', a deposit is arriving' : ''}` };
  });
}
// The same slot or asset read for more than one key (a passkey's and a connected wallet's), as one row each.
export function mergeReads(all) {
  const by = new Map();
  for (const r of all.flat()) {
    const had = by.get(r.asset);
    if (!had) { by.set(r.asset, { ...r }); continue; }
    had.units = String(BigInt(had.units) + BigInt(r.units)); had.coming = String(BigInt(had.coming) + BigInt(r.coming));
    if ('eth' in r) had.eth = had.eth == null || r.eth == null ? null : String(BigInt(had.eth) + BigInt(r.eth));
  }
  return [...by.values()];
}

// `usd(row)`: what a row is worth in dollars, null when it is not counted or not known; `amount(v, dec, max)` writes an amount;
// `hasKey`: a Tacit wallet is open (with only a connected wallet there is no private side to show).
export function portfolio(items, { usd = () => null, amount = (v) => String(v), hasKey = true } = {}) {
  const by = Object.fromEntries(PLACES.map(([id]) => [id, []])), pools = new Map();
  for (const it of items || []) {
    if (it.key === 'tac') {
      // its two parts come from two reads (the pool's, and the wallet's own balance), and one of them being out, or failed, says nothing of the other
      const priv = it.priv ?? null, pub = it.pub ?? (it.v != null && priv != null ? it.v - priv : null);
      const base = { ...it, meta: '', note: '' };
      if (hasKey) by.private.push({ ...base, v: priv, err: priv == null && !!(it.privErr ?? it.err), place: 'private' });
      if (!hasKey || pub == null || pub > 0n) by.public.push({ ...base, key: 'tacpub', kind: 'tac', v: pub, err: pub == null && !!(it.pubErr ?? it.err), noteVals: null, place: 'public' });
      continue;
    }
    const lp = /^(lpf?)-(.+)$/.exec(it.key);
    if (lp) {
      const p = pools.get(lp[2]) || {};
      p[lp[1] === 'lpf' ? 'farming' : 'loose'] = it;
      if (!pools.has(lp[2])) { pools.set(lp[2], p); by.lp.push(p); }
      continue;
    }
    const place = placeOf(it);
    by[place].push({ ...it, place, note: it.key === 'pubf' ? 'public farm' : noteOf(it, place) });
  }
  by.lp = by.lp.map((p) => {
    if (p.place) return p;
    const { farming: f, loose: l } = p, one = f || l, known = (!f || f.v != null) && (!l || l.v != null);
    const part = (x) => amount(x.v, x.dec, x.max);
    return { ...one, key: `lp-${one.key.replace(/^lpf?-/, '')}`, place: 'lp', ring: !!f, v: known ? (f?.v ?? 0n) + (l?.v ?? 0n) : null,
      note: f && l ? (known ? `${part(f)} farming · ${part(l)} not farmed` : 'partly farming') : f ? 'farming' : 'not farmed' };
  });
  const groups = [];
  for (const [id, name] of PLACES) {
    const rows = by[id].map((r, i) => [r, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([r]) => r);
    if (!rows.length) continue;
    let sum = null;
    for (const r of rows) { r.usd = usd(r); if (r.usd != null) sum = (sum ?? 0) + r.usd; }
    groups.push({ id, name, rows, usd: sum });
  }
  return groups;
}

// The same groups turned the other way, for the Portfolio page: one asset for each thing held, and under it a row for each place it is
// held in. `kind(row)` is what the page prices a row as ('tac', 'eth', 'btc', 'usd'), or nothing. TAC, ether and bitcoin are each one
// asset however they are wrapped (tETH is ether, cBTC is bitcoin). A dollar token stays its own asset, as does anything the page does
// not price, so two different dollars are never added together. Liquidity, rewards and loans are not assets: they come back beside
// them. An asset's amount is its rows' added up at 18 places, and is null while any of them is still being read; `soFar` is what is known of
// it then: the rows already read, and `seen(row)`, what an unread one held when it was last seen.
// (an amount at 18 places, whatever its own: a token may have more than 18)
export const at18 = (v, dec = 18) => (dec <= 18 ? v * 10n ** BigInt(18 - dec) : v / 10n ** BigInt(dec - 18));
const ONE = { tac: ['TAC', 'tk-tac'], eth: ['ETH', 'tk-eth'], btc: ['BTC', 'tk-btc'] };
export function byAsset(groups, { kind = () => null, seen: lastSeen = () => null } = {}) {
  const seen = new Map(), out = { assets: [], positions: [], earned: [], owed: [] };
  for (const g of groups || []) {
    if (g.id === 'lp') { out.positions = g.rows; continue; }
    if (g.id === 'earned' || g.id === 'owed') { out[g.id] = g.rows; continue; }
    for (const r of g.rows) {
      const k = kind(r) || '', one = ONE[k], id = one ? k : `${k}:${r.label}`;
      let a = seen.get(id);
      if (!a) {
        a = { id, name: one ? one[0] : r.label, icon: one ? one[1] : r.icon, icons: one ? undefined : r.icons, mark: one ? undefined : r.mark, markId: one ? undefined : r.markId, rows: [], v: 0n, soFar: 0n, dec: 18, max: 0, usd: null };
        seen.set(id, a); out.assets.push(a);
      }
      // the Tacit chain is private too, and is named so that its part is not read as a second helping of "Private"
      a.rows.push(r.key === 'ctac' ? { ...r, placeName: 'Tacit chain', note: '' } : { ...r, placeName: g.name });
      a.max = Math.max(a.max, r.max ?? 0);
      if (r.usd != null) a.usd = (a.usd ?? 0) + r.usd;
      const known = r.num ? null : r.v ?? lastSeen(r);
      if (known != null) a.soFar += at18(known, r.dec);
      if (r.v == null || r.num || a.v == null) a.v = null; else a.v += at18(r.v, r.dec);
    }
  }
  // the most valuable first; what has no worth after what has, in the order the page lists it
  out.assets = out.assets.map((a, i) => [a, i]).sort((x, y) => (y[0].usd ?? -1) - (x[0].usd ?? -1) || x[1] - y[1]).map(([a]) => a);
  return out;
}
