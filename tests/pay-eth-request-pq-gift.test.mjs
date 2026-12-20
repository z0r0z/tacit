// /pay/eth/: a request link's post-quantum key, and a gift link's seed.
//   - a send seals to the address's own key when it names one; the link's key is used only for an address that names none (a bp1… pool
//     address), and a link whose key is not the address's is refused
//   - a gift link's 64-hex seed leaves the address bar as soon as it is read, on every path (an unknown chain, a gift already running)
//   node --test tests/pay-eth-request-pq-gift.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const eth = readFileSync(new URL('../dapp/pay/eth/index.html', import.meta.url), 'utf8');
const grab = (re, what) => { const m = re.exec(eth); assert.ok(m, `/pay/eth/ defines ${what}`); return m[0]; };
const khHexSrc = grab(/^const khHex = .*$/m, 'khHex'), pqForSrc = grab(/^function pqFor\(res, linkKh\) \{[\s\S]*?\n\}/m, 'pqFor');
const bytesToHex = (b) => Buffer.from(b).toString('hex');
const pqFor = new Function('bytesToHex', `${khHexSrc}\n${pqForSrc}\nreturn pqFor;`)(bytesToHex);

const A = Uint8Array.from({ length: 32 }, (_, i) => i), B = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

test('the address names a key: the send seals to it, and a link naming the same key changes nothing', () => {
  const r = { bp: 'bp1x', kemHash: A };
  assert.equal(pqFor(r, null), r);
  assert.equal(pqFor(r, Uint8Array.from(A)), r);
  assert.equal(pqFor({ bp: 'bp1x', kemHash: '0x' + bytesToHex(A) }, Uint8Array.from(A)).kemHash, '0x' + bytesToHex(A), 'hex and bytes compare alike');
});

test('a link naming another key than the address is refused', () => {
  assert.throws(() => pqFor({ bp: 'bp1x', kemHash: A }, B), /does not match the address/);
});

test('an address naming no key (bp1…): the link’s key is used, as the payee’s own link carries it', () => {
  const out = pqFor({ bp: 'bp1x' }, B);
  assert.equal(out.kemHash, B);
  assert.equal(out.bp, 'bp1x');
  assert.deepEqual(pqFor({ bp: 'bp1x' }, null), { bp: 'bp1x' });
});

test('both pay paths seal through pqFor, never the link’s key over the address’s', () => {
  assert.ok(/pqSend\(ofReq \? pqFor\(r, req\.kemHash\) : r,/.test(eth), 'Pay privately');
  assert.ok(/const pqTo = pqFor\(res, r\.kemHash\);[\s\S]{0,600}pqSend\(pqTo,/.test(eth), 'Pay from a wallet');
  assert.ok(!/kemHash: r\.kemHash \|\| res\.kemHash/.test(eth) && !/\{ \.\.\.r, kemHash: req\.kemHash \}/.test(eth), 'the link’s key no longer wins');
});

test('a gift seed is wiped from the address bar before any early return, and a later gift is held in memory', () => {
  const body = grab(/^function applyHash\(given = null\) \{[\s\S]*?\n\}/m, 'applyHash');
  const wipe = body.indexOf("if (giftSeed) { if (GIFT.busy) GIFT.later = h; if (given == null) try { history.replaceState(null, '', location.pathname); } catch {} }");
  assert.ok(wipe > 0, 'wiped where the seed is read');
  const firstReturn = body.search(/\breturn\b/g);
  const afterEmpty = body.indexOf('return', body.indexOf('if (!h) return;') + 16);
  assert.ok(wipe < afterEmpty && firstReturn < wipe, 'only the empty-hash return comes before it');
  assert.ok(/const later = GIFT\.later;\s*GIFT\.later = null;\s*if \(later\) \{ applyHash\(later\); renderApp\(\); \}/.test(eth), 'the held gift opens once the running one ends');
});
