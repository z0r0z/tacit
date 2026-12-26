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

// ───── spends this account posted that no block took: refunded one by one after the freeze, then withdrawn ─────
const ACCT = '0x' + 'ab'.repeat(20), UNIT = 10n ** 10n;
const scan = (over = {}) => ({ core: '0x' + '11'.repeat(20), chainId: 1, account: ACCT, supported: true, frozen: true, waiting: 0, checked: 0, entries: [], zero: 0, others: 0, total: 0n, credited: 0n, ...over });
const TWO = { waiting: 2, checked: 2, entries: [{ index: 2n, fee: 4n, amount: 4n * UNIT }, { index: 4n, fee: 7n, amount: 7n * UNIT }], total: 11n * UNIT };
const frozenWallet = (extra) => ({ shortAddress: () => 'cafe', exodus: async () => ({}), exodusStatus: async () => ({ stage: 'frozen', payout: null }), ...extra });
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const open = async (wallet) => {
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet });
  const { root, accountRoot } = fresh();
  ui.render({ root, accountRoot }); ui.state.recoverOpen = true; ui.render({ root, accountRoot }); await settle();
  return { ui, root, accountRoot };
};

test('after the freeze, nothing of this account\'s waiting is said in plain words, with no refund offered', async () => {
  const { accountRoot } = await open(frozenWallet({ exodusRefunds: async () => scan({ waiting: 3, checked: 3, others: 2, zero: 1 }) }));
  const text = accountRoot.textContent;
  assert.match(text, /Nothing to refund: no spend posted from 0xabab…abab is waiting in the chain's queue\./);
  assert.match(text, /One you posted has no escrow left to give back\./);
  assert.match(text, /2 waiting spends were posted from other addresses, and are refunded to those addresses: connect one to see them\./);
  assert.ok(!accountRoot.querySelector('[data-v2-refund]') && !accountRoot.querySelector('[data-v2-refund-withdraw]'));
});

test('posted spends no block took are listed with what each holds, one button refunds them, and what each refund credited is shown', async () => {
  let state = scan(TWO), calls = 0;
  const w = frozenWallet({
    exodusRefunds: async () => state,
    exodusRefund: async ({ onStage }) => {
      calls++;
      const refunds = [];
      for (const [k, e] of state.entries.entries()) {
        onStage('refunding', { at: k + 1, of: 2, index: e.index, amount: e.amount });
        const row = { index: e.index, amount: e.amount, to: ACCT, tx: { hash: '0x01' } };
        refunds.push(row); onStage('refunded', row);
      }
      state = scan({ credited: 11n * UNIT });   // the chain after the refunds
      return { account: ACCT, refunds, skipped: [], total: 11n * UNIT };
    },
  });
  const { ui, accountRoot } = await open(w);
  let text = accountRoot.textContent;
  assert.match(text, /You posted 2 spends from 0xabab…abab that no block took: number 2 \(0\.00000004 ETH\), number 4 \(0\.00000007 ETH\)\./);
  assert.match(text, /The chain holds 0\.00000011 ETH of escrow for them\. Refunding is one transaction for each, confirmed in your wallet\./);
  const button = accountRoot.querySelector('[data-v2-refund]');
  assert.equal(button.textContent, 'Refund 0.00000011 ETH (2 transactions)');
  button.click(); await settle();
  assert.equal(calls, 1);
  assert.match(ui.state.status, /^info:Refunded 0\.00000011 ETH for 2 posted spends\. It is credited to 0xabab…abab/);
  text = accountRoot.textContent;
  assert.match(text, /Refunded posted spend number 2: 0\.00000004 ETH credited to 0xabab…abab\./);
  assert.match(text, /Refunded posted spend number 4: 0\.00000007 ETH credited to 0xabab…abab\./);
  // read again after the refunds: the credit is there to withdraw, and no refund is offered a second time
  assert.match(text, /0\.00000011 ETH is credited to 0xabab…abab by refunded spends\. Withdraw it now, or your payout withdraws it for you\./);
  assert.ok(accountRoot.querySelector('[data-v2-refund-withdraw]') && !accountRoot.querySelector('[data-v2-refund]'));
});

test('what refunded spends credited is withdrawn from the panel, and the page says where it went', async () => {
  let state = scan({ credited: 11n * UNIT }), sent = 0;
  const { ui, accountRoot } = await open(frozenWallet({ exodusRefunds: async () => state, exodusRefundWithdraw: async () => { sent++; state = scan(); return { account: ACCT, amount: 11n * UNIT, tx: { hash: '0x02' } }; } }));
  const button = accountRoot.querySelector('[data-v2-refund-withdraw]');
  assert.equal(button.textContent, 'Withdraw 0.00000011 ETH to 0xabab…abab');
  button.click(); await settle();
  assert.equal(sent, 1);
  assert.match(ui.state.status, /^info:Done\. 0\.00000011 ETH went to 0xabab…abab\./);
  assert.match(accountRoot.textContent, /Nothing to refund/);
});

test('a refused wallet prompt part-way through the refunds says so and keeps the ones made', async () => {
  const w = frozenWallet({
    exodusRefunds: async () => scan(TWO),
    exodusRefund: async ({ onStage }) => { onStage('refunded', { index: 2n, amount: 4n * UNIT, to: ACCT, tx: {} }); throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); },
  });
  const { ui, accountRoot } = await open(w);
  accountRoot.querySelector('[data-v2-refund]').click(); await settle();
  assert.match(ui.state.status, /^error:Cancelled in your wallet\. The refund made before that stays made\./);
  assert.match(accountRoot.textContent, /Refunded posted spend number 2: 0\.00000004 ETH/);
});

test('no refund is read or offered before the freeze, or by a wallet that has no refund call', async () => {
  let asked = 0;
  let t = await open(frozenWallet({ exodusStatus: async () => ({ stage: 'open', payout: null }), exodusRefunds: async () => { asked++; return scan(TWO); } }));
  assert.equal(asked, 0, 'the queue is not read while the chain runs');
  assert.ok(!t.accountRoot.querySelector('[data-v2-refund]') && !/Nothing to refund/.test(t.accountRoot.textContent));
  t = await open(frozenWallet({}));
  assert.match(t.accountRoot.textContent, /The chain is frozen/);
  assert.ok(!t.accountRoot.querySelector('[data-v2-refund]') && !/Nothing to refund|Checking for spends you posted/.test(t.accountRoot.textContent));
  // a failed read says so, and is read again a few seconds on
  let fail = true;
  t = await open(frozenWallet({ exodusRefunds: async () => { asked++; if (fail) throw new Error('down'); return scan(); } }));
  assert.match(t.accountRoot.textContent, /Could not check for spends you posted that no block took\. Try again later\./);
  const before = asked; fail = false; t.ui.state.refundSt.at -= 9000;
  t.ui.render({ root: t.root, accountRoot: t.accountRoot }); await settle();
  assert.equal(asked, before + 1); assert.match(t.accountRoot.textContent, /Nothing to refund/);
});

test('a payout that also withdrew a refund credited to another address says where each went', async () => {
  const TO = '0x' + 'ee'.repeat(20);
  const w = frozenWallet({
    exodusStatus: async () => ({ stage: 'payable', payout: TO, owed: { 1: 5n } }),
    exodusPayout: async () => ({ payout: TO, exits: [], withdrawals: [{ asset: 1, to: TO, amount: 5n }, { asset: 1, to: ACCT, amount: 11n * UNIT }] }),
  });
  const { ui, accountRoot } = await open(w);
  accountRoot.querySelector('[data-v2-exodus-payout]').click(); await settle();
  assert.match(ui.state.status, /^info:Done\. Your payout went to 0xeeee…eeee\. 0\.00000011 ETH of refunded escrow went to 0xabab…abab\./);
});
