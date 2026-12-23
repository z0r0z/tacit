// The chain client with a route: a spend is quoted, handed over and followed at the leader the route names (a seat holder's announced endpoint),
// and goes the house leader's way when that one does not answer, asks too much or the route says nothing. Stubbed network, no proofs.
//   node tests/tacit-chain-client-route.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeChainClient, chainSeed, FEE_CEILING, SWEEP_FEE_CEILING } from '../dapp/tacit-chain-client.js';
import { makeChainWallet } from '../dapp/tacit-chain-wallet.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';

const sel = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s)).slice(0, 4)).toString('hex');
const BLOCKS = '0x00000000000000000000000000000000000b10c5', HOUSE = 'http://house.test', SEAT = 'https://seat.example.com';
const w32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const rpcCall = async (m, [{ data }]) => {
  if (data.startsWith('0x' + sel('CHAIN()'))) return w32(7);
  if (data.startsWith('0x' + sel('TAC_ASSET()'))) return w32(9);
  if (data.startsWith('0x' + sel('pool()'))) return w32(0);
  if (data.startsWith('0x' + sel('shares()'))) return w32(0);
  throw new Error('unexpected ' + data);
};
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };
const res = (status, body) => ({ ok: status < 400, status, json: async () => body });
const PO = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 };
const priv = new Uint8Array(32).fill(0x11);
const gen = makeChainWallet({ poseidon: (x) => PO[x.length](x), prover: null, chain: w32(7), asset: 9n });
const leaderAddr = gen.encodeAddress(gen.address(gen.keys(chainSeed(new Uint8Array(32).fill(0x22)))));
const pub = (n) => '0x' + (n.toString(16).padStart(2, '0')).repeat(32).repeat(12);
const spent = (n) => ({ submission: { publics: pub(n), proof: '0x', data: '0x' + '00'.repeat(96), memos: [], opMemos: [] }, nullifiers: ['0x' + n.toString(16).padStart(2, '0').repeat(32)] });

// a network of two leaders: what each was asked
function net({ seatFee = { fee: '5000', address: leaderAddr }, seatDown = false, houseFee = { fee: '0' }, houseDown = false } = {}) {
  const asked = [];
  const f = async (url, o = {}) => {
    asked.push(`${o.method || 'GET'} ${url}`);
    const seat = url.startsWith(SEAT);
    if (seat && seatDown) throw new Error('unreachable');
    if (!seat && houseDown) throw new Error('unreachable');
    if (url.endsWith('/fee')) return res(200, seat ? seatFee : houseFee);
    if (o.method === 'POST') return res(200, { id: 'rid', status: 'queued' });
    if (url.includes('/receipt/')) return res(200, { id: 'rid', status: 'landed', height: 3 });
    if (url.includes('/pending-notes')) return res(200, { leaves: [], memos: [] });
    if (url.includes('/notes')) return res(200, { leaves: [], memos: [], next: 0, total: 0 });
    return res(404, { error: 'x' });
  };
  return { f, asked };
}
const mk = async (f, route, st = store(), routeMs = 4000) => {
  const c = makeChainClient({ cfg: { blocks: BLOCKS, leader: HOUSE }, rpcCall, priv, system: () => null, route, routeMs, storage: st, fetchImpl: f });
  await c.ready();
  return { c, st };
};
const toSeat = { target: async () => ({ base: SEAT, until: Date.now() + 60e3 }) };

// 1. the quote is the slot's leader's, and the next spend is for it
{
  const { f, asked } = net();
  const { c } = await mk(f, toSeat);
  assert.deepEqual(await c.leaderNow(), { base: SEAT, routed: true });
  const q = await c.quote('shield', 100n * 10n ** 8n);
  assert.equal(q.fee, 5000n, 'the fee is the seat holder\'s');
  assert.ok(asked.some((a) => a === `GET ${SEAT}/fee`) && !asked.some((a) => a === `GET ${HOUSE}/fee`), 'asked the seat holder, not the house');
}
// 2. a spend is handed over and followed at that leader, and kept with it
{
  const { f, asked } = net();
  const { c, st } = await mk(f, toSeat);
  const out = await c.send({ kind: 'pay', units: 7n, spent: spent(1), base: SEAT, at: Date.now() }, { onStatus: () => {} });
  assert.equal(out.height, 3);
  assert.ok(asked.includes(`POST ${SEAT}/spend`) && asked.includes(`GET ${SEAT}/receipt/rid`), 'posted and followed at the seat holder');
  assert.ok(!asked.some((a) => a.startsWith(`POST ${HOUSE}`)), 'nothing posted to the house');
}
// 3. a kept spend is handed over again to the leader it was made for
{
  const { f, asked } = net();
  const { c, st } = await mk(f, toSeat);
  // (kept, and no answer to the first hand-over: the receipt wait never begins)
  const bad = net();
  const f2 = async (url, o = {}) => (o.method === 'POST' && url.startsWith(SEAT) ? (() => { throw new Error('down'); })() : bad.f(url, o));
  const m = await mk(f2, toSeat);
  await m.c.send({ kind: 'pay', units: 7n, spent: spent(2), base: SEAT, at: Date.now() }).catch(() => {});
  const e = (await m.c.pending())[0] || JSON.parse([...m.st.m.values()][0])[0];
  assert.equal(e.lead, SEAT, 'the kept spend names its leader');
  const g = net();
  const r = await mk(g.f, null, m.st);
  await r.c.resubmit(e);
  assert.ok(g.asked.includes(`POST ${SEAT}/spend`) && !g.asked.some((a) => a.startsWith(`POST ${HOUSE}`)), 'handed over again at the seat holder, even with no route');
}
// 4. a leader that is down, asks over the ceiling, or says nothing: the house
{
  for (const [label, n, route] of [
    ['down', net({ seatDown: true }), toSeat],
    ['over the ceiling', net({ seatFee: { fee: String(FEE_CEILING + 1n), address: leaderAddr } }), toSeat],
    // (a holder's permit for a shield is for its amount and this fee, which the leader that sends it in keeps: a fair spend fee does not excuse it)
    ['a sweep fee over the ceiling', net({ seatFee: { fee: '5000', address: leaderAddr, sweepFee: String(SWEEP_FEE_CEILING + 1n) } }), toSeat],
    ['no address for a fee', net({ seatFee: { fee: '5000' } }), toSeat],
    ['no route', net(), null],
    ['a route that throws', net(), { target: async () => { throw new Error('rpc'); } }],
    ['the house itself', net(), { target: async () => ({ base: HOUSE, until: Infinity }) }],
  ]) {
    const { c } = await mk(n.f, route);
    assert.deepEqual(await c.leaderNow(), { base: HOUSE, routed: false }, label);
    await c.send({ kind: 'pay', units: 7n, spent: spent(3), base: (await c.leaderNow()).base, at: Date.now() });
    assert.ok(n.asked.includes(`POST ${HOUSE}/spend`) && !n.asked.some((a) => a.startsWith(`POST ${SEAT}/spend`)), label + ': posted to the house');
  }
  // a fee exactly at the ceiling is taken
  const n = net({ seatFee: { fee: String(FEE_CEILING), address: leaderAddr } });
  assert.equal((await (await mk(n.f, toSeat)).c.leaderNow()).routed, true);
  // so is a sweep fee exactly at its ceiling, and the shield's quote carries the one the seat holder named
  const n2 = net({ seatFee: { fee: '5000', address: leaderAddr, sweepFee: String(SWEEP_FEE_CEILING) } });
  const c2 = (await mk(n2.f, toSeat)).c;
  assert.equal((await c2.leaderNow()).routed, true);
  assert.equal((await c2.quote('shield', 10n ** 8n)).sweepFee, SWEEP_FEE_CEILING);
}
// 5. a proof made for a leader is good until the end it was given, and not after
{
  const { c } = await mk(net().f, toSeat);
  const p = (until) => ({ kind: 'pay', units: 1n, at: Date.now(), until, spent: { nullifiers: [] } });
  assert.equal(c.fresh(p(Date.now() + 5e3)), true);
  assert.equal(c.fresh(p(Date.now() - 1)), false, 'past its leader\'s slot');
  assert.equal(c.fresh(p(undefined)), true, 'a house proof has no end but its age');
}
// 6. a payment waiting for this wallet is looked for at the house and at the slot's leader
{
  const { f, asked } = net();
  const { c } = await mk(f, toSeat);
  await c.incoming();
  assert.ok(asked.includes(`GET ${HOUSE}/pending-notes`) && asked.includes(`GET ${SEAT}/pending-notes`), 'both asked');
}
// 7. an announced endpoint is not asked for its fee more than once in a few seconds
{
  const { f, asked } = net();
  const { c } = await mk(f, toSeat);
  await c.quote('shield', 10n ** 8n); await c.quote('shield', 2n * 10n ** 8n); await c.leaderNow();
  assert.equal(asked.filter((a) => a === `GET ${SEAT}/fee`).length, 1);
}
// 8. a route whose Ethereum nodes hang does not hold the quote up: the house answers after the route's allowance
{
  const n = net();
  const { c } = await mk(n.f, { target: () => new Promise(() => {}) }, store(), 150);
  const t0 = Date.now();
  assert.deepEqual(await c.leaderNow(), { base: HOUSE, routed: false });
  assert.ok(Date.now() - t0 < 2000, 'answered without waiting on the route');
}
// 9. a stealth exit goes only to a leader whose quote says it announces (stealthExits; pqExits for scheme 3): a routed leader that does not is passed over
// for the house, and when the house does not say so either nothing is quoted, prepared or sent. The page's switch reads only the house leader's /state, so
// the leader a spend is routed to is asked itself. A plain withdrawal, a payment and a shield need no such word.
{
  const terms = (sweep, flags = {}) => ({ fee: '0', sweepFee: String(sweep), ...flags });
  const seatTerms = (sweep, flags = {}) => ({ fee: '5000', address: leaderAddr, sweepFee: String(sweep), ...flags });
  const quote = async (n, route, kind = 'withdraw-stealth') => { const { c } = await mk(n.f, route); return c.quote(kind, 25n * 10n ** 8n); };
  const noAnnounce = (re) => (e) => e.noAnnounce === true && re.test(e.message);
  const SEAT_SWEEP = 111n, HOUSE_SWEEP = 222n;

  // the routed leader announces: its terms are the quote (the fee, and the sweep fee its recipient will pay)
  let q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: true }), houseFee: terms(HOUSE_SWEEP) }), toSeat);
  assert.deepEqual([q.fee, q.move.sweepFee], [5000n, SEAT_SWEEP], 'the routed leader that announces is used');
  // the routed leader does not say so and the house does: passed over, the house's terms are the quote
  q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP), houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), toSeat);
  assert.deepEqual([q.fee, q.move.sweepFee], [0n, HOUSE_SWEEP], 'a routed leader that does not announce is passed over for the house');
  q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: false }), houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), toSeat);
  assert.equal(q.move.sweepFee, HOUSE_SWEEP, 'an explicit no is a no');
  // a word or a number is not a yes
  for (const yes of ['true', 1, 'yes', {}, [true]]) {
    await assert.rejects(quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: yes }), houseFee: terms(HOUSE_SWEEP, { stealthExits: yes }) }), toSeat), noAnnounce(/announcing stealth exits/), JSON.stringify(yes));
  }
  // neither announces, with a route or without, or the house says nothing at all: refused, and the message says so
  await assert.rejects(quote(net({ seatFee: seatTerms(SEAT_SWEEP), houseFee: terms(HOUSE_SWEEP) }), toSeat), noAnnounce(/No leader is announcing stealth exits/));
  await assert.rejects(quote(net({ houseFee: terms(HOUSE_SWEEP) }), null), noAnnounce(/nothing was sent/));
  await assert.rejects(quote(net({ houseDown: true }), null), noAnnounce(/announcing/), 'a house that does not answer announces nothing');
  await assert.rejects(quote(net({ seatDown: true, houseDown: true }), toSeat), noAnnounce(/announcing/));
  // the house's flag counts when the route says nothing or fails
  q = await quote(net({ houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), null);
  assert.equal(q.move.sweepFee, HOUSE_SWEEP);
  q = await quote(net({ houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), { target: async () => { throw new Error('rpc'); } });
  assert.equal(q.move.sweepFee, HOUSE_SWEEP);
  // the same terms for a routed leader over the ceiling are still the house's
  q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: true, fee: String(FEE_CEILING + 1n) }), houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), toSeat);
  assert.equal(q.move.sweepFee, HOUSE_SWEEP);

  // post-quantum (scheme 3): pqExits, which counts only with stealthExits
  q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: true, pqExits: true }), houseFee: terms(HOUSE_SWEEP) }), toSeat, 'withdraw-stealth-pq');
  assert.equal(q.move.sweepFee, SEAT_SWEEP);
  q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: true }), houseFee: terms(HOUSE_SWEEP, { stealthExits: true, pqExits: true }) }), toSeat, 'withdraw-stealth-pq');
  assert.equal(q.move.sweepFee, HOUSE_SWEEP, 'a routed leader that announces only scheme 1 is passed over for scheme 3');
  await assert.rejects(quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: true }), houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), toSeat, 'withdraw-stealth-pq'), noAnnounce(/post-quantum/));
  await assert.rejects(quote(net({ houseFee: terms(HOUSE_SWEEP, { pqExits: true }) }), null, 'withdraw-stealth-pq'), noAnnounce(/post-quantum/), 'pqExits without stealthExits is no exit at all');
  // scheme 1 does not need the PQ flag
  q = await quote(net({ houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) }), null);
  assert.equal(q.move.sweepFee, HOUSE_SWEEP);

  // the send itself asks before it touches a note (the notes of a send are combined first, and a combine is paid for): this wallet has no notes at all,
  // and is told no leader announces, not that it holds too little. With a leader that announces, the same call gets as far as its notes.
  const META = 'st:eth:0x023be430d8668638a68ff14b443d0751feb962baac1ef8b19f7689b98ab7372672021e1d22fe68906d331fbf56d8d377da2c5ee96af9ff18773cdd62ba0e997282a3';
  const quiet = net({ seatFee: seatTerms(SEAT_SWEEP), houseFee: terms(HOUSE_SWEEP) }), loud = net({ houseFee: terms(HOUSE_SWEEP, { stealthExits: true }) });
  await assert.rejects((await mk(quiet.f, toSeat)).c.withdrawStealth(META, 25n * 10n ** 8n), noAnnounce(/announcing stealth exits/), 'withdrawStealth refuses first');
  await assert.rejects((await mk(quiet.f, toSeat)).c.prepareWithdraw('0x' + '00'.repeat(20), 25n * 10n ** 8n, { stealth: META }), noAnnounce(/announcing stealth exits/), 'so does prepareWithdraw');
  assert.ok(!quiet.asked.some((a) => a.startsWith('POST ')), 'nothing was handed to any leader');
  await assert.rejects((await mk(loud.f, null)).c.withdrawStealth(META, 25n * 10n ** 8n), (e) => e.noAnnounce !== true, 'with an announcing leader it is the notes it lacks');
  // (a combine returns at once for a wallet with no notes, and for one that has them it needs a prover this stub has not got, so the ORDER is read from the code:
  // the check that a leader announces comes before the notes are combined, which is paid for in proofs and fees)
  const src = readFileSync(new URL('../dapp/tacit-chain-client.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function withdrawStealth('), src.indexOf('const fresh = (p)'));
  assert.ok(body.includes('feeNowStealth(') && body.includes('combine(') && body.indexOf('feeNowStealth(') < body.indexOf('combine('), 'the announce check comes before any notes are combined');

  // nothing that is not a stealth exit asks for the word: a plain withdrawal, a payment and a shield quote at a leader that announces nothing
  const n = net({ seatFee: seatTerms(SEAT_SWEEP), houseFee: terms(HOUSE_SWEEP) });
  const { c } = await mk(n.f, toSeat);
  assert.equal((await c.quote('withdraw', 25n * 10n ** 8n)).fee, 5000n);
  assert.equal((await c.quote('pay', 25n * 10n ** 8n)).fee, 5000n);
  assert.equal((await c.quote('shield', 25n * 10n ** 8n)).sweepFee, SEAT_SWEEP);
  assert.equal((await c.quote('withdraw', 25n * 10n ** 8n)).move, undefined, 'only a stealth exit names what the recipient must hold to move it');
  // a stealth exit's quote names that, and what a shield below it would be told: the chain's own fee is part of the least
  q = await quote(net({ seatFee: seatTerms(SEAT_SWEEP, { stealthExits: true }) }), toSeat);
  assert.ok(q.move.minUnits > q.move.fee, 'the least a shield can carry is more than the chain’s own fee');
  assert.equal(q.move.fee, 5000n);
}
console.log('chain client route: all passed');
