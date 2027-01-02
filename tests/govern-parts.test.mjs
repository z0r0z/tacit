// What the Vote page's list says of each proposal (dapp/govern/parts.js): who led, how it came out, and the first state the build writes into the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SHOWN, leadOf, listHtml, outcomeWord, passedOf, sideHtml, tac } from '../dapp/govern/parts.js';

const E8 = 100000000n, T = (n) => String(BigInt(n) * E8), RULE = 'yes-no-abstain-1', now = Math.floor(Date.now() / 1000);
let n = 0;
const prop = (choices, votes, o = {}) => ({
  id: (++n).toString(16).padStart(64, '0'), title: `Proposal ${n}`, choices, status: 'closed', created_at: now - 9e5, voting_ends_at: now - 86400 * n, quorum: '0',
  tally: { totals: votes.map(T), total_weight: T(votes.reduce((a, b) => a + b, 0)), voters: votes.length, public_voters: votes.length, private_voters: 0 }, ...o,
});
const plain = (h) => h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

test('a closed proposal says whether it passed, and a "No" that won is not a pass', () => {
  const ruled = (votes, result) => prop(['Yes', 'No', 'Abstain'], votes, { choice_rule: RULE, result: { choice_rule: RULE, ...result } });
  assert.equal(outcomeWord(ruled([60, 30, 10], { passed: true, winner_choice: 'Yes' })), 'Passed');
  assert.equal(outcomeWord(ruled([30, 60, 10], { passed: false })), 'Did not pass');
  // before the rule, `passed` was recorded whenever the quorum was met, whichever choice had the most TAC
  assert.equal(passedOf(prop(['Yes', 'No'], [40, 60], { result: { passed: true, winner_choice: 'No' } })), false);
  assert.equal(passedOf(prop(['Yes, at a 10% fee', 'Yes, at a 15% fee', 'No'], [20, 5, 90], { result: { passed: true, winner_choice: 'No' } })), false);
  assert.equal(passedOf(prop(['Yes — raise it to 2%.', 'No — keep it at 1%.'], [70, 30], { result: { passed: true, winner_choice: 'Yes — raise it to 2%.' } })), true);
  assert.equal(passedOf(prop(['Logo A', 'Logo B'], [10, 30], { result: { passed: true, winner_choice: 'Logo B' } })), true);
  assert.equal(passedOf(prop(['Yes', 'No'], [40, 20], { result: { passed: false, winner_choice: 'Yes' } })), false);
  // one whose voting has ended and whose result nobody has recorded is not called either way
  const ended = prop(['Yes', 'No', 'Abstain'], [60, 30, 10], { choice_rule: RULE, status: 'ended' });
  assert.equal(passedOf(ended), false); assert.equal(outcomeWord(ended), 'Result to be recorded');
});

test('who leads: the larger side under the rule, the largest choice before it', () => {
  const ruled = (choices, votes) => leadOf(prop(choices, votes, { choice_rule: RULE }));
  assert.deepEqual(ruled(['Yes: at 10%', 'Yes: at 20%', 'No', 'Abstain'], [30, 25, 40, 99]), { word: 'Yes', pct: 28.3, side: 'yes' });
  assert.equal(ruled(['Yes', 'No', 'Abstain'], [20, 20, 5]).word, 'Yes and No level');
  assert.equal(ruled(['Yes', 'No', 'Abstain'], [0, 0, 5]).word, 'Abstain only');
  assert.equal(ruled(['Yes', 'No', 'Abstain'], [0, 0, 0]), null);
  // (two Yes options are not added up where the result is counted choice by choice)
  assert.deepEqual(leadOf(prop(['Yes, at 10%', 'Yes, at 20%', 'No'], [30, 30, 40])), { word: 'No', pct: 40, side: 'no' });
  assert.deepEqual(leadOf(prop(['Logo A', 'Logo B', 'Logo C'], [10, 30, 20])), { word: 'Logo B', pct: 50, side: null });
});

test('the list: what is open, then the results, the latest first, with the first few shown', () => {
  const done = Array.from({ length: SHOWN + 3 }, () => prop(['Yes', 'No', 'Abstain'], [60, 30, 10], { choice_rule: RULE, result: { choice_rule: RULE, passed: true, winner_choice: 'Yes' } }));
  const open = prop(['Yes', 'No', 'Abstain'], [300, 50, 0], { choice_rule: RULE, status: 'active', voting_ends_at: now + 86400 * 2 + 7300, quorum: T(1000), title: 'An open one' });
  const waits = prop(['Yes', 'No', 'Abstain'], [3, 5, 0], { choice_rule: RULE, status: 'ended', title: 'Waits for its result' });
  const html = listHtml({ list: [...done.slice().reverse(), open, waits] });
  const live = plain(html.slice(html.indexOf('prop live'), html.indexOf('bar lower')));
  assert.match(live, /2d 2h left An open one Yes · 85\.7% 350 TAC · 0 Bitcoin · 3 Ethereum Vote 650 TAC more to reach its quorum of 1,000/);
  const rows = [...html.matchAll(/class="prop done" href="#([0-9a-f]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, [waits.id, ...done.slice(0, SHOWN - 1).map((p) => p.id)], 'one waiting for its result first, then the latest');
  assert.match(plain(html), new RegExp(`Results ${done.length + 1} .*votes cast, up to 100 TAC on one proposal`));
  assert.match(plain(html), new RegExp(`Show all ${done.length + 1}`));
  assert.equal([...listHtml({ list: done, all: true }).matchAll(/class="prop done"/g)].length, done.length);
  // the bar is each side's share, in the sides' order, and a side nobody voted for has no piece of it
  assert.deepEqual([...html.slice(html.indexOf('prop live'), html.indexOf('bar lower')).matchAll(/<i class="(\w+)" style="width:([\d.]+)%"/g)].map((m) => m.slice(1)), [['yes', '85.7'], ['no', '14.2']]);
});

test('the list with nothing open, with nothing at all, with no delegation, and when it cannot be read', () => {
  const one = prop(['Yes', 'No'], [40, 60], { result: { passed: true, winner_choice: 'No' } });
  assert.match(plain(listHtml({ list: [one], floor: 100 })), /No open proposals right now\. Start one with 100 TAC Results 1/);
  assert.match(plain(listHtml({ list: [one] })), /Did not pass · .* · 2 votes No · 60% 100 TAC/);
  assert.ok(!/Results/.test(listHtml({ list: [] })) && /No open proposals/.test(listHtml({ list: [] })));
  assert.ok(/to-delegate/.test(listHtml({ list: [] })) && !/to-delegate/.test(listHtml({ list: [], delegate: false })));
  assert.match(listHtml({ err: 'Could not load proposals.' }), /Could not load proposals\. <button[^>]*id="retry"/);
});

test('a title, a choice and an id from the API are text on the page', () => {
  const html = listHtml({ list: [prop(['<b>x</b>', 'y'], [5, 1], { title: '<img src=x onerror=alert(1)>', id: '"><script>', result: { passed: true, winner_choice: '<b>x</b>' } })] });
  assert.ok(!/<img src=x|<script>|<b>x<\/b>/.test(html) && html.includes('&lt;img src=x'));
});

test('an amount is whole from 100 TAC up, two decimals at most under it', () => {
  assert.deepEqual(['0', '1', T(1), '4536000000', '9999999999', T(100), '10311466968618', null].map(tac), ['0', '0', '1', '45.36', '99.99', '100', '103,115', '0']);
});

test('the page ships with the two cards as they open, and each way in is a link that works before the script', () => {
  const page = readFileSync(new URL('../dapp/govern/index.html', import.meta.url), 'utf8');
  assert.ok(page.includes(`<!-- list:begin -->${listHtml()}<!-- list:end -->`) && page.includes(`<!-- side:begin -->${sideHtml()}<!-- side:end -->`), 'npm run build writes them in');
  assert.match(sideHtml(), /id="side-connect" href="#connect"[\s\S]*id="side-tacit" href="#tacit"/);
  for (const [, icon] of sideHtml({}).matchAll(/href="#((?:c|tk)-\w+)"/g)) assert.ok(page.includes(`<symbol id="${icon}"`), `the page has the mark ${icon}`);
  assert.match(page, /<link rel="preload" as="fetch" href="https:\/\/api\.tacit\.finance\/governance\/proposals\?network=mainnet" crossorigin>/, 'and asks for the list before its scripts');
});
