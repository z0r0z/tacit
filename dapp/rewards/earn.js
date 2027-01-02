
export const POINTS = 'https://tacit-points.onrender.com';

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
