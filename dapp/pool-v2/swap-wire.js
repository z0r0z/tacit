// The swap client (swap.js) as the pair the swap lane drives (swap/atomic.js): quotes, a start, records with their steps, and the
// balances. No DOM. A swap made before pool v2 is still finished or returned by the older pair, which is passed in: its records are
// listed beside these and it is pumped with them, and it is asked for nothing new.
import { createPoolV2Wallet } from './wallet.js';
import { makeRpc } from './scan.js';
import { makeRelay } from './relay.js';
import { makeProver } from './spend.js';
import { memoRhoOf } from './deployments.js';
import { pinnedLoader } from './artifacts.js';
import { lazyGarnish } from './garnish-loader.js';
import { ASSET } from './model.js';
import { namesOwn, idbStore } from './card.js';
import { ESCROW } from './escrow.js';
import { onThisMachine } from './swap-providers.js';
import { makeSwapClient, makeProviderApi, PAGE_MAX_UNITS, confsForSats } from './swap.js';
import { SATS_LOCK_MIN } from '../adaptor-btc-tx.js';

const STEPS = { b2e: ['You send BTC', 'They send ETH', 'You get ETH', 'They get BTC'], e2b: ['You send ETH', 'They send BTC', 'You get BTC', 'They get ETH'] };
const KEYS = ['lock', 'match', 'claim', 'take'];
const eth = (u) => (Number(u) / 1e8).toFixed(8).replace(/\.?0+$/, '');

// status -> [how many steps are done, title, detail, record state]
const VIEW = {
  b2e: {
    locking: [0, 'Sending your BTC', '', 'working'],
    'confirming-btc': [0, 'Waiting for Bitcoin', 'Your payment is being confirmed.', 'working'],
    'waiting-provider': [1, 'Waiting for the provider', 'Your BTC is locked. The provider has not locked its ETH yet.', 'working'],
    'eth-locked': [2, 'ETH locked for you', 'Waiting until Ethereum cannot undo it, about 13 minutes.', 'working'],
    'need-gas': [2, 'Gas needed to take your ETH', '', 'working'],
    claiming: [2, 'Taking your ETH', '', 'working'],
    settling: [2, 'Moving your ETH into your private balance', '', 'working'],
    claimed: [3, 'ETH received', 'Waiting until Ethereum cannot undo it.', 'working'],
    done: [4, 'Swap done', '', 'done'],
    'too-late': [2, 'Too late to take the ETH', 'Nothing was revealed. Your BTC returns when its timelock opens.', 'working'],
    returning: [2, 'Returning your BTC', 'Your BTC returns when its timelock opens.', 'working'],
    refunding: [1, 'Returning your BTC', '', 'working'],
    refunded: [0, 'BTC returned', '', 'returned'],
    taken: [1, 'Needs a look', 'Your Bitcoin lock was spent by another transaction.', 'stopped'],
    stuck: [0, 'Needs a look', '', 'stopped'],
  },
  e2b: {
    'locking-eth': [0, 'Locking your ETH', '', 'working'],
    'not-locked': [0, 'Not started', 'Your ETH was never locked and is still yours.', 'returned'],
    'waiting-provider': [1, 'Waiting for the provider', 'Your ETH is locked. The provider has not locked its BTC yet.', 'working'],
    'confirming-btc': [1, 'Waiting for Bitcoin', 'The provider’s BTC is being confirmed.', 'working'],
    matched: [2, 'Taking your BTC', 'Waiting until Ethereum cannot undo your lock, then the provider signs its half.', 'working'],
    'eth-locked': [1, 'Waiting for your refund', '', 'working'],
    'taking-btc': [3, 'Taking your BTC', 'Sent to your Bitcoin address.', 'working'],
    'need-gas': [1, 'Gas needed to return your ETH', '', 'working'],
    settling: [1, 'Returning your ETH', '', 'working'],
    refunding: [1, 'Returning your ETH', '', 'working'],
    refunded: [0, 'ETH returned', '', 'returned'],
    done: [4, 'Swap done', '', 'done'],
  },
};

/** A swap client record as a lane record. */
export function laneRecord(rec, now = Math.floor(Date.now() / 1000)) {
  const status = rec.status ?? (rec.dir === 'b2e' ? 'locking' : 'locking-eth');
  const [done, title, detail, state] = VIEW[rec.dir][status] ?? [0, 'In progress', '', 'working'];
  const b2e = rec.dir === 'b2e';
  const note = rec.note ? `${rec.note.charAt(0).toUpperCase()}${rec.note.slice(1).replace(/\.$/, '')}.` : '';
  const gas = status === 'need-gas' && rec.needGas
    ? `Ethereum gas is needed to finish: about ${(Number(rec.needGas.wei) / 1e18).toPrecision(2)} ETH. Pay it from your private balance, or send it from any account to ${rec.needGas.address}.` : '';
  const back = !b2e && state === 'working' && rec.deadline > now ? ` If the swap stops, your ETH can be taken back after ${new Date(rec.deadline * 1000).toLocaleString()}.` : '';
  const keep = state === 'working' ? ' Keep this page open until it says done. If you close it, come back: the swap is found again from your Tacit wallet.' : '';
  return {
    id: rec.id, dir: rec.dir, state, title, at: rec.at,
    detail: `${gas || note || detail}${rec.error ? ` ${rec.error}` : ''}${back}${keep}`.trim(),
    pay: BigInt(b2e ? rec.sats : rec.units), get: BigInt(b2e ? rec.units : rec.sats),
    steps: STEPS[rec.dir].map((t, i) => ({ key: KEYS[i], title: t, state: i < done ? 'done' : i === done && state === 'working' ? 'active' : 'todo' })),
    lockTxid: b2e ? rec.txid : rec.btc?.txid ?? null,
    unsent: true, // the lane's own "keep this page open" lines are about the older swap; the detail above says what holds here
    ...(status === 'need-gas' ? { act: 'Pay the gas from my private balance' } : {}),
  };
}

/** The lane's pair over a swap client. `older` -> the pair that finishes swaps made before pool v2, or null. */
export function makeSwapPair({ client, wallet, btc, api, market, relayFee, holdings = null, older = null, maxUnits = PAGE_MAX_UNITS, now = () => Math.floor(Date.now() / 1000) }) {
  const rate = () => { const m = market(); return m ? Number(m.num) / Number(m.den) : null; };
  const soft = (p, d) => Promise.resolve().then(p).catch(() => d);
  const mine = async () => (await client.records()).sort((a, b) => b.at - a.at).map((r) => laneRecord(r, now()));
  const theirs = async (f) => (older ? soft(f, []) : []);
  const all = async (own, old) => { const [a, b] = await Promise.all([own, theirs(old)]); return a.concat(b); };
  const isMine = (id) => /^[be]:/.test(String(id));
  return {
    address: () => ({ btc: btc.address }),
    async balances() {
      const [coins] = await Promise.all([btc.satsCoins(), soft(() => wallet.sync())]);
      const held = wallet.balance(ASSET.ETH), fee = await soft(relayFee, null);
      return {
        sats: coins.coins.reduce((a, c) => a + BigInt(c.value), 0n), ethHeld: held,
        eth: fee == null ? held : held > fee ? held - fee : 0n, pendingSats: BigInt(coins.pending ?? 0),
      };
    },
    async covers(amount) { await wallet.sync(); return wallet.balance(ASSET.ETH) >= BigInt(amount) + (await relayFee()); },
    async providers() {
      const i = await api.info(), r = rate(), cost = BigInt(await soft(() => client.costUnits('e2b'), 0));
      if (!r) return [];
      const most = BigInt(i.maxUnits) < maxUnits ? BigInt(i.maxUnits) : maxUnits, least = BigInt(Math.max(Number(i.minSats), SATS_LOCK_MIN));
      const sats = (u) => BigInt(Math.floor(Number(u) / r));
      return [{ b2e: { min: least, max: sats(most), available: null }, e2b: { min: BigInt(Math.ceil(Number(least) * r * 1.03)) + cost, max: most, available: null } }];
    },
    async quote({ dir, amount }) {
      const [q, feeRate] = await Promise.all([client.quote({ dir, ...(dir === 'b2e' ? { sats: amount } : { units: amount }) }), btc.feeRate()]);
      const b2e = dir === 'b2e', fee = b2e ? null : await relayFee();
      return {
        dir, raw: q, pay: b2e ? q.sats : q.units, get: b2e ? q.units : q.sats, market: q.market, vsMarketBps: q.vsMarketBps, blocked: q.blocked,
        expiresAt: Number(q.expiresAt), etaSecs: b2e ? confsForSats(q.sats) * 600 + 1200 : 2700,
        networkFeeSats: b2e ? Math.ceil(200 * feeRate) : null, takeFeeSats: b2e ? null : Math.ceil(111 * feeRate * 1.25),
        stopText: b2e ? 'BTC returns after about a day' : 'ETH can be taken back after 36 hours',
        warnings: b2e ? [] : [`The relayer takes ${eth(fee)} ETH more from your private balance for sending your lock.`],
        provider: { name: 'Provider' },
      };
    },
    async start(q) {
      const r = q.dir === 'b2e' ? await client.startB2e(q.raw) : await client.startE2b(q.raw);
      return { id: r.id };
    },
    async records() { return all(mine(), () => older.records()); },
    async pump() { return all(client.pump().then(mine), () => older.pump()); },
    async recover() {
      const [a] = await Promise.allSettled([client.recover(), older ? older.recover() : null]);
      if (a.status === 'rejected') throw a.reason;
      return a.value;
    },
    async act(id) {
      const g = await client.fundGas(id);
      await g?.settled?.({ timeoutMs: 180_000 });
      return this.pump();
    },
    async checkAgain(id) { return isMine(id) ? this.pump() : all(mine(), () => older.checkAgain(id)); },
    async arriving(txid) { return (await btc.satsCoins()).coins.filter((c) => c.txid === txid); },
    heldCoins: () => (older?.heldCoins ? older.heldCoins() : new Set()),
    lockOutputs: () => (older?.lockOutputs ? older.lockOutputs() : []),
    holdings,
  };
}

// the pool v2 wallet, built as the pool v2 card builds it (card.js)
async function walletFor(config, root, { fetchRpc, confirm, snarkjs }) {
  const rpc = makeRpc(config.rpc, fetchRpc);
  const pinned = (url, sha) => (sha ? pinnedLoader(url, sha) : url);
  const wasm = pinned(config.wasm, config.wasmSha256), zkey = pinned(config.zkey, config.zkeySha256);
  const prove = async (input) => makeProver({
    snarkjs: snarkjs ?? (await import('../vendor/tacit-mixer.min.js')).snarkjs, wasm: typeof wasm === 'function' ? await wasm() : wasm, zkey: typeof zkey === 'function' ? await zkey() : zkey, singleThread: !!config.singleThread,
  })(input);
  const ls = (f) => { try { return f(globalThis.localStorage); } catch { return undefined; } };
  const wallet = createPoolV2Wallet({
    root, chainId: BigInt(config.chainId), pool: config.pool, deployBlock: BigInt(config.deployBlock ?? 0), rpc,
    relay: makeRelay({ api: config.api, chainId: Number(config.chainId) }), prove, relayers: config.relayers ?? null, confirm,
    scanStore: idbStore('tacit-pool-v2', 'scan'), // the card's own: one payment journal for every tab and both panels (wallet.js)
    store: { get: (k) => ls((s) => s?.getItem(k)), set: (k, v) => ls((s) => s?.setItem(k, v)), remove: (k) => ls((s) => s?.removeItem(k)) },
    layout: config.layout ?? 'dual', garnish: (config.layout ?? 'dual') === 'dual' ? lazyGarnish() : null, memoRho: memoRhoOf(config),
  });
  return { wallet, rpc };
}

const ESCROW_READS = [`0x${ESCROW.stateOf}`];
// a read that names the person's swap goes the private way, as the card's own reads of their notes do
const namesSwap = (body) => {
  if (namesOwn(body)) return true;
  try {
    const j = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return (Array.isArray(j) ? j : [j]).some((c) => c?.method === 'eth_sendRawTransaction' || (c?.method === 'eth_getLogs' && c.params?.[0]?.topics?.length > 1) || (c?.method === 'eth_call' && ESCROW_READS.some((s) => String(c.params?.[0]?.data ?? '').toLowerCase().startsWith(s))));
  } catch { return false; }
};

/**
 * -> the pair, over the person's pool v2 root and Bitcoin key. setup: swap-providers.js swapSetup(); root: their v2 root (root.js);
 * priv: the Bitcoin wallet's key; T: tacit.js, for the coins it finds notes on; older: the pre-v2 pair or null.
 */
export async function openSwapPair({ setup, root, priv, T = null, older = null, fetchImpl = (...a) => fetch(...a), bases, hrp = setup.hrp ?? 'bc', storage = globalThis.localStorage, market: marketO = null }) {
  if (!root) throw new Error('This sign-in gives no v2 key. The swap needs a Tacit wallet opened with a synced passkey.');
  const config = setup.deployment;
  const [{ makeBtcWallet }, { makeAdaptorBtcTx, tacitKit }, { makeEsploraBtcChain }] = await Promise.all([
    import('../bitcoin-taproot-wallet.js'), import('../adaptor-btc-tx.js'), import('../fastbridge-btc.js'),
  ]);
  const { prims } = makeBtcWallet({ priv, hrp, fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 });
  if (T && prims.wallet.address() !== T.wallet.address()) throw new Error('The Bitcoin address of this key is not the one the wallet reads. Nothing was done.');
  const onPage = hrp === 'bc' && !setup.btcBases; // a local stack names its own explorer
  const explorers = setup.btcBases ?? bases ?? (await import('../fast/wire.js')).EXPLORERS;
  const btc = makeEsploraBtcChain({ bases: explorers, prims, builder: makeAdaptorBtcTx({ prims, kit: T ? tacitKit(T) : undefined }), fetchImpl, route: onPage ? (await import('../esplora-route.js')).esploraBtcRoute : null, feeTarget: '1', minFeeRate: 2 });

  const fetchRpc = setup.fetchRpc ?? (await import('../private-route.js')).rpcFetch(config.keeper ?? null, { sensitive: namesSwap });
  let lastFee = null;
  // the relayer's fee for a lock was shown with the quote: one more than half again above it is refused
  const confirm = async ({ fee }) => lastFee == null || BigInt(fee) <= (lastFee * 3n) / 2n;
  const { wallet, rpc } = await walletFor(config, root, { fetchRpc, confirm, snarkjs: setup.snarkjs });
  const nodes = setup.rpcs ?? [config.rpc, ...(await import('../eth-nodes.js')).ETH_NODES.filter((u) => u !== config.rpc).slice(0, 2)];
  const rpcs = nodes.map((u) => (u === config.rpc ? rpc : makeRpc(u, fetchRpc)));

  let market = marketO ?? setup.market ?? null;
  if (!market) {
    const [{ makeRateFeed, chainlinkQuorum }, { ETH_NODES, batchSize }, { bodyType }] = await Promise.all([import('../fastbridge-rate.js'), import('../eth-nodes.js'), import('../rpc-body.js')]);
    const feed = makeRateFeed({ sources: [chainlinkQuorum({ nodes: () => ETH_NODES, fetchImpl, bodyOf: bodyType, batchOf: (u) => batchSize(u) > 1, fan: 2, restMs: 24 * 3600e3 })], counted: true, minSources: 2, maxSpreadBps: 1, unanimous: true, maxAgeSecs: 600 });
    await feed.refresh().catch(() => {});
    setInterval(() => feed.refresh().catch(() => {}), 60_000);
    market = feed.rate;
  }
  const escrow = config.escrow;
  // the provider is asked over the private route alone; a local test stack's provider (swap-providers.js takes one only on this machine) is asked as it is
  const api = makeProviderApi({ base: setup.provider.base, fetchImpl: onThisMachine(setup.provider.base) ? fetchImpl : (await import('../private-route.js')).swapLpFetch(), timeoutMs: 30_000 });
  const holdings = T && typeof T.scanHoldings === 'function'
    ? async () => { const { noteOutpoints } = await import('../fastbridge-pair.js'); return noteOutpoints(await T.scanHoldings()); } : null;
  const relay = makeRelay({ api: config.api, chainId: Number(config.chainId) });
  const relayFee = async () => (lastFee = BigInt((await relay.quote({ to: escrow, asset: ASSET.ETH, ...((config.layout ?? 'dual') === 'dual' ? { mode: 'fast', exitBytes: 512 } : {}) })).fee));
  const client = makeSwapClient({ wallet, rpc, rpcs, escrow, chainId: BigInt(config.chainId), pool: config.pool, deployBlock: BigInt(config.deployBlock ?? 0), btc, provider: api, storage, market, holdings });
  return makeSwapPair({ client, wallet, btc, api, market, relayFee, holdings, older });
}
