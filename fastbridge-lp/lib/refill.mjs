// Keeps the provider's private TAC from running out. TAC that has reached its own address, whoever sent it and whatever the provider holds free,
// is shielded: it is the provider's to lend and does nothing where it is (40,000 TAC sat at the address for twelve hours on 2026-11-13 because
// nobody was there to shield it). And when what it holds free (its pool balance less what is promised) falls under a low-water mark with nothing at
// the address, a chunk is pulled from a treasury that has approved this key for a limited amount (an ERC-20 allowance, which the treasury can take
// back at any time with an approval of 0), and shielded. It never pulls more than the allowance, the treasury's balance, a chunk, or what is left
// of the day's limit.
//
// Everything it touches goes through the calls it is given, so the rules are tried without a chain (tests/fastbridge-refill.test.mjs).
//
//   free()          the private TAC not promised, in the pool's units (8 places), or null while it cannot be read
//   publicTac()     the TAC at the provider's own address, in the token's units (18 places)
//   allowance()     what the treasury lets this key pull, in token units; treasuryTac() what the treasury holds
//   ethOk()         whether the address holds the ETH for a pull, a deposit and a settle sent from it
//   quiet()         whether nothing else is sending from the address (a swap locking or refunding does)
//   pull(wei)       sends the pull and returns when it is mined; throws if it fails
//   shield(wei, record)  deposits and settles it into private notes. Once the deposit is mined, and before the settle is asked, it awaits record({ tx, index }), so the
//                   deposit is kept; it throws, with `deposited` set to the transaction (and `index` to the wrap index), if the deposit was made and the settle did not go through
//   resume({ tx, index, amount })  asks again for the settle of a kept deposit (lib/settle-core.mjs); it never sends a deposit. Returns { did: 'settled' | 'settled-already' } or throws
//   load(), save()  what is kept across restarts: the day's pulled total, { day, pulled }, and the deposit that is not settled yet, { pending: { tx, index, amount, at } }
//   config          { lowWater, chunk, minShield, maxPerDay } in token units; minIntervalSecs (default 30 min) before another attempt after one
//                   that failed or found nothing to bring in, afterShieldSecs (default 1 min) after one that shielded, so what is left goes on at once;
//                   resumeSecs (default 5 min) between the asks for the settle of a deposit that is not settled
//
// A deposit whose settle did not go through is the pool's until it is settled (it holds it as pending, and only this key's own proof clears it), so it is never made again:
// it is kept before the settle is asked, the settle is asked again every resumeSecs (at once after a restart), and no other deposit is made until it is settled. The first
// failure is alerted, and a failure that goes on is alerted again every six hours. Without `resume` it is kept and alerted, and the refill stays stopped.

const P = 10n ** 10n;                                           // token units in one pool unit
const min = (...v) => v.reduce((a, b) => (b < a ? b : a));
const whole = (v) => v - (v % P);                               // the pool takes whole pool units

export function makeRefill({ free, publicTac, allowance, treasuryTac, ethOk, quiet = async () => true, pull, shield, resume = null, load = async () => ({}), save = async () => {}, now = () => Math.floor(Date.now() / 1000), config, log = () => {}, alert = () => {}, address = null }) {
  const c = { minIntervalSecs: 1800, afterShieldSecs: 60, resumeSecs: 300, ...config };
  if (!(c.lowWater > 0n) || !(c.chunk > 0n) || !(c.minShield > 0n) || !(c.maxPerDay >= 0n)) throw new Error('refill: lowWater, chunk and minShield must be more than 0 and maxPerDay not below 0');
  let busy = false, nextAt = -Infinity, resumeAt = -Infinity, pending;      // pending: undefined until read, then null or the deposit that is not settled
  const said = new Map();
  const sayOnce = (key, o, secs = 21600) => { if (now() - (said.has(key) ? said.get(key) : -Infinity) >= secs) { said.set(key, now()); alert(o); } };
  const dayOf = () => new Date(now() * 1000).toISOString().slice(0, 10);
  const noEth = () => { sayOnce('eth', { level: 'warn', msg: 'refill: the provider\'s own account is low on ETH, so it cannot bring in more TAC' }); return { did: 'eth' }; };

  // what is kept is written whole by `save`, so a change to one part carries the rest
  const keep = async (patch) => save({ ...((await load()) || {}), ...patch });
  const why = (e) => String((e && e.message) || e).slice(0, 200);

  async function settlePending() {
    const p = pending;
    if (!resume) { sayOnce('stuck', { level: 'error', msg: 'refill: a deposit was made and its settle did not go through; refilling is stopped until this is looked at', deposit: p.tx, amount: p.amount }); return { did: 'stuck' }; }
    if (now() < resumeAt) return { did: 'wait' };
    resumeAt = now() + c.resumeSecs;
    let r;
    try { r = await resume({ tx: p.tx, index: p.index == null ? null : p.index, amount: BigInt(p.amount) }); }
    catch (e) {
      log({ level: 'warn', msg: 'refill: the settle of a deposit did not go through again', deposit: p.tx, error: why(e) });
      sayOnce('resume', { level: 'error', msg: 'refill: the settle of a deposit is still not through; it is asked again every few minutes, and no more TAC is deposited until it is', deposit: p.tx, amount: p.amount, error: why(e) });
      return { did: 'stuck', amount: BigInt(p.amount) };
    }
    pending = null; said.delete('resume'); said.delete('stuck');
    try { await keep({ pending: null }); } catch (e) { alert({ level: 'warn', msg: 'refill: a settled deposit could not be struck from the saved state; it is found settled at the next start', deposit: p.tx, error: why(e) }); }
    alert({ level: 'info', msg: r && r.did === 'settled-already' ? 'refill: the deposit is settled already; refilling goes on' : 'refill: the deposit is settled; refilling goes on', deposit: p.tx, amount: p.amount });
    nextAt = now() + c.afterShieldSecs;
    return { did: 'resumed', amount: BigInt(p.amount) };
  }

  async function step() {
    if (busy) return { did: 'busy' };
    busy = true;
    try {
      if (pending === undefined) { const kept = await load(); pending = kept && kept.pending ? kept.pending : null; }
      if (pending) return await settlePending();
      if (now() < nextAt) return { did: 'wait' };
      let amount, pulled = 0n;
      const pub = whole(await publicTac());
      if (pub >= c.minShield) {
        // TAC at the address: shielded at any level of what is free, a chunk at a time
        if (!(await quiet())) return { did: 'quiet' };
        if (!(await ethOk())) return noEth();
        nextAt = now() + c.minIntervalSecs;
        amount = min(pub, c.chunk);
      } else {
        const f = await free();
        if (f == null) return { did: 'unread' };
        if (f * P >= c.lowWater) return { did: 'enough' };
        if (!(await quiet())) return { did: 'quiet' };
        if (!(await ethOk())) return noEth();
        nextAt = now() + c.minIntervalSecs;
        const st = await load(), day = dayOf(), today = st && st.day === day ? BigInt(st.pulled || '0') : 0n;
        const room = c.maxPerDay > today ? c.maxPerDay - today : 0n;
        const [allowed, held] = [await allowance(), await treasuryTac()];
        const want = whole(min(c.chunk, allowed, held, room));
        if (want < c.minShield) {
          // with no treasury (allowed and held are 0 for want of one) the way to fill it is to send TAC to its address, and the alert says so
          // and it looks again at the next step, not after the long pause, so TAC sent a minute later is not left waiting half an hour
          if (allowed === 0n && held === 0n) { nextAt = -Infinity; sayOnce('none', { level: 'warn', msg: `refill: private TAC is low: send TAC to ${address || 'the provider\'s address'} and it is shielded and lent on its own` }); }
          else sayOnce('none', { level: 'warn', msg: 'refill: private TAC is low and none can be pulled', allowance: String(allowed), treasury: String(held), pulledToday: String(today), maxPerDay: String(c.maxPerDay) });
          return { did: 'none' };
        }
        await pull(want);
        pulled = amount = want;
        await keep({ day, pulled: String(today + pulled) });
        log({ level: 'info', msg: 'refill: pulled from the treasury', amount: String(amount) });
      }
      // the deposit is kept the moment it is mined, before the relay is asked to settle it: a restart in that wait (a deploy) finds it and asks again, and does not deposit again
      const record = async ({ tx, index }) => { pending = { tx, index: index == null ? null : index, amount: String(amount), at: now() }; await keep({ pending }); };
      try { await shield(amount, record); } catch (e) {
        if (e && e.deposited) {
          // a deposit that is not settled is not repeated: the TAC is in the pool's hands until it is settled, and a second would be a second one stuck
          if (!pending) pending = { tx: e.deposited, index: e.index == null ? null : e.index, amount: String(amount), at: now() };
          await keep({ pending }).catch(() => {});             // it is held in memory too, so a state that cannot be written does not let a second one be made
          resumeAt = now() + c.resumeSecs; said.set('resume', now());
          alert({ level: 'error', msg: resume ? 'refill: a deposit was made and its settle did not go through; the settle is asked again every few minutes, and no more TAC is deposited until it is settled' : 'refill: a deposit was made and its settle did not go through; refilling is stopped until this is looked at', deposit: e.deposited, amount: String(amount), error: why(e) });
          if (!resume) said.set('stuck', now());
          return { did: 'stuck', amount };
        }
        // the deposit was not made: TAC that was pulled is at the address now, and the next attempt shields it
        alert({ level: 'warn', msg: 'refill: the TAC could not be shielded', amount: String(amount), pulled: pulled > 0n, error: why(e) });
        return { did: 'failed', amount };
      }
      if (pending) { pending = null; await keep({ pending: null }).catch((e) => alert({ level: 'warn', msg: 'refill: a settled deposit could not be struck from the saved state; it is found settled at the next start', error: why(e) })); }
      log({ level: 'info', msg: 'refill: shielded', amount: String(amount), pulled: pulled > 0n });
      nextAt = now() + c.afterShieldSecs;                       // it went well: what is left goes on after a short pause, not the long one
      return { did: 'refilled', amount, pulled };
    } catch (e) {
      alert({ level: 'warn', msg: 'refill: an attempt failed', error: why(e) });
      return { did: 'failed' };
    } finally { busy = false; }
  }
  return { step, pending: () => (pending ? { ...pending } : null) };
}
