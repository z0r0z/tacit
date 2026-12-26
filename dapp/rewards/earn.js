
export const POINTS = 'https://tacit-points.onrender.com';

// tETH held on Bitcoin: the TAC a day one tETH earns now (the cap, or the day's amount shared with what is registered), while the campaign is on, its last day (`lastDay`,
// a UTC day number), and the last day to join for back pay (`joinBy`) while that is open
export async function readBtcHold(json) {
  const j = await json(`${POINTS}/tethbtc`), t = j?.terms || j?.next;
  if (!j?.enabled || !t || t.off || (j.endSec && Date.now() / 1000 >= j.endSec)) return null;
  const tac = (wei) => Number(BigInt(wei) / 10n ** 12n) / 1e6, units = Number(j.totalUnits || 0), cap = tac(t.capWeiPerPoint);
  const joinBy = j.back && !j.back.paid && Math.floor(Date.now() / 864e5) <= j.back.day ? j.back.day : null;
  return { perTeth: Math.min(cap, units > 0 ? tac(t.dailyWei) / units : cap) * 1000, lastDay: j.endSec ? Math.floor(j.endSec / 86400) : null, joinBy };
}

// tETH put in the Bitcoin tETH pool: the TAC a day one tETH put in earns now, and its last day (a UTC day number), while that campaign is on
export async function readBtcPool(json) {
  const j = await json(`${POINTS}/tethbtc/pool`), t = j?.terms || j?.next;
  if (!j?.enabled || !t || t.off || (j.endSec && Date.now() / 1000 >= j.endSec)) return null;
  const tac = (wei) => Number(BigInt(wei) / 10n ** 12n) / 1e6, units = Number(j.totalUnits || 0), cap = tac(t.capWeiPerPoint);
  return { perTeth: Math.min(cap, units > 0 ? tac(t.dailyWei) / units : cap) * 1000, lastDay: j.endSec ? Math.floor(j.endSec / 86400) : null };
}

// Points for deposits into Starfish V2, from the ledger's own answer (season 2's /starfish): totals and every account, highest first, so an account's own points
// are found here in the page and no address is sent. Null for an answer that is off or malformed.
export function starfishView(j) {
  const t = j?.totals;
  if (!j?.enabled || !t || !Array.isArray(j.accounts) || ![t.points, t.unlocking].every(Number.isFinite)) return null;
  const accounts = j.accounts.filter((a) => /^0x[0-9a-f]{40}$/.test(a?.address) && Number.isFinite(a.points) && Number.isFinite(a.unlocking)).sort((a, b) => (b.points + b.unlocking) - (a.points + a.unlocking));
  return { points: t.points, unlocking: t.unlocking, accounts, unlockDays: Number(j.terms?.unlockDays) || 30 };
}

export async function readTasks(json) {
  const j = await json(`${POINTS}/tasks`);
  return j?.enabled && j.budget ? { left: BigInt(j.budget.remainingWei), endSec: Number(j.endSec) || 0 } : null;
}
