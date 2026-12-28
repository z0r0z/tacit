// "Skip leaders": the card posts a send or a withdraw straight to Ethereum from the start, through the same `force` path as "Send it yourself".
// The wording says forcing is for leaders that are down AND for leaders that are up but refuse or ignore a spend.
//   node --test tests/starfish-direct-send.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => reply(404, {});
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const tick = () => new Promise((r) => setTimeout(r, 0));
const fresh = () => { const root = document.createElement('main'), accountRoot = document.createElement('section'); document.body.append(root, accountRoot); return { root, accountRoot }; };
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the shown wording is for leaders that are down or that refuse, and no shown string says only "if the node is down"', () => {
  const app = read('../build/tacit-v2-dapp/src/app.js'), wallet = read('../dapp/starfish/wallet/starfish-v2.js');
  assert.match(app, /row\('Post a spend yourself if leaders are down or won\\'t take it'/);
  assert.match(app, /when leaders are down, or when they are up but refuse or ignore it/);
  assert.doesNotMatch(app, /Force a spend if the node is down/);
  for (const [name, src] of [['app.js', app], ['starfish-v2.js', wallet], ['self-host doc', read('../docs/STARFISH-SELF-HOST.md')], ['docs page', read('../dapp/starfish/docs/index.html')]]) {
    assert.doesNotMatch(src, /if the node is down/i, name);
  }
  // the per-spend text, for each way a spend can be offered
  for (const stage of ['refused', 'accepted']) {
    const html = ui.__uiTest.forceButtons({ stage, payload: '0x00', acceptedAt: 1 });
    assert.match(html, /post it to Ethereum yourself/);
    assert.match(html, /gas and an ETH escrow \(at least 0\.001 ETH, paid to the leader whose block takes it\)/);
    assert.match(html, /public and linked to your address/);
    assert.match(html, /blocks must take it in order/);
  }
  assert.match(ui.__uiTest.forceButtons({ stage: 'refused', payload: '0x00' }), /A leader refused this, or none answered/);
  assert.match(ui.__uiTest.forceButtons({ stage: 'accepted', payload: '0x00' }), /If a leader took this and no block has taken it after an hour/);
});

test('the direct control is for a send or a withdraw only, and not on the alpha or a frozen chain', () => {
  assert.equal(ui.directAvailable({ mode: 'send' }), true);
  assert.equal(ui.directAvailable({ mode: 'deposit' }), false);
  assert.equal(ui.directAvailable({ mode: 'move' }), false);
  assert.equal(ui.directAvailable({ mode: 'send', alpha: true }), false);
  assert.equal(ui.directAvailable({ mode: 'send', frozen: true }), false);
  assert.equal(ui.DIRECT_LABEL, 'Skip leaders: post it to Ethereum yourself');
});

test('the confirm says the gas, the escrow read from the chain, public and linked, and the order', () => {
  const t = ui.directConfirmText({ fee: 1_300_000_000_000_000n, bytes: 70000 });
  assert.match(t, /Gas: you pay Ethereum gas/);
  assert.match(t, /Escrow: 0\.0013 ETH, read from the chain/);
  assert.match(t, /goes to the leader whose block takes the spend/);
  assert.match(t, /Public: the spend is then public and linked to your Ethereum address/);
  assert.match(t, /Order: blocks must take posted spends in order\. Any leader may land it after one hour/);
});

const open = (binding, { confirmPost } = {}) => {
  const u = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding, getAddress: async () => '0x' + '11'.repeat(20), confirmSpend: () => true, confirmPost });
  u.enableForPreview?.();
  const { root, accountRoot } = fresh();
  u.render({ root, accountRoot });
  return { u, root, accountRoot };
};

test('on the card: shown under Send, absent under Deposit, absent once the chain is frozen', async () => {
  const b = { shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => false };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.render({ root, accountRoot: document.getElementById('acct') });
  assert.ok(root.querySelector('[data-v2-direct]'), 'Send has the control');
  assert.match(root.querySelector('[data-v2-direct]').textContent, /Skip leaders: post it to Ethereum yourself/);
  u.state.mode = 'deposit'; u.render({ root, accountRoot: document.getElementById('acct') });
  assert.ok(!root.querySelector('[data-v2-direct]'), 'Deposit does not');
  u.state.mode = 'send'; u.state.chainFrozen = true; u.render({ root, accountRoot: document.getElementById('acct') });
  assert.ok(!root.querySelector('[data-v2-direct]'), 'a frozen chain does not');
});

test('pressing it proves, asks no leader, and goes to the existing force path with the direct confirm', async () => {
  const calls = { send: [], force: [] };
  const b = {
    shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => false,
    send: async (asset, amount, recipient, options) => { calls.send.push(options); return { direct: true, id: 'local:x', payload: '0x' + 'ab'.repeat(70000), pending: { kind: 'send', asset, amount: String(amount), recipient, id: 'local:x', status: 'unsent' } }; },
    force: async (payload, options) => { calls.force.push({ payload, ...options }); return { txHash: '0x' + '9'.repeat(64), outcome: 'mined' }; },
  };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.state.amount = '1'; u.state.recipient = '0x' + '22'.repeat(20);
  u.render({ root, accountRoot: document.getElementById('acct') });
  root.querySelector('[data-v2-direct]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(calls.send.length, 1);
  assert.equal(calls.send[0].direct, true, 'the wallet is told to skip leaders');
  assert.equal(calls.force.length, 1, 'then the same force call as "Send it yourself"');
  assert.equal(calls.force[0].direct, true);
  assert.equal(typeof calls.force[0].confirmPost, 'function', 'a confirm is asked before the transaction');
  assert.equal(calls.force[0].refusal, undefined);
  assert.equal(u.state.progress.stage, 'forced');
  assert.match(root.textContent, /Sent it yourself/);
});

test('declining the confirm leaves a saved spend that can still be posted, with the direct copy', async () => {
  let n = 0;
  const b = {
    shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => false,
    send: async () => ({ direct: true, id: 'local:x', payload: '0x' + 'ab'.repeat(70000), pending: { kind: 'send', id: 'local:x', status: 'unsent' } }),
    force: async (p, o) => { n++; if (n === 1) throw new Error('Cancelled. Nothing was posted.'); return { txHash: '0x' + '8'.repeat(64) }; },
  };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.state.amount = '1'; u.state.recipient = '0x' + '22'.repeat(20);
  u.render({ root, accountRoot: document.getElementById('acct') });
  root.querySelector('[data-v2-direct]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(u.state.progress.stage, 'direct');
  assert.match(root.textContent, /Ready to post/);
  assert.match(root.textContent, /proven and saved on this device/);
  root.querySelector('[data-v2-force]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(n, 2);
  assert.equal(u.state.progress.stage, 'forced');
});

test('a frozen chain stops it before anything is proven', async () => {
  let sent = 0;
  const b = { shortAddress: () => 'cafe', exodus: async () => ({}), frozen: async () => true, send: async () => { sent++; return {}; } };
  const { u, root } = open(b);
  u.state.mode = 'send'; u.state.amount = '1'; u.state.recipient = '0x' + '22'.repeat(20);
  u.render({ root, accountRoot: document.getElementById('acct') });
  root.querySelector('[data-v2-direct]').click();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(sent, 0);
  assert.match(root.textContent, /The chain is frozen, so no spend can be posted to it/);
  assert.ok(!root.querySelector('[data-v2-direct]'), 'and the control goes');
});

test('wallet: a direct announce saves the spend and asks no leader', async () => {
  let posted = 0;
  globalThis.__tacitV2.routeFetch = async () => { posted++; return reply(200, { id: 'x' }); };
  const payload = new Uint8Array(70000).fill(7);
  const spent = { payload: () => payload };
  const r = await wm.__test.announce(spent, { direct: true, short: 'dd01', pending: { kind: 'send', asset: 1, amount: '5', recipient: '0x' + '22'.repeat(20) } });
  assert.equal(r.direct, true);
  assert.equal(posted, 0, 'no leader was asked');
  const rows = wm.__test.pendingRead('dd01');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'unsent');
  assert.equal(rows[0].payload.toLowerCase(), '0x' + '07'.repeat(70000));
  await assert.rejects(wm.__test.announce(spent, { direct: true, pending: { kind: 'send' } }), /could not save the spend/);
});

test('main-site card: a quiet hidden link, shown only for Send and Withdraw to an address, and it uses the wallet\'s own force call', () => {
  const html = read('../dapp/starfish/index.html'), card = read('../dapp/starfish/card.js');
  assert.match(html, /<button type="button" class="sfc-v1" id="sfc-direct" hidden>Skip leaders: post it to Ethereum yourself<\/button>/);
  // shown by the shared rule: a send or withdraw to an address, not a swap out, not a move, not the alpha, not a frozen chain
  assert.match(card, /function directOn\(\) \{ return !S\.move && directAvailable\(\{ mode: \(S\.tab === 'send' \|\| S\.tab === 'withdraw'\) && !stableOutPick\(\) && !anyPick\(\) \? 'send' : S\.tab, alpha: V2_ALPHA, frozen: S\.frozen === true \}\); \}/);
  assert.match(card, /\$\('sfc-direct'\)\.hidden = !\(S\.root && directOn\(\)\)/);
  // the same wallet calls as the existing path: send (told to skip leaders), then `force` with the direct confirm
  assert.match(card, /options = \{ kind, onStage, confirm: confirmSpend, \.\.\.\(direct === true \? \{ direct: true \} : \{\}\) \}/);
  assert.match(card, /await w\.force\(r\.payload, \{ direct: true, confirmPost: \(info\) => askYes\(directConfirmText\(info\)\) \}\)/);
  assert.match(card, /w\.frozen\?\.\(\)/);
});
