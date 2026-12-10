// A seat of the leader's own in the seats (TacitSeatsV2), taken from its own key when LEADER_SEATS names how many it should hold.
//
// A seat is SEAT of the stake token locked in the seats: `approve` for one seat's stake, then `join()`, which pulls it with `transferFrom`. It
// counts in the draw from the next epoch on and leaves only by `leave`, whose stake is claimed 7 days later, so this takes seats and never gives
// one up. One seat at most per attempt, and none while the wallet holds less than a seat's stake or less ETH than its floor plus the gas of both
// calls: it waits, and says so once. What it holds is read from the contract (`seatsOf`), so a restart, or a seat taken some other way, never
// takes one twice. Both calls go out through `withLock`, the leader's own sending turn, so none of them stands between a landing and its nonce.
//
// Pure but for what it is given (the reads and the sender), so tested: tests/starfish-leader-seat.test.mjs.

import { calldataOf } from './abi.mjs';

/// The ETH the wallet keeps above its floor while it takes a seat: the gas of the approval and of `join()` at a busy price, with room to spare.
export const SEAT_GAS_MARGIN_WEI = 2_000_000_000_000_000n;

/// `want` is the number of seats the leader should hold (0 takes none, which is the default).
///   call(to, sig, returns, args, argTypes)   an eth_call → the decoded values (uint256 as bigint, address as 0x hex)
///   send(to, data)                           signs and sends from the leader's key, waits for the receipt (throws if it reverted)
///   ethBalance()                             the leader's ETH, in wei
///   minEth                                   the wallet's floor (MIN_BALANCE_WEI), in wei
///   withLock(fn)                             runs fn when nothing else of the leader's is being sent
export function makeSeatTaker({ want, me, seats, call, send, ethBalance, minEth = 0n, withLock, log = () => {} }) {
  if (!Number.isInteger(want) || want < 0 || want > 10) throw new Error('LEADER_SEATS: a whole number from 0 to 10');
  let done = false, busy = false, waiting = '';
  const wait = (why) => { if (waiting !== why) log({ seatWaiting: why }); waiting = why; return false; };

  /// One attempt: → true once the leader holds `want` seats, false while it does not (a failed call is thrown, and the next attempt starts over).
  async function tick() {
    if (want === 0 || done) return true;
    if (busy) return false;
    busy = true;
    try {
      const held = async () => Number((await call(seats, 'seatsOf(address)', ['uint256'], [me], ['address']))[0]);
      const have = await held();
      if (have >= want) { done = true; log({ seatsHeld: have, wanted: want }); return true; }
      const [[stake], [token]] = await Promise.all([call(seats, 'SEAT()', ['uint256']), call(seats, 'stakeToken()', ['address'])]);
      const [tokens] = await call(token, 'balanceOf(address)', ['uint256'], [me], ['address']);
      if (tokens < stake) return wait(`TAC: holds ${tokens}, a seat is ${stake}`);
      const eth = await ethBalance();
      if (eth < minEth + SEAT_GAS_MARGIN_WEI) return wait(`ETH: holds ${eth}, wants its floor ${minEth} and ${SEAT_GAS_MARGIN_WEI} for gas`);
      waiting = '';
      await withLock(async () => {
        const [allowed] = await call(token, 'allowance(address,address)', ['uint256'], [me, seats], ['address', 'address']);
        if (allowed < stake) {
          await send(token, calldataOf('approve(address,uint256)', ['address', 'uint256'], [seats, stake]));
          log({ seatApproved: String(stake) });
        }
        const r = await send(seats, calldataOf('join()', [], []));
        log({ seatJoined: true, tx: r?.transactionHash ?? null });
      });
      const now = await held();
      log({ seatsHeld: now, wanted: want });
      if (now >= want) done = true;
      return done;
    } finally { busy = false; }
  }
  return { tick, get done() { return done; } };
}
