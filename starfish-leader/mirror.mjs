// Hands the spends waiting in this leader's node on to other leaders' nodes (PEER_NODES), so a seat holder that leads a slot has them to land.
// A spend names no leader, so a copy in each leader's mempool lets whichever leads land it, and the other drops it when the block lands. The
// node keeps what waits in TACIT_NODE_MEMPOOL (a JSON array: a spend's bytes in hex, or { payload, announce }), whole and atomically, after every change;
// this reads that file, so it sees every spend however it came (a wallet, the proxy, the cover bot).

/// Https origins on a DNS name, once each, from a comma-apart list; anything else is left out.
export function peerOrigins(list) {
  const out = [];
  for (const raw of String(list || '').split(',')) {
    let u; try { u = new URL(raw.trim()); } catch { continue; }
    if (u.protocol !== 'https:' || u.username || u.password || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/i.test(u.hostname)) continue;
    if (!out.includes(u.origin)) out.push(u.origin);
  }
  return out;
}

/// The spends a mempool file holds, as POST /spend takes them: { payload } or { payload, announce }; a line that is neither is left out.
export function savedSpends(text) {
  let rows; try { rows = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (typeof r === 'string' && /^(0x)?[0-9a-f]+$/i.test(r)) out.push({ payload: r });
    else if (r && typeof r.payload === 'string' && /^(0x)?[0-9a-f]+$/i.test(r.payload)) out.push(r.announce ? { payload: r.payload, announce: r.announce } : { payload: r.payload });
  }
  return out;
}

/// One pass: every spend in the file not handed on yet goes to each peer (its answer changes nothing: a peer that holds it, or refuses it, is no news).
/// `seen` is the payloads already handed on (kept for the process's life, and pruned to what the file still holds). → how many were new.
export async function mirrorSpends({ text, peers, seen, post, perPass = 50 }) {
  const rows = savedSpends(text);
  const held = new Set(rows.map((r) => r.payload.toLowerCase().replace(/^0x/, '')));
  for (const k of [...seen]) if (!held.has(k)) seen.delete(k);
  let n = 0;
  for (const r of rows) {
    const k = r.payload.toLowerCase().replace(/^0x/, '');
    if (seen.has(k)) continue;
    if (n >= perPass) break;
    seen.add(k); n++;
    await Promise.allSettled(peers.map((p) => post(p, r)));
  }
  return n;
}

/// The other direction, for a leader that cannot take a connection in: poll another leader's node (GET /spends, which takes that node's peer token) and
/// post what it holds to this leader's own node. `spends` is the answer ({ spends: [ { payload, announce? } ] }); `seen` is what was taken already (pruned to what the
/// other node still holds); `post` hands one to the own node, whose refusal (a spend it holds, or will not take) is no news. → how many were new.
export async function pullSpends({ spends, seen, post, perPass = 50 }) {
  const rows = savedSpends(JSON.stringify(Array.isArray(spends?.spends) ? spends.spends : []));
  const held = new Set(rows.map((r) => r.payload.toLowerCase().replace(/^0x/, '')));
  for (const k of [...seen]) if (!held.has(k)) seen.delete(k);
  let n = 0;
  for (const r of rows) {
    const k = r.payload.toLowerCase().replace(/^0x/, '');
    if (seen.has(k)) continue;
    if (n >= perPass) break;
    seen.add(k); n++;
    await Promise.resolve(post(r)).catch(() => {});
  }
  return n;
}
