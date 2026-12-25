// The confirmation sheet (dapp/ask.js): what a confirmation's words become on it, and its answers. Run: node tests/ask-sheet.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { layOut, ask } from '../dapp/ask.js';

test('a spend confirmation: the opening sentence is the heading, "Label: value" lines are rows, the closing "Continue?" is the button', () => {
  const laid = layOut(['Enter the Tide Pool.', 'You pay: 1 ETH, plus network gas.', 'The leader’s fee, ≈ 0.02 SPX, comes out of it: ≈ 15.4 SPX lands in the pool.', 'Continue?'].join('\n\n'));
  assert.equal(laid.title, 'Enter the Tide Pool'); assert.equal(laid.ok, 'Continue');
  assert.deepEqual(laid.parts, [{ k: 'You pay', v: '1 ETH, plus network gas.', wide: false }, { p: 'The leader’s fee, ≈ 0.02 SPX, comes out of it: ≈ 15.4 SPX lands in the pool.' }]);
});
test('what follows a short opening sentence in its own paragraph stays as the first lines', () => {
  const laid = layOut('Send inside the Tide Pool. No Ethereum transaction: the leader takes it into a block.\n\nTo: tacit2:' + 'ab'.repeat(32) + '\n\nContinue?');
  assert.equal(laid.title, 'Send inside the Tide Pool'); assert.equal(laid.parts[0].p, 'No Ethereum transaction: the leader takes it into a block.');
  assert.deepEqual(laid.parts[1], { k: 'To', v: 'tacit2:' + 'ab'.repeat(32), wide: true }, 'a long address is a row of its own width, in full');
});
test('one paragraph: a short question that goes on gives the heading; a lone sentence is asked under "Confirm"', () => {
  const a = layOut('Forget this exit here? Only do this once it has been paid. The box and its funds are not touched.', { ok: 'Forget it' });
  assert.equal(a.title, 'Forget this exit here?'); assert.deepEqual(a.parts, [{ p: 'Only do this once it has been paid. The box and its funds are not touched.' }]); assert.equal(a.ok, 'Forget it');
  const b = layOut('Disconnect this wallet from Starfish on this device?');
  assert.equal(b.title, 'Confirm'); assert.deepEqual(b.parts, [{ p: 'Disconnect this wallet from Starfish on this device?' }]); assert.equal(b.ok, 'OK');
});
test('a "Continue?" ending the last paragraph is the button too, and no word of the text is lost otherwise', () => {
  const laid = layOut('The relay\'s fee is 6.20% of what arrived, more than a twentieth of it. Continue?');
  assert.equal(laid.ok, 'Continue'); assert.equal(laid.title, 'Confirm'); assert.deepEqual(laid.parts, [{ p: 'The relay\'s fee is 6.20% of what arrived, more than a twentieth of it.' }]);
  const long = layOut('This sends what box 0x' + 'b1'.repeat(20) + ' holds to your connected account 0x' + '5a'.repeat(20) + ': 2 transactions from your wallet, each paying its own gas.\n\nThey are public: they show your account with this box. Continue?');
  assert.equal(long.title, 'Confirm'); assert.equal(long.parts.length, 2); assert.match(long.parts[0].p, /^This sends what box 0xb1b1/); assert.equal(long.parts[1].p, 'They are public: they show your account with this box.');
});

// a page: jsdom has no modal dialogs, so the two calls the sheet makes are stood in for
const page = () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><button id="opener">open</button></body></html>', { pretendToBeVisual: true });
  const proto = dom.window.HTMLDialogElement.prototype, seen = { shown: 0 };
  proto.showModal = function () { seen.shown++; this.setAttribute('open', ''); };
  proto.close = function () { this.removeAttribute('open'); this.dispatchEvent(new dom.window.Event('close')); };
  return { dom, doc: dom.window.document, seen };
};
const withPage = async (fn) => {
  const p = page(), before = { document: globalThis.document, confirm: globalThis.confirm };
  globalThis.document = p.doc; globalThis.confirm = () => { throw new Error('the browser\'s own box was asked'); };
  try { await fn(p); } finally { globalThis.document = before.document; globalThis.confirm = before.confirm; }
};
test('in a page: a modal sheet with the words, yes answers true, no and Escape answer false, and nothing is left behind', async () => {
  await withPage(async ({ dom, doc, seen }) => {
    doc.getElementById('opener').focus();
    const text = 'Enter the Tide Pool.\n\nYou pay: 1 ETH, plus network gas.\n\nContinue?';
    let got = ask(text);
    const d = doc.querySelector('dialog.tacit-ask');
    assert.ok(d && d.hasAttribute('open') && seen.shown === 1); assert.equal(d.getAttribute('role'), 'alertdialog'); assert.equal(d.askText, text);
    assert.equal(d.querySelector('.ask-h').textContent, 'Enter the Tide Pool'); assert.equal(d.querySelector('.ask-kv span').textContent, 'You pay'); assert.equal(d.querySelector('.ask-kv b').textContent, '1 ETH, plus network gas.');
    assert.equal(d.querySelector('[data-ask="yes"]').textContent, 'Continue'); assert.equal(d.querySelector('[data-ask="no"]').textContent, 'Cancel');
    assert.equal(doc.activeElement, d.querySelector('[data-ask="yes"]'), 'the yes button holds the focus');
    d.querySelector('[data-ask="yes"]').click();
    assert.equal(await got, true); assert.equal(doc.querySelector('dialog.tacit-ask'), null); assert.equal(doc.activeElement, doc.getElementById('opener'), 'the focus goes back to what opened it');
    got = ask('Disconnect this wallet from Starfish on this device?', { ok: 'Disconnect', danger: true });
    assert.ok(doc.querySelector('.ask-yes.danger')); doc.querySelector('[data-ask="no"]').click(); assert.equal(await got, false);
    got = ask(text); doc.querySelector('dialog.tacit-ask').dispatchEvent(new dom.window.Event('cancel', { cancelable: true })); assert.equal(await got, false);
    got = ask(text); doc.querySelector('dialog.tacit-ask').close(); assert.equal(await got, false);
    assert.equal(doc.querySelectorAll('dialog').length, 0); assert.equal(doc.querySelectorAll('#tacit-ask-css').length, 1, 'its styles are added once');
  });
});
test('where no dialog can be shown, the browser\'s own confirm is asked, with the same words', async () => {
  const dom = new JSDOM('<!doctype html><body></body>'), before = { document: globalThis.document, confirm: globalThis.confirm }, asked = [];
  delete dom.window.HTMLDialogElement.prototype.showModal;
  globalThis.document = dom.window.document; globalThis.confirm = (t) => { asked.push(t); return true; };
  try { assert.equal(await ask('Send it?'), true); assert.deepEqual(asked, ['Send it?']); assert.equal(dom.window.document.querySelector('dialog'), null); } finally { globalThis.document = before.document; globalThis.confirm = before.confirm; }
});
