// The shop's NFT vaults as their contracts last answered: what each holds and has saved, the pools its token trades in, and the TAC/ETH pool. Read from our own node once for everyone, so the shop
// draws a vault the moment it opens, before its visitor's own node has answered. The answers are handed on as they came, call by call ("<to>:<data>" -> the answer): shop/vault-core.js does the same
// arithmetic on them as on its own reading, and the page reads the chain itself before it sends anything.
import { encodeBatch, decodeBatch, MULTICALL3 } from '../../dapp/trade/batch.js';
import { SETS, TAC } from './shop-vault-activity.js';

// shop/vault-core.js's own calls, held to it by tests/shop-vault-state.test.mjs (importing it would make that file redeploy the API)
const LISTER = '0x0000000000022255514ba2371fc710a6072a200c', POOLS = '0x000000eb27b557ab426d9e99cfd54ec455799e81', TAC_ETH = '0x0155358241411db868ba714ae7c83a27087e3d6e';
const SUPPLY = '0x18160ddd', HELD = '0xa285aed7', POOL = ['0x443cb4bc', '0x5a76f25e', SUPPLY, '0xddca3f43', '0x5c5ac485', '0x87e43840', '0x7f5a7c7b', '0x17773ebb'];
const word = (v) => BigInt(v).toString(16).padStart(64, '0'), at = (hex, i) => { const s = String(hex || '').slice(2 + 64 * i, 66 + 64 * i); return s.length === 64 ? BigInt('0x' + s) : 0n; };
const address = (v) => (v && v >> 160n === 0n ? '0x' + v.toString(16).padStart(40, '0') : null);
export const MANY = 12;                   // pools of one vault's token read here: with more than that (anyone may open one) the page reads that vault itself

const pairs = (vault) => '0x84cc5873' + (BigInt(vault) < BigInt(TAC) ? word(vault) + word(TAC) : word(TAC) + word(vault)) + word(0) + word(100), route = (vault) => '0x988c8dcb' + word(vault);
const ofVault = ({ vault }) => [{ to: vault, data: SUPPLY }, { to: vault, data: HELD }, { to: vault, data: '0x70a08231' + word(LISTER) }, { to: POOLS, data: pairs(vault) }, { to: LISTER, data: route(vault) }];
const ofPool = (pool) => POOL.map((data) => ({ to: pool, data }));

// rpc(method, params) -> result; inside(kind, vault, held) -> the NFTs in a vault ({ ids, ranks?: [[rank, of]] }, rarest first), or null when they are not known for certain
export function makeVaultState({ rpc, inside = async () => null, sets = SETS, every = 15e3, now = () => Date.now(), log = () => {} }) {
  let cur = null, readAt = -Infinity, running = null;
  const held = new Map();                 // kind -> { sig, list }: what is inside is read again only when the vault has changed
  const ask = async (calls) => decodeBatch(await rpc('eth_call', [{ to: MULTICALL3, data: encodeBatch(calls) }, 'latest']), calls.length);
  async function pass() {
    const all = Object.entries(sets), first = [...all.flatMap(([, s]) => ofVault(s)), ...ofPool(TAC_ETH)], got = await ask(first), reads = {}, pools = new Set();
    const keep = (calls, out) => calls.forEach((c, i) => { if (out[i]) reads[`${c.to}:${c.data}`] = out[i]; });
    keep(first, got);
    for (const [i, [, s]] of all.entries()) {
      const list = got[5 * i + 3], n = list ? Number(at(list, 1)) : 0, named = [address(at(got[5 * i + 4], 0)), s.pool].filter(Boolean);
      if (n > MANY) { delete reads[`${POOLS}:${pairs(s.vault)}`]; continue; }
      for (const p of [...Array.from({ length: n }, (_, k) => address(at(list, 2 + k))), ...named]) if (p) pools.add(p);
    }
    const second = [...pools].flatMap(ofPool);
    if (second.length) keep(second, await ask(second));
    const lists = {};
    await Promise.all(all.map(async ([kind, s], i) => {
      const supply = got[5 * i], count = got[5 * i + 1], sig = `${supply}:${count}`; if (!supply || !count) return;
      if (held.get(kind)?.sig !== sig) { const list = await inside(kind, s.vault, at(count, 0)).catch((e) => { log(`vault ${kind} inside: ${String(e?.message || e).slice(0, 120)}`); return null; }); if (list) held.set(kind, { sig, list }); else held.delete(kind); }
      if (held.has(kind)) lists[kind] = held.get(kind).list;
    }));
    cur = { reads, lists }; readAt = now();
  }
  const read = () => (running ||= pass().catch((e) => log(`vault state: ${String(e?.message || e).slice(0, 120)}; asked again`)).finally(() => { running = null; }));
  return {
    // once a minute by itself, so the first look after a quiet hour is not an old one
    tick: () => (now() - readAt < every ? Promise.resolve() : read()),
    // { age (ms), reads, inside? } : the last reading at once, a newer one begun behind it once it is `every` old; a look before the first waits for it, and null when no node answers. `kind`: with what that vault holds
    async view(kind = '') {
      if (now() - readAt >= every) { const p = read(); if (!cur) await p; }
      return cur && { age: Math.max(0, now() - readAt), reads: cur.reads, ...(kind && cur.lists[kind] ? { inside: cur.lists[kind] } : {}) };
    },
  };
}
