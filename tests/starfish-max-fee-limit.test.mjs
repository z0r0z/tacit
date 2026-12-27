// Max is what the wallet holds, with the fee taken out of it; an amount the page's fee limit would refuse is said before the press; and a Max send is
// held to what goes now, so a fee that rose since Max was pressed does not refuse it.   node --test tests/starfish-max-fee-limit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });

// A fee above TAC's floor (8 TAC), so the 5% limit is what decides: ten times the fee the screenshot of the report showed (2.58 TAC, with a wallet
// holding 2.668232 TAC; under the floor that fee now passes on any amount, see the floor's own test below)
const FEE = { asset: 2, tip: '2584199090', least: '1000000', fee: '2585000000', depositFee: '2585000000' };
(globalThis.__tacitV2 ||= {}).routeFetch = async () => ({ ok: true, status: 200, json: async () => ({ assets: [FEE], pools: [], height: 1 }) });
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const lib = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

// a card listens on its element, so each card here gets a fresh one
let root = document.getElementById('card');
const accountRoot = document.getElementById('acct');
const settle = () => new Promise((r) => setTimeout(r, 30));
const calls = [];
let held = 2668232050n, private_ = 200_000_000_000n, sendNow = null, parts = null, refuse = null;
let incoming = [], waiting = [], depositFails = null;
const wallet = {
  balances: async () => ({ 2: String(private_) }), pending: async () => waiting, pendingIncoming: async () => incoming,
  held: async () => ({ have: String(held * 10n ** 10n), decimals: 18, symbol: 'TAC' }),
  feeLimit: (asset, amount) => lib.feeCap(asset, amount), feeMinimum: (asset, units) => lib.feeMinimum(asset, units),
  deposit: async (asset, amount, options) => { if (depositFails) throw new Error(depositFails); calls.push(['deposit', amount, options.landsExact]); return { receipt: { status: 'queued' } }; },
  send: async (asset, amount, to, options) => { if (refuse) throw new Error(refuse); calls.push(['send', amount, to]); return { receipt: { status: 'queued' } }; },
  sendable: async () => (parts ? { send: parts.send, gross: private_, partial: true, count: parts.count } : sendNow == null ? null : { send: sendNow, partial: false }),
};
let signer = 0;
const open = async () => {
  const held = { v2Root: new Uint8Array(32).fill(1), address: `0x${String(++signer).padStart(40, '0')}` };
  const card = ui.createV2Ui({ getWallet: () => held, getBinding: () => ({ forRoot: () => wallet }) });
  const next = document.createElement('main');
  root.replaceWith(next); root = next;
  card.render({ root, accountRoot });
  await settle(); await settle();
  await press('[data-v2-asset="tac"]');
  await settle();
  return card;
};
const press = async (selector) => { root.querySelector(selector).dispatchEvent(new window.Event('click', { bubbles: true })); await settle(); };
const type = async (text) => { const el = root.querySelector('#v2-amount'); el.value = text; el.dispatchEvent(new window.Event('input', { bubbles: true })); await settle(); };
const go = () => root.querySelector('[data-v2-go]');
const status = () => root.querySelector('.v2-status')?.textContent || '';

test('the fee limit: 5% of an amount, the coin floor, and the smallest amount a fee passes on', () => {
  assert.equal(lib.feeCap(2, 26_775_968_000n), 1_338_798_400n);   // 5% of 267.76 TAC, above TAC's floor
  assert.equal(lib.feeCap(1, 1_000n), 500_000n);
  assert.equal(lib.feeMinimum(1, 60_000n), 0n);              // under the ETH floor: any amount
  const least = lib.feeMinimum(2, 2_584_199_090n);
  assert.equal(least, 51_700_000_000n);
  assert.ok(lib.feeCap(2, least) >= 2_584_199_090n);
});

// TAC's floor is 8 TAC, as ETH, wstETH and DAI each have one: a fee up to it passes on any amount (so change left by a send can still move), and a fee
// above it must be within 5% of the amount.
test('TAC has a fee floor of 8 TAC: a fee under it passes on any amount, and one over it needs twenty times the fee', () => {
  assert.equal(lib.feeCap(2, 267_759_680n), 800_000_000n);    // the report's 2.68 TAC: the floor, not 5% of it
  assert.equal(lib.feeCap(2, 1n), 800_000_000n);
  assert.equal(lib.feeMinimum(2, 258_419_909n), 0n);          // the report's fee, 2.58 TAC: any amount
  assert.equal(lib.feeMinimum(2, 800_000_000n), 0n);
  assert.equal(lib.feeMinimum(2, 800_000_001n), 16_100_000_000n);   // just over the floor: twenty times it, rounded up to three figures (161 TAC)
  assert.equal(lib.feeCap(2, 20_000_000_000n), 1_000_000_000n);     // 200 TAC: 5% is 10 TAC, above the floor
});

// A press that fails says why, and the reason must stay readable. With an earlier deposit still waiting, the card's own refresh writes that deposit's
// line ("Accepted. Waiting for a block…") at every pass: it must not write it over the failure a moment after it was shown.
test('why a press failed stays on the card while an earlier deposit is waiting, until the next action', async () => {
  held = 200_000_000_000n; calls.length = 0;
  waiting = [{ id: 'd1', kind: 'deposit', asset: 2, amount: '60000000000', status: 'queued', acceptedAt: Date.now() - 60_000, txHash: '0x' + '11'.repeat(32) }];
  depositFails = 'The leader did not take this deposit (it said: "fee below the floor"). Nothing was sent and nothing was taken. Press Deposit again for a fresh one.';
  try {
    const card = await open();
    await type('700');
    await press('[data-v2-go]');
    await settle(); await settle();
    assert.match(status(), /did not take this deposit \(it said: "fee below the floor"\)\. Nothing was sent and nothing was taken/);
    // the card's own refresh, twice: the earlier deposit is shown as waiting, and the failure is still said
    for (let i = 0; i < 2; i++) { card.state.readAt = 0; await card.refresh(); await settle(); }
    assert.match(status(), /did not take this deposit \(it said: "fee below the floor"\)\. Nothing was sent and nothing was taken/);
    assert.match(root.textContent, /Deposit 600 TAC/);
    // the visitor's next action lets the card go back to its waiting line
    await press('[data-v2-asset="tac"]');
    card.state.readAt = 0; await card.refresh(); await settle();
    assert.doesNotMatch(status(), /did not take this deposit/);
  } finally { waiting = []; depositFails = null; }
});

test('a deposit waiting on the private route is not called a leader restart, and says how to go on', async () => {
  held = 200_000_000_000n;
  const base = { id: 'd2', kind: 'deposit', asset: 2, amount: '60000000000', status: 'queued', acceptedAt: Date.now() - 60_000, txHash: '0x' + '11'.repeat(32), onChain: true, payload: '0x' + 'cd'.repeat(40), leader: 'restarting' };
  try {
    waiting = [{ ...base, routeDown: true }];
    let card = await open();
    card.state.readAt = 0; await card.refresh(); await settle();
    assert.match(root.textContent, /Waiting for the private route/);
    assert.match(root.textContent, /the leader has not been asked about this\. Your deposit is safe on Ethereum\. "Resend now" sends it again, and asks you first/);
    assert.doesNotMatch(root.textContent, /The leader is restarting/);
    waiting = [base];
    card = await open();
    card.state.readAt = 0; await card.refresh(); await settle();
    assert.match(root.textContent, /The leader is restarting\. Your deposit is safe on Ethereum and will be resent automatically/);
  } finally { waiting = []; }
});

// The card reads the Ethereum wallet's balance at most every 20 s. Max reads it again when pressed: coins that left the wallet since the last read
// must not be typed in (they would be proven for and then refused by the wallet), and coins that arrived since are part of Max.
test('Max on a deposit is the wallet balance as it is when Max is pressed, not the one the card read earlier', async () => {
  held = 200_000_000_000n; calls.length = 0;
  await open();
  assert.match(root.querySelector('.v2-avail').textContent, /In your wallet: 2,?000 TAC/);
  held = 60_000_000_000n;   // 1,400 TAC left the wallet after the card read it
  await press('[data-v2-max]');
  await settle();
  assert.equal(root.querySelector('#v2-amount').value, '600');
  assert.match(root.querySelector('.v2-avail').textContent, /In your wallet: 600 TAC/);
  assert.equal(go().disabled, false);
  held = 90_000_000_000n;   // and coins that arrived are part of Max at the next press
  await press('[data-v2-max]');
  await settle();
  assert.equal(root.querySelector('#v2-amount').value, '900');
  // nothing left to deposit: Max clears the field instead of leaving the old figure in it
  held = 0n;
  await press('[data-v2-max]');
  await settle();
  assert.equal(root.querySelector('#v2-amount').value, '');
  assert.match(go().textContent, /You have 0 TAC/);
  assert.equal(go().disabled, true);
  assert.equal(calls.length, 0);
});

test('a balance too small for the fee says so, offers no Max and takes no press', async () => {
  held = 2668232050n;
  await open();
  assert.equal(root.querySelector('[data-v2-max]'), null);
  assert.match(root.textContent, /this needs at least 517 TAC/);
  assert.equal(go().textContent, 'Not enough TAC for the fee');
  assert.equal(go().disabled, true);
});

test('Max on a deposit is the whole balance with the fee taken out of it', async () => {
  held = 200_000_000_000n; calls.length = 0;
  await open();
  await press('[data-v2-max]');
  assert.equal(root.querySelector('#v2-amount').value, '2000');
  assert.match(root.textContent, /taken out of it/);
  assert.equal(go().disabled, false, go().textContent);
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['deposit', 200_000_000_000n, false]]);
});

test('a typed amount under the limit names the least, and one over it is deposited with the fee on top', async () => {
  held = 200_000_000_000n; calls.length = 0;
  await open();
  await type('100');
  assert.equal(go().textContent, 'Deposit at least 492 TAC');
  assert.equal(go().disabled, true);
  await type('1000');
  assert.equal(go().disabled, false, go().textContent);
  assert.match(root.textContent, /added on top/);
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['deposit', 100_000_000_000n, true]]);
});

test('a Max send is held to what goes now, when the fee rose after Max was pressed', async () => {
  calls.length = 0; private_ = 200_000_000_000n;
  await open();
  await press('[data-v2-mode="send"]');
  const to = root.querySelector('#v2-recipient');
  to.value = 'alice.wei'; to.dispatchEvent(new window.Event('input', { bubbles: true })); await settle();
  await press('[data-v2-max]');
  sendNow = 197_000_000_000n;   // the fee moved up since the card was drawn
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['send', 197_000_000_000n, 'alice.wei']]);
});

// One payment draws on up to two of the wallet's notes. A balance in more notes than that moves less in one payment than it holds: Max must be what one
// payment moves, and the wallet's own refusal must reach the reader in plain words, never as "not enough in two notes of the asset".
const toSend = async () => {
  await open();
  await press('[data-v2-mode="send"]');
  const to = root.querySelector('#v2-recipient');
  to.value = 'alice.wei'; to.dispatchEvent(new window.Event('input', { bubbles: true })); await settle();
};

test('a balance held in more than two notes: Max is what one payment moves, the card says why, and that amount is what is sent', async () => {
  calls.length = 0; private_ = 200_000_000_000n; sendNow = null; refuse = null;
  parts = { send: 79_000_000_000n, count: 5 };   // five notes; the two largest move 790 TAC after the fee
  await toSend();
  await press('[data-v2-max]');
  await settle();
  assert.equal(root.querySelector('#v2-amount').value, '790');
  const note = root.querySelector('[data-v2-parts]');
  assert.ok(note, 'the card says why Max is less than the balance');
  assert.match(note.textContent, /held in 5 notes, and one payment draws on up to two of them, so Max is the most one payment can move now\. Send the rest in a second payment\./);
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['send', 79_000_000_000n, 'alice.wei']]);
  // typing another amount takes the note away
  await type('100');
  assert.equal(root.querySelector('[data-v2-parts]'), null);
  parts = null;
});

test('a typed amount no two notes cover: the wallet\'s refusal is said in plain words, with the most one payment moves', async () => {
  calls.length = 0; private_ = 200_000_000_000n; sendNow = null;
  parts = { send: 79_000_000_000n, count: 5 }; refuse = 'not enough in two notes of the asset';
  await toSend();
  await type('1500');
  await press('[data-v2-go]');
  await settle();
  const text = root.textContent;
  assert.doesNotMatch(text, /not enough in two notes/);
  assert.match(text, /one payment draws on up to two of them: no two cover this amount and its fee\. The most one payment can move now is 790 TAC: send that, then the rest in a second payment\. Nothing was sent\./);
  assert.deepEqual(calls, []);
  parts = null; refuse = null;
});

test('Max pressed and sent before the wallet has answered: the press stops with the reason and the field is set to what goes', async () => {
  calls.length = 0; private_ = 200_000_000_000n; sendNow = null; refuse = null;
  await toSend();
  await press('[data-v2-max]');                 // the wallet says nothing about notes yet: Max is the balance less the fee
  await settle();
  const whole = root.querySelector('#v2-amount').value;
  parts = { send: 79_000_000_000n, count: 4 };   // and by the press it does
  await press('[data-v2-go]');
  await settle();
  assert.deepEqual(calls, [], 'nothing is sent for an amount one payment cannot move');
  assert.notEqual(whole, '790');
  assert.equal(root.querySelector('#v2-amount').value, '790');
  assert.match(root.textContent, /The most one payment can move now is 790 TAC/);
  await press('[data-v2-go]');
  assert.deepEqual(calls, [['send', 79_000_000_000n, 'alice.wei']]);
  parts = null;
});

test('the two largest notes are worth less than the fee: the card says no payment can go, and nothing is sent', async () => {
  calls.length = 0; private_ = 200_000_000_000n; sendNow = null; refuse = null;
  parts = { send: 0n, count: 9 };
  await toSend();
  await press('[data-v2-max]');
  await settle();
  const note = root.querySelector('[data-v2-parts]');
  assert.ok(note);
  assert.match(note.textContent, /held in 9 notes.*The two largest are worth less than the fee now, so no payment can go\. Try again when the fee is lower\./);
  await press('[data-v2-go]');
  await settle();
  assert.deepEqual(calls, []);
  parts = null;
});

// A payment a leader has taken is not in a block yet, and until it lands it can still fail: the line under the balance says so.
test('an incoming payment is said to be not final until it lands', async () => {
  incoming = [{ asset: 2, value: '500000000' }];
  await open();
  const line = accountRoot.querySelector('.v2-incoming');
  assert.ok(line, 'the incoming line is shown');
  assert.match(line.textContent, /^Incoming, not final until it lands \(~\d+ min\) · 5 TAC$/);
  incoming = [];
});

test('a local send that still has no receipt asks for manual retry after a restart', async () => {
  waiting = [{ id: 'local:abc', kind: 'send', asset: 2, amount: '60000000000', status: 'unsent', acceptedAt: Date.now(), payload: '0x' + 'cd'.repeat(400), leader: 'restarting' }];
  const ids = [];
  wallet.resend = async id => { ids.push(id); return { status: 'restarting' }; };
  try {
    const card = await open();
    card.state.readAt = 0; await card.refresh(); await settle();
    assert.doesNotMatch(root.textContent, /by itself|resent automatically/);
    await press('[data-v2-resend]');
    assert.deepEqual(ids, ['local:abc']);
    assert.match(card.state.status, /Resend now/);
    assert.doesNotMatch(root.textContent, /by itself|resent automatically/);
  } finally { waiting = []; delete wallet.resend; }
});

test('a reload-interrupted send can still retry automatically during its posting window', async () => {
  waiting = [{ id: 'local:cut', kind: 'send', status: 'unsent', posting: true, asset: 2, amount: '60000000000', acceptedAt: Date.now(), payload: '0x' + 'cd'.repeat(400), leader: 'restarting' }];
  try {
    const card = await open();
    card.state.readAt = 0; await card.refresh(); await settle();
    assert.match(root.textContent, /No receipt yet/);
    assert.doesNotMatch(root.textContent, /Resend needed/);
    assert.ok(root.querySelector('[data-v2-resend]'));
  } finally { waiting = []; }
});
