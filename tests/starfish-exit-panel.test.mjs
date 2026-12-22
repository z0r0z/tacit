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
