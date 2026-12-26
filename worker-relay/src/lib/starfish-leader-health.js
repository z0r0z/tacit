// What the leader watch (src/leader-watch.js) says about one Starfish leader, the beta's or the Tide Pool's, from one read of the leader and
// of its landing contract on Ethereum. Pure, so tested: worker-relay/tests/starfish-leader-health.test.mjs.
//   name     the pool's name, as the alert says it
//   leader   { height, starting, pending, ready } from GET /state and GET /mempool (`ready` counts the spends a block could take now, null when
//            /mempool did not answer), or null when the leader did not answer (the runner alerts on that itself)
//   chain    { height, lastLanded (s) } read from the landing contract, or null when unread
//   waiting  [{ at (s), tx }]: the deposits made on the contract after its last landing and still pending there, oldest first
//   now      seconds
// → [{ level: 'warning' | 'critical', msg, extra }]
//
// A block takes 5 to 20 minutes to prove and land, and the Tide Pool's leader may wait behind the beta's on the prover box they share.
// A deposit that waited past STALL_CRIT_S while the leader holds spends it could take, with no block landed since, means the leader is stuck:
// its prover box refused its key (the 12-19 and 12-24 lockouts), the box is down, or the leader is out of gas. Read on the chain, this needs
// no memory between runs: a deposit made after the last landing cannot have been taken in.
export const STALL_WARN_S = 35 * 60;
export const STALL_CRIT_S = 50 * 60;

export function starfishLeaderVerdict({ name, leader, chain, waiting = [], now, warnSecs = STALL_WARN_S, critSecs = STALL_CRIT_S }) {
  const out = [];
  if (!leader) return out;
  const min = (s) => Math.max(0, Math.round(s / 60));

  // its node behind the contract (the runner reads it again after a minute first): it lands nothing and wallets get no note paths
  if (chain && Number(leader.height) < Number(chain.height)) {
    out.push(leader.starting
      ? { level: 'warning', msg: `${name}: the leader's node is reading the chain again (block ${leader.height} of ${chain.height}) after a restart`, extra: { height: leader.height, chain: chain.height } }
      : { level: 'critical', msg: `${name}: the leader's node is at block ${leader.height}, the contract at ${chain.height}: it is not following the chain, so nothing lands (read the leader's Render log)`, extra: { height: leader.height, chain: chain.height } });
  }

  const oldest = waiting[0];
  if (chain && oldest) {
    const age = now - Number(oldest.at);
    const ready = leader.ready == null ? Number(leader.pending || 0) : Number(leader.ready);
    const extra = { deposits: waiting.length, oldestAgeSeconds: age, oldestTx: oldest.tx, ready, height: Number(chain.height), lastLandedAgeSeconds: now - Number(chain.lastLanded) };
    const what = `${waiting.length} deposit${waiting.length === 1 ? ' has' : 's have'} waited up to ${min(age)} min with ${ready} spend${ready === 1 ? '' : 's'} ready, and no block has landed for ${min(now - Number(chain.lastLanded))} min (height ${chain.height})`;
    if (ready > 0 && age >= critSecs) out.push({ level: 'critical', msg: `${name}: ${what}: the leader is stuck. Read its Render log: "Permission denied (publickey)" means the prover box dropped its key, "exited" means the prover failed`, extra });
    else if (ready > 0 && age >= warnSecs) out.push({ level: 'warning', msg: `${name}: ${what}: slower than usual`, extra });
  }
  return out;
}

// Who leads a pool's turns, read from the contract its landing contract names (`TURNS`).
//   turns    { house, proposed, goneFrom, seats }: the house, an address it has proposed to take over (zero: none), the epoch its standing seats
//            end from (0: they stand), and the seats in the draw besides its own; null when unread
//   expect   { house, seats }: the house this deployment's leader lands from, and the seats it knows of
// → [{ level, msg, extra }]. Each difference is a page: the leader's blocks then land on another account's turn. Once a change is meant, name it
// in the watch's settings (leader-watch.js).
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
export function turnsVerdict({ name, turns, expect = {} }) {
  const out = [];
  if (!turns) return out;
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const extra = { house: turns.house, proposed: turns.proposed, goneFrom: Number(turns.goneFrom || 0), seats: Number(turns.seats || 0) };
  if (expect.house && !same(turns.house, expect.house)) out.push({ level: 'critical', msg: `${name}: the house of its turns is ${turns.house}, not ${expect.house}`, extra });
  if (turns.proposed && !same(turns.proposed, ZERO_ADDR)) out.push({ level: 'critical', msg: `${name}: the house of its turns has proposed ${turns.proposed} to take over`, extra });
  if (Number(turns.goneFrom || 0) !== 0) out.push({ level: 'critical', msg: `${name}: the house's standing seats end from epoch ${Number(turns.goneFrom)}`, extra });
  if (expect.seats != null && Number(turns.seats || 0) > Number(expect.seats)) out.push({ level: 'critical', msg: `${name}: ${Number(turns.seats)} seats are in its draw besides the house's, ${Number(expect.seats)} known`, extra });
  return out;
}
