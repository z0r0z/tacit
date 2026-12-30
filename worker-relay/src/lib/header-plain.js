// The rules of the plain header feeder (header-relay.js with HEADER_PLAIN=1): one relay fed to Bitcoin's tip, paced against nothing.
//
// It is for a relay that counts its own feeding (BitcoinHeaderRelay: fedUntil, quarantineEnd). Each block that relay's tip gains is
// worth 30 minutes of fed time, it holds at most 3 hours ahead, and a block counts only while the new tip is near Bitcoin's present.
// A tip change that comes after the fed time has run out starts a quarantine of 7,200 Ethereum blocks. Nothing waits for cheaper gas
// or for another service. By default a header goes as soon as it exists. With `holdBatch` above 1 headers are kept until that many
// are waiting, which spreads a transaction's fixed cost over them, but only while more than `floorMin` minutes of fed time are left.
// Pure, so the rules are testable without a chain.

import { planHeaderAdvance } from './header-plan.js';
import { raised } from './patient-send.js';

// What to send now: every header from the resume height up to Bitcoin's tip, `maxBatch` to a transaction.
// The target is the tip itself, with no blocks held back. The relay keeps every valid branch and follows the one with the most work,
// so a tip block that Bitcoin drops costs one header's gas and the relay leaves it with the next block. Holding blocks back would date
// every block later for whoever waits on it and would make no gap in the feeding shorter.
// → { action: 'idle' } | { action: 'hold', pending, want } | { action: 'advance', from, to }
// A fed time that is not a number never holds anything back.
export function planPlainAdvance({ base, btcTip, maxBatch, holdBatch = 1, fedMinutes, floorMin = PLAIN_FLOOR_MIN }) {
  const max = Math.max(1, Math.floor(Number(maxBatch)) || 1);
  const plan = planHeaderAdvance({ base, to: btcTip, maxBatch: max });
  if (plan.action !== 'advance') return { action: 'idle' };
  const want = Math.min(max, Math.max(1, Math.floor(Number(holdBatch)) || 1));
  const pending = Number(btcTip) - Number(base);
  if (pending < want && Number(fedMinutes) > Math.max(FED_LOW_MIN, Number(floorMin) || 0)) return { action: 'hold', pending, want };
  return { action: 'advance', from: plan.from, to: plan.to };
}

// Under this much fed time the feeder raises its alert.
export const FED_LOW_MIN = 60;
// The fed time at or under which a held batch goes anyway: half an hour above the alert, the time to get it landed.
export const PLAIN_FLOOR_MIN = 90;

// Where the relay's fed time stands, from its `fedUntil` (Unix seconds) and `quarantineEnd` (an Ethereum block number) against the
// latest Ethereum block.
// → { minutes, quarantine, note, alert }
//   minutes     whole minutes of fed time left (negative once it has run out)
//   quarantine  Ethereum blocks left of a running quarantine, 0 when none runs
//   note        the same in words, for a log line
//   alert       null while all is well, else { key, text }: fed time under FED_LOW_MIN, run out, or a quarantine running.
//               `key` names the state, so a caller can say it once and again only when it changes.
export function fedHealth({ fedUntil, quarantineEnd, blockTime, blockNumber }) {
  const left = Number(fedUntil) - Number(blockTime);                               // seconds
  const minutes = Math.floor(left / 60);
  const quarantine = Math.max(0, Number(quarantineEnd) - Number(blockNumber));
  const out = left <= 0, low = !out && left < FED_LOW_MIN * 60;
  const fed = out ? `fed time ran out ${Math.ceil(-left / 60)} min ago` : `fed for ${minutes} more min`;
  const held = quarantine > 0 ? `a quarantine runs for ${quarantine} more Ethereum blocks (about ${(quarantine / 300).toFixed(1)} h)` : '';
  const why = [];
  if (held) why.push(`${held}: blocks made canonical until it ends are dated to its end`);
  if (out) why.push(`${fed}: the next tip change starts a quarantine of 7,200 Ethereum blocks`);
  if (low) why.push(`fed time is down to ${minutes} min, under ${FED_LOW_MIN}: a tip change after it runs out starts a quarantine`);
  return {
    minutes, quarantine,
    note: held ? `${fed}, ${held}` : fed,
    alert: why.length ? { key: `${held ? 'quarantine' : ''}${out ? ' out' : low ? ' low' : ''}`.trim(), text: why.join('; ') } : null,
  };
}

// The tips a plain send offers, in wei per gas: what an ordinary transaction pays now, then double that each time nobody takes it,
// up to `capWei` (0 = no cap), `rungs` offers at most. Each is a raise a node accepts as a replacement. The feeder's other ladder
// (tipLadder) starts under the market and stops at it, and its last offer is waited on without limit, so a send can sit for as long
// as gas stays above it. Here a header must land, so the offers keep rising to the cap.
export function plainTips({ market, capWei = 0n, rungs = 12 }) {
  const cap = BigInt(capWei);
  const clamp = (v) => (cap > 0n && v > cap ? cap : v);
  const first = BigInt(market);
  const out = [clamp(first > 0n ? first : 1n)];
  while (out.length < rungs) {
    const last = out[out.length - 1], next = clamp(last * 2n);
    if (next < raised(last)) break;        // at the cap: nothing higher to offer
    out.push(next);
  }
  return out;
}
