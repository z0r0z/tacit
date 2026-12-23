// A reader of one Ethereum endpoint for tools/starfish-rebuild-state.mjs. It only reads. What it does when the endpoint will not simply answer:
//   - a rate limit (HTTP 429, "rate limit exceeded; retry in 1s") is waited out and the same question asked again, up to 20 times;
//   - an answer that never comes (a timeout), a dropped connection and a server error (HTTP 5xx) are asked again up to 4 times, a little later each time;
//   - a log window the endpoint refuses by size or range ("range 43539 exceeds limit of 10000", "more than 10000 results"), or leaves unanswered twice, is
//     halved (or cut to the cap the endpoint names), and the smaller window is kept for the rest of the run;
//   - what one window gave is handed on at once, so a later failure never makes an earlier window be read again;
//   - anything else (an archive refusal, a plan limit, an error page that is not a server error) ends the read with the endpoint's own words.
export const RATE = /rate.?limit|retry in|too many requests|\b429\b/i;
export const SIZE = /block range|ranges? over|range (is )?too|exceed|more than|too (large|big|many)|response size|result size|10,?000|10k|cap of/i;
const CAP = /(?:limit|cap|max(?:imum)?)(?: of| is|:)?\s*(\d{3,7})|(\d{3,7})\s*(?:-| )?blocks?\b/i;
const n16 = (n) => '0x' + n.toString(16);

export function makeReader({ url, fetchImpl = (u, i) => fetch(u, i), sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)), timeoutMs = 45_000, retries = 4, rateWaits = 20 }) {
  let id = 0;
  const stats = { calls: {}, bytes: 0, refusals: [], waits: 0, retries: 0, halved: 0 };
  const spans = new Map();
  const note = (text) => { if (stats.refusals.length < 200) stats.refusals.push(text); };
  const timedOut = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError';
  const backoff = (n) => Math.min(1500 * 2 ** (n - 1), 12_000);

  // One call. `splitAfter`: after that many timeouts of this one call it stops with `split: true`, so the caller can ask for less.
  async function rpc(method, params, { splitAfter = Infinity } = {}) {
    stats.calls[method] = (stats.calls[method] || 0) + 1;
    let timeouts = 0, failures = 0, limited = 0;
    for (;;) {
      let r, text;
      try {
        r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
        text = await r.text(); stats.bytes += text.length;
      } catch (e) {
        const slow = timedOut(e);
        if (slow && ++timeouts >= splitAfter) throw Object.assign(new Error(`${method}: no answer in ${timeoutMs / 1000} s, ${timeouts} times`), { split: true });
        if (++failures > retries) throw new Error(`${method}: ${slow ? `no answer in ${timeoutMs / 1000} s` : String(e?.cause?.code || e?.message || e)}, ${failures} tries`);
        stats.retries++; note(`${slow ? `no answer in ${timeoutMs / 1000} s` : `connection failed (${String(e?.cause?.code || e?.message || e).slice(0, 60)})`}: asked again`);
        await sleep(backoff(failures)); continue;
      }
      let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
      const said = r.status === 429 ? 'HTTP 429' : j?.error ? String(j.error.message || JSON.stringify(j.error)) : '';
      if (said && RATE.test(said) && ++limited <= rateWaits) { stats.waits++; note(`rate limit ("${said.slice(0, 80)}"): waited and asked again`); await sleep(Math.min(1200 * limited, 8000)); continue; }
      // a server error is asked again, unless it is the endpoint's own JSON answer about the size of the question
      if (r.status >= 500 && !(j?.error && SIZE.test(said) && !RATE.test(said))) {
        if (++failures > retries) throw new Error(`${method}: HTTP ${r.status} ${text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)}, ${failures} tries`);
        stats.retries++; note(`HTTP ${r.status}: asked again`); await sleep(backoff(failures)); continue;
      }
      if (!j) throw new Error(`${method}: HTTP ${r.status} ${text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)}`);
      if (j.error) throw new Error(`${method}: ${j.error.message || JSON.stringify(j.error)}`);
      return j.result;
    }
  }

  // Logs over blocks `from` to `to` for one filter, a window at a time (`span` blocks, or the whole range when it is Infinity). A window refused by
  // size, or left unanswered twice, is cut and asked again from where it began; the smaller size is kept for the next scan with the same `key`.
  // `onLogs(logs, a, b)` gets each window as it arrives.
  async function scan(key, { address, topics, from, to, span = 9500, onLogs }) {
    let step = Math.min(spans.get(key) ?? span, span);
    for (let a = from; a <= to;) {
      const b = Math.min(to, a + step - 1);
      try {
        const got = await rpc('eth_getLogs', [{ address, topics, fromBlock: n16(a), toBlock: n16(b) }], { splitAfter: b > a ? 2 : Infinity });
        onLogs(got, a, b);
        a = b + 1;
      } catch (e) {
        const refused = SIZE.test(e.message) && !RATE.test(e.message);
        if (b > a && (e.split || refused)) {
          const named = Number((e.message.match(CAP) || [])[1] || (e.message.match(CAP) || [])[2]), size = b - a + 1;
          step = Math.max(1, named && named < size ? named : Math.floor(size / 2)); spans.set(key, step); stats.halved++;
          note(`${e.split ? 'no answer twice' : e.message.slice(0, 110)} (asked for ${size} blocks; now ${step})`);
          continue;
        }
        throw e;
      }
    }
  }
  return { rpc, scan, stats };
}
