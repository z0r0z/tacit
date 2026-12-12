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
import { poolKeys, decodeAddress } from './keys.js';
import { Scanner } from './scan.js';
import { buildSpend } from './spend.js';
import { txCall, shieldCall } from './abi.js';

export function createPoolV2Wallet({ root, chainId, pool, deployBlock = 0n, rpc, relay, prove, store = null, logStep = undefined }) {
  const keys = poolKeys(root);
  const fresh = (gap) => new Scanner(keys, { fromBlock: BigInt(deployBlock), gap, logStep });
  let scanner = fresh();
  // Session only. All inputs of one spend share a hold. Never persist a relay ID or a note identifier.
  const pending = new Map();
  let sequence = 0;
  function release(job) {
    for (const [nf, owner] of pending) if (owner === job) pending.delete(nf);
  }
  function observe(job, st) {
    job.misses = 0;
    if (st.state === 'failed' || st.state === 'refused') release(job);
    // A receipt can arrive before the scanner sees the spend. Keep excluding the inputs until then.
    if (st.state === 'landed') job.landed = true;
    return st;
  }
  // Count only the relay's own missing-job reply, never a generic proxy error.
  async function check(job) {
    try { return observe(job, await relay.status(job.id)); }
    catch (e) {
      if (!e?.missingJob) { job.misses = 0; throw e; }
      job.misses = (job.misses ?? 0) + 1;
      return null;
    }
  }
  const canRelease = job => !job.landed && (job.unknown || job.misses >= 2);
  async function releaseHold(job) {
    if (![...pending.values()].includes(job)) return false;
    if (!canRelease(job)) throw new Error('Check the payment again before releasing its hold.');
    if (job.id) {
      const st = await check(job);
      if (st) {
        if (st.state === 'failed' || st.state === 'refused') return false;
        throw new Error('The relayer has a record of this payment again. Its funds remain held.');
      }
    }
    // A lagging log provider can return a partial scan without throwing.
    const head = BigInt(await rpc('eth_blockNumber'));
    await sync(scanner, head);
    if (![...pending.values()].includes(job)) return false;
    if (scanner.block !== head || !canRelease(job)) throw new Error('Could not confirm the current pool state. Hold kept.');
    release(job);
    return true;
  }
  async function sync(next = scanner, to = null) {
    await next.sync(rpc, pool, to);
    if (next.block < scanner.block) throw new Error('The pool scan is behind. Try again shortly.');
    scanner = next;
    for (const nf of pending.keys()) if (scanner.byNf.get(nf)?.spent) pending.delete(nf);
  }
  const key = `pool-v2:${chainId}:${String(pool).toLowerCase()}:${keys.short}:deposit`;
  const stored = () => Number(store?.get(key) ?? 0) || 0;

  async function spend({ asset, pay = [], exit = 0n, recipient, to = pool, fn = 'transact', caller, exitData }) {
    await sync();
    const q = await relay.quote({ to, asset });
    const { tx, inputs } = await buildSpend({
      keys, scanner, chainId, pool, asset, pay, exit, recipient, fee: BigInt(q.fee), relayer: q.relayer, caller, exitData, exclude: pending, prove,
    });
    if (inputs.some(n => pending.has(n.nf))) throw new Error('A pending payment already uses these funds.');
    const job = { number: ++sequence, kind: pay.length ? 'send' : 'withdrawal' };
    const data = txCall(fn, tx);
    for (const n of inputs) pending.set(n.nf, job);
    try {
      const sent = await relay.submit({ to, data });
      if (!sent?.id) throw new Error('The relayer did not return a receipt ID.');
      job.id = sent.id;
      const settled = async (opts) => observe(job, await relay.wait(sent.id, opts));
      return { ...sent, fee: BigInt(q.fee), tx, settled };
    } catch (e) {
      // a submission that surely failed frees its notes; one whose fate is unknown keeps them held until a scan shows them
      if (e?.rejected) release(job);
      else job.unknown = true;
      throw e;
    }
  }

  return {
    address: keys.address,
    short: keys.short,
    get block() { return scanner.block; },
    async sync() { await sync(); return this; },
    async checkPending() {
      const messages = [];
      for (const job of new Set(pending.values())) {
        if (!job.id || job.landed) continue;
        try {
          const st = await check(job);
          if (!st) {
            messages.push(`The relayer cannot find ${job.kind} #${job.number}. It may still land.`);
          } else if (st.state === 'failed' || st.state === 'refused') {
            messages.push(`The relayer reported ${job.kind} #${job.number} as ${st.state}. Its hold was released.`);
          }
        } catch { messages.push(`Could not check ${job.kind} #${job.number}. Its funds remain held.`); }
      }
      return messages.join(' ');
    },
    holds(asset) {
      const sums = new Map();
      for (const n of scanner.unspent(asset)) {
        const job = pending.get(n.nf);
        if (job) sums.set(job, (sums.get(job) ?? 0n) + n.v);
      }
      return Array.from(sums, ([job, units]) => ({
        units, number: job.number, kind: job.kind, landed: job.landed,
        missing: job.misses > 0,
        release: canRelease(job) ? () => releaseHold(job) : null,
      }));
    },
    /**
     * Starts over from the pool's deploy block: what a recovery from keys alone does. `gap` tries that many deposit numbers past the highest
     * one found (scan.js GAP; WIDE_GAP for "Look further for deposits"); a wider scan stays wide until the next rescan.
     */
    async rescan({ gap } = {}) { await sync(fresh(gap)); return this; },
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
    send: ({ to, asset, units }) => spend({ asset, pay: [{ to: decodeAddress(to), v: BigInt(units) }] }),
    withdraw: ({ recipient, asset, units }) => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(String(recipient)) || /^0x0{40}$/.test(recipient)) throw new Error('Withdraw to an Ethereum address');
      return spend({ asset, exit: BigInt(units), recipient });
    },
    /** A spend whose payout goes to a router or the escrow (named as recipient and caller) with that kind's exitData. */
    exitTo: ({ router, fn, asset, units, exitData }) => spend({ asset, exit: BigInt(units), recipient: router, to: router, fn, caller: router, exitData }),
  };
}
