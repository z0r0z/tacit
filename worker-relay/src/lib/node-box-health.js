// Pure verdicts for our own node box (own-nodes/): the box's public /health and the browser gateway's /health.
// Dependency-free, like praxis-health.js. The monitor pages (a critical fails the cron run) only for what needs a person soon:
// the box unreachable, Ethereum behind, the disk nearly full, and, once NODE_BOX_BTC=1 says Bitcoin is wanted, Bitcoin or its index behind.
// A warning is logged (and posted to ALERT_WEBHOOK_URL when one is set).
//
// What /health carries (own-nodes/gateway.mjs): { ok, eth: { head, ageSec }, btc: { tip, syncing, tipAgeSec, progress, indexBehind }, disk: { usedPct }, counters }.

export const NODE_BOX = {
  ethWarnSecs: 120,        // ten blocks without a new one
  ethCriticalSecs: 600,
  diskWarnPct: 85,         // the box was sized for ~84% once Bitcoin is in, +~1.2 GB a day: a warning is the cue to plan a larger disk or a prune
  diskCriticalPct: 93,
  indexWarn: 3,            // blocks electrs may trail bitcoind (the gateway itself calls more than 2 'not ok')
  indexCritical: 18,       // about three hours
  tipWarnSecs: 2 * 60 * 60,   // no new Bitcoin block for two hours happens about once in 100,000 intervals
  tipCriticalSecs: 4 * 60 * 60,
  gatewayEthWarnSecs: 300,
};

// The box's /health read as JSON whatever the status (503 is its normal answer while Bitcoin syncs), retried a few times before
// it is called unreachable, so one dropped request never pages. null when no try gave a readable answer.
export async function fetchHealth(baseUrl, { fetchImpl = (...a) => fetch(...a), tries = 3, waitMs = 4000, timeoutMs = 20_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      const j = await res.json();
      if (j && typeof j === 'object' && !Array.isArray(j)) return j;
    } catch { /* unreachable or unreadable: try again */ }
    if (i < tries - 1) await sleep(waitMs);
  }
  return null;
}

const mins = (s) => Math.round(s / 60);

export function nodeBoxVerdict(h, o = {}) {
  const t = { ...NODE_BOX, ...o };
  const btcWanted = !!o.btc;
  if (!h) return { alerts: [{ level: 'critical', msg: 'our node box (node.tacit.finance) is unreachable or answered unreadable health' }], log: 'node box: unreachable' };
  const alerts = [], bits = [];

  // Ethereum: how old the newest block is. Missing or failed means reth or lighthouse is down.
  const age = Number(h.eth?.ageSec);
  if (!h.eth || h.eth.error || !Number.isFinite(age)) alerts.push({ level: 'critical', msg: 'node box: Ethereum is unreachable (reth or lighthouse is down)', extra: { eth: h.eth ?? null } });
  else {
    bits.push(`eth ${age}s behind`);
    if (age >= t.ethCriticalSecs) alerts.push({ level: 'critical', msg: `node box: Ethereum head is ${mins(age)} min old (reth or lighthouse stuck)`, extra: { ageSec: age, head: h.eth.head } });
    else if (age >= t.ethWarnSecs) alerts.push({ level: 'warning', msg: `node box: Ethereum head is ${age}s old`, extra: { ageSec: age, head: h.eth.head } });
  }

  // Disk: a share of the chain disk, only when the gateway has its probe directory.
  const pct = h.disk?.usedPct;
  if (Number.isFinite(pct)) {
    bits.push(`disk ${pct}%`);
    if (pct >= t.diskCriticalPct) alerts.push({ level: 'critical', msg: `node box: the chain disk is ${pct}% full (reth grows about 1.2 GB a day): add disk or prune before it fills`, extra: { usedPct: pct } });
    else if (pct >= t.diskWarnPct) alerts.push({ level: 'warning', msg: `node box: the chain disk is ${pct}% full: plan a larger disk or a prune`, extra: { usedPct: pct } });
  } else bits.push('disk not reported');

  // Bitcoin: watched only once wanted (NODE_BOX_BTC=1), so the first sync, which takes a day, does not page.
  const b = h.btc;
  if (b?.syncing === true) bits.push(`btc syncing ${b.progress != null ? `${(Number(b.progress) * 100).toFixed(1)}%` : ''}`.trim());
  else if (b) bits.push(`btc tip ${b.tip}${Number.isFinite(b.tipAgeSec) ? ` (${mins(b.tipAgeSec)} min old)` : ''}, index ${b.indexBehind ?? 'n/a'} behind`);
  if (btcWanted) {
    if (!b || b.error) alerts.push({ level: 'critical', msg: 'node box: Bitcoin is unreachable (bitcoind is down)', extra: { btc: b ?? null } });
    else if (b.syncing === true) alerts.push({ level: 'warning', msg: `node box: bitcoind is syncing (${b.progress != null ? `${(Number(b.progress) * 100).toFixed(1)}%` : 'no progress given'}, newest block ${Number.isFinite(b.tipAgeSec) ? `${mins(b.tipAgeSec)} min old` : 'age unknown'})`, extra: { btc: b } });
    else {
      if (Number.isFinite(b.tipAgeSec)) {
        if (b.tipAgeSec >= t.tipCriticalSecs) alerts.push({ level: 'critical', msg: `node box: no new Bitcoin block for ${mins(b.tipAgeSec)} min`, extra: { tip: b.tip, tipAgeSec: b.tipAgeSec } });
        else if (b.tipAgeSec >= t.tipWarnSecs) alerts.push({ level: 'warning', msg: `node box: no new Bitcoin block for ${mins(b.tipAgeSec)} min`, extra: { tip: b.tip, tipAgeSec: b.tipAgeSec } });
      }
      const lag = b.indexBehind;
      if (lag == null || !Number.isFinite(Number(lag))) alerts.push({ level: 'critical', msg: 'node box: the Bitcoin address index (electrs) is not answering: address and transaction reads are failing', extra: { tip: b.tip } });
      else if (lag > t.indexCritical) alerts.push({ level: 'critical', msg: `node box: the Bitcoin address index is ${lag} blocks behind bitcoind`, extra: { indexBehind: lag } });
      else if (lag > t.indexWarn) alerts.push({ level: 'warning', msg: `node box: the Bitcoin address index is ${lag} blocks behind bitcoind`, extra: { indexBehind: lag } });
    }
  } else if (b) bits.push('bitcoin not watched (NODE_BOX_BTC off)');
  return { alerts, log: `node box: ${bits.join(', ')}` };
}

// The gateway browsers read through (tacit-node-gw): down or stale is a warning, not a page, because every page falls back to public nodes.
export function nodeGatewayVerdict(h, o = {}) {
  const t = { ...NODE_BOX, ...o };
  if (!h) return { alerts: [{ level: 'warning', msg: 'the browser node gateway (tacit-node-gw) is unreachable: pages fall back to public nodes' }], log: 'node gateway: unreachable' };
  const age = Number(h.eth?.ageSec);
  if (!h.eth || h.eth.error || !Number.isFinite(age)) return { alerts: [{ level: 'warning', msg: 'the browser node gateway (tacit-node-gw) cannot reach its Ethereum node: pages fall back to public nodes', extra: { eth: h.eth ?? null } }], log: 'node gateway: eth unreachable' };
  const alerts = age >= t.gatewayEthWarnSecs ? [{ level: 'warning', msg: `the browser node gateway's Ethereum head is ${age}s old`, extra: { ageSec: age } }] : [];
  return { alerts, log: `node gateway: eth ${age}s behind` };
}
