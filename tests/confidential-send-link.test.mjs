// A payout link into the V1 DeFi pool's Send tab (dapp/confidential-send-link.js): what it accepts, and that it fills the real payout panel
// (dapp/confidential-payout-panel.js, a hand-made DOM, no jsdom) the way the Starfish move's "Pay from the V1 DeFi pool" button opens it.
// Run: node tests/confidential-send-link.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { makeConfidentialPoolUx } from '../dapp/confidential-pool-ux.js';
import { payoutPanelHtml, wirePayout } from '../dapp/confidential-payout-panel.js';
import { sendLinkHash, parseSendLink, applySendLink } from '../dapp/confidential-send-link.js';

const _cat = (arrs) => { const t = arrs.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(t); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, _cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const real = makeConfidentialPoolUx({ secp, keccak256: keccak_256, sha256, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ result: '0x0' }), text: async () => '{}' }) });

const ETH = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const TAC = '0x' + 'bb'.repeat(32);
const TAC_TOKEN = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const ROWS = [
  { ticker: 'cETH', assetId: ETH, native: true, underlying: '0x0000000000000000000000000000000000000000', unitScale: '10000000000', decimals: 18, tacitDecimals: 8 },
  { ticker: 'cTAC', assetId: TAC, native: false, underlying: TAC_TOKEN, unitScale: '10000000000', decimals: 18, tacitDecimals: 8 },
];
const BOX = '0x' + '22'.repeat(20);

class El {
  constructor(id) { Object.assign(this, { id, value: '', checked: false, disabled: false, textContent: '', innerHTML: '', style: {}, options: [], onclick: null }); this._l = {}; }
  addEventListener(t, fn) { (this._l[t] ||= []).push(fn); }
  dispatchEvent(ev) { for (const fn of this._l[ev.type] || []) fn(ev); return true; }
  focus() {}
  scrollIntoView() {}
  querySelector() { return null; }
}
function makeDom() {
  const ids = new Set([...payoutPanelHtml().matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  for (const id of ['csend-recipient', 'csend-asset', 'csend-forcewrap', 'csend-amount', 'csend-status', 'csend-note-send', 'cpay-activity']) ids.add(id);
  const map = new Map([...ids].map((id) => [id, new El(id)]));
  // the Send tab's asset select: one option per c-asset, each carrying its ticker, then the Bitcoin lane
  map.get('csend-asset').options = [{ value: ETH, dataset: { ticker: 'cETH' } }, { value: TAC, dataset: { ticker: 'cTAC' } }, { value: '__btc__', dataset: {} }];
  map.get('csend-asset').value = ETH;
  map.get('cpay-link-note').style.display = 'none';      // as its markup has it: shown only once a link has filled the form
  return { at: (id) => map.get(id), doc: { getElementById: (id) => map.get(id) || null } };
}
// the pool client of the real one for fees and ids; the node, the relay and the notes are doubles
function mount({ offerTac = true } = {}) {
  const dom = makeDom();
  const ux = {
    cfg: real.cfg, assets: ROWS,
    relayFeeEligible: (t) => (t === 'cTAC' && !offerTac ? false : real.relayFeeEligible(t)), quoteUnwrapFee: real.quoteUnwrapFee, identity: real.identity, account: real.account,
    feeUsdFor: async () => 2.5, quoteOpFee: async () => 10_000n, quoteTransferFee: async () => 20_000n,
    balance: async () => ({ notes: [], poolStats: { totalNotesCreated: 400, outstandingNotes: 60 }, byAsset: {} }),
    sendUnwrap: async () => { throw new Error('a link must never send'); }, transfer: async () => { throw new Error('a link must never send'); },
    rpc: async (m) => { if (m === 'eth_getBalance') return '0x0'; if (m === 'eth_getCode') return '0x'; throw new Error('unexpected rpc ' + m); },
    ethCall: async () => '0x' + '0'.repeat(64), relay: { status: async () => ({ status: 'pending' }) },
  };
  wirePayout({ ux, wallet: { priv: '0x' + '71'.repeat(32) }, scan: { notes: [], poolStats: { totalNotesCreated: 400, outstandingNotes: 60 } }, own: 'tacit1ownaddressforthetest', keccak256: keccak_256, el: dom.doc.getElementById, toast: () => {}, sleep: async () => {}, now: () => 0, timeoutMs: 120_000, intervalMs: 10_000 });
  return dom;
}
const type = (n, v) => { n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); };
const shown = (n) => n.style.display !== 'none';

test('a link is built only for a plain address, a c-asset and a positive amount of at most eight decimals', () => {
  assert.equal(sendLinkHash({ to: BOX, asset: 'cTAC', amt: '12.5' }), `#tab=csend&to=${BOX}&asset=cTAC&amt=12.5`);
  assert.equal(sendLinkHash({ to: BOX }), `#tab=csend&to=${BOX}&asset=cTAC`, 'TAC and no amount by default');
  for (const bad of [{ to: '0x1234' }, { to: 'vitalik.eth' }, { to: '0x' + 'zz'.repeat(20) }, { to: 'tacit1qqps86ymc78aa5v4q03hjlz70hrmq3a2xa4g8zg9exreekzye4h6yw4e' }, { to: BOX, asset: 'TAC' }, { to: BOX, asset: 'cTAC&to=0xevil' }, { to: BOX, amt: '0' }, { to: BOX, amt: '-1' }, { to: BOX, amt: '1e18' }, { to: BOX, amt: '1.123456789' }, {}]) {
    assert.equal(sendLinkHash(bad), null, JSON.stringify(bad));
  }
});

test('a hash is read the way it was built, and anything that is no such link is nothing', () => {
  assert.deepEqual(parseSendLink(sendLinkHash({ to: BOX, asset: 'cTAC', amt: '12.5' })), { to: BOX, asset: 'cTAC', amt: '12.5' });
  assert.deepEqual(parseSendLink(`#tab=csend&to=${BOX}`), { to: BOX, asset: 'cTAC', amt: '' }, 'an address alone is enough');
  assert.deepEqual(parseSendLink(`#tab=csend&to=${BOX}&asset=cTAC&amt=1e18`), { to: BOX, asset: 'cTAC', amt: '' }, 'a bad amount is dropped, the address kept');
  assert.deepEqual(parseSendLink(`#tab=csend&amt=%202.25%20&to=${BOX}`), { to: BOX, asset: 'cTAC', amt: '2.25' }, 'order and padding do not matter');
  for (const other of ['', '#', '#tab=csend', '#tab=csend&to=0x1234', `#tab=swap&to=${BOX}`, `#to=${BOX}`, `#tab=csend&to=${BOX}00`, `#tab=csend&to=${BOX}&asset=ETH`, undefined, null]) {
    assert.equal(parseSendLink(other), null, String(other));
  }
});

test('a link fills the public payout: the address (which opens the panel), the asset (mirrored into it) and the amount, and says it came from a link', () => {
  const dom = mount();
  assert.equal(shown(dom.at('cpay-panel')), false);
  assert.equal(shown(dom.at('cpay-link-note')), false, 'no note until a link fills something');
  let touched = 0;
  assert.equal(applySendLink(dom.doc, { to: BOX, asset: 'cTAC', amt: '12.5' }, { onTouched: () => touched++ }), true);
  assert.equal(dom.at('csend-recipient').value, BOX);
  assert.equal(shown(dom.at('cpay-panel')), true, 'a plain address opens the payout panel');
  assert.equal(shown(dom.at('csend-note-send')), false);
  assert.equal(dom.at('csend-asset').value, TAC);
  assert.equal(dom.at('cpay-asset').value, TAC, 'the panel pays the asset the tab shows');
  assert.equal(dom.at('cpay-amount').value, '12.5');
  assert.equal(shown(dom.at('cpay-link-note')), true);
  assert.match(dom.at('cpay-link-note').innerHTML || payoutPanelHtml(), /from a link/);
  assert.equal(touched, 0, 'filling is not the payer touching it');
  assert.equal(dom.at('cpay-confirm-btn').onclick !== undefined, true);
});

test('the payer changing anything, or pressing Review, ends the link once; the note goes with it', () => {
  for (const change of [(d) => type(d.at('cpay-amount'), '3'), (d) => type(d.at('csend-recipient'), '0x' + 'ab'.repeat(20)), (d) => d.at('csend-asset').dispatchEvent(new Event('change', { bubbles: true })), (d) => d.at('cpay-review-btn').dispatchEvent(new Event('click', { bubbles: true }))]) {
    const dom = mount();
    let touched = 0;
    applySendLink(dom.doc, { to: BOX, asset: 'cTAC', amt: '12.5' }, { onTouched: () => touched++ });
    assert.equal(shown(dom.at('cpay-link-note')), true);
    change(dom);
    change(dom);
    assert.equal(touched, 1);
    assert.equal(shown(dom.at('cpay-link-note')), false);
  }
});

test('filling the same form twice (the Send tab\'s scan-failed path runs again on the fields of a scan that threw late) does not end the link', () => {
  const dom = mount();
  const link = { to: BOX, asset: 'cTAC', amt: '12.5' };
  let dropped = 0;
  const onTouched = () => { dropped++; };
  applySendLink(dom.doc, link, { onTouched });
  applySendLink(dom.doc, link, { onTouched });
  assert.equal(dropped, 0, 'its own fill events are not the payer touching the form');
  assert.equal(shown(dom.at('cpay-link-note')), true);
  assert.equal(dom.at('cpay-amount').value, '12.5');
  type(dom.at('cpay-amount'), '3');
  assert.ok(dropped >= 1, 'the payer typing still ends it');
  assert.equal(shown(dom.at('cpay-link-note')), false);
  // and an event the payer fires while no fill is running is never mistaken for one
  const later = mount();
  let n = 0;
  applySendLink(later.doc, link, { onTouched: () => n++ });
  later.at('csend-recipient').dispatchEvent(new Event('input', { bubbles: true }));
  assert.equal(n, 1);
});

test('an amount is never put under another asset: when the panel does not offer the link\'s asset only the address is filled', () => {
  const dom = mount({ offerTac: false });
  assert.equal(applySendLink(dom.doc, { to: BOX, asset: 'cTAC', amt: '12.5' }), true);
  assert.equal(dom.at('csend-recipient').value, BOX);
  assert.notEqual(dom.at('cpay-asset').value, TAC, 'TAC is not on offer');
  assert.equal(dom.at('cpay-amount').value, '', 'so no amount is put under ETH');
  const other = mount();
  applySendLink(other.doc, { to: BOX, asset: 'cNOPE', amt: '5' });
  assert.equal(other.at('csend-recipient').value, BOX, 'an unknown asset still fills the address');
  assert.equal(other.at('cpay-amount').value, '', 'and no amount');
  const none = mount();
  none.at('cpay-amount').value = 'kept';
  applySendLink(none.doc, { to: BOX, asset: 'cTAC', amt: '' });
  assert.equal(none.at('cpay-amount').value, 'kept', 'a link with no amount leaves the field alone');
});

test('a form without the payout fields is left alone', () => {
  assert.equal(applySendLink({ getElementById: () => null }, { to: BOX, asset: 'cTAC', amt: '1' }), false);
  assert.equal(applySendLink(makeDom().doc, null), false);
});

test('the page keeps the link it was opened with until it is dropped: read as the module loads, since the router rewrites the address', async () => {
  globalThis.location = { hash: `#tab=csend&to=${BOX}&asset=cTAC&amt=7` };
  try {
    const m = await import('../dapp/confidential-send-link.js?opened=1');
    assert.deepEqual(m.openedSendLink(), { to: BOX, asset: 'cTAC', amt: '7' });
    assert.deepEqual(m.openedSendLink(), { to: BOX, asset: 'cTAC', amt: '7' }, 'the same on a second draw of the form');
    m.dropOpenedSendLink();
    assert.equal(m.openedSendLink(), null);
  } finally { delete globalThis.location; }
  globalThis.location = { hash: '#tab=wallet' };
  try { assert.equal((await import('../dapp/confidential-send-link.js?opened=2')).openedSendLink(), null); } finally { delete globalThis.location; }
});

test('the Send tab fills from the link after both ways of wiring its payout panel, through a helper that cannot break the tab, and the panel has the note', () => {
  const src = readFileSync(new URL('../dapp/confidential-send-tab.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ openedSendLink, dropOpenedSendLink, applySendLink \} from '\.\/confidential-send-link\.js';/);
  assert.match(src, /function fillFromLink\(\) \{\n  try \{ const link = openedSendLink\(\); if \(link\) applySendLink\(document, link, \{ onTouched: dropOpenedSendLink \}\); \} catch/, 'the fill is guarded: a link only saves typing');
  assert.equal((src.match(/applySendLink\(document/g) || []).length, 1, 'and nothing else calls it unguarded');
  const wires = [...src.matchAll(/wirePayout\(\{[^\n]*\}\);\n( *)fillFromLink\(\);/g)];
  assert.equal(wires.length, 2, 'once right after the scan, once right after the scan-failed wiring');
  assert.match(payoutPanelHtml(), /id="cpay-link-note"[^>]*display:none/);
});
