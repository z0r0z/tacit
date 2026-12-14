// The built-in logos (TAC, cBTC, cUSD, the ETH of cETH / tETH) belong to the assets the protocol names, by id. A ticker is anyone's to claim: an etch called TAC, CBTC,
// tETH and so on must not wear the real thing's mark in a wallet, discover or holdings list.
//
// What it pins: every id the deployments name earns its logo whatever ticker rides with it; an id nobody named earns none, under any of the nine tickers that used to
// win a logo; the id wins over a ticker that says otherwise (the real TAC id with the ticker CBTC is still TAC); an id with or without 0x, in any case, reads the same;
// a caller that has no id at all is still read by its ticker (a name-only row), and assetImageFallback then draws the plain coloured initials for a look-alike.
//
// Run: node --test tests/ticker-logo-spoof.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from './_jsdom.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.location = dom.window.location;
globalThis.navigator = dom.window.navigator;
globalThis.prompt = () => null;
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.__TACIT_NO_INIT__ = true;
const dapp = await import('../dapp/tacit.js');
const { CONFIDENTIAL_DEPLOYMENTS } = await import('../dapp/confidential-deployments.js');
// the exit below: the dapp module leaves timers running under jsdom, which would hold this process open after the last test
test.after(() => setTimeout(() => process.exit(process.exitCode || 0), 200));

const logoOf = (html) => (html ? (html.match(/<img [^>]*alt="([^"]*)"/) || [])[1] ?? 'initials' : null);
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const CBTC = '62a20d98fc1cd20289621d1315294cb8772f934d822e404b71e1f471cf0679c8';
const TETH_PILOTS = ['d903de2d2a7c1958f8ab3c4b9a91175ef3885027a24af306dead9e8f671a450b', '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34'];
const NOBODY = ['12'.repeat(32), 'ab'.repeat(32), '00'.repeat(32)];
// the nine tickers that used to be enough for a logo, in the cases a look-alike would use
const SPOOF_TICKERS = ['TAC', 'tac', 'CTAC', 'BTC', 'CBTC', 'cBTC', 'TACBTC', 'USD', 'CUSD', 'cUSD', 'CETH', 'cETH', 'TETH', 'tETH'];
const BRAND_ALT = { eth: 'ETH', cbtc: 'cBTC', cusd: 'cUSD', tac: 'TAC' };

test('the canonical ids earn their logo, whatever ticker they are shown with', () => {
  assert.equal(logoOf(dapp._dayOneLogoHtml(TAC, 'TAC', 16)), 'TAC');
  assert.equal(logoOf(dapp._dayOneLogoHtml(TAC, 'whatever', 16)), 'TAC');
  assert.equal(logoOf(dapp._dayOneLogoHtml(CBTC, 'tacBTC', 16)), 'cBTC');
  assert.equal(logoOf(dapp._dayOneLogoHtml(CBTC, '', 16)), 'cBTC');
  for (const id of TETH_PILOTS) assert.equal(logoOf(dapp._dayOneLogoHtml(id, 'tETH', 16)), 'ETH');
});

test('every asset the deployments name (cETH, cBTC, cUSD, cTAC, TAC; the pool id and the Bitcoin id) earns its own brand and no other', () => {
  const BY = { cETH: 'eth', cBTC: 'cbtc', cUSD: 'cusd', cTAC: 'tac', TAC: 'tac' };
  let seen = 0;
  for (const [net, d] of Object.entries(CONFIDENTIAL_DEPLOYMENTS)) {
    for (const a of d.assets || []) {
      const brand = BY[a.ticker];
      for (const id of [a.assetId, a.bitcoinLink]) {
        if (!id) continue;
        if (!brand) { assert.equal(dapp._dayOneLogoHtml(id, a.ticker, 16), null, `${net} ${a.ticker} has no built-in logo`); continue; }
        seen++;
        assert.equal(logoOf(dapp._dayOneLogoHtml(id, 'ZZZ', 16)), BRAND_ALT[brand], `${net} ${a.ticker} ${String(id).slice(0, 10)}`);
      }
    }
  }
  assert.ok(seen >= 10, 'the deployments name the assets this was written against (' + seen + ')');
});

test('an id nobody named earns no logo, under any ticker that used to win one', () => {
  for (const id of NOBODY) for (const tk of SPOOF_TICKERS) {
    assert.equal(dapp._dayOneLogoHtml(id, tk, 16), null, `${tk} on ${id.slice(0, 6)}`);
    const drawn = dapp.assetImageFallback(id, tk, 16);
    assert.ok(!/alt="(TAC|cBTC|cUSD|ETH)"/.test(drawn), `${tk}: the real logo is not drawn`);
    assert.ok(!/tac-logo\.png|data:image\/svg/.test(drawn), `${tk}: no built-in image at all`);
    assert.match(drawn, new RegExp('>' + tk.slice(0, 2).toUpperCase() + '<'), `${tk}: the plain initials are`);
  }
});

test('the id wins over a ticker that says otherwise, and its spelling does not matter', () => {
  assert.equal(logoOf(dapp._dayOneLogoHtml(TAC, 'CBTC', 16)), 'TAC', 'the real TAC with a cBTC ticker is TAC');
  assert.equal(logoOf(dapp._dayOneLogoHtml(CBTC, 'TAC', 16)), 'cBTC', 'the real cBTC with a TAC ticker is cBTC');
  for (const form of [TAC, '0x' + TAC, TAC.toUpperCase(), '0x' + TAC.toUpperCase(), '0X' + TAC]) {
    assert.equal(logoOf(dapp._dayOneLogoHtml(form, 'x', 16)), form.startsWith('0X') ? null : 'TAC', form.slice(0, 8));
  }
  // a malformed id is no id at all, so it is read like a caller with none (by ticker; every real asset has a well-formed one, so a look-alike cannot use this)
  assert.equal(logoOf(dapp._dayOneLogoHtml(TAC.slice(0, 63), 'x', 16)), null);
});

test('a caller with no id to give is still read by its ticker, as before', () => {
  for (const [tk, alt] of [['TAC', 'TAC'], ['ctac', 'TAC'], ['cBTC', 'cBTC'], ['tacBTC', 'cBTC'], ['BTC', 'cBTC'], ['cUSD', 'cUSD'], ['USD', 'cUSD'], ['cETH', 'ETH'], ['tETH', 'ETH']]) {
    for (const none of ['', null, undefined]) assert.equal(logoOf(dapp._dayOneLogoHtml(none, tk, 16)), alt, `${tk} / ${none}`);
  }
  assert.equal(dapp._dayOneLogoHtml('', 'DOGE', 16), null);
  assert.match(dapp.assetImageFallback('', 'DOGE', 16), />DO</);
});
