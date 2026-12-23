// The emergency exit panel's "Ask no leader: read every block from Ethereum myself" box: offered only where the page can read the chain's own block
// records, carried into the freeze and the payout, and the read's progress shown in words.
//   node --test tests/starfish-exit-local-ui.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from './_jsdom.mjs';

const { window } = new JSDOM('<link data-v2-css><main id="card"></main><section id="acct"></section>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => reply(404, {});
const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
const tick = () => new Promise((r) => setTimeout(r, 0));
const fresh = () => { const root = document.createElement('main'), accountRoot = document.createElement('section'); document.body.append(root, accountRoot); return { root, accountRoot }; };
const TO = '0x' + 'ab'.repeat(20);
const open = async (extra = {}, stage = 'payable') => {
  const calls = { payout: [], freeze: [] };
  const wallet = {
    shortAddress: () => 'cafe', exodus: async () => ({}), exodusStatus: async () => ({ stage, payout: TO, owed: {} }), exodusPayoutTo: () => TO, exodusAsksAllLeaders: () => false,
    exodusPayout: async (options) => { calls.payout.push(options); return { payout: TO, exits: [], withdrawals: [] }; },
    freeze: async (options) => { calls.freeze.push(options); return { txHash: '0x01' }; },
    ...extra,
  };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet, getAddress: async () => TO, freezeSeekMs: 5 });
  const { root, accountRoot } = fresh();
  ui.render({ root, accountRoot }); ui.state.recoverOpen = true; ui.render({ root, accountRoot }); await tick(); await tick();
  return { ui, root, accountRoot, calls };
};

test('the box is offered beside the payout and in the freeze section when the page can read the chain\'s own records, and not otherwise', async () => {
  let t = await open({ exodusRebuildable: () => true });
  assert.equal(t.accountRoot.querySelectorAll('[data-v2-exodus-local]').length, 2, 'one by the payout button, one in the freeze section');
  assert.match(t.accountRoot.textContent, /Ask no leader: read every block from Ethereum myself/);
  for (const extra of [{}, { exodusRebuildable: () => false }, { exodusRebuildable: () => { throw new Error('x'); } }]) {
    t = await open(extra);
    assert.equal(t.accountRoot.querySelectorAll('[data-v2-exodus-local]').length, 0, JSON.stringify(Object.keys(extra)));
  }
});

test('the payout asks no leader when the box is ticked, and says where the read of the chain is', async () => {
  const t = await open({
    exodusRebuildable: () => true,
    exodusPayout: async (options) => {
      t.calls.payout.push(options);
      options.onStage('scanning', { done: 1, of: 4 }); const a = t.ui.state.status;
      options.onStage('rebuilding', { done: 2, of: 4 }); const b = t.ui.state.status;
      t.seen = [a, b];
      return { payout: TO, exits: [], withdrawals: [] };
    },
  });
  t.accountRoot.querySelector('[data-v2-exodus-payout]').click(); await tick(); await tick();
  assert.equal(t.calls.payout.length, 1);
  assert.equal(t.calls.payout[0].fromEthereum, false, 'unticked: leaders first, as before');
  // ticked
  t.accountRoot.querySelector('[data-v2-exodus-local]').click(); await tick();
  assert.equal(t.ui.state.exodusLocal, true);
  assert.ok(t.accountRoot.querySelector('[data-v2-exodus-local]').checked, 'the box stays ticked after the panel is drawn again');
  t.accountRoot.querySelector('[data-v2-exodus-payout]').click(); await tick(); await tick();
  assert.equal(t.calls.payout.length, 2);
  assert.equal(t.calls.payout[1].fromEthereum, true);
  assert.match(t.seen[0], /^info:Finding your notes in Ethereum's block records, 1 of 4\. Nothing is sent until it is done\./);
  assert.match(t.seen[1], /^info:Reading every block from Ethereum, 2 of 4\. Nothing is sent until it is done\./);
});

test('the freeze takes the same choice, with the entry the user typed', async () => {
  const t = await open({ exodusRebuildable: () => true }, 'open');
  t.ui.state.freezeEntry = '3';
  t.accountRoot.querySelector('[data-v2-freeze]').click(); await tick(); await tick();
  assert.equal(t.calls.freeze[0].fromEthereum, false);
  assert.equal(t.calls.freeze[0].entry, '3');
  t.accountRoot.querySelector('[data-v2-exodus-local]').click(); await tick();
  t.accountRoot.querySelector('[data-v2-freeze]').click(); await tick(); await tick();
  assert.equal(t.calls.freeze[1].fromEthereum, true);
  assert.equal(typeof t.calls.freeze[1].onStage, 'function');
});
