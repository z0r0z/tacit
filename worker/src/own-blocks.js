// Block reads for the reflection and the burn-deposit admission, from our own Bitcoin node first (OWN_ESPLORA with its index,
// OWN_ESPLORA_INDEX=1). One batch reads whole blocks and long runs of block lists, which the public explorers throttle; whatever our
// node does not answer falls through to them, so it only ever removes load.
const PATHS = /^\/(block-height\/\d{1,9}|blocks\/\d{1,9}|block\/[0-9a-f]{64}(\/(header|raw))?)$/i;
const TIMEOUT_MS = 30_000;   // a whole block is megabytes
const REST_MS = 60_000;      // after a failure the node is left alone this long, so a node that is down costs one wait a minute

// apiText(env, path, opts, network) and apiRawBytes(env, path, network, opts) are the explorer reads; text and raw keep their shapes.
export function makeOwnBlockReads({ apiText, apiRawBytes, fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
  const restUntil = new Map();
  async function own(env, network, path, read) {
    if (network !== 'mainnet' || env?.OWN_ESPLORA_INDEX !== '1' || !PATHS.test(path)) return null;
    const base = String(env.OWN_ESPLORA || '').trim().replace(/\/+$/, '');
    if (!base || now() < (restUntil.get(base) || 0)) return null;
    try {
      const r = await fetchImpl(base + path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!r.ok) {
        if (r.status !== 404) restUntil.set(base, now() + REST_MS);   // a 404 is an answer: a block it has not seen yet
        return null;
      }
      return await read(r);
    } catch { restUntil.set(base, now() + REST_MS); return null; }
  }
  return {
    async text(env, path, opts, network) {
      const got = await own(env, network, path, async (r) => { const t = await r.text(); return t && !t.startsWith('<') ? t : null; });
      return got ?? apiText(env, path, opts, network);
    },
    async raw(env, path, network, opts) {
      const got = await own(env, network, path, async (r) => { const b = new Uint8Array(await r.arrayBuffer()); return b.length > 80 ? b : null; });
      return got ?? apiRawBytes(env, path, network, opts);
    },
  };
}
