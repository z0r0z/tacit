// Provider-owned client of the Tacit worker's existing bounded lineage walk.
// The worker and its Bitcoin sources are trusted for the returned history.
export function makeProviderLineage({ base, network, assetId, fetchImpl = globalThis.fetch, maxDepth = 512, timeoutMs = 65000 }) {
  if (!/^https?:\/\//i.test(String(base)) || !['mainnet', 'signet'].includes(network) || !/^[0-9a-f]{64}$/i.test(String(assetId)) || !Number.isInteger(maxDepth) || maxDepth < 256 || maxDepth > 512 || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 65000) throw new Error('invalid provider lineage configuration');
  const url = `${String(base).replace(/\/$/, '')}/reflection/burndep/trace?network=${network}`;
  return async (notes) => {
    const answers = await Promise.all(notes.map(async (note) => {
      const id = `${note.txid}:${note.vout}`;
      let v = { state: 'unread' };
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        const ask = () => fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note, assetId, maxDepth }), signal });
        let r = await ask(), data = await r.json();
        const retry = Number(data?.retryAfter);
        if (r.status === 429 && Number.isFinite(retry) && retry > 0 && retry <= 15) {
          await new Promise(resolve => setTimeout(resolve, Math.ceil(retry * 1000)));
          if (signal.aborted) throw new Error('lineage timeout');
          r = await ask(); data = await r.json();
        }
        const hops = data?.bundle?.cxfers, ids = new Set();
        const complete = Array.isArray(hops) && hops.every(h => {
          const id = typeof h?.txid === 'string' ? h.txid.replace(/^0x/i, '').toLowerCase() : '';
          if (!/^[0-9a-f]{64}$/.test(id) || ids.has(id) || typeof h.tx !== 'string' || !/^(?:0x)?(?:[0-9a-f]{2})+$/i.test(h.tx) || !Array.isArray(h.inputs) || !h.inputs.length || !Array.isArray(h.outputs) || !h.outputs.length || !h.outputs.every(o => Number.isInteger(o?.vout) && o.vout >= 0)) return false;
          if (id === String(note.txid).toLowerCase() && !h.outputs.some(o => o.vout === note.vout)) return false;
          ids.add(id); return true;
        });
        if (r.ok && data?.ok === true && Number.isSafeInteger(data.hops) && data.hops > 0 && data.hops <= maxDepth && complete && hops.length === data.hops && ids.has(String(note.txid).toLowerCase())) {
          v = data.hops > 255 ? { state: 'long', hops: data.hops } : { state: 'traced', hops: data.hops };
        } else if (r.status === 502 && typeof data?.error === 'string') {
          const m = /burndep-live-tracer: ([0-9a-f]{64}):(\d+) carries an envelope this module does not recognize as a resolvable leaf \(opcode 0x(6[cd])\)/i.exec(data.error);
          if (m) v = { state: 'unprovable', through: 'shielded', at: m[1].toLowerCase(), opcode: parseInt(m[3], 16) };
        }
      } catch { /* missing, slow or malformed data is unknown */ }
      return [id, v];
    }));
    return new Map(answers);
  };
}
