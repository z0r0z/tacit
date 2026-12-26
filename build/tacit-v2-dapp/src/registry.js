// The page's own curated registry on Ethereum (TacitPayRegistry, the one tacit.wei.limo reads): its `rpc` list names Ethereum endpoints and its `leaders`
// list names Starfish leaders. It is read through several of the user's endpoints and taken only when two give the same bytes, kept an hour in this
// browser, and with nothing readable the page's own lists stand. What it holds is shape-checked here; the user's own endpoints and leaders always come first.
import { readCalldata, decodeRead, PAY_REGISTRY } from '/pay-registry.js';
import { crossRead } from './rpc.js';

export { PAY_REGISTRY };
const KEYS = [['rpc', 1], ['leaders', 1]];
const CACHE = 'tacit-v2-dapp-registry-v1', TTL = 3600_000;
const URL_SHAPE = /^https:\/\/[\w.-]+(?::\d{1,5})?(?:\/[\w./-]*[\w-])?$/;
const clean = (xs, max = 8) => [...new Set((Array.isArray(xs) ? xs : []).filter((x) => typeof x === 'string' && x.length <= 200 && URL_SHAPE.test(x)))].slice(0, max);

export async function readRegistry(urls, { store = globalThis.localStorage, now = Date.now } = {}) {
  let kept = null;
  try { const o = JSON.parse(store?.getItem(CACHE) || 'null'); if (o && typeof o.hex === 'string' && Number(o.at) <= now()) kept = o; } catch { kept = null; }
  const shape = (hex, from, hosts) => { const { lists } = decodeRead(hex, KEYS.length); return { rpc: clean(lists[0]), leaders: clean(lists[1]), from, hosts }; };
  if (kept && now() - Number(kept.at) < TTL) { try { return shape(kept.hex, 'kept', []); } catch { kept = null; } }
  try {
    const r = await crossRead(urls, 'eth_call', [{ to: PAY_REGISTRY, data: readCalldata(KEYS) }, 'latest'], { pick: (x) => String(x).toLowerCase() });
    if (r.agree >= 2 && r.result && r.result !== '0x') {
      const out = shape(String(r.result).toLowerCase(), 'chain', r.hosts);
      try { store?.setItem(CACHE, JSON.stringify({ at: now(), hex: String(r.result).toLowerCase() })); } catch { /* not kept */ }
      return out;
    }
  } catch { /* the lists below stand */ }
  if (kept) { try { return shape(kept.hex, 'kept', []); } catch { /* no */ } }
  return { rpc: [], leaders: [], from: null, hosts: [] };
}
