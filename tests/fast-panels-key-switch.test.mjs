// The fast bridge page's panels (dapp/fast/bound.js, reverse.js, provide.js) when another key is opened while the first one's figures are still being read:
// the panel ends on the second key's own, never on the first's, and a session let go of is not started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountBound } from '../dapp/fast/bound.js';
import { mountReverse } from '../dapp/fast/reverse.js';
import { mountProvide } from '../dapp/fast/provide.js';

const E8 = 10n ** 8n;
// enough of a page for a panel: any element asked for exists, and holds what is written to it
function page() {
  const els = new Map();
  const make = () => ({ innerHTML: '', textContent: '', value: '', hidden: false, disabled: false, checked: true, open: true, className: '', dataset: {}, style: {}, children: [], classList: { add() {}, remove() {}, toggle() {} },
    lastElementChild: { textContent: '' }, on: {}, addEventListener(t, f) { this.on[t] = f; }, insertAdjacentHTML() {}, querySelector() { return make(); }, querySelectorAll() { return []; }, setAttribute() {}, removeAttribute() {}, append() {}, closest() { return null; } });
  const doc = { title: '', hidden: false, visibilityState: 'visible', defaultView: { location: { hash: '#ready' }, addEventListener() {}, navigator: {} }, addEventListener() {}, getElementById: (id) => { if (!els.has(id)) els.set(id, make()); return els.get(id); }, createElement: make };
  return { doc, root: make(), $: doc.getElementById };
}
function keys() {
  const subs = [];
  const k = { unlocked: true, key: { pubHex: 'aa' }, onChange: (f) => subs.push(f), open(pub) { k.unlocked = !!pub; k.key = pub ? { pubHex: pub } : null; subs.forEach((f) => f()); } };
  return k;
}
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const gate = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };

// `open()` gives a session of the key open at the time; `hold` keeps one read of the first session waiting until the key has changed
function bench(mount, extra, session) {
  const { doc, root, $ } = page(), keyS = keys(), first = gate(), log = [];
  let n = 0;
  root.ownerDocument = doc;
  const open = async () => { const who = keyS.key.pubHex, i = ++n; log.push(`open ${who}`); return session(who, i === 1 ? first.p : Promise.resolve(), log); };
  const panel = mount({ root, keyS, open, refreshMs: 1e6, ...extra });
  return { $, root, keyS, first, log, panel };
}
const bound = (who, wait) => ({ bound: async () => { await wait; return []; }, balance: async () => (who === 'aa' ? 11n : 22n) * E8 });
const reverse = (who, wait) => ({ run: () => () => {}, available: async () => { await wait; return (who === 'aa' ? 11n : 22n) * E8; } });
const provide = (who, wait, log) => ({ inventory: async () => { await wait; return { pool: (who === 'aa' ? 1100n : 2200n) * E8, claimPub: null }; }, status: async () => ({ running: false, accepting: false, open: 0, done: 0, earned: 0n, held: 0n }), start: async () => { log.push(`start ${who}`); }, stop() {} });
const PROVIDERS = [{ id: 'p', name: 'P', reverse: { minAmount: E8, maxAmount: 1000n * E8, feeBps: 10, flatFee: 0n, inventory: 1000n * E8 } }];

for (const [how, change] of [['another key is opened', (k) => k.open('bb')], ['the key is locked and opened again', (k) => { k.open(null); k.open('aa'); }]]) {
  test(`Provide liquidity: ${how} while the first is read`, async () => {
    const b = bench(mountProvide, { hasOpen: () => true }, provide); b.root.open = true; b.root.on.toggle?.();
    await tick(); change(b.keyS); b.first.go(); await tick(40);
    const who = b.keyS.key.pubHex;
    assert.deepEqual(b.log.filter((x) => x.startsWith('open')), ['open aa', `open ${who}`]);
    assert.match(b.$('pv-inv').innerHTML, who === 'bb' ? /2,?200/ : /1,?100/);
    assert.equal(b.log.filter((x) => x.startsWith('start')).join(), `start ${who}`, 'only the session in use is started, once');
  });
  test(`Send TAC to Bitcoin: ${how} while the first is read`, async () => {
    const b = bench(mountReverse, { providers: async () => PROVIDERS }, reverse); b.panel.show(true);      // (the card turned to that side)
    await tick(); change(b.keyS); b.first.go(); await tick(40);
    assert.equal(b.log.length, 2); assert.match(b.$('rv-bal').textContent, b.keyS.key.pubHex === 'bb' ? /^22 TAC/ : /^11 TAC/);
  });
  test(`Ready for Ethereum: ${how} while the first is read`, async () => {
    const b = bench(mountBound, {}, bound); b.root.open = true;
    await tick(); change(b.keyS); b.first.go(); await tick(40);
    assert.equal(b.log.length, 2);
    b.$('bd-amt').value = '15'; b.$('bd-amt').on.input();
    assert.equal(/more than your TAC/.test(b.$('bd-st').textContent), b.keyS.key.pubHex === 'aa', 'the balance held is the open key\'s');
  });
}
test('a read that fails is not tried again and again', async () => {
  const b = bench(mountBound, {}, () => { throw new Error('node down'); });
  await tick(60);
  assert.equal(b.log.length, 1); assert.match(b.$('bd-st').textContent, /node down/);
});
test.after(() => setTimeout(() => process.exit(process.exitCode || 0), 50));
