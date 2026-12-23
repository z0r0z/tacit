// The friendly-error functions of the front page, /sats/ and TAC's pool read text a relay, a node or a wallet hands back: a revert reason an attacker's contract made can be megabytes
// and a node echoes it. A pattern of the shape `exceeded.*(?:request|quota)` is then quadratic: 300 KB of "exceeded " took 50 s. The gap between the two words is bounded instead.
//   node --test tests/error-text-regex.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FILES = ['front/main.js', 'sats/app.js', 'tac/pool.js'];
const src = (f) => readFileSync(new URL(`../dapp/${f}`, import.meta.url), 'utf8');
const HOSTILE = ['exceeded ', 'upgrade ', 'request of type ', 'chain '].map((w) => w.repeat(40_000));      // each is 300-400 KB with no keyword after it

test('the text an error is read from is cut to 2,000 characters before any pattern runs on it', () => {
  for (const f of FILES) assert.match(src(f), /const m = String\(e\?\.shortMessage \|\| e\?\.message \|\| e \|\| 'Something went wrong'\)\.slice\(0, 2000\);/, f);
});

test('no pattern over an error text has an unbounded gap between two words', () => {
  for (const f of FILES) {
    const s = src(f);
    for (const bad of [/exceeded\.\*\(\?:/, /upgrade\.\*\(\?:/, /request of type \.\* pending/, /chain\.\*not approved/]) assert.ok(!bad.test(s), `${f} has ${bad}`);
  }
});

test('the patterns still read the messages they are for, and are linear on a hostile text (the unbounded form took 50 s)', () => {
  for (const f of FILES) {
    const m = /\/(rate\.\?limit\|too many requests\|\\b429\\b\|exceeded[^\n]*?\|upgrade[^\n]*?)\/i\.test\(m\)/.exec(src(f));
    assert.ok(m, `${f} has the rate-limit pattern`);
    const re = new RegExp(m[1], 'i');
    for (const text of ['429 Too Many Requests', 'rate limit reached', 'You have exceeded your monthly request limit', 'please upgrade your plan to continue', 'Upgrade to a higher tier']) assert.ok(re.test(text), `${f}: ${text}`);
    for (const text of ['execution reverted', 'insufficient funds']) assert.ok(!re.test(text), `${f}: ${text}`);
    for (const h of HOSTILE) { const t = Date.now(); re.test(h); assert.ok(Date.now() - t < 2000, `${f}: ${h.slice(0, 12)} took ${Date.now() - t} ms`); }
  }
  const main = src('front/main.js');
  for (const lit of [/\/already \(pending\|processing\)\|request of type (\.\{0,200\}) pending\/i/, /\/chain(\.\{0,200\})not approved\|/]) assert.ok(lit.test(main), `${lit}`);
  const pend = /request of type .{0,200} pending/i, appr = /chain.{0,200}not approved/i;
  for (const h of HOSTILE) { const t = Date.now(); pend.test(h); appr.test(h); assert.ok(Date.now() - t < 2000); }
  assert.ok(pend.test('Request of type wallet_switchEthereumChain already pending') && appr.test('Chain 0x2105 not approved'));
});
