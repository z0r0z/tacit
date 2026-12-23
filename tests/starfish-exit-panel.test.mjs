// The account panel's emergency exit: a failed status read is read again (it is not kept for the session), and a status read that has no payout yet
// (a recovery-phrase account before a wallet is connected) still says whether the chain is frozen, with Start offered.
//   node --test tests/starfish-exit-panel.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from './_jsdom.mjs';

const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });   // the sheet is taken as loaded: the panel is drawn at once
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => reply(404, {});
const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
const tick = () => new Promise((r) => setTimeout(r, 0));
// a page element keeps the listeners of the first UI that drew into it: each UI gets elements of its own
const fresh = () => { const root = document.createElement('main'), accountRoot = document.createElement('section'); document.body.append(root, accountRoot); return { root, accountRoot }; };

test('a failed exit-status read is read again, and Start shows once the chain reads as frozen', async () => {
  let reads = 0, answer = new Error('the node did not answer');
  const wallet = { shortAddress: () => 'cafe', exodus: async () => ({}), exodusStatus: async () => { reads++; if (answer instanceof Error) throw answer; return answer; } };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet });
  const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
  ui.render({ root, accountRoot });
  ui.state.recoverOpen = true;                       // the section is opened
  ui.render({ root, accountRoot }); await tick(); await tick();
  assert.equal(reads, 1);
  assert.match(accountRoot.textContent, /Could not read where your emergency exit stands/);
  assert.ok(!accountRoot.querySelector('[data-v2-exodus]'), 'no Start while the status is unknown');
  ui.render({ root, accountRoot }); await tick();
  assert.equal(reads, 1, 'a read that has just failed is not asked again at once');
  ui.state.exodusSt.at -= 9000; answer = { stage: 'frozen', payout: null };   // a few seconds on
  ui.render({ root, accountRoot }); await tick(); await tick();
  assert.equal(reads, 2, 'it is tried again');
  assert.match(accountRoot.textContent, /The chain is frozen/);
  assert.ok(accountRoot.querySelector('[data-v2-exodus]'), 'Start is offered');
});

test('a healthy chain offers no Start, whether or not a payout is known', async () => {
  const wallet = { shortAddress: () => 'cafe', exodus: async () => ({}), exodusStatus: async () => ({ stage: 'open', payout: null }) };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet });
  const root = document.getElementById('card'), accountRoot = document.getElementById('acct');
  ui.render({ root, accountRoot }); ui.state.recoverOpen = true; ui.render({ root, accountRoot }); await tick(); await tick();
  assert.match(accountRoot.textContent, /nothing to start/);
  assert.ok(!accountRoot.querySelector('[data-v2-exodus]'));
});

test('after the page freezes the chain, the exit panel is read again until it says so, with no Refresh needed', async () => {
  let frozen = false, freezes = 0;
  const wallet = { shortAddress: () => 'cafe', exodus: async () => ({}), freeze: async () => { freezes++; return { txHash: '0x01' }; }, exodusStatus: async () => ({ stage: frozen ? 'frozen' : 'open', payout: null }) };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet, freezeSeekMs: 5 });
  const { root, accountRoot } = fresh();
  ui.render({ root, accountRoot }); ui.state.recoverOpen = true; ui.render({ root, accountRoot }); await tick(); await tick();
  assert.match(accountRoot.textContent, /nothing to start/);
  accountRoot.querySelector('[data-v2-freeze]').click(); await tick(); await tick();
  assert.equal(freezes, 1, 'the freeze was sent');
  // the status is read a couple of blocks behind the tip: for a few reads it still says "running", and the panel keeps saying so
  await new Promise((r) => setTimeout(r, 40));
  assert.match(accountRoot.textContent, /nothing to start/);
  frozen = true;
  await new Promise((r) => setTimeout(r, 40));
  assert.match(accountRoot.textContent, /The chain is frozen/);
  assert.ok(accountRoot.querySelector('[data-v2-exodus]'), 'Start is offered without pressing Refresh');
});

test('the consent shows the payout address, says every leader is asked, and a refused wallet prompt is said by the panel', async () => {
  const TO = '0x' + 'ab'.repeat(20);
  let refuse = true;
  const mk = (extra = {}) => ({ shortAddress: () => 'cafe', exodusStatus: async () => ({ stage: 'frozen', payout: null }), exodus: async () => { if (refuse) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); return { payout: TO }; }, ...extra });
  const open = async (wallet) => {
    const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet, getAddress: async () => TO });
    const { root, accountRoot } = fresh();
    ui.render({ root, accountRoot }); ui.state.recoverOpen = true; ui.render({ root, accountRoot }); await tick(); await tick();
    accountRoot.querySelector('[data-v2-exodus]').click(); await tick();
    return { ui, root, accountRoot };
  };
  let t = await open(mk({ exodusPayoutTo: () => TO, exodusAsksAllLeaders: () => true }));
  let text = t.accountRoot.querySelector('.v2-exodus-consent').textContent;
  assert.ok(text.includes(TO), 'the payout address is shown in full');
  assert.match(text, /every leader this page knows.*including leaders switched off/);
  t = await open(mk({ exodusPayoutTo: () => null, exodusAsksAllLeaders: () => false }));
  text = t.accountRoot.querySelector('.v2-exodus-consent').textContent;
  assert.match(text, /the Ethereum address you connect next/);
  assert.doesNotMatch(text, /switched off/, 'a page that asks only its own leader does not say so');
  // a refused wallet prompt at the commit step: said by the panel, not only in the card
  t.accountRoot.querySelector('[data-v2-exodus-confirm]').click(); await tick(); await tick(); await tick();
  assert.match(t.accountRoot.textContent, /Cancelled in your wallet\. Nothing was committed\./);
  refuse = false;
});

test('what the exit says when it is done is kept for a minute: the card\'s own refresh (a spend still pending) does not take it away', async () => {
  const TO = '0x' + 'ab'.repeat(20);
  const wallet = { shortAddress: () => 'cafe', exodusStatus: async () => ({ stage: 'frozen', payout: null }), exodus: async () => ({ payout: TO }), exodusPayoutTo: () => TO, exodusAsksAllLeaders: () => false };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet, getAddress: async () => TO });
  const { root, accountRoot } = fresh();
  ui.render({ root, accountRoot }); ui.state.recoverOpen = true; ui.render({ root, accountRoot }); await tick(); await tick();
  accountRoot.querySelector('[data-v2-exodus]').click(); await tick();
  accountRoot.querySelector('[data-v2-exodus-confirm]').click(); await tick(); await tick(); await tick();
  assert.match(ui.state.status, /Done\. Your balance is bound/);
  assert.ok(Number(ui.state.keepStatus) > Date.now(), 'the result is kept, as a refusal or a reclaim result is');
});

test('Escape closes the fee details', async () => {
  const ui = createV2Ui({ getWallet: () => null });
  const { root, accountRoot } = fresh();
  ui.render({ root, accountRoot });
  ui.state.feeOpen = true;
  root.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(ui.state.feeOpen, false);
});
