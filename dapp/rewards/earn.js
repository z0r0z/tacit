
export const POINTS = 'https://tacit-points.onrender.com';

// tETH held on Bitcoin: the TAC a day one tETH earns now (the cap, or the day's amount shared with what is registered), while the campaign is on
export async function readBtcHold(json) {
  const j = await json(`${POINTS}/tethbtc`), t = j?.terms || j?.next;
  if (!j?.enabled || !t || t.off || (j.endSec && Date.now() / 1000 >= j.endSec)) return null;
  const tac = (wei) => Number(BigInt(wei) / 10n ** 12n) / 1e6, units = Number(j.totalUnits || 0), cap = tac(t.capWeiPerPoint);
  return { perTeth: Math.min(cap, units > 0 ? tac(t.dailyWei) / units : cap) * 1000 };
}

export async function readTasks(json) {
  const j = await json(`${POINTS}/tasks`);
  return j?.enabled && j.budget ? { left: BigInt(j.budget.remainingWei), endSec: Number(j.endSec) || 0 } : null;
}
