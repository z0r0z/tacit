import { nativeEvmAssetId } from '../confidential-deployments.js';
import { POOL as precision, poolWorthEth } from '../trade/farm-read.js?cb=fb6ec72f';
import { batchReads } from '../trade/batch.js';
import { POINTS } from '../trade/lp-campaign.js?cb=8da1c942';


const swapTopic = '0x2a9237ff5aa599ef4c5ee4b1142b53429d5755e2685fe6288b2e3320202115f5';
const lens = '0x000000Bad3a2fa57ed74fa06000573ccddF6B7fB';
const hex = n => '0x' + n.toString(16);
const address = /^0x[0-9a-f]{40}$/i;
const word = a => a.slice(2).padStart(64, '0');
const live = r => r?.reserveA > 0 && r.reserveB > 0 && r.totalShares > 0;

export function ranked(rows, key, direction) {
  return [...rows].sort((a, b) => (a[key] == null) - (b[key] == null)
    || direction * (a[key] - b[key]) || a.name.localeCompare(b.name));
}

// Same per-share invariant as poolFeeApr, measured over one day. Issuing
// shares for a proportional deposit does not count as fee income.
export function privateStats(now, then, tvl) {
  if (!live(now) || !live(then)) return {};
  const ratio = Number(now.totalShares) / Number(then.totalShares);
  const growth = Math.max(0, Math.sqrt(Number(now.reserveA * now.reserveB) / Number(then.reserveA * then.reserveB)) / ratio - 1);
  return { apr: growth * 36500, volume: tvl && now.feeBps ? growth * tvl * 10000 / now.feeBps : null };
}

export async function symbol(call, to) {
  if (/^0x0{40}$/.test(to)) return 'ETH';
  try {
    const data = (await call({ to, data: '0x95d89b41' })).slice(2);
    const bytes = data.length === 64 ? data : data.slice(128, 192);
    const name = String.fromCharCode(...bytes.match(/../g).map(x => parseInt(x, 16))).replace(/\0+$/, '');
    if (/^[\w.$-]{1,20}$/.test(name)) return name;
  } catch { /* use the address */ }
  return to.slice(0, 6) + '…' + to.slice(-4);
}

async function publicRow(call, to, sampled, state) {
  const read = data => call({ to, data });
  const [a, b, r0, r1, sqrt] = await Promise.all(['0x0dfe1681', '0xd21220a7', '0x443cb4bc', '0x5a76f25e', '0x2af1f249'].map(read));
  const x = Number(BigInt(r0)), y = Number(BigInt(r1)), price = (Number(BigInt(sqrt)) / 1e18) ** 2;
  if (!(x || y)) return null;
  const tokens = [a, b].map(v => '0x' + v.slice(-40));
  const names = await Promise.all(tokens.map(t => symbol(call, t)));
  const main = to === precision.toLowerCase();
  const tvl = main ? (x + y / price) / 1e18 * state.px.ethUsd : Number(sampled) / 1e18;
  const fee = await call({ to: lens, data: '0xef66de32' + word(to) + '0'.repeat(64) + word(tokens[0]) + word(hex(10n ** 15n)) })
    .then(v => Number(BigInt(v.slice(0, 66))) / 100).catch(() => null);
  return { id: to, tokens: main ? [tokens[1], tokens[0]] : tokens, name: main ? 'TAC / ETH' : names.join(' / '), kind: 'Public', fee,
    tvl: Number.isFinite(tvl) && tvl > 0 ? tvl : null, units: x + y / price,
    href: main ? '#tac-eth' : '/vault/#v=' + (tokens.includes('0xa0f6b02561c8ef08335b69ad25e022c0b342147c') ? 'usd' : 'eth') + '&pools=' + to };
}

export async function discover(t, call, program, failed, readReserves) {
  // Don't block known pairs behind a slow log provider. A later refresh picks up the completed registry.
  let timer;
  const registered = await Promise.race([
    t.registeredTokens().catch(() => null),
    new Promise(resolve => { timer = setTimeout(() => resolve(null), 5000); }),
  ]).finally(() => clearTimeout(timer));
  if (!registered) failed();
  const assets = new Map([...(registered || t.knownRegistrations()), ...t.assets].map(a => [a.assetId.toLowerCase(), a]));
  // These markets were added after the bundled registry snapshot. Probe their
  // canonical IDs too when the registration log is offline. Reserves decide inclusion.
  if (!registered && Number(t.cfg.chainId) === 1) {
    for (const underlying of ['0x514910771af9ca656af840dff83e8264ecf986ca', '0x6982508145454ce325ddbe47a25d4ec3d2311933']) {
      const assetId = nativeEvmAssetId(1, underlying);
      if (!assets.has(assetId)) assets.set(assetId, { assetId, underlying });
    }
  }
  const ids = [...assets.keys()], pools = new Map();
  for (const [i, a] of ids.entries()) for (const b of ids.slice(i + 1)) {
    for (const fee of [1, 5, 30, 100]) pools.set(t.routePoolId(a, b, fee).toLowerCase(), null);
  }
  for (const p of program || []) if (p.poolId) pools.set(p.poolId.toLowerCase(), p);
  const rows = [];
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const usdValue = (id, amount) => {
    const asset = assets.get(id);
    if (asset?.ticker === 'cUSD') return Number(amount) / 1e8;
    if (asset?.underlying?.toLowerCase() === usdc) return Number(amount) / 1e6;
    return null;
  };
  const label = async id => {
    const a = assets.get(id);
    return a?.symbol || a?.ticker?.replace(/^cETH$/, 'tETH').replace(/^cTAC$/, 'TAC') || (a?.underlying ? symbol(call, a.underlying) : id.slice(0, 8));
  };
  const keys = [...pools.keys()];
  for (let i = 0; i < keys.length; i += 72) {
    await Promise.all(keys.slice(i, i + 72).map(async id => {
      const r = await readReserves(call, t.cfg.pool, id).catch(() => { failed(); return null; });
      if (!live(r)) return;
      const p = pools.get(id), names = await Promise.all([label(r.assetA), label(r.assetB)]);
      const pair = p?.pair || names.map(s => s === 'tETH' ? 'cETH' : s).join('/');
      // Program pair labels can list the assets in the opposite order to reserves.
      const tokens = [r.assetA, r.assetB].map(id => assets.get(id)?.underlying);
      if (pair.split('/')[0].replace(/^cETH$/, 'tETH') === names[1]) tokens.reverse();
      rows.push({ id, tokens, name: pair.replace('cETH', 'tETH').replace('/', ' / '), kind: 'Private',
        fee: r.feeBps, reserves: r, pair, usdSide: usdValue(r.assetA, r.reserveA) ?? usdValue(r.assetB, r.reserveB), href: '#pool-' + id });
    }));
  }
  return rows;
}

async function day(rpc) {
  const head = await rpc('eth_getBlockByNumber', ['latest', false]);
  const end = Number(head.number), start = Number(head.timestamp) - 86400;
  let lo = end - 7201, hi = end;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (Number((await rpc('eth_getBlockByNumber', [hex(mid), false])).timestamp) < start) lo = mid;
    else hi = mid;
  }
  return { fromBlock: hex(hi), toBlock: head.number, before: hex(lo) };
}

export async function loadPools({ getUx, rpc, call, state, render, readReserves }) {
  let partial = false;
  const failed = () => { partial = true; };
  const rows = [];
  const windowRead = day(rpc).catch(() => null);
  const add = row => { if (row) { rows.push(row); render(rows, 'Reading 24h activity…'); } };
  const pub = async (id, value) => add(await publicRow(call, id, value, state).catch(failed));
  await Promise.all([
    pub(precision.toLowerCase()),
    fetch(POINTS + '/lp', { signal: AbortSignal.timeout(10000) }).then(r => r.json()).then(data =>
      Promise.all(data.pools.filter(p => address.test(p.pool) && p.pool.toLowerCase() !== precision.toLowerCase())
        .map(p => pub(p.pool.toLowerCase(), p.valueUsdWei)))).catch(failed),
    getUx().then(async t => {
      const list = await discover(t, call, state.prog?.pools, failed, readReserves);
      for (const row of list) {
        const worth = poolWorthEth(row, state.pub?.tacEth, state.px);
        row.tvl = worth * state.px.ethUsd || (row.usdSide ? 2 * row.usdSide : null);
        row.contract = t.cfg.pool;
        add(row);
      }
    }).catch(failed),
  ]);
  const range = await windowRead;
  // Short ranges also work on providers that cap a single log query.
  const trades = async address => {
    const topics = [swapTopic];
    try {
      return await rpc('eth_getLogs', [{ address, topics, fromBlock: range.fromBlock, toBlock: range.toBlock }]);
    } catch { /* try smaller windows */ }
    const logs = [];
    for (let from = Number(range.fromBlock); from <= Number(range.toBlock); from += 2000) {
      const to = Math.min(from + 1999, Number(range.toBlock));
      logs.push(...await rpc('eth_getLogs', [{ address, topics: [swapTopic], fromBlock: hex(from), toBlock: hex(to) }]));
    }
    return logs;
  };
  const historical = batchReads(tx => rpc('eth_call', [tx, range.before]));
  if (range) await Promise.all(rows.map(async row => {
    try {
      if (row.reserves) {
        const old = await readReserves(historical, row.contract, row.id);
        Object.assign(row, privateStats(row.reserves, old, row.tvl));
      } else {
        const logs = await trades(row.id);
        if (logs && row.tvl && row.units > 0) {
          const amount = logs.reduce((sum, l) => {
            const offset = BigInt(l.topics[1]) === 0n ? 2 : 66;
            return sum + Number(BigInt('0x' + l.data.slice(offset, offset + 64)));
          }, 0);
          row.volume = amount / row.units * row.tvl;
          if (row.fee != null) row.apr = row.volume * row.fee * 3.65 / row.tvl;
        }
      }
    } catch { /* unavailable history is distinct from no trades */ }
  }));
  render(rows, partial ? 'Some pools could not be read. Coverage may be incomplete.' : rows.length ? '' : 'No funded pools found.');
}
