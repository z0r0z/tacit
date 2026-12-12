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
  const pending = new Set(); // nullifiers of notes in a spend that was sent and is not yet seen on chain
  const key = `pool-v2:${chainId}:${String(pool).toLowerCase()}:${keys.short}:deposit`;
  const stored = () => Number(store?.get(key) ?? 0) || 0;

  async function spend({ asset, pay = [], exit = 0n, recipient, to = pool, fn = 'transact', caller, exitData }) {
    await scanner.sync(rpc, pool);
    const q = await relay.quote({ to, asset });
    const { tx, inputs } = await buildSpend({
      keys, scanner, chainId, pool, asset, pay, exit, recipient, fee: BigInt(q.fee), relayer: q.relayer, caller, exitData, exclude: pending, prove,
    });
    for (const n of inputs) pending.add(n.nf);
    try {
      const sent = await relay.submit({ to, data: txCall(fn, tx) });
      // the relayer keeps it and sends it on its next round: `settled()` follows it until it is mined, fails or is refused (the last two
      // free its notes; a refusal means prove again with a new quote)
      const settled = async (opts) => {
        const st = await relay.wait(sent.id, opts);
        if (st.state === 'failed' || st.state === 'refused') for (const n of inputs) pending.delete(n.nf);
        return st;
      };
      return { ...sent, fee: BigInt(q.fee), tx, settled };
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
    async sync() {
      await scanner.sync(rpc, pool);
      for (const nf of pending) if (scanner.byNf.get(nf)?.spent) pending.delete(nf);
      return this;
    },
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
    send: ({ to, asset, units }) => spend({ asset, pay: [{ to: decodeAddress(to), v: BigInt(units) }] }),
    withdraw: ({ recipient, asset, units }) => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(String(recipient)) || /^0x0{40}$/.test(recipient)) throw new Error('Withdraw to an Ethereum address');
      return spend({ asset, exit: BigInt(units), recipient });
    },
    /** A spend whose payout goes to a router or the escrow (named as recipient and caller) with that kind's exitData. */
    exitTo: ({ router, fn, asset, units, exitData }) => spend({ asset, exit: BigInt(units), recipient: router, to: router, fn, caller: router, exitData }),
  };
}
