// The ETH box completion shared by the Receive tab and the Tornado move (dapp/starfish/wallet/box-complete.js):
// the relay sends it and the box is the refund, so no Ethereum account shows; the connected wallet sends it only if asked first.
//   node tests/starfish-box-complete.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/starfish/wallet/box-complete.js', import.meta.url), 'utf8');
const { completeEthBox } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const E18 = 10n ** 18n, box = '0x' + '22'.repeat(20), relay = '0x' + '66'.repeat(20);
const rig = () => {
  const sent = [], asked = [], hands = [];
  const w = { completeBox: async (i, asset, units, o) => { sent.push({ i, asset, units, o }); if (o.submit) hands.push(await o.submit('0xdata')); return { ok: true }; } };
  return { sent, asked, hands, w, submit: async (d) => `tx:${d}`, confirm: (t) => { asked.push(t); return false; } };
};
const base = (r, extra = {}) => ({ w: r.w, index: 7, address: box, held: E18, submit: r.submit, confirm: r.confirm, ...extra });
const up = (tip) => async () => ({ relay, tip: BigInt(tip) });
const down = async () => { throw new Error('relay is down'); };

await check('relay up: the relay sends it, the box is the refund and the tip comes out of the box', async () => {
  const r = rig();
  await completeEthBox(base(r, { quote: up(E18 / 100n) }));
  assert.equal(r.sent.length, 1);
  const { o, units } = r.sent[0];
  assert.equal(o.refund, box);
  assert.equal(o.tip, E18 / 100n);
  assert.equal(o.tipTo, relay);
  assert.equal(typeof o.submit, 'function');
  assert.equal(units, (E18 - E18 / 100n) / 10n ** 10n);
  assert.deepEqual(r.hands, ['tx:0xdata']);
  assert.equal(r.asked.length, 0);
});

await check('the connected-wallet warning stays off both relay routes', async () => {
  for (const auto of [true, false]) {
    const r = rig();
    await completeEthBox(base(r, { auto, quote: up(E18 / 100n), walletSpend: () => assert.fail('wallet prompt') }));
    assert.equal(r.sent[0].o.confirm, undefined);
    assert.equal(r.asked.length, 0);
  }
});

await check('relay down: the wallet is offered only after a question, and declining sends nothing', async () => {
  const r = rig();
  await assert.rejects(completeEthBox(base(r, { quote: down })), /relay is down/);
  assert.equal(r.asked.length, 1);
  assert.match(r.asked[0], /address shows/);
  assert.equal(r.sent.length, 0);
});

await check('relay down and the owner agrees: the wallet sends it, with no tip and no relay submit', async () => {
  const r = rig();
  await completeEthBox(base(r, { quote: down, confirm: () => true }));
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].o.submit, undefined);
  assert.equal(r.sent[0].o.tip, undefined);
  assert.equal(r.sent[0].units, E18 / 10n ** 10n);
});

await check('auto (the page retrying on its own) never asks and never sends from the wallet', async () => {
  const r = rig();
  await assert.rejects(completeEthBox(base(r, { quote: down, auto: true, confirm: () => true })), /relay is down/);
  assert.equal(r.sent.length, 0);
});

await check('self: skips the relay, asks first, and sends nothing on a no', async () => {
  const r = rig();
  let quoted = 0;
  await assert.rejects(completeEthBox(base(r, { self: true, quote: async () => { quoted++; return { relay, tip: 1n }; } })), /Nothing was sent/);
  assert.equal(quoted, 0);
  assert.equal(r.asked.length, 1);
  assert.equal(r.sent.length, 0);
});

await check('a tip bigger than the box is refused, and a tip over 5% is asked about', async () => {
  const r = rig();
  await assert.rejects(completeEthBox(base(r, { quote: up(2n * E18) })), /holds .* and the relay takes/);
  await assert.rejects(completeEthBox(base(r, { quote: up(E18 / 10n) })), /stays in your box/);
  assert.equal(r.asked.length, 1);
  assert.equal(r.sent.length, 0);
});

await check('auto never asks about a high tip either, and the relay road marks its stages', async () => {
  const r = rig();
  await assert.rejects(completeEthBox(base(r, { quote: up(E18 / 10n), auto: true, confirm: () => { throw new Error('asked'); } })), /stays in your box/);
  assert.equal(r.sent.length, 0);
  const stages = [];
  const w = { completeBox: async (i, a, u, o) => { o.onStage('proof', {}); return {}; } };
  await completeEthBox(base(r, { w, quote: up(E18 / 100n), onStage: (s, i) => stages.push(i.relay === true) }));
  assert.deepEqual(stages, [true]);
});

await check('a token box is completed under its own asset id, with its own name in what it says', async () => {
  const r = rig();
  await completeEthBox(base(r, { asset: 3, sym: 'DAI', quote: up(E18 / 100n) }));
  assert.equal(r.sent[0].asset, 3);
  assert.equal(r.sent[0].o.refund, box);
  await assert.rejects(completeEthBox(base(r, { asset: 4, sym: 'wstETH', quote: up(2n * E18) })), /wstETH/);
  const d = rig();
  await assert.rejects(completeEthBox(base(d, { asset: 3, sym: 'DAI', quote: down })), /DAI/);
  assert.match(d.asked[0], /address shows/);
});

await check('no room in Starfish: nothing is signed, on either road', async () => {
  const r = rig();
  await assert.rejects(completeEthBox(base(r, { quote: up(E18 / 100n), room: E18 / 2n })), /room/);
  await assert.rejects(completeEthBox(base(r, { self: true, room: E18 / 2n, confirm: () => true })), /room/);
  assert.equal(r.sent.length, 0);
});

await check('only an accepted wallet route checks the provider before proving', async () => {
  const r = rig(), events = [];
  const beforeWallet = () => { events.push('check'); throw Error('Reload this page'); };
  const confirm = () => { events.push('accept'); return true; };
  for (const self of [true, false]) {
    await assert.rejects(completeEthBox(base(r, { quote: down, self, beforeWallet, confirm })), /Reload/);
    assert.deepEqual(events.splice(0), ['accept', 'check']);
    assert.equal(r.sent.length, 0);
  }
  await assert.rejects(completeEthBox(base(r, { quote: down, beforeWallet })), /relay is down/);
  await completeEthBox(base(r, { quote: up(E18 / 10n), confirm, beforeWallet }));
  assert.deepEqual(events, ['accept']);
  assert.deepEqual(r.hands, ['tx:0xdata']);
});

console.log(`${n} checks passed`);
