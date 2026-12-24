// The leaders page's sums (dapp/starfish/leaders/stats.js) on logs taken from the mainnet contracts: the landing record per leader, the slot clock,
// the odds, the seat events and the join calls.
//   node tests/starfish-leaders-stats.test.mjs
import assert from 'node:assert/strict';
import * as S from '../dapp/starfish/leaders/stats.js';

const tests = [], test = (name, f) => tests.push([name, f]);
// real logs: the seats contract's first Joined (the house), its Joined for an outside holder, and the house's Endpoint; and Landed logs of the chain contract
const seatLogs = [{"topics":["0x16a5410c80ce4d4082839ea17ff9fae01b3924da3e586c0e4ba3cdb1c9f7dae2","0x000000000000000000000000841d93ae315e3d9af5fd98c09299ca62148ff65d"],"data":"0x0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000821c","blockNumber":"0x19695de","blockTimestamp":"0x6b23158b","logIndex":"0x180","transactionHash":"0x2fddfe005f9e2c66b16fbd99e0157fdf3441ed92e65e4cf5f5181f73c6914aa1"},{"topics":["0x16a5410c80ce4d4082839ea17ff9fae01b3924da3e586c0e4ba3cdb1c9f7dae2","0x0000000000000000000000007dc6820e5a72a6d328a2684adb217fd96a20640f"],"data":"0x0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000821d","blockNumber":"0x19698ac","blockTimestamp":"0x6b23376f","logIndex":"0x320","transactionHash":"0x8c2eea7b203314f0d7fa6e0cd335d426c118d3a63b9a3ffd8d42c92273d196a3"},{"topics":["0xcb1b5418e79a2e19c37a9da6e317f71dd1933707ea65344a0b3fb0b219ceec5b","0x000000000000000000000000841d93ae315e3d9af5fd98c09299ca62148ff65d"],"data":"0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000002168747470733a2f2f6170692e74616369742e66696e616e63652f76322d6265746100000000000000000000000000000000000000000000000000000000000000","blockNumber":"0x1972287","blockTimestamp":"0x6b29b353","logIndex":"0xc9","transactionHash":"0x18c11c30bbdd011419473d3d83b22efa1b52af0d44a21a20a508cbd43a80f735"}];
const landed = [{"topics":["0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742","0x0000000000000000000000000000000000000000000000000000000000000001","0x000000000000000000000000841d93ae315e3d9af5fd98c09299ca62148ff65d"],"data":"0xc025b7ff390b8f6f6a4a0c775f6388f888325e933dbb6349759c5035e5ae2c624559a5937e2ec4f408a34d49237607f4521b80ee586a5c332622dc7b3b0c3027718224c85a2c575cfe7c8e6eda7bb62653b4940b4ecc53212527a5370e70573f","blockNumber":"0x1969710","blockTimestamp":"0x6b2323fb","logIndex":"0x39","transactionHash":"0xe4c5b21371c9f8c563fb598a3d0a685cc1e1a6fcd91ef38c63c4d3e4de242563"},{"topics":["0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742","0x0000000000000000000000000000000000000000000000000000000000000002","0x000000000000000000000000841d93ae315e3d9af5fd98c09299ca62148ff65d"],"data":"0x3f281ec721f77b5e8b9ae0b5d26f10ab51d73ccdef4b4904fbb500e4755dcd356d8879f109cb2cfe1f9535477c5e9d493c7fea7b2d5e42ae09640dda2955098c5a0671cb91335f690ff42f608f25b89d8c308aa786ba70505a71bf7f4d4d2488","blockNumber":"0x196975d","blockTimestamp":"0x6b232797","logIndex":"0x4d","transactionHash":"0x097f7904762597ceb08c91a3edffc094f2c239eb1d7d1df251def8d15d84f123"},{"topics":["0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742","0x0000000000000000000000000000000000000000000000000000000000000003","0x000000000000000000000000841d93ae315e3d9af5fd98c09299ca62148ff65d"],"data":"0xa7efbd5b7a5a1804aa0d506d04a4af90a56ca6ac38846aea0ef5d9b087ce76667d6b485725fc16875c02eadb08cc43d34f7d4452313849df32ec3f7c7ab11c9682e565316e0c2f03d23efdd23869d98b88c102835e106633491baadce439873c","blockNumber":"0x1969a80","blockTimestamp":"0x6b234d5f","logIndex":"0x37","transactionHash":"0x9e06dadcaeb18dc7e3a6791e812659fd7f75c7e39454509266870659b887589b"}];
const landedLast = [{"topics":["0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742","0x0000000000000000000000000000000000000000000000000000000000000182","0x000000000000000000000000841d93ae315e3d9af5fd98c09299ca62148ff65d"],"data":"0xb7136d2637286a46c5f34d984d1371376c93ce956cae8127a6ce397a688b5d2f586f67932f0e7ec36659b27f689b46c97b48d0745d8703e77a557c9017dfffe9e1992c1d447dbce9df08ef5d8d7244c1c3594af1b493a9eece63e40cc8508ec6","blockNumber":"0x1975b9d","blockTimestamp":"0x6b2c64b7","logIndex":"0x174","transactionHash":"0xf34fde9c910a1dff13f35a385080e85acd1fc9ce48b1a4b81d670674f2a491f7"}];
const HOUSE = '0x841d93ae315e3d9af5fd98c09299ca62148ff65d', OUT = '0x7dc6820e5a72a6d328a2684adb217fd96a20640f';

test('Landed log: height, lander, block, time and transaction', () => {
  const l = S.parseLanded(landed[0]);
  assert.equal(l.height, 1); assert.equal(l.by, HOUSE); assert.equal(l.block, Number(BigInt(landed[0].blockNumber))); assert.equal(l.time, Number(BigInt(landed[0].blockTimestamp))); assert.equal(l.tx, landed[0].transactionHash);
  assert.equal(S.parseLanded({ ...landed[0], topics: [S.TOPIC.Joined, ...landed[0].topics.slice(1)] }), null);
  assert.equal(S.parseLanded({ ...landed[0], blockTimestamp: undefined }).time, null);
});
test('seat events: Joined, and the announced endpoint of the house', () => {
  const j = seatLogs.filter((l) => l.topics[0] === S.TOPIC.Joined).map(S.parseJoined);
  assert.deepEqual(j.map((x) => [x.who, x.seat, x.epoch]), [[HOUSE, 0, 0x821c], [OUT, 1, 0x821d]]);
  const e = seatLogs.filter((l) => l.topics[0] === S.TOPIC.Endpoint).map(S.parseEndpoint);
  assert.equal(e.length, 1); assert.equal(e[0].who, HOUSE); assert.equal(e[0].url, 'https://api.tacit.finance/v2-beta');
  assert.equal(S.latestEndpoints(e).get(HOUSE), 'https://api.tacit.finance/v2-beta');
  assert.equal(S.safeUrl('https://api.tacit.finance/v2-beta'), 'https://api.tacit.finance/v2-beta');
  assert.equal(S.safeUrl('javascript:alert(1)'), null); assert.equal(S.safeUrl('http://evil.example/x'), null); assert.equal(S.safeUrl('http://127.0.0.1:8797'), 'http://127.0.0.1:8797/');
});
test('a later Endpoint replaces an earlier one, in block and log order', () => {
  const m = S.latestEndpoints([{ who: OUT, url: 'https://b', block: 5, logIndex: 0 }, { who: OUT, url: 'https://a', block: 3, logIndex: 9 }, { who: OUT, url: 'https://c', block: 5, logIndex: 2 }]);
  assert.equal(m.get(OUT), 'https://c');
});
test('Left decodes its five fields', () => {
  const w = (n) => n.toString(16).padStart(64, '0');
  const l = S.parseLeft({ topics: [S.TOPIC.Left, '0x' + '0'.repeat(24) + OUT.slice(2)], data: '0x' + w(3) + w(0) + w(7) + w(1000), blockNumber: '0x10', transactionHash: '0xab' });
  assert.deepEqual([l.who, l.seat, l.moved, l.epoch, l.until], [OUT, 3, S.ZERO, 7, 1000]);
});

const L = (height, by, time) => ({ height, by, time });
const NOW = 10 * 86400 + 43200;   // noon of the tenth day
const fixtureLandings = [L(1, HOUSE, NOW - 9 * 86400), L(2, HOUSE, NOW - 3 * 86400), L(3, OUT, NOW - 3 * 86400 + 600), L(4, HOUSE, NOW - 3600), L(5, OUT, NOW - 1800), L(6, HOUSE, NOW - 600)];
test('landing record: counts per leader over 24 h, 7 d and all time, shares, last landing', () => {
  const r = S.landingRecord(fixtureLandings, NOW);
  assert.equal(r.total, 6); assert.equal(r.d1, 3); assert.equal(r.d7, 5);
  const h = r.rows.find((x) => x.by === HOUSE), o = r.rows.find((x) => x.by === OUT);
  assert.deepEqual([h.d1, h.d7, h.all, h.last], [2, 3, 4, NOW - 600]); assert.deepEqual([o.d1, o.d7, o.all, o.last], [1, 2, 2, NOW - 1800]);
  assert.ok(Math.abs(h.share - 4 / 6) < 1e-12); assert.equal(r.rows[0].by, HOUSE); assert.equal(r.last.height, 6);
});
test('landing record: average and longest gap, all time and over the last 7 days', () => {
  const r = S.landingRecord(fixtureLandings, NOW);
  assert.equal(r.gapAll.n, 5); assert.equal(r.gapAll.max, 6 * 86400);
  // the last 7 days hold heights 2 to 6: gaps 600, 255000, 1800 and 1200 seconds
  assert.equal(r.gap7.n, 4); assert.equal(r.gap7.max, 3 * 86400 - 4200);
  assert.ok(Math.abs(r.gap7.avg - (600 + 255000 + 1800 + 1200) / 4) < 1e-9);
});
test('median gap, landing rate and the recent list with the gap to the landing before', () => {
  assert.equal(S.median([5, 1, 3]), 3); assert.equal(S.median([1, 2, 3, 10]), 2.5); assert.equal(S.median([]), null); assert.equal(S.median([NaN]), null);
  const r = S.landingRecord(fixtureLandings, NOW);
  assert.equal(r.gap7.med, 1500);   // gaps 600, 255000, 1800, 1200 -> sorted 600, 1200, 1800, 255000
  assert.equal(S.landingRate(fixtureLandings, NOW), 3 / 24); assert.equal(S.landingRate([], NOW), null); assert.equal(S.landingRate([L(1, HOUSE, null)], NOW), null);
  const rc = S.recentLandings(fixtureLandings, 3);
  assert.deepEqual(rc.map((x) => x.height), [6, 5, 4]); assert.deepEqual(rc.map((x) => x.since), [1200, 1800, 3 * 86400 - 4200]);
  assert.equal(S.recentLandings([L(1, HOUSE, null), L(2, HOUSE, 50)], 2)[0].since, null); assert.deepEqual(S.recentLandings([], 3), []);
});
test('landings without a time are counted in all time only', () => {
  const r = S.landingRecord([L(1, HOUSE, null), L(2, HOUSE, NOW - 10)], NOW);
  assert.deepEqual([r.total, r.d1, r.d7, r.rows[0].all, r.rows[0].d1], [2, 1, 1, 2, 1]);
});
test('blocks per day by leader: UTC days, the last one is today', () => {
  const d = S.dailyByLeader(fixtureLandings, NOW, 7);
  assert.equal(d.days.length, 7); assert.equal(d.days[6].total, 3); assert.equal(d.days[6].counts.get(HOUSE), 2);
  assert.equal(d.days[3].total, 2); assert.equal(d.days[3].counts.get(OUT), 1);   // three days back
  assert.equal(d.days.reduce((a, x) => a + x.total, 0), 5);                        // the landing nine days back is outside the week
  assert.equal(d.max, 3);
});
test('a real landing log feeds the record', () => {
  const ls = [...landed, ...landedLast].map(S.parseLanded);
  const r = S.landingRecord(ls, ls[ls.length - 1].time + 60);
  assert.equal(r.total, 4); assert.equal(r.rows[0].by, HOUSE);
});

test('slot clock: blocks and seconds left in the slot and the epoch', () => {
  const c = S.slotClock(26697075, 50);
  assert.equal(c.epoch, 33371); assert.equal(c.slot, 533941); assert.equal(c.slotLeft, 25); assert.equal(c.slotLeftS, 300);
  assert.equal(c.epochLeft, (33371 + 1) * 800 - 26697075); assert.equal(c.slotInEpoch, 533941 - 33371 * 16);
  assert.equal(S.slotClock(800, 50).slotLeft, 50); assert.equal(S.slotClock(799, 50).slotLeft, 1);
});
test('seats taken or left this epoch count from the next one', () => {
  const ev = [{ kind: 'join', epoch: 5 }, { kind: 'join', epoch: 6 }, { kind: 'leave', epoch: 6 }, { kind: 'join', epoch: 6 }];
  assert.deepEqual(S.nextEpochChange(ev, 5), { joins: 2, leaves: 1, net: 1 });
  assert.deepEqual(S.nextEpochChange(ev, 6), { joins: 0, leaves: 0, net: 0 });
});
test('odds: k more seats against a draw of n hold k / (n + k) of the slots (draw() 12 with one more seat: 1 in 13)', () => {
  const o = S.odds({ k: 1, draw: 12, slotBlocks: 50 });
  assert.ok(Math.abs(o.share - 1 / 13) < 1e-12); assert.equal(o.slotsPerDay, 144); assert.ok(Math.abs(o.expectedSlotsPerDay - 144 / 13) < 1e-9); assert.ok(Math.abs(o.oneIn - 13) < 1e-12);
  assert.equal(S.odds({ k: 0, draw: 12, slotBlocks: 50 }), null); assert.equal(S.odds({ k: 1.5, draw: 12, slotBlocks: 50 }), null);
  assert.equal(S.odds({ k: 3, draw: 0, slotBlocks: 50 }).share, 1);
});
test('TAC to seats: whole seats of SEAT, the rest dropped', () => {
  const SEAT = 10n ** 21n;
  assert.deepEqual(S.seatsForAmount('2,500.5', SEAT), { seats: 2, rest: 500500000000000000000n });
  assert.equal(S.seatsForAmount('999', SEAT).seats, 0); assert.equal(S.seatsForAmount('abc', SEAT), null); assert.equal(S.seatsForAmount('', SEAT), null);
  assert.equal(S.fmtUnits(5n * SEAT, 18), '5,000'); assert.equal(S.fmtUnits(1500000000000000000n, 18), '1.5');
});
test('join calls: approve, join and announce calldata match what cast produces', () => {
  const seats = '0x000000000001c30175a9c8d3f72cd1b756fcd312', token = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
  const c = S.joinCalls({ seats, token, seat: 10n ** 21n, url: 'https://x.example/v2' });
  assert.equal(c.approve, '0x095ea7b3' + '0'.repeat(24) + seats.slice(2) + (10n ** 21n).toString(16).padStart(64, '0'));
  assert.equal(c.join, '0xb688a363');
  // cast calldata "announce(string)" "https://x.example/v2"
  assert.equal(c.announce, '0xea0a52370000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000001468747470733a2f2f782e6578616d706c652f7632000000000000000000000000');
  assert.match(c.cast.approve, /^cast send 0xa1313eb9.* "approve\(address,uint256\)" 0x000000000001c301.* 1000000000000000000000 /);
  assert.equal(c.turn, '0x8b299903');   // cast sig "turn()"
  assert.match(c.cast.turn, /^cast send 0x000000000001c301.* "turn\(\)" --rpc-url/);
  assert.equal(S.joinCalls({ seats, token, seat: 1n, url: '' }).announce, null);
  assert.match(S.joinCalls({ seats, token, seat: 1n, url: 'a"b$c' }).cast.announce, /"a\\"b\\\$c"/);
});
test('words for ages and countdowns', () => {
  assert.equal(S.ageWords(45), '45 s'); assert.equal(S.ageWords(600), '10 min'); assert.equal(S.ageWords(7200), '2 h'); assert.equal(S.ageWords(3 * 86400), '3 d');
  assert.equal(S.countdown(300), '5:00'); assert.equal(S.countdown(3725), '1:02:05'); assert.equal(S.countdown(-4), '0:00');
});
test('only an address passes isAddress', () => {
  assert.ok(S.isAddress(HOUSE)); assert.ok(!S.isAddress('0x123')); assert.ok(!S.isAddress(HOUSE + '00')); assert.ok(!S.isAddress(null));
});

let failed = 0;
for (const [name, f] of tests) { try { await f(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n' + (e.stack || e)); } }
console.log(failed ? failed + ' failed' : tests.length + ' passed');
process.exit(failed ? 1 : 0);
