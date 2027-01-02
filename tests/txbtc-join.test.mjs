// Joining the makers of txBTC from /prove/#txbtc: what each step says and does, from what the chain says (dapp/prove/txbtc-chain.js readJoin, joinSteps).
// Run: node --test tests/txbtc-join.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { CFG, SEL, readJoin, joinSteps, GAS_WEI, word } from '../dapp/prove/txbtc-chain.js';

const TAC = 10n ** 18n, SEAT = '0x' + 'a1'.repeat(20), MAKER = '0x' + 'b2'.repeat(20), OTHER = '0x' + 'c3'.repeat(20), MC = '0xca11bde05977b3631167028862be2a173976ca11', TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const terms = { stake: 1000n * TAC, span: 800, epoch: 33457, block: 33457 * 800 + 500 };                       // 300 blocks, an hour, to the next epoch
const at = (j) => ({ tac: 0n, allowance: 0n, seats: 0n, holder: null, actsFor: null, gas: 0n, armed: false, inDraws: false, ...j });
const steps = (j, o = {}) => joinSteps({ j: at(j), terms, seat: SEAT, maker: MAKER, ...o });

test('the seat: connect, too little TAC, two confirmations, one, done', () => {
  assert.deepEqual(joinSteps({ j: {}, terms }).seated, { act: 'connect', button: 'Connect wallet', text: '' });
  const poor = steps({ tac: 12n * TAC }).seated;
  assert.equal(poor.act, undefined); assert.equal(poor.short, true); assert.match(poor.text, /holds 12 TAC\. A seat takes 1,000\./);
  const two = steps({ tac: 1000n * TAC }).seated;
  assert.equal(two.act, 'stake'); assert.equal(two.button, 'Stake 1,000 TAC'); assert.match(two.text, /^Two confirmations/);
  assert.match(steps({ tac: 1000n * TAC, allowance: 1000n * TAC }).seated.text, /^One confirmation/);
  assert.equal(steps({ tac: 1000n * TAC - 1n }).seated.act, undefined, 'one wei short is short');
  const done = steps({ seats: 1n }).seated;
  assert.equal(done.done, true); assert.equal(done.button, undefined); assert.match(done.text, /holds a seat\.$/);
});

test('the maker: gas, then its agreement, then the name; and who may not name it', () => {
  assert.equal(joinSteps({ j: at({}), terms, seat: SEAT }).linked.act, undefined, 'nothing to press without an address');
  assert.equal(joinSteps({ j: at({}), terms, maker: MAKER }).linked.act, 'connect');
  assert.equal(steps({}).linked.act, 'gas');
  const waits = steps({ gas: GAS_WEI }).linked;
  assert.equal(waits.act, undefined); assert.equal(waits.waits, true);
  assert.equal(steps({ gas: GAS_WEI, actsFor: SEAT }).linked.act, 'name');
  assert.equal(steps({ gas: 0n, actsFor: SEAT.toUpperCase().replace('0X', '0x') }).linked.act, 'name', 'a maker that has agreed is named, whatever gas is left');
  const wrong = steps({ gas: GAS_WEI, actsFor: OTHER }).linked;
  assert.equal(wrong.act, undefined); assert.match(wrong.text, /set up for 0xc3c3…c3c3/);
  const taken = steps({ holder: OTHER, actsFor: SEAT }).linked;
  assert.equal(taken.act, undefined); assert.match(taken.text, /0xc3c3…c3c3 has named this maker/);
});

test('once named: still setting up, in from the next epoch, ready', () => {
  const named = { holder: SEAT, actsFor: SEAT };
  for (const j of [named, { ...named, armed: true }, { ...named, armed: true, inDraws: true }]) { const s = steps(j).linked; assert.equal(s.done, true); assert.equal(s.button, undefined); }
  assert.match(steps(named).linked.text, /once it has finished setting itself up/);
  assert.match(steps({ ...named, armed: true }).linked.text, /next epoch, in 1 h\.$/);
  assert.match(steps({ ...named, armed: true, inDraws: true }).linked.text, /ready for a draw/);
});

test('the command carries the seat that is connected, and nothing else', () => {
  assert.equal(joinSteps({ j: {}, terms }).command, 'curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- 0xYourSeat');
  assert.equal(steps({}).command, `curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- ${SEAT}`);
});

test('the reads: each contract asked for what it holds, and a failed read is not an answer', async () => {
  const seen = [], w = (x) => `0x${word(x)}`, answers = { [SEL.stakeToken]: w(TOKEN), [SEL.balanceOf]: w(7n * TAC), [SEL.allowance]: w(5), [SEL.seatsOf]: w(2), [SEL.holderOf]: w(0), [SEL.actsFor]: w(SEAT), [SEL.getEthBalance]: w(GAS_WEI), [SEL.armed]: w(3) + word(2) + word(1) };
  const many = async (calls) => calls.map((c) => { seen.push([c.to.toLowerCase(), c.data]); return answers[c.data.slice(0, 10)]; });
  const j = await readJoin({ many, seat: SEAT, maker: MAKER, multicall: MC });
  assert.deepEqual(j, { token: TOKEN, seat: SEAT, maker: MAKER, tac: 7n * TAC, allowance: 5n, seats: 2n, holder: null, actsFor: SEAT, gas: GAS_WEI, armed: true, inDraws: true });
  assert.ok(seen.some(([to, d]) => to === TOKEN && d === SEL.allowance + word(SEAT) + word(CFG.seats)), 'the allowance asked about is the seats contract\'s');
  assert.ok(seen.some(([to, d]) => to === MC && d === SEL.getEthBalance + word(MAKER)));
  assert.ok(seen.some(([to, d]) => to === CFG.draw.toLowerCase() && d === SEL.holderOf + word(MAKER)));
  await assert.rejects(readJoin({ many: async (c) => c.map(() => null), seat: SEAT, multicall: MC }), /a read failed/);
  await assert.rejects(readJoin({ many: async (c) => c.map((x) => (x.data.startsWith(SEL.holderOf) ? null : answers[x.data.slice(0, 10)])), maker: MAKER, multicall: MC }), /a read failed/);
  assert.deepEqual(await readJoin({ many, multicall: MC }), { token: TOKEN, seat: null, maker: null });
});
