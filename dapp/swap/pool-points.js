// TAC for tETH put in the Bitcoin tETH pool (the points service's /tethbtc/pool; btchold-claim.js says what is signed). It is one join with tETH held on Bitcoin
// (the same record in this browser, so either place's Join covers both). Once joined, each add this page knows of is sent once; one the pool has not taken yet
// waits at the service and starts once it has.
import { ownJson, ownFetch } from '/own-reads.js?cb=6798f66a';
const POINTS = 'https://tacit-points.onrender.com';
const JOINED = 'tacit-btchold-v1', SENT = 'tacit-btcpool-pts-v1';
// answers that will not change, so the add is not sent again
const FINAL = ['not-yours', 'not-teth', 'not-an-add', 'other-pool', 'refunded', 'not-taken', 'too-old', 'taken-out'];
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* kept for this visit only */ } };

export const joined = (pub) => read(JOINED)[pub]?.address || null;
export function join(pub, address) {
  const all = read(JOINED);
  if (!all[pub]?.address) { all[pub] = { sent: [], pending: [], ...all[pub], address: String(address).toLowerCase() }; write(JOINED, all); }
  return all[pub].address;
}

export const openNow = (v, now = Date.now() / 1000) => !!(v?.enabled && (v.terms || v.next) && !(v.endSec && now >= v.endSec));
// TAC a day for one tETH in the pool now: the cap, or the day's amount shared by what is registered (and `more` units about to be), whichever is less
export function tacPerTethDay(v, more = 0) {
  const t = v?.terms || v?.next;
  if (!t || t.off) return null;
  const tac = (wei) => Number(BigInt(wei) / 10n ** 12n) / 1e6, units = Number(v.totalUnits || 0) + more, cap = tac(t.capWeiPerPoint);
  return Math.min(cap, units > 0 ? tac(t.dailyWei) / units : cap) * 1000;
}
export const tacSays = (x) => (x >= 10 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? String(+x.toFixed(1)) : String(+x.toPrecision(2)));
export const untilSays = (v) => (v?.endSec ? new Date(v.endSec * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');

let kept = { at: 0, key: '', v: null };
// The terms are read as they are; what an address that joined has in it names the address, so it is asked for by the private route alone (own-reads.js), and only while the program is open.
export async function readPoolPoints(address, { force = false, fetchImpl = fetch, own = ownJson } = {}) {
  const key = address || '';
  if (!force && kept.key === key && kept.v && Date.now() - kept.at < 60e3) return kept.v;
  try {
    const r = await fetchImpl(`${POINTS}/tethbtc/pool`, { signal: AbortSignal.timeout(15e3), ...(force ? { cache: 'no-store' } : {}) });
    if (r.ok) {
      const v = await r.json(), was = kept.key === key ? kept.v?.account : null;
      const mine = address && openNow(v) ? (await own(`/s1/tethbtc/pool?address=${address}${force ? '&fresh=1' : ''}`, { ms: 15e3 }))?.account : null;
      kept = { at: Date.now(), key, v: { ...v, account: mine || was || null } };      // (one that did not come leaves what was there)
    }
  } catch { /* the last answer stands */ }
  return kept.key === key ? kept.v : null;
}

// Sends the adds in `txids` that the service has not settled: its answer, or null when there is nothing to send. `sign(claim)` is tacit.js signBtcPoolClaim.
export async function registerAdds({ pub, txids, sign, own = ownFetch }) {
  const address = joined(pub);
  if (!address) return null;
  const done = new Set(read(SENT)[pub] || []);
  const todo = [...new Set(txids.map((t) => String(t).toLowerCase()))].filter((t) => /^[0-9a-f]{64}$/.test(t) && !done.has(t)).slice(0, 20);
  if (!todo.length) return null;
  const claim = await sign({ address, deposits: todo });
  const r = await own(`https://api.tacit.finance/s1/tethbtc/pool/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claim), signal: AbortSignal.timeout(30e3) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(j?.error || `The points service answered ${r.status}.`);
  const settled = [...j.accepted.filter((x) => !x.pending).map((x) => x.txid), ...j.rejected.filter((x) => FINAL.includes(x.why)).map((x) => x.txid)];
  if (settled.length) { const all = read(SENT); all[pub] = [...new Set([...(all[pub] || []), ...settled])].slice(-200); write(SENT, all); }
  return j;
}
