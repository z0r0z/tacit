// A fake chain and a fake Starfish leader around the real wallet module (dapp/starfish/wallet/starfish-v2-wallet.js and its WASM), for tests that need whole flows and no network.
// `land()` makes a block the wallet's own checks accept; `answer` is what an Ethereum node would say of the contracts; `leader` is what the leader does with a post.
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const DAPP = new URL('../../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/vendor/') || s.startsWith('/starfish/')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
export const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
const glue = await import(DAPP + 'starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL(DAPP + 'starfish/wallet/tacit_wallet_v2_bg.wasm')) });
export const { __test: W } = await import(DAPP + 'starfish/wallet/starfish-v2-wallet.js');
export const { keccak_256 } = await import(DAPP + 'vendor/tacit-deps.min.js');
const PUBLISHED = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4', LANDED = '0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742', CAPS = '0x671ccc26759fa8657325ee311832bf149522d2584958b96aca587e0a313db5d2';
const BORN = 1000, GAP = 40;
const un = (x) => Buffer.from(String(x).replace(/^0x/, ''), 'hex');
export const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
export const sha = (...xs) => createHash('sha256').update(Buffer.concat(xs.map((x) => Buffer.from(x)))).digest();
export const sel = (sig) => Buffer.from(keccak_256(new TextEncoder().encode(sig))).toString('hex').slice(0, 8);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const list = (tag, xs) => sha('tacit-v2-list', [tag], u64(xs.length), ...xs);
export const h32 = (what, h) => sha(what, u64(h)).toString('hex');
const blockOf = (h, more = {}) => ({ height: h, state: h32('state', h), time: 1_797_000_000 + h, feeTo: '0x' + '4d'.repeat(20), queue: 0, anchors: [], exits: [], migrations: [], migrationTotals: [], pools: [0, 1, 2, 3].map(() => ({ pool: '100000000000', shares: '100000000000' })), noteRoot: h32('root', h), leaves: [h32('leaf', h)], memos: [h32('memo', h).repeat(36)], nullifiers: [], deposits: [], ...more });
function valuesOf(b) {
  const pv = Buffer.alloc(18 * 32), put = (i, x) => un(x).copy(pv, 32 * i);
  put(0, h32('state', b.height - 1)); put(1, b.state); put(2, h32('root', b.height - 1)); put(3, b.noteRoot);
  list(1, b.leaves.map((l, i) => Buffer.concat([un(l), sha('tacit-v2-memo', un(b.memos[i]))]))).copy(pv, 4 * 32);
  list(2, b.nullifiers.map(un)).copy(pv, 5 * 32); list(3, b.anchors.map(un)).copy(pv, 6 * 32); list(4, b.deposits.map(un)).copy(pv, 7 * 32); list(5, b.exits.map(un)).copy(pv, 8 * 32);
  put(9, h32('relation', 0)); un(b.feeTo).copy(pv, 12 * 32 + 4); u64(b.time).copy(pv, 12 * 32 + 24);
  b.pools.forEach((p, i) => { u64(p.pool).copy(pv, 13 * 32 + 16 * i); u64(p.shares).copy(pv, 13 * 32 + 16 * i + 8); });
  list(6, []).copy(pv, 15 * 32); list(7, []).copy(pv, 16 * 32); put(17, h32('caps', 0));
  return '0x' + pv.toString('hex');
}
export const chain = new Map(), node = new Map(), state = { extra: {}, height: null };
const l1Of = (h) => BORN + GAP * h;
export function land(more = {}) { const h = chain.size + 1, b = blockOf(h, more); node.set(h, b); chain.set(h, { l1: l1Of(h), pv: valuesOf(b) }); return h; }
async function getLogs(f) {
  const from = Number(BigInt(f.fromBlock)), to = f.toBlock === 'latest' ? Infinity : Number(BigInt(f.toBlock)), only = f.topics[1] && f.topics[1].map((t) => Number(BigInt(t)));
  const hit = [...chain].filter(([h, c]) => c.l1 >= from && c.l1 <= to && (!only || only.includes(h)));
  const both = Array.isArray(f.topics[0]);
  const caps = both && from <= l1Of(1) ? [{ blockNumber: '0x' + (l1Of(1) - 1).toString(16), topics: [CAPS], data: '0x' + h32('caps', 0) + w32(1) }] : [];
  return caps.concat(hit.map(([h, c]) => ({ blockNumber: '0x' + c.l1.toString(16), topics: [both ? LANDED : PUBLISHED, '0x' + w32(h)], data: both ? '0x' + c.pv.slice(66, 130) + c.pv.slice(2 + 192, 2 + 256) + sha(un(c.pv)).toString('hex') : '0x' + w32(32) + w32(un(c.pv).length) + c.pv.slice(2) })));
}
// The queue of posted spends, as the contract keeps it: a hash for every entry, over the one before it and the payload's own.
export const queue = { hashes: [Buffer.alloc(32)], post(payload) { this.hashes.push(sha('tacit-v2-queue', this.hashes.at(-1), sha(un(payload)))); return this.hashes.length - 2; } };
export const answer = (to, data) => {
  const s = data.slice(2, 10);
  if (s === 'b5217bb4') return '0x' + w32(100_000_000_000n) + w32(100_000_000_000n);    // pools
  if (s === '6cc6a48c') return '0x' + w32((1n << 64n) - 1n);                             // capOf
  if (s === '054f7d9c') return '0x' + w32(0);                                            // frozen
  if (s === 'a7c7a872') return '0x' + w32(126_976);                                      // the longest post
  if (s === 'e6a772b5') return '0x' + w32(10n ** 15n);                                   // the escrow of a post now
  if (s === '16049ddf') return '0x' + w32(queue.hashes.length - 1);                      // queued
  if (s === '22281024') return '0x' + (queue.hashes[Number(BigInt('0x' + data.slice(10, 74)))] || Buffer.alloc(32)).toString('hex');   // queueHash
  return '0x' + w32(0x1111n);                                                            // the token getters a typed address is held to: nobody's address
};
export const reply = (status, body) => ({ ok: status < 300, status, json: async () => structuredClone(body) });
export const leader = { spend: () => reply(200, { id: 'ab'.repeat(32), status: 'queued' }), receipt: null, fee: '60000' };
globalThis.__tacitV2 = { routeFetch: async (url, init = {}) => {
  const p = url.replace(/^.*\/v2-beta/, '');
  if (p === '/state') return reply(200, { height: state.height ?? chain.size, ...state.extra });
  if (p.startsWith('/blocks')) {
    const from = Number(/from=(\d+)/.exec(p)[1]), limit = Number(/limit=(\d+)/.exec(p)[1]), out = [];
    for (let h = from; h < from + limit && node.has(h) && h <= (state.height ?? chain.size); h++) out.push(node.get(h));
    return reply(200, { blocks: out });
  }
  if (p === '/deposits') return reply(200, { deposits: [] });
  if (p === '/pending-notes') return reply(200, { leaves: [], memos: [] });
  if (p === '/fee') return reply(200, { assets: [1, 2, 3, 4].map((asset) => ({ asset, fee: leader.fee, depositFee: '30000' })) });
  if (p === '/spend') return leader.spend(JSON.parse(init.body));
  if (p.startsWith('/receipt/')) return leader.receipt ? leader.receipt(p.slice(9)) : reply(404, { error: 'not found' });
  return reply(404, { error: 'not found' });
} };
export const OWNER = '0x' + 'bb'.repeat(20);
W.configure({ chainId: 1, logSpans: true, getLogs, v2FromBlock: '0x' + BORN.toString(16), keccak: keccak_256, owner: () => OWNER,
  read: async (to, data) => answer(to, data), readEach: async (to, data) => [answer(to, data), answer(to, data), answer(to, data)] });

// A wallet with notes, as the wasm one behaves for what these tests look at: notes by nullifier, the smallest one that covers an amount, change in a new note.
export const spends = new Map();   // payload (hex, no 0x) -> what it pays
export function makeWallet(notes, name = 'cafe') {
  let h = 0, made = 0; const mine = notes.map((n) => ({ spent: null, at: 0, ...n })), change = new Map(), coin = notes[0]?.asset ?? 1;   // (one coin to a wallet: the wasm terms do not say theirs)
  const live = (a) => mine.filter((n) => n.asset === a && n.spent == null && n.at <= h && n.value > 0n);
  return {
    height: () => BigInt(h), shortAddress: () => 'tacit2:' + name.repeat(16), counters: () => [0n, 0], pending() {},
    scan(leaves, memos, nfs) {
      h++;
      const set = Buffer.from(nfs).toString('hex').match(/.{64}/g) || [], lv = Buffer.from(leaves).toString('hex').match(/.{64}/g) || [];
      for (const n of mine) if (set.includes(n.nf) && n.spent == null) n.spent = h;
      for (const l of lv) if (change.has(l)) mine.push({ ...change.get(l), at: h, spent: null });
    },
    notes: () => JSON.stringify(mine.filter((n) => n.at <= h).map((n) => ({ asset: n.asset, value: String(n.value), spent: n.spent, made: n.at }))),
    balance: (a) => live(a).reduce((t, n) => t + n.value, 0n),
    exit(terms, to, shares, fee) {
      const need = shares + fee, pick = live(coin).filter((n) => n.value >= need).sort((a, b) => (a.value < b.value ? -1 : 1))[0];
      if (!pick) throw new Error('not enough in two notes of the asset');
      const leaf = h32('change', ++made), p = new Uint8Array(65 + 320 + 200);
      change.set(leaf, { asset: pick.asset, value: pick.value - need, nf: h32('change-nf', made) });
      p.set(un(pick.nf), 65 + 32 * 3); p.set(un(leaf), 65 + 32 * 5);
      const o = { payload: () => p, body: () => new Uint8Array(32).fill(made), to: Buffer.from(to).toString('hex'), shares, nf: pick.nf, leaf };
      spends.set(Buffer.from(p).toString('hex'), o); return o;
    },
  };
}
export const rowsOf = (w) => W.pendingRead(w.shortAddress());
