// A pool v2 wallet for one pool: keys from the sign-in's root, notes found by scanning (recovery from keys alone), shields sent from the
// person's Ethereum account, and spends proven here and sent through a relayer on the private route.
//
//   const w = createPoolV2Wallet({ root, chainId, pool, deployBlock, rpc, relay, prove, store })
//   await w.sync(); w.balance(1n)
//   w.shieldCall(1n, units, unitWei) -> { to, data, value }   for the connected account to send (a deposit is public)
//   await w.send({ to: 'tacitp2:…', asset, units })          a private transfer; the relayer's fee comes out of the same notes
//   await w.withdraw({ recipient: '0x…', asset, units })      a public payout to an Ethereum address
//
// `rpc` reads the chain (makeRpc over the page's private-route fetch); `relay` is makeRelay(...); `prove` is makeProver(...). `store` keeps
// one number across visits, the next deposit number, so two deposits never share an inner; nothing secret or note-specific is stored, and
// a lost store costs nothing but a scan (the scan finds every used number).
//
// A quote is checked before anything is proven: the relayer it names (one of `relayers`, when the page pins them), its chain and time, and its
// fee, which may not pass a ceiling the wallet works out from its own read of the chain (feeCeilingWei; for another asset, `maxFee` must be
// given). The fee is the quote's for the spend's shape (`fees`, by notes out: a spend that makes no change note pays less). Then
// `confirm({ fee, relayer, asset, amount, fn })`, when given, shows them to the person, and a "no" sends nothing.
//
// Every sync is checked: logs that do not follow the tree (scan.js `diverged`: a chain reorganised under the scan, a node that skipped blocks),
// or a rebuilt root that is not the pool's own `root()` at the block the scan reached (the same with as many insertions, or a node that left
// logs out), start the scan over from the deploy block, once; a second miss is an error and nothing is spent. The root read is one eth_call
// that names nothing of the wallet's. A node that cannot answer it for that block (one a block behind) leaves the check to the next sync.
import { poolKeys, decodeAddress } from './keys.js';
import { Scanner } from './scan.js';
import { buildSpend, shapeOf } from './spend.js';
import { txCall, shieldCall, SEL } from './abi.js';
import { ASSET, ETH_UNIT } from './model.js';
import { keccak_256, bytesToHex } from '../vendor/tacit-deps.min.js';

const GWEI = 10n ** 9n;
/** The tip a relayer's quote may price gas with, at most (fulfiller/pool-v2-relay.mjs caps its own at this). */
export const MAX_TIP_WEI = 2n * GWEI;
/**
 * The gas limit a quote may price each spend at, at most: above the relayer's own for its largest shape (worker/src/pool-v2-relay.js gasOf x
 * 1.2: a pool spend 1.2M, a swap through the router 2.34M).
 */
export const CEILING_GAS = Object.freeze({ transact: 1_500_000n, other: 2_400_000n });
/**
 * The most a quote for an ETH spend may ask, in wei, from the wallet's own read of the base fee: `gas` at four times the base fee (the
 * relayer prices at twice it, and it may rise between the two reads) plus MAX_TIP_WEI, with the relayer's quote margin (a quarter).
 */
export const feeCeilingWei = (baseFee, gas) => (BigInt(gas) * (4n * BigInt(baseFee) + MAX_TIP_WEI) * 5n) / 4n;

/** An Ethereum address as typed: 0x and 40 hex digits, and when it mixes cases, its EIP-55 checksum must hold (a mistyped one is refused). */
export function checkAddress(a) {
  const s = String(a ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(s) || /^0x0{40}$/.test(s)) return false;
  const h = s.slice(2);
  if (h === h.toLowerCase() || h === h.toUpperCase()) return true;
  const k = bytesToHex(keccak_256(new TextEncoder().encode(h.toLowerCase())));
  return [...h].every((c, i) => (parseInt(k[i], 16) >= 8 ? c === c.toUpperCase() : c === c.toLowerCase()));
}

/** A quote's fees by notes out (0, 1, 2) as bigints; a quote without them asks its one fee for every shape. */
export function quoteFees(q) {
  const ok = (x) => /^\d{1,20}$/.test(String(x));
  if (Array.isArray(q?.fees) && q.fees.length === 3 && q.fees.every(ok)) return q.fees.map(BigInt);
  if (!ok(q?.fee)) throw new Error('The relayer\'s quote has no fee');
  return [0, 1, 2].map(() => BigInt(q.fee));
}

/** A quote's fee, once the quote is checked (throws when it names another chain or relayer, has run out, or asks more than `maxFee`). */
export function checkQuote(q, { chainId, relayers = null, maxFee = null, now = Date.now() }) {
  if (!q || !checkAddress(q.relayer)) throw new Error('The relayer\'s quote names no relayer');
  if (relayers?.length && !relayers.some((r) => r.toLowerCase() === String(q.relayer).toLowerCase())) throw new Error(`The relayer's quote names ${q.relayer}, not a relayer this page knows`);
  if (q.chainId != null && String(q.chainId) !== String(chainId)) throw new Error('The relayer\'s quote is for another chain');
  if (q.until != null && !(Number(q.until) > now)) throw new Error('The relayer\'s quote has run out: try again');
  if (!/^\d{1,20}$/.test(String(q.fee))) throw new Error('The relayer\'s quote has no fee');
  const fee = BigInt(q.fee);
  if (maxFee != null && fee > BigInt(maxFee)) throw Object.assign(new Error('The relayer asks more than this wallet will pay for the gas now. Nothing was sent.'), { fee, maxFee: BigInt(maxFee) });
  return fee;
}

export function createPoolV2Wallet({ root, chainId, pool, deployBlock = 0n, rpc, relay, prove, store = null, logStep = undefined, relayers = null, confirm = null }) {
  const keys = poolKeys(root, { chainId, pool });
  const fresh = (gap) => new Scanner(keys, { fromBlock: BigInt(deployBlock), gap, logStep });
  let scanner = fresh();
  const pending = new Set(); // nullifiers of notes in a spend that was sent and is not yet seen on chain
  const key = `pool-v2:${chainId}:${String(pool).toLowerCase()}:${keys.short}:deposit`;
  const stored = () => Number(store?.get(key) ?? 0) || 0;

  // the most this wallet pays a relayer for a spend in `asset`, in its units
  async function ceiling(asset, fn, maxFee) {
    if (BigInt(asset) !== ASSET.ETH) {
      if (maxFee == null) throw new Error('Say the most you will pay the relayer in this asset (maxFee)');
      return BigInt(maxFee);
    }
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    const own = feeCeilingWei(BigInt(block?.baseFeePerGas ?? 0), fn === 'transact' ? CEILING_GAS.transact : CEILING_GAS.other) / ETH_UNIT;
    return maxFee == null || BigInt(maxFee) > own ? own : BigInt(maxFee);
  }

  // the pool's root at the block the scan reached is the scan's: true, false, or null when the node cannot say
  async function rootMatches() {
    if (scanner.block < BigInt(deployBlock)) return true;
    let r;
    try { r = await rpc('eth_call', [{ to: pool, data: '0x' + SEL.root }, '0x' + scanner.block.toString(16)]); } catch { return null; }
    if (typeof r !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r)) return null;
    return BigInt(r) === scanner.tree.root();
  }
  async function synced() {
    for (let attempt = 0; ; attempt++) {
      let ok;
      try {
        await scanner.sync(rpc, pool);
        ok = (await rootMatches()) !== false;
      } catch (e) {
        if (!e?.diverged) throw e;
        ok = false;
      }
      if (ok) break;
      if (attempt) throw new Error('This node\'s logs do not match the pool: nothing was spent. Try again in a minute.');
      scanner = fresh(scanner.gap);
    }
    for (const nf of pending) if (scanner.byNf.get(nf)?.spent) pending.delete(nf);
  }

  async function spend({ asset, pay = [], exit = 0n, recipient, to = pool, fn = 'transact', caller, exitData, maxFee = null }) {
    await synced();
    const q = await relay.quote({ to, asset });
    const { fee: shaped } = shapeOf({ scanner, asset: BigInt(asset), pay, exit, fees: quoteFees(q), exclude: pending });
    const fee = checkQuote({ ...q, fee: String(shaped) }, { chainId, relayers, maxFee: await ceiling(asset, fn, maxFee) });
    const amount = pay.reduce((a, p) => a + BigInt(p.v), 0n) + BigInt(exit);
    if (confirm && !(await confirm({ fee, relayer: q.relayer, asset: BigInt(asset), amount, fn }))) throw Object.assign(new Error('Cancelled. Nothing was sent.'), { cancelled: true });
    const { tx, inputs } = await buildSpend({
      keys, scanner, chainId, pool, asset, pay, exit, recipient, fee, relayer: q.relayer, caller, exitData, exclude: pending, prove,
    });
    for (const n of inputs) pending.add(n.nf);
    try {
      const sent = await relay.submit({ to, data: txCall(fn, tx) });
      // the relayer keeps it and sends it on its next round: `settled()` follows it until it is mined, fails or is refused (those free its
      // notes, a refusal meaning prove again with a new quote; a spend the chain reverted keeps them out: the relayer will not send them again)
      const settled = async (opts) => {
        const st = await relay.wait(sent.id, opts);
        if ((st.state === 'failed' && !/reverted on chain/.test(st.error || '')) || st.state === 'refused') for (const n of inputs) pending.delete(n.nf);
        return st;
      };
      return { ...sent, fee, tx, settled };
    } catch (e) {
      // a submission that surely failed frees its notes; one whose fate is unknown keeps them held until a scan shows them
      if (e?.rejected) for (const n of inputs) pending.delete(n.nf);
      throw e;
    }
  }

  return {
    address: keys.address,
    short: keys.short,
    get block() { return scanner.block; },
    async sync() { await synced(); return this; },
    /**
     * Starts over from the pool's deploy block: what a recovery from keys alone does. `gap` tries that many deposit numbers past the highest
     * one found (scan.js GAP; WIDE_GAP for "Look further for deposits"); a wider scan stays wide until the next rescan.
     */
    async rescan({ gap } = {}) { scanner = fresh(gap); pending.clear(); return this.sync(); },
    balance: (asset) => scanner.unspent(asset).filter((n) => !pending.has(n.nf)).reduce((a, n) => a + n.v, 0n),
    notes: (asset) => scanner.unspent(asset).map(({ asset: a, v, index, how, nf }) => ({ asset: a, v, index, how, pending: pending.has(nf) })),
    /** The deposit number the next shield takes: past every one a scan found and every one this browser handed out. */
    nextDeposit: () => Math.max(scanner.nextDeposit, stored()),
    /** The call that shields `units` of `asset` into a note of this wallet; reserves its deposit number. */
    shieldCall(asset, units, unitWei) {
      const k = this.nextDeposit();
      store?.set(key, String(k + 1));
      const call = { to: pool, data: shieldCall(asset, units, keys.depositInner(k)), value: BigInt(asset) === 1n ? BigInt(units) * BigInt(unitWei) : 0n };
      return { ...call, deposit: k };
    },
    /** The inner for a deposit made by someone else for this wallet (a box intent, the adapter, an escrow side); reserves its number. */
    reserveInner() {
      const k = this.nextDeposit();
      store?.set(key, String(k + 1));
      return { inner: keys.depositInner(k), deposit: k };
    },
    send: ({ to, asset, units, maxFee }) => spend({ asset, pay: [{ to: decodeAddress(to), v: BigInt(units) }], maxFee }),
    withdraw: ({ recipient, asset, units, maxFee }) => {
      if (!checkAddress(recipient)) throw new Error('Withdraw to an Ethereum address (check it: its capitals do not match its checksum)');
      return spend({ asset, exit: BigInt(units), recipient: String(recipient).trim(), maxFee });
    },
    /** A spend whose payout goes to a router or the escrow (named as recipient and caller) with that kind's exitData. */
    exitTo: ({ router, fn, asset, units, exitData, maxFee }) => spend({ asset, exit: BigInt(units), recipient: router, to: router, fn, caller: router, exitData, maxFee }),
  };
}
