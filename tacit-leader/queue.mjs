// How many of the forced queue's entries a block takes (TacitBlocks `land`, `force`).
//
// The queue is taken in order and the contract asks one thing of every block: once the entry the block stops before is FORCE_DELAY old, the block
// must have taken `maxForced` entries (or the whole queue). An entry that does not verify still costs the block program a check of its own, so a block
// that takes many such entries at once costs the most to prove. A leader that takes the queue a few entries a block as it comes, oldest first, never
// reaches that rule with a long run of waiting entries; it still takes every entry the rule needs, so the guarantee does not move. Pure, so tested:
// tests/tacit-leader-queue.test.mjs.

/// { take, overdue, ready, avail } for a block built at `now` (seconds) from entry `done`.
///   queuedAt(i)  when entry i was posted (seconds; the contract's `queuedAt`, which never decreases with i)
///   forceDelay   the contract's FORCE_DELAY
///   margin       how far past `now` the block may land (its proving time): an entry that turns FORCE_DELAY old by then counts as due
///   perBlock     the most a block takes beyond what is due while the queue is no longer than a block holds (a longer queue is taken a block at
///                a time: an entry costs a block little, and the entries behind it wait for every block it does not clear); 0 takes everything up to maxForced
///   softAge      an entry younger than this (seconds) is left for the next block unless it is due
///   hold, target with `hold` > 0 nothing is taken until the oldest entry has waited that long, `target` entries wait, or one is due; then they all go in
///                one block. An entry `low` names does not start a block by waiting: it goes with another's, when due, or in a full block. Each entry would otherwise cost the leader a landing of its own, at the choosing of whoever posts them.
export function queueTake({ done, queued, queuedAt, now, forceDelay, maxForced = 16, perBlock = 4, softAge = 30, margin = 0, hold = 0, target = 16, low = () => false }) {
  const avail = Math.max(0, Math.min(queued - done, maxForced));
  if (hold > 0 && avail > 0) {
    let due = 0;
    while (due < avail && queuedAt(done + due) + forceDelay <= now + margin) due++;
    let waited = false;
    for (let i = done; i < done + avail && !waited; i++) waited = !low(i) && now - queuedAt(i) >= Math.min(hold, forceDelay / 2);
    const go = due > 0 || avail >= Math.min(target, maxForced) || waited;
    return { take: go ? avail : 0, overdue: due, ready: avail, avail };
  }
  if (perBlock <= 0) return { take: avail, overdue: 0, ready: avail, avail };
  let overdue = 0;
  while (overdue < avail && queuedAt(done + overdue) + forceDelay <= now + margin) overdue++;
  let ready = 0;
  while (ready < avail && now - queuedAt(done + ready) >= softAge) ready++;
  const per = queued - done > maxForced ? maxForced : perBlock;
  return { take: Math.min(avail, Math.max(overdue, Math.min(ready, per))), overdue, ready, avail };
}

/// Whether anyone may land now whatever the turn: an entry has waited FORCE_DELAY + WINDOW (the contract's `backlogged`).
export function backlogged({ done, queued, queuedAt, now, forceDelay, window }) {
  return done < queued && now >= queuedAt(done) + forceDelay + window;
}

/// Whether entry `i` waits for the contract's deadline: its poster is named in `last`, or has posted more than `repeat` of the entries up to it
/// (of the last `span`), so a flood from a new address is treated as the old one's was without anyone naming it. `posters`: index → address.
export function lowPriority(i, posters, { last = new Set(), repeat = 0, span = 400 }) {
  const p = posters.get(i);
  if (!p) return false;
  if (last.has(p)) return true;
  if (!(repeat > 0)) return false;
  let n = 0;
  for (let j = i; j >= 0 && j > i - span; j--) if (posters.get(j) === p && ++n > repeat) return true;
  return false;
}
