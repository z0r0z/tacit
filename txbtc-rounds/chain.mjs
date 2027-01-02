// The coordinator's Ethereum reader: JSON-RPC batches at one block, over the nodes in order. Reads only.
export function makeChain(urls, fetchImpl = fetch) {
  let id = 0;
  async function post(body) {
    let last;
    for (const u of urls) {
      try {
        const r = await fetchImpl(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
        const j = await r.json();
        if (Array.isArray(body) ? Array.isArray(j) && j.length === body.length : j.result !== undefined) return j;
        last = new Error(j.error?.message || `http ${r.status}`);
      } catch (e) { last = e; }
    }
    throw last || new Error('no node');
  }
  const rpc = async (method, params) => (await post({ jsonrpc: '2.0', id: ++id, method, params })).result;
  const manyAt = (tag) => async (calls) => {
    const out = [];
    for (let i = 0; i < calls.length; i += 50) {
      const batch = calls.slice(i, i + 50).map((c, k) => ({ jsonrpc: '2.0', id: k, method: 'eth_call', params: [{ to: c.to, data: c.data }, tag] }));
      const r = await post(batch), by = new Map(r.map((x) => [x.id, x]));
      for (let k = 0; k < batch.length; k++) out.push(by.get(k)?.result ?? null);
    }
    return out;
  };
  return { rpc, manyAt, head: async () => Number(BigInt(await rpc('eth_blockNumber', []))) };
}
