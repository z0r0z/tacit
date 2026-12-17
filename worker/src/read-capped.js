// Read at most max decoded bytes. Do not retain a list of chunks (or their
// backing stores) whose memory usage depends on how the sender splits the body.
export async function readCapped(resp, max, { checkLength = true } = {}) {
  if (checkLength && Number(resp.headers?.get?.('content-length')) > max) {
    try { await resp.body?.cancel(); } catch { /* already closed */ }
    return null;
  }
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    const buf = await resp.arrayBuffer();
    return buf.byteLength > max ? null : buf;
  }
  const reader = resp.body.getReader();
  let out = new Uint8Array(0), size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size === out.length ? out.buffer : out.buffer.slice(0, size);
      const end = size + value.byteLength;
      if (end > max) {
        try { await reader.cancel(); } catch { /* already closed */ }
        return null;
      }
      if (end > out.length) {
        const next = new Uint8Array(Math.min(max, Math.max(end, out.length * 2, 4096)));
        next.set(out);
        out = next;
      }
      out.set(value, size);
      size = end;
    }
  } finally {
    reader.releaseLock();
  }
}
