// What the Swap tab says a swap takes follows the leader's own estimate of a block. A swap is two blocks (one takes the coin out, one takes the other in), so a
// fixed "about 25 minutes" went wrong the day the leader began to hold a lone spend for company: its estimate became 20 minutes a block, and the row's bar
// (which already followed it) said "~40 min" under a line that still said 25.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} … ${to}`); return src.slice(a, b); };
const S = { fee: null };
const card = runInNewContext(`${cut('const USUAL = ', 'function queueLine(')}
${cut('const PS_LAND_MS = ', 'function psProgress(')}
${cut('function psProgress(', 'const psSeen = ')}
({ psWait, psWithin, psWaitMs, psProgress, PS_LEGS })`, { S, Date });
const left = (leg) => card.psProgress(leg, Date.now()).left;

test('with no estimate from the leader a swap is said as before: about 25 minutes, usually within 45', () => {
  for (const fee of [null, {}, { estimateSeconds: 0 }, { estimateSeconds: 'soon' }]) {
    S.fee = fee;
    assert.equal(card.psWait(), 'about 25 minutes');
    assert.equal(card.psWithin(), '45 minutes');
  }
});

test('a block the leader puts at 20 minutes makes a swap about 45, usually within 75', () => {
  S.fee = { estimateSeconds: 1200 };
  assert.equal(card.psWait(), 'about 45 minutes');
  assert.equal(card.psWithin(), '75 minutes');
});

test('the line before the press and the row after it are worked from the same legs', () => {
  for (const secs of [0, 120, 330, 600, 1200, 1500, 2400]) {
    S.fee = secs ? { estimateSeconds: secs } : null;
    const minutes = Number(/^about (\d+) minutes$/.exec(card.psWait())[1]), row = Number(/^~(\d+) min$/.exec(left('leaving'))[1]);
    assert.ok(minutes % 5 === 0 && minutes >= 5, `said to five minutes: ${minutes}`);
    assert.ok(Math.abs(minutes - row) <= 3, `the line says ${minutes} minutes and the row starts at ${row} (a block of ${secs} s)`);
    assert.ok(Number(/^(\d+) minutes$/.exec(card.psWithin())[1]) > minutes, 'the outer figure is the larger');
  }
});

test('the row counts the block that takes the bought coin in at the leader’s estimate too', () => {
  S.fee = { estimateSeconds: 1200 };
  assert.equal(left('landing'), '~20 min');
  assert.equal(left('back-landing'), '~20 min');
  S.fee = null;
  assert.equal(left('landing'), '~17 min');
});

test('a swap says what brings the coin in, and when the page can go', () => {
  // (2026-12-27: a swap of 2.56 ETH ran while its page was closed, and its wstETH waited at its one-time address. "Nothing more to press" had not said to stay.)
  const parts = src.slice(src.indexOf('function psParts('), src.indexOf('async function psFinish('));
  assert.match(parts, /landing\$\/\.test\(r\.phase\) \? 'You can close this page now\./, 'once the deposit is made the row lets the page go');
  // the page lets the person go before that only once the relay holds the prepared deposits, and not while the page itself is bringing the coin in
  assert.match(parts, /r\.away === 'ready' && !r\.busy \? `You can close this page now: the relay brings your \$\{coming\} in when it arrives\. If gas spikes, it waits safely until you come back\.`/);
  assert.match(parts, /r\.away === 'making' \? `Keep Starfish open a moment while this page gets your \$\{coming\} deposit ready/);
  assert.match(parts, /: `Keep Starfish open, or come back to it later: your \$\{coming\} is brought in while this page is open\.`/);
  // the question and the line after the press: where the relay cannot bring it in they ask for the page to stay, as before
  assert.match(src, /S\.psAway \? 'Keep Starfish open for a minute while it gets ready\. After that you can close this page\.' : 'Keep Starfish open, or come back to it later: the swap finishes while this page is open\.'/);
  assert.match(src, /S\.psAway \? 'Keep Starfish open until the swap below says you can close it\.' : 'Keep Starfish open, or come back to it later\.'/);
  assert.match(src, /S\.psAway = !!swap\.keeper\.arrive;/, 'as the relay\'s terms at the press say');
  const run = readFileSync(new URL('../dapp/starfish/wallet/swap.js', import.meta.url), 'utf8');
  assert.match(run, /away: !m\.arrive \|\| v\.aheadOff \|\| m\.unsent === true \? '' : m\.ahead\?\.done \|\| RELAY_OVER\.has\(v\.relay\?\.state\) \? \(relayHas\(v\) \? 'ready' : ''\)/, 'ready only once the relay holds them');
  assert.match(run, /if \(told === 'none' \|\| told === 'unfit'\) return false;[\s\S]{0,200}return h\?\.to > 0 && h\?\.back > 0;/, 'for both outcomes while the swap has not run, and never once the relay gave it up');
});

test('no fixed wait is left in what the Swap tab says', () => {
  assert.ok(!/PS_WAIT\b/.test(src));
  const swapWords = src.slice(src.indexOf('const psArrives'), src.indexOf('function psProgress('));
  assert.ok(!/about \d+ minutes|within \d+ minutes/.test(swapWords), 'no minutes written out by hand in the price line or the question');
  assert.match(src, /arrives in \$\{psWait\(\)\}/);
});
