// A Tide Pool as its contract keeps it (TidePool.sol), for one asset: enough of deposit, land, reclaim and an exit box's payout to make the logs
// lib/points-tide.js reads, as viem decodes them, and the books those logs are held against, at any block.
import { assetWord } from '../../src/lib/points-tide.js';
import { depositKey } from '../../src/lib/points-starfish.js';

const VIRTUAL = 100_000n;                                              // the pool's own, in assets 1 and 4
const hex = (n, bytes = 32) => BigInt(n).toString(16).padStart(bytes * 2, '0');

export function tideModel(t, { leader = '0x' + '1e'.repeat(20) } = {}) {
  const logs = [], states = [], pending = new Map();
  let pool = 0n, shares = 0n, waiting = 0n, idx = 0, body = 0, height = 0;
  const log = (block, address, eventName, args) => logs.push({ blockNumber: BigInt(block), logIndex: idx++, address, eventName, args });
  const keep = (block) => states.push({ block, inChain: pool, pendingIn: waiting });
  const cost = (s) => (s * (pool + VIRTUAL) + shares + VIRTUAL - 1n) / (shares + VIRTUAL);
  const m = {
    logs, leader, cost: (s) => cost(BigInt(s)), get pool() { return pool; }, get waiting() { return waiting; },
    // The most shares `amount` buys now, less `spare` of them, so that some of it comes back as change.
    deposit(block, refund, amount, { from = refund, spare = 0n } = {}) {
      amount = BigInt(amount);
      const d = { asset: assetWord(t.asset), shares: (amount * (shares + VIRTUAL)) / (pool + VIRTUAL) - BigInt(spare), amount, body: `0x${hex(++body)}`, refund };
      if (d.shares <= 0n || cost(d.shares) > amount) throw new Error('the model refuses that deposit');
      const key = depositKey(d);
      pending.set(key, d); waiting += amount;
      log(block, t.tide, 'Deposited', { ...d, from }); keep(block);
      return key;
    },
    // A block: the deposits it takes in, the exits [{ units, to }] it pays, and its tip in the asset. `also` is what it does in another asset, which says nothing here.
    land(block, { take = [], exits = [], tip = 0n, also = [] } = {}) {
      const before = { cost: take.map((k) => cost(pending.get(k).shares)) }, change = [];
      let deposits = '', refunds = [], list = '';
      take.forEach((k, i) => {
        const d = pending.get(k);
        deposits += d.asset.slice(2) + hex(d.shares) + d.body.slice(2) + hex(d.amount); refunds.push(d.refund);
        pending.delete(k); waiting -= d.amount; pool += before.cost[i]; shares += d.shares; change.push(d.amount - before.cost[i]);
      });
      const out = [...exits, ...(tip > 0n ? [{ units: tip, to: leader }] : [])];
      for (const x of out) {
        const units = BigInt(x.units), gone = (units * (shares + VIRTUAL) + pool + VIRTUAL - 1n) / (pool + VIRTUAL);
        if (units > pool || gone > shares) throw new Error('the model pays out no more than it holds');
        list += hex(t.asset) + hex(units) + x.to.slice(2).toLowerCase().padStart(64, '0');
        pool -= units; shares -= gone;
      }
      for (const x of also) list += hex(x.asset) + hex(x.units) + x.to.slice(2).toLowerCase().padStart(64, '0');
      const words = Array.from({ length: 18 }, () => hex(0)), at = 13 + ((t.asset - 1) >> 1), mine = hex(pool, 8) + hex(shares, 8), other = hex(7, 8) + hex(7, 8);
      words[12] = hex(BigInt(leader) << 64n); words[13] = other + other; words[14] = other + other;
      words[at] = t.asset % 2 ? mine + other : other + mine;
      log(block, t.tide, 'Published', { height: BigInt(++height), publicValues: `0x${words.join('')}`, lists: { deposits: `0x${deposits}`, refunds, exits: `0x${list}` } }); keep(block);
      return { change };
    },
    reclaim(block, key) {
      const d = pending.get(key);
      pending.delete(key); waiting -= d.amount;
      log(block, t.tide, 'Reclaimed', { asset: d.asset, to: d.refund, amount: d.amount }); keep(block);
    },
    paid(block, box, recipient) { log(block, t.exitBoxes[0], 'Settled', { box, recipient, kind: 0 }); },
    books(block) { return states.filter((s) => s.block <= block).at(-1) ?? { inChain: 0n, pendingIn: 0n }; },
  };
  return m;
}
