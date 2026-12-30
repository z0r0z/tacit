// Shared by the pool v2 wallet review's tests: a pool's logs held in memory and the JSON-RPC a wallet reads them through, a prover that
// proves nothing (the statement it is given comes back as its public signals, so everything up to the proof is the wallet's real code),
// and a relayer that keeps what it is sent. No chain, no proof and no network: what each test says about a contract or a guest is the
// rule quoted beside it from the source, modelled in a few lines.
import { TOPIC, SEL } from '../../dapp/pool-v2/abi.js';
import { leafOf, ASSET, Tree } from '../../dapp/pool-v2/model.js';
import { bytesToHex } from '../../dapp/vendor/tacit-deps.min.js';

export const ETH = ASSET.ETH;
export const RELAYER = '0xD086fAf73a018E567a139264d2eaDa2207BE5E85';
export const w32 = (x) => BigInt(x).toString(16).padStart(64, '0');
export const hexOf = (b) => (typeof b === 'string' ? b.replace(/^0x/, '') : bytesToHex(b));
const tail = (b) => { const h = hexOf(b); return w32(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, '0'); };

let passed = 0;
/** One named case; the file ends with `done()`. */
export const t = async (name, f) => { await f(); passed++; console.log(`ok - ${name}`); };
export const done = (file) => console.log(`${file}: ${passed} cases passed`);

/** A pool's log and the node a wallet reads it through. `getLogs` is what eth_getLogs answers: a test replaces it for a node that answers wrongly. */
export function fakeChain({ baseFee = 10n ** 9n } = {}) {
  const pos = (block) => ({ blockNumber: '0x' + block.toString(16), logIndex: '0x' + c.logs.length.toString(16), transactionHash: '0x' + w32(c.logs.length + 1) });
  const c = {
    logs: [], head: 10n, next: 0n, asked: [], views: null, viewed: [],
    /** Shielded(asset, from, leaf, index, units, inner, memo) in `block`; returns the leaf's index. */
    shield(block, units, inner, asset = ETH, memo = '') {
      const leaf = leafOf(asset, units, inner), index = c.next;
      c.logs.push({ block, pair: [leaf, 0n], raw: { topics: [TOPIC.Shielded, '0x' + w32(asset), '0x' + '0'.repeat(24) + '44'.repeat(20)], ...pos(block),
        data: '0x' + [leaf, index, units, inner, 160n].map(w32).join('') + tail(memo) } });
      c.next += 2n;
      return index;
    },
    /** Transacted(asset, nf0, nf1, out0, out1, index, memo0, memo1) in `block`, from a spend as the wallet built it (its `tx`) or the fields alone. */
    transact(block, { asset = ETH, nf, out = [0n, 0n], memo0 = '', memo1 = '' }) {
      const some = BigInt(out[0]) !== 0n || BigInt(out[1]) !== 0n, index = c.next;
      const m0 = tail(memo0), m1 = tail(memo1);
      const log = { block, pair: some ? [BigInt(out[0]), BigInt(out[1])] : null, raw: { topics: [TOPIC.Transacted, '0x' + w32(asset)], ...pos(block),
        data: '0x' + [nf[0], nf[1] ?? 0n, out[0], out[1], index, 224n, 224n + BigInt(m0.length / 2)].map(w32).join('') + m0 + m1 } };
      c.logs.push(log);
      if (some) c.next += 2n;
      return log;
    },
    /** The pool's tree as of block `b`, built from the log alone. */
    treeAt(b) { const tr = new Tree(); for (const l of c.logs) if (l.pair && l.block <= b) tr.insertPair(l.pair[0], l.pair[1]); return tr; },
    rootAt(b) { return c.treeAt(b).root(); },
    getLogs(from, to) { return c.logs.filter((l) => l.block >= from && l.block <= to).map((l) => l.raw); },
    rpc: async (m, p = []) => {
      if (m === 'eth_blockNumber') return '0x' + c.head.toString(16);
      if (m === 'eth_getLogs') { const from = BigInt(p[0].fromBlock), to = BigInt(p[0].toBlock); c.asked.push([from, to]); return c.getLogs(from, to); }
      if (m === 'eth_call') {
        if (p[0].data === '0x' + SEL.root) return '0x' + w32(c.rootAt(BigInt(p[1])));
        // any other read is a contract's public state: `views` holds the answers a test gives (`<address>:<calldata hex>` -> the words in hex);
        // one it does not hold reverts, as a call of a function the contract lacks does, and `{ revert }` reverts with that data
        if (!c.views) throw new Error('eth_call: ' + p[0].data);
        c.viewed.push(`${String(p[0].to).toLowerCase()}:${p[0].data.slice(2)}`);
        const r = c.views.get(c.viewed.at(-1));
        if (r == null) throw Object.assign(new Error('execution reverted'), { rpc: { code: 3, message: 'execution reverted' } });
        if (r.revert) throw Object.assign(new Error('execution reverted'), { rpc: { code: 3, message: 'execution reverted', data: r.revert } });
        return '0x' + r;
      }
      if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x' + baseFee.toString(16) };
      throw new Error('rpc: ' + m);
    },
  };
  return c;
}

/** snarkjs's shape with no proof in it: the public signals are the statement the wallet asked for. */
export const stubProve = async (input) => ({
  proof: { pi_a: ['1', '2', '1'], pi_b: [['1', '0'], ['2', '0'], ['1', '0']], pi_c: ['3', '4', '1'] },
  publicSignals: [input.root, input.asset, ...input.nf, ...input.out, input.publicOut, input.extHash],
});

/** A relayer that quotes one fee for every shape and keeps what it is sent (`sent`: [{ to, data }]). */
export function stubRelay({ relayer = RELAYER, fee = 1000n } = {}) {
  const r = {
    sent: [], quotes: [],
    quote: async (x) => { r.quotes.push(x); return { relayer, fee: String(fee), fees: [String(fee), String(fee), String(fee)], until: Date.now() + 60e3 }; },
    submit: async (x) => { r.sent.push(x); return { id: '0x' + r.sent.length.toString(16), state: 'queued' }; },
    wait: async () => ({ state: 'landed' }),
  };
  return r;
}
