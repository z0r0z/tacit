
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

export async function readTasks(json) {
  const j = await json(`${POINTS}/tasks`);
  return j?.enabled && j.budget ? { left: BigInt(j.budget.remainingWei), endSec: Number(j.endSec) || 0 } : null;
}
