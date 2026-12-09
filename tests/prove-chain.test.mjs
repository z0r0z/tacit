// node tests/prove-chain.test.mjs -- the prove page's day figures: an address's work across the proof pool and the board, and how long a proof takes
import { dayWorkText, dayTotals, proofSpan, cleanMiner, cleanProof, payPoints, payRuleText, standing, dayOf, streak, nodesOnline } from '../dapp/prove/chain.js';
let fails = 0; const check = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) fails++; };

const A = '0x66f5A1225e6ac772c461f2b4d8028bf9568f3db5', B = '0x9194efdf03174a804f3552f4f7b7a4bb74badb7f', a = A.toLowerCase();

// --- an address's day: the pool's tally and the board's together, each kept apart too
{
  const pool = [{ miner: A, proofs: 78, points: 1520 }, { miner: B, proofs: 4, points: 80 }].map(cleanMiner);
  const board = [{ miner: A, proofs: 91, points: 2620 }].map(cleanMiner);
  const d = dayTotals(pool, board);
  check('both tallies are added for an address that has work in each', d.get(a).proofs === 169 && d.get(a).points === 4140);
  check('and each part is kept', d.get(a).pool.proofs === 78 && d.get(a).pool.points === 1520 && d.get(a).board.proofs === 91 && d.get(a).board.points === 2620);
  check('an address with pool work only has an empty board part', d.get(B).proofs === 4 && d.get(B).board.proofs === 0 && d.get(B).board.points === 0);
  check('addresses are looked up in lower case', d.has(a) && !d.has(A));
  check('one address written two ways is one row', (() => { const m = dayTotals([{ miner: A, proofs: 1, points: 20 }], [{ miner: a, proofs: 1, points: 100 }]); return m.size === 1 && m.get(a).proofs === 2 && m.get(a).points === 120; })());
  check('an address with board work only is there too', dayTotals([], board).get(a).proofs === 91 && dayTotals([], board).get(a).pool.proofs === 0);
  check('nothing read is an empty day, and rows without an address are passed over', dayTotals().size === 0 && dayTotals(null, undefined).size === 0 && dayTotals([null, {}], [{ proofs: 3 }]).size === 0);
  check('the two kinds of work are named separately beside their points', dayWorkText(d.get(a)) === '78 pool proofs · 91 GPU jobs · 4,140 points');
  check('the leaderboard form is compact', dayWorkText(d.get(a), { compact: true }) === '78 pool · 91 GPU · 4,140 pts');
  check('one kind reads naturally, including singular work', dayWorkText(dayTotals([{ miner: A, proofs: 1, points: 20 }]).get(a)) === '1 pool proof · 20 points' && dayWorkText(dayTotals([], [{ miner: A, proofs: 1, points: 1000 }]).get(a)) === '1 GPU job · 1,000 points');
  check('a pool-only fallback works before the split tally is read', dayWorkText({ proofs: 3, points: 60 }) === '3 proofs · 60 points');
  check('points can be left off a pace estimate', dayWorkText({ proofs: 5, pool: { proofs: 4 }, board: { proofs: 1 } }, { points: false }) === '4 pool proofs · 1 GPU job');
}

// --- how long a proof takes: a range from the quicker quarter to the slow tenth, since GPUs and laptops both prove
{
  const live = [4, 4, 4, 8, 8, 8, 8, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 83, 83, 129, 129, 129, 129, 172, 172, 172];
  check('a feed of GPUs and laptops reads as a range, not the middle figure', proofSpan(live) === '9 s to 3 min');
  check('a range that rounds to one figure is said once', proofSpan([540, 545, 560]) === '9 min');
  check('one proof is its own figure', proofSpan([31]) === '31 s');
  check('nothing to go on is nothing', proofSpan([]) === null && proofSpan([0, -1]) === null);
  check('zero and negative times are not proofs', proofSpan([0, 0, 0, 120]) === '2 min');
}

// --- the pay rule in a line, from the pool's terms
{
  const pay = { fullSecs: 60, floorSecs: 600, floorPct: 50 };
  check('the rule says what the pool pays and how it falls', payRuleText(pay, 20) === 'A proof pays up to 20 points: all of them within 60 s, down to half at 10 min and after.');
  check('another floor is said as a percent', payRuleText({ fullSecs: 30, floorSecs: 300, floorPct: 40 }, 20) === 'A proof pays up to 20 points: all of them within 30 s, down to 40% at 5 min and after.');
  check('no line when the terms are missing, flat or not a slope', payRuleText(undefined, 20) === '' && payRuleText({ fullSecs: null, floorSecs: null, floorPct: null }, 20) === '' && payRuleText({ ...pay, floorPct: 100 }, 20) === '' && payRuleText({ ...pay, floorSecs: 60 }, 20) === '' && payRuleText(pay, 0) === '');
}


// --- what a pool proof earns for the time it took, from the pool's own terms (the same sum the pool does: payFor in worker/src/proof-pool.js)
{
  const pay = { fullSecs: 60, floorSecs: 600, floorPct: 50 };
  check('a quick proof earns the most', payPoints(20, 8, pay) === 20 && payPoints(20, 60, pay) === 20);
  check('a slower one earns less, in a line down to half at ten minutes', payPoints(20, 330, pay) === 15 && payPoints(20, 480, pay) === 12 && payPoints(20, 600, pay) === 10);
  check('and half beyond: a laptop still earns', payPoints(20, 900, pay) === 10 && payPoints(20, 86_400, pay) === 10);
  check('with no time known it is the most', payPoints(20, null, pay) === 20 && payPoints(20, undefined, pay) === 20);
  check('an older pool that sends no terms pays the most', payPoints(20, 900, undefined) === 20 && payPoints(20, 900, { fullSecs: null, floorSecs: null, floorPct: null }) === 20);
  check('a floor of 100 pays every proof the same', payPoints(20, 900, { ...pay, floorPct: 100 }) === 20);
  check('nothing is paid when no points are', payPoints(0, 900, pay) === null && payPoints(null, 900, pay) === null);
}

// --- the pool's two-part pay: a share at the proof, the rest when the deposit lands
{
  const pay = { fullSecs: 60, floorSecs: 600, floorPct: 50 };
  check('the rule says what is paid at the proof and what waits', payRuleText(pay, 20, { pct: 25, windowSecs: 259200 })
    === 'A proof pays up to 20 points: all of them within 60 s, down to half at 10 min and after. A quarter is paid when it is proved, the rest when its deposit lands on the pool, within 3 days.');
  check('other shares and windows read plainly', payRuleText(pay, 20, { pct: 50, windowSecs: 43200 }).endsWith('Half is paid when it is proved, the rest when its deposit lands on the pool, within 12 hours.')
    && payRuleText(pay, 20, { pct: 30, windowSecs: 86400 }).includes('30% is paid when it is proved') && payRuleText(pay, 20, { pct: 0, windowSecs: 86400 }).includes('None of it is paid when it is proved'));
  check('a pool with no landing rule keeps the old line', payRuleText(pay, 20, { pct: null, windowSecs: null }) === payRuleText(pay, 20) && !payRuleText(pay, 20).includes('lands'));
  check('a feed entry keeps what is still to come', cleanProof({ miner: A, at: 5, points: 5, pending: 15, secs: 11 }).pending === 15 && cleanProof({ miner: A, at: 5, points: 20, secs: 11 }).pending === 0);
  check('and a bad pending is no pending', cleanProof({ miner: A, at: 5, points: 5, pending: '<b>', secs: 11 }).pending === 0 && cleanProof({ miner: A, at: 5, points: 5, pending: -4, secs: 11 }).pending === 0);
}

// --- where an address stands in a day (the board's own order)
{
  const day = dayTotals([{ miner: A, proofs: 3, points: 60 }, { miner: B, proofs: 5, points: 100 }, { miner: '0x' + 'cd'.repeat(20), proofs: 1, points: 20 }, { miner: '0x' + 'ef'.repeat(20), proofs: 4, points: 60 }]);
  const mid = standing(day, A);
  check('an address is placed by points, then proofs, among all that have work', mid.rank === 3 && mid.n === 4);
  check('the one above it, and the points to pass it, which is one more than the gap', mid.above.rank === 2 && mid.above.need === 1 && mid.above.miner === '0x' + 'ef'.repeat(20));
  check('and past a real gap it is one more than the gap', standing(day, '0x' + 'cd'.repeat(20)).above.need === 41 && standing(day, '0x' + 'cd'.repeat(20)).above.rank === 3);
  check('the climb is its points against the next one\'s', standing(day, '0x' + 'cd'.repeat(20)).share === 20 / 60 && mid.share === 1);
  const top = standing(day, B);
  check('the leader has nothing above, and is ahead by the gap to the second', top.rank === 1 && top.above === null && top.lead === 40 && top.share === 1);
  check('an address with no work is not placed, and the day still counts', (() => { const x = standing(day, '0x' + '12'.repeat(20)); return x.rank === null && x.n === 4 && x.above === null; })());
  check('an address is found whichever way its capitals are written', standing(day, A.toUpperCase().replace('0X', '0x')).rank === 3);
  check('no address, or no day, is nobody placed', standing(day, null).rank === null && standing(new Map(), A).n === 0 && standing(null, A).n === 0);
  check('the same points and proofs keep the order the board draws', (() => { const t = dayTotals([{ miner: A, proofs: 1, points: 5 }, { miner: B, proofs: 1, points: 5 }]); return standing(t, A).rank === 1 && standing(t, B).rank === 2; })());
}

// --- days in a row: a paid day's record cut to one address, and the run counted back from today
{
  const rec = { record: { tally: [{ miner: A, proofs: 9, points: 80 }, { miner: B, proofs: 4, points: 20 }], credits: [{ address: a, wei: '320000000000000000' }] } };
  check('a paid day gives an address its proofs, points and what it was credited, whatever the case of its address', (() => { const d = dayOf(rec, A.toUpperCase().replace('0X', '0x')); return d.proofs === 9 && d.points === 80 && d.wei === '320000000000000000'; })());
  check('an address the day does not hold earned nothing that day: a record, with nothing in it', (() => { const d = dayOf(rec, '0x' + '12'.repeat(20)); return d.proofs === 0 && d.points === 0 && d.wei === '0'; })());
  check('an answer that is not a record is null, never a day with nothing in it', dayOf(null, A) === null && dayOf({}, A) === null && dayOf({ record: { tally: 5 } }, A) === null && dayOf(rec, '') === null);
  const days = (n) => new Map(n.map((p, i) => [100 - 1 - i, { points: p }]));   // yesterday is day 99, then 98 ...
  check('today and the days before it with points are the run', streak(days([5, 3]), 100, true).days === 3);
  check('a day with no points ends it', streak(days([5, 0, 7]), 100, true).days === 2);
  check('a day not read is not a day earned', streak(days([]), 100, true).days === 1);
  check('with nothing yet today the run is yesterday\'s and back, and it ends tonight', (() => { const s = streak(days([2, 4]), 100, false); return s.days === 2 && s.risk === true; })());
  check('no run, no risk', (() => { const s = streak(days([0]), 100, false); return s.days === 0 && s.risk === false; })());
  check('a run kept today is not at risk', streak(days([2]), 100, true).risk === false);
}

// --- the nodes at work now: the larger of those the page names and those the pool counts, and nothing read from rubbish
{
  check('with none asking, the named nodes are the count', nodesOnline(3, { asking: 0, leased: 0 }) === 3 && nodesOnline(3, null) === 3 && nodesOnline(3, {}) === 3);
  check('hundreds asking for work are counted though three proved lately', nodesOnline(3, { asking: 700, leased: 0 }) === 700);
  check('the leases under way are nodes too: they are not asking while they prove', nodesOnline(3, { asking: 700, leased: 4 }) === 704);
  check('more named than the pool counts: the named are never fewer than drawn', nodesOnline(346, { asking: 5, leased: 2 }) === 346);
  check('nothing negative, fractional or not a number is believed', nodesOnline('x', { asking: 'y', leased: -3 }) === 0 && nodesOnline(2.5, { asking: 1.5 }) === 0 && nodesOnline(-1, { asking: null, leased: undefined }) === 0);
}

console.log(fails ? `prove chain: ${fails} failed` : 'prove chain: all tests passed');
process.exit(fails ? 1 : 0);
