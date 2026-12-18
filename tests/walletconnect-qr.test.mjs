import assert from 'node:assert/strict';
import test from 'node:test';
import { qrcode } from '../dapp/vendor/tacit-walletconnect.min.js';
import { encodePairingQr } from '../dapp/walletconnect.js';

const uri = `wc:${'1a'.repeat(32)}@2?relay-protocol=irn&symKey=${'2b'.repeat(32)}&expiryTimestamp=1796595000`;
const modules = (svg) => Number(svg.match(/viewBox="0 0 (\d+)/)?.[1]) / 4;

test('the logo only uses high-correction QR versions with a clear center', () => {
  for (const link of [uri, uri + '&metadata=' + 'abcd'.repeat(25)]) {
    const corrections = [];
    const encode = (version, correction) => {
      corrections.push(correction);
      return qrcode(version, correction);
    };
    const { qrSvg, showLogo } = encodePairingQr(encode, link, true);
    assert.equal(showLogo, true);
    assert.ok(modules(qrSvg) >= 73 && modules(qrSvg) <= 97);
    assert.ok(corrections.every((level) => level === 'H'));
  }
  assert.equal(modules(encodePairingQr(qrcode, uri, true).qrSvg), 73);
});

test('long links and unbranded callers use a plain medium-correction QR', () => {
  for (const size of [400, 1400]) {
    const link = uri + '&metadata=' + 'a'.repeat(size);
    const plain = encodePairingQr(qrcode, link, false);
    assert.equal(plain.showLogo, false);
    assert.ok(modules(plain.qrSvg) > 0);
    assert.deepEqual(encodePairingQr(qrcode, link, true), plain);
  }
  assert.equal(encodePairingQr(qrcode, uri, false).showLogo, false);
});
