import { batchReads } from './batch.js';
export const POINTS = 'https://tacit-points.onrender.com';
const WAD = 10n ** 18n, BPS = 10000n;
const TOKEN0 = '0x0dfe1681', TOKEN1 = '0xd21220a7', SQRT_NOW = '0x2af1f249', SQRT_LOW = '0x5c5ac485', SQRT_HIGH = '0x87e43840';

export function campaignRate(lp, nowSec = Date.now() / 1000) {
  const t = lp?.enabled && nowSec < (Number(lp.endSec) || Infinity) ? lp.terms : null;
  if (t?.dailyWei == null || t.capWeiPerUsdDay == null) return null;
  const pools = (lp.pools || []).map((p) => ({ pool: String(p.pool).toLowerCase(), weight: BigInt(p.weightBps), usd: BigInt(p.valueUsdWei || 0) }));
  const total = pools.reduce((s, p) => s + p.usd * p.weight / BPS, 0n), cap = BigInt(t.capWeiPerUsdDay);
  const share = total > 0n ? BigInt(t.dailyWei) * WAD / total : cap;
  return { perUsd: Number(share < cap ? share : cap) / 1e18, pools };
}

export const campaignApr = (perUsd, weight, tacUsd) => (tacUsd > 0 ? perUsd * Number(weight) / Number(BPS) * tacUsd * 365 * 100 : null);

const addrOf = (hex) => `0x${String(hex).slice(-40).toLowerCase()}`;

export async function readCampaign({ ethCall, synths }) {
  const lp = await fetch(`${POINTS}/lp`, { signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const rate = campaignRate(lp);
  if (!rate) return null;
  const synth = Object.fromEntries(Object.entries(synths).map(([k, a]) => [k, String(a).toLowerCase()])), lists = () => Object.fromEntries(Object.keys(synth).map((k) => [k, []]));
  const weights = lists(), idle = lists();
  const call = batchReads((tx) => ethCall(tx.to, tx.data)), read = (to, data) => call({ to, data });
  await Promise.all(rate.pools.map(async (p) => {
    const [[a, b], off] = await Promise.all([
      Promise.all([read(p.pool, TOKEN0), read(p.pool, TOKEN1)]).then((r) => r.map(addrOf)).catch(() => []),
      Promise.all([SQRT_NOW, SQRT_LOW, SQRT_HIGH].map((s) => read(p.pool, s).then(BigInt))).then(([now, lo, hi]) => !(now > lo && now < hi)).catch(() => false),
    ]);
    for (const k of Object.keys(synth)) if (a === synth[k] || b === synth[k]) (off ? idle : weights)[k].push(p.weight);
  }));
  return { perUsd: rate.perUsd, weights, idle };
}

export const notTrading = (campaign, key) => !campaign?.weights?.[key]?.length && !!campaign?.idle?.[key]?.length;

export function bestApr(campaign, key, tacUsd) {
  const aprs = (campaign?.weights?.[key] || []).map((w) => campaignApr(campaign.perUsd, w, tacUsd)).filter((x) => x != null);
  return aprs.length ? Math.max(...aprs) : null;
}

// Season 2 pays holders of the TAC/ETH Precision pool's own LP shares in points (no staking): the program's /lp lists the terms. `POINTS` above is season 1's service
// (its private-farm weights); this is season 2's.
export const POINTS_S2 = 'https://tacit-points-s2.onrender.com';
// One answer serves everything on a page that asks within five seconds of it (the figures and the form beside them); one that did not come is asked for again.
let lpAsk = null, lpAt = 0;
export const readLpS2 = () => {
  if (lpAsk && Date.now() - lpAt < 5e3) return lpAsk;
  lpAt = Date.now();
  const ask = lpAsk = fetch(`${POINTS_S2}/lp`, { signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  ask.then((v) => { if (!v && lpAsk === ask) lpAsk = null; });
  return ask;
};
// TAC a day for each dollar of LP shares: the day's pot shared over the dollars the pool holds (the figure this page reads from the chain, not the service's own, which
// can be unread for a while), and no more than the cap per dollar. Null when the campaign is off or over.
export function lpPerUsd(lp, poolUsd, nowSec = Date.now() / 1000) {
  const t = lp?.enabled && nowSec < (Number(lp.endSec) || Infinity) ? lp.terms : null;
  if (t?.dailyWei == null || t.capWeiPerUsdDay == null || !(poolUsd > 0)) return null;
  const share = Number(t.dailyWei) / 1e18 / poolUsd, cap = Number(t.capWeiPerUsdDay) / 1e18;
  return Math.min(share, cap);
}
export const lpAprOf = (lp, poolUsd, tacUsd, nowSec) => { const per = lpPerUsd(lp, poolUsd, nowSec); return per != null && tacUsd > 0 ? per * tacUsd * 365 * 100 : null; };

// Starfish deposits earn Starfish points, and season 2's bucket pays TAC for each point that unlocks in a day (the day's pot shared over the day's points, and no more than
// the cap a point). One ETH of deposit earns pointsPerEth x the bonus a new deposit gets now, unlocking evenly over unlockDays, so what it is paid a day is its share of that
// at the TAC a point is worth now. The day's points are taken as what is still unlocking over the days it unlocks in (a read of the ledger, not a promise); a deposit earns for
// those days only, so this is an annual rate while it unlocks. Null where any piece is missing.
const jget = (u) => fetch(u, { signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
export const readSfBucket = () => jget(`${POINTS_S2}/sfbucket`);
// The pot with the points ledger. `bucket` is a reading of the pot already under way, for a page that shows the pot without waiting for the ledger. Season 1's service is asked for the
// ledger only when season 2's has none.
export const readSfPoints = async (bucket = readSfBucket()) => {
  const [pot, now] = await Promise.all([bucket, jget(`${POINTS_S2}/starfish`)]), ledger = now?.terms ? now : await jget(`${POINTS}/starfish`);
  return { bucket: pot, ledger: ledger?.terms ? ledger : null };
};
// What a wallet's unlocking Starfish points are paid a day: its share of the day's unlock, at the TAC a point is worth now (the pot over the day's points, never above the cap).
// `unlocking` is the wallet's points still to unlock; the ledger's total gives the day's points. Null where any piece is missing.
export function sfWalletPerDay({ bucket, ledger } = {}, unlocking, nowSec = Date.now() / 1000) {
  const t = bucket?.enabled && nowSec < (Number(bucket.endSec) || Infinity) ? bucket.terms : null;
  const days = Number(ledger?.terms?.unlockDays), all = Number(ledger?.totals?.unlocking);
  if (!t?.dailyWei || !t.capWeiPerPoint || !(days > 0) || !(all > 0) || !(unlocking > 0)) return null;
  const perPoint = Math.min(Number(t.dailyWei) / 1e18 / (all / days), Number(t.capWeiPerPoint) / 1e18);
  return (unlocking / days) * perPoint;
}
// What a new deposit earns in points, as a whole and as a pace: points unlock over `days` days and stop, so a deposit earns for those days only. `ethPerTac` is the price of
// a TAC in ETH (ETH's own dollar price drops out of the ratio). total is the part of the deposit's value that comes back as TAC over the days; apr is the same pace for a year.
export function sfPointsRate(v, ethPerTac, nowSec) {
  const apr = sfPointsApr(v, 1, ethPerTac, nowSec), days = Number(v?.ledger?.terms?.unlockDays);
  return apr == null || !(days > 0) ? null : { apr, days, total: (apr * days) / 365, dailyTac: Number(v.bucket?.terms?.dailyWei) / 1e18 };
}
export function sfPointsApr({ bucket, ledger } = {}, ethUsd, tacUsd, nowSec = Date.now() / 1000) {
  const t = bucket?.enabled && nowSec < (Number(bucket.endSec) || Infinity) ? bucket.terms : null, L = ledger?.terms;
  const days = Number(L?.unlockDays), ppe = Number(L?.pointsPerEth), bonus = Number(L?.boost?.now), unlocking = Number(ledger?.totals?.unlocking);
  if (!t?.dailyWei || !t.capWeiPerPoint || !(days > 0) || !(ppe > 0) || !(bonus > 0) || !(unlocking > 0) || !(ethUsd > 0) || !(tacUsd > 0)) return null;
  const dayPoints = unlocking / days, perPoint = Math.min(Number(t.dailyWei) / 1e18 / dayPoints, Number(t.capWeiPerPoint) / 1e18);
  const tacPerEthDay = ppe * bonus / days * perPoint;
  return tacPerEthDay * tacUsd * 365 / ethUsd * 100;
}

