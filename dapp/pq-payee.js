// A payee's post-quantum (ML-KEM-768) key, for a payment sealed to it (evm-pool-wallet.js send / depositTo `pq`), as tacit.wei and the Pay page find it:
// its address names the key only by its hash (lane 0x10), and the key itself comes from the ERC-5564 announcer on Ethereum, where a key is published (by a
// private spend's call escrow, so the caller it logs is no wallet). Every announcement under the scheme is read and a key kept only by its own hash, so no
// request names whom this browser pays, and a wrong or made-up announcement is passed over. `book(hashHex)` may add keys seen in payment links.
import { sha256 } from './vendor/tacit-deps.min.js';

export const PQ_ANNOUNCER = '0x55649E01B5Df198D18D95b5cc5051630cfD45564', PQ_FROM = 26440000;
export const T_ANNOUNCE = '0x5f0eab8057630ba7676c49b4f21a0231414e79474595be8e4c432fbf6bf0f4e7';
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const PQ_SCHEME = '0x' + hex(sha256(new TextEncoder().encode('tacit-evm-pool-kem-v1')));
const unhex = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The key bytes of one announcement log (its data: ephemeralPubKey, metadata), or null.
export function announcedKey(log) {
  try {
    const b = unhex(log.data), w = (at) => Number(BigInt('0x' + hex(b.subarray(at, at + 32))));
    const o = w(0), n = w(o), ek = b.slice(o + 32, o + 32 + n);
    return ek.length === 1184 ? ek : null;
  } catch { return null; }
}

// head() → the latest block number. Logs are read by `getLogs(filter)` (one eth_getLogs; a range a node refuses is read in smaller ones here) or, where the
// caller has a reader of its own that chunks and retries, by `range(from, to)` → logs (the Pay page's). `book(hashHex)` → a key seen in a payment link, or null.
// `write()`: false stops sealing to others (the registry's bit 7). `state`: { ok, at } of the last read, for a status line.
export function makePqPayee({ getLogs, range = null, head, book = async () => null, confirmFn = (t) => globalThis.confirm(t), write = () => true, chunk = 50_000 }) {
  const all = { block: PQ_FROM - 1, keys: new Map(), p: null, ok: false, at: 0 };
  const pq = () => import('/evm-pool-pq.js');
  async function readRange(a, b, out) {
    if (range) { out.push(...(await range(a, b) || [])); return; }
    let step = chunk;
    for (let x = a; x <= b;) {
      const y = Math.min(b, x + step - 1);
      try { out.push(...(await getLogs({ address: PQ_ANNOUNCER, topics: [T_ANNOUNCE, PQ_SCHEME], fromBlock: '0x' + x.toString(16), toBlock: '0x' + y.toString(16) }) || [])); x = y + 1; }
      catch (e) { if (step <= 100) throw e; step = Math.max(100, Math.floor(step / 5)); }
    }
  }
  function scan(force = false) {
    if (all.p) return all.p;
    if (!force && Date.now() - all.at < 60_000) return Promise.resolve(all.ok);
    return (all.p = (async () => {
      const m = await pq(), tip = Number(await head()), got = [];
      if (tip > all.block) await readRange(all.block + 1, tip, got);
      for (const l of got) { const ek = announcedKey(l); if (ek) all.keys.set(hex(m.kemHash(ek)), ek); }
      all.block = Math.max(all.block, tip - 3);      // the newest blocks are read again next time: a log node may trail a block or two
      return true;
    })().catch(() => false).then((ok) => { Object.assign(all, { p: null, ok, at: Date.now() - (ok ? 0 : 45_000) }); return ok; }));
  }
  // → the key, null when the chain read through has none, undefined when it could not be read
  async function find(h, ms = 10_000) {
    const k = typeof h === 'string' ? h.replace(/^0x/, '') : hex(h);
    const had = async () => all.keys.get(k) || (await book(k).catch(() => null)) || null;
    const got = await had();
    if (got) return got;
    const ok = await Promise.race([scan(), sleep(ms).then(() => false)]);
    return (await had()) || (ok ? null : undefined);
  }
  // What a send to `r` ({ kemHash } from its address) passes the wallet, or null when its address names no key.
  async function keyFor(r) {
    if (!r?.kemHash) return null;
    const m = await pq(), ek = write() ? await find(r.kemHash) : null;
    return { kemHash: r.kemHash, ek: ek || null, encaps: m.encaps, kemHashOf: m.kemHash };
  }
  // A send to `r`, sealed to its key when its address names one; with that key not to be had, an ordinary memo goes only when the person says so.
  async function send(r, run) {
    const k = await keyFor(r);
    try { return await run(k, false); } catch (e) {
      if (!e?.pqPlain) throw e;
      const why = !write() ? 'Post-quantum sealing is paused for now.' : 'Their post-quantum key is not on chain or in their link, or could not be looked up just now.';
      if (!confirmFn(`${why} Send it unsealed? It reaches them, just not sealed against a future quantum computer.`)) throw Object.assign(new Error('Nothing was sent.'), { said: true });
      return run(k, true);
    }
  }
  return { scan, find, keyFor, send, keys: all.keys, state: all };
}
