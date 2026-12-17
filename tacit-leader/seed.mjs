// Keeping an epoch's seed (TacitSeats.turn). The seats draw an epoch's turns from the beacon randomness of the first of its blocks 1 to
// SEED_BLOCKS in which anyone calls `turn`: kept by no one in time, the epoch has no leader. Those few blocks are under a minute, so the
// keeper gets ready as the epoch ends: it takes the leader's sending turn (`withLock`, the same one a landing waits on) a few blocks ahead,
// so no transaction of the leader's stands before the call in nonce order, and sends the call as soon as the new epoch's first block is
// seen. Pure but for what it is given, so tested: tests/tacit-leader-seed.test.mjs.

import { send, suggestedTip, seedTip, addressOf } from './rpc.mjs';
import { selector } from './abi.mjs';

/// The gas limit of the call that keeps a seed. It is sent on the epoch's first block, where `turn` writes nothing, so an estimate made there
/// is about 27,000 and the call mined a block later, which writes the seed, needs about 50,000. Only the gas used is paid for.
export const TURN_GAS = 120_000;

/// Sends `turn()` to the seats at `turns` from `key`, through every endpoint: → the receipt.
export async function sendTurnCall(rpc, key, turns, { chainId }) {
  return send(rpc, key, turns, selector('turn()'), { chainId, tip: seedTip(await suggestedTip(rpc)), gas: TURN_GAS, everywhere: true });
}

/// The same call with everything it needs read now (its nonce, the tip, the base fee), while the keeper holds the sending turn before the epoch begins:
/// → a function that signs and sends it with no read first, so it goes out as soon as the epoch's first block is seen. Its fee cap allows for a base
/// fee half as high again by then (the window is a few blocks away; only the gas used is paid for).
export async function readyTurnCall(rpc, key, turns, { chainId }) {
  const [nonce, block, going] = await Promise.all([
    rpc.call('eth_getTransactionCount', [addressOf(key), 'pending']), rpc.call('eth_getBlockByNumber', ['latest', false]), suggestedTip(rpc),
  ]);
  const baseFee = (BigInt(block.baseFeePerGas || 0) * 3n) / 2n;
  return () => send(rpc, key, turns, selector('turn()'), { chainId, tip: seedTip(going), gas: TURN_GAS, everywhere: true, nonce, baseFee });
}

/// Where block `b` (the latest) stands for an epoch of `len` blocks whose seed is kept in its blocks 1 to `seedBlocks`: 'send' (b is one of
/// the epoch's blocks 0 to seedBlocks - 1, so a call sent now is mined in time), 'near' (the next epoch begins within `lead` blocks), 'idle'.
export function seedPhase(b, len, seedBlocks, lead = 5) {
  const at = b % len;
  if (at < seedBlocks) return 'send';
  if (at >= len - lead) return 'near';
  return 'idle';
}

/// A keeper: `keep()` is called every few seconds; at most one runs at a time.
///   blockNumber()          the latest block's number
///   terms()                { len, seedBlocks } (read once)
///   hasSeats(next)         whether the draw has seats this epoch (next = false) or from the next one (next = true)
///   seedOf(e)              epoch e's seed as kept (0n while it is not)
///   withLock(fn)           runs fn when nothing else of the leader's is being sent, and nothing is sent until it returns
///   sendTurn()             sends `turn()` and waits for it to be mined → the receipt
///   readyTurn()            optional: reads what the call needs now → a function that sends it as sendTurn does, with no read first
export function makeSeedKeeper({ blockNumber, terms, hasSeats, seedOf, withLock, sendTurn, readyTurn = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 1000, lead = 5, slotSecs = 12 }) {
  let busy = false, done = -1, t = null;
  async function keep() {
    if (busy) return;
    busy = true;
    try {
      t ??= await terms();
      const { len, seedBlocks } = t;
      const b = await blockNumber();
      const phase = seedPhase(b, len, seedBlocks, lead);
      if (phase === 'idle') return;
      const e = Math.floor(b / len) + (phase === 'near' ? 1 : 0);
      if (e === done || !(await hasSeats(phase === 'near'))) return;
      await withLock(async () => {
        // the call goes out on the epoch's first block seen (or at once, inside the window); past the window there is nothing to send
        const until = Date.now() + (lead + seedBlocks + 2) * slotSecs * 1000;
        // (the call is made ready while the epoch ends: one that cannot be falls back to sendTurn)
        const go = readyTurn ? await readyTurn().catch((err) => { log({ seedNotReady: String(err?.message || err).slice(0, 160) }); return null; }) : null;
        let now;
        for (;;) {
          now = await blockNumber();
          const ep = Math.floor(now / len);
          if (ep > e || (ep === e && seedPhase(now, len, seedBlocks, lead) !== 'send')) { done = e; log({ seedWindowPassed: e, block: now }); return; }
          if (ep === e) break;
          if (Date.now() > until) return;
          await sleep(pollMs);
        }
        // (on the epoch's first block no one can have kept it yet: the seed is read only later in the window)
        if (now % len !== 0 && BigInt(await seedOf(e)) !== 0n) { done = e; return; }
        const receipt = go ? await go() : await sendTurn();
        done = e;
        const kept = BigInt(await seedOf(e)) !== 0n;
        // (`sent`: the latest block when it went out; `block`: where it was mined)
        const mined = Number(receipt.blockNumber);
        log({ [kept ? 'seedKept' : 'seedMissed']: e, tx: receipt.transactionHash, sent: now, block: mined });
        // a seed is meant to be kept in the epoch's block 1: any later, whoever called first had a choice of blocks
        if (kept && mined % len !== 1) log({ seedLate: e, block: mined, at: mined % len });
      });
    } finally {
      busy = false;
    }
  }
  return { keep };
}
