// The values a payment link carries are short, and one that is not is not a request. A link's fragment is never sent to a server and a browser takes one of megabytes, so a link can
// hand the page a name of tens of thousands of labels: looked up, it is hashed label by label and asked of the chain once for each ancestor, for as long as the tab is open (a reload
// keeps the fragment). /pay/ reads a link with parsePre (a handed-over send) and parseReq (a request); /pay/eth/ reads its own in the page's link handler.
//   node --test tests/pay-link-bounds.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url);
const hub = readFileSync(new URL('pay/index.html', DAPP), 'utf8'), eth = readFileSync(new URL('pay/eth/index.html', DAPP), 'utf8');
const pull = (name) => { const m = new RegExp(`^function ${name}\\(h\\) \\{[\\s\\S]*?\\n\\}`, 'm').exec(hub); assert.ok(m, `/pay/ defines ${name}`); return m[0]; };
let parsed = [];
const parseUnits = (t) => { parsed.push(t); return /^\d+(\.\d+)?$/.test(t) ? BigInt(Math.round(Number(t) * 1e8)) : null; };
const parsePre = new Function('parseUnits', `${pull('parsePre')}; return parsePre;`)(parseUnits);
const parseReq = new Function('parseUnits', `${pull('parseReq')}; return parseReq;`)(parseUnits);

const HASH = (pairs) => '#tac&' + Object.entries(pairs).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
const NAME = 'a.'.repeat(200_000) + 'eth';

test('a request link with a recipient or an amount longer than any real one is not a request, and its amount is never parsed', () => {
  parsed = [];
  assert.equal(parseReq(HASH({ pay: NAME })), null, 'a name of 200,000 labels');
  assert.equal(parseReq(HASH({ pay: 'x'.repeat(401) })), null, 'a recipient past 400 characters');
  assert.equal(parseReq(HASH({ pay: 'alice.eth', amount: '9'.repeat(2_000_000) })), null, 'an amount of two million digits');
  assert.equal(parseReq(HASH({ pay: 'alice.eth', amount: '1'.repeat(65) })), null, 'an amount past 64 characters');
  assert.deepEqual(parsed, [], 'no amount was handed to the parser');
});

test('a handed-over send is held to the same bounds', () => {
  parsed = [];
  assert.equal(parsePre(HASH({ to: NAME })), null);
  assert.equal(parsePre(HASH({ to: 'alice.eth', amount: '9'.repeat(2_000_000) })), null);
  assert.deepEqual(parsed, []);
});

test('a real link still reads: its recipient, its amount and its note', () => {
  const r = parseReq(HASH({ pay: 'alice.eth', amount: '0.5', for: 'lunch' }));
  assert.deepEqual({ mode: r.mode, to: r.to, amount: r.amount, note: r.note, bad: r.bad }, { mode: 'tac', to: 'alice.eth', amount: 50000000n, note: 'lunch', bad: false });
  const long = 'tacit1' + 'q'.repeat(300);          // a Tacit address is about 190 characters: well inside the bound
  assert.equal(parseReq(HASH({ pay: long })).to, long);
  assert.equal(parsePre(HASH({ to: 'alice.eth', amount: '2' })).to, 'alice.eth');
  assert.equal(parseReq(HASH({ pay: 'alice.eth', amount: 'abc' })).bad, true, 'an amount that is not one is still said to be bad, not dropped');
});

test('/pay/eth/ turns a link back at the same bounds, before the recipient is looked up', () => {
  assert.match(eth, /const bp = \(q\.get\('pay'\) \|\| ''\)\.trim\(\), amtText = \(q\.get\('amount'\) \|\| ''\)\.trim\(\);\s*\/\/[^\n]*\n\s*if \(bp\.length > 400 \|\| amtText\.length > 64\) return toast\(/);
  assert.match(eth, /parseUnits\(amtText\.replace\(/, 'and the amount it parses is the one that was checked');
});

test('the older pages that fill an amount from a link take one of up to 64 characters, as the front page does', () => {
  const page = (f) => readFileSync(new URL(f, DAPP), 'utf8');
  for (const f of ['trade/app.js', 'teth/app.js', 'cbtc/app.js']) {
    const s = page(f);
    assert.ok(!/if \(params\.get\('amount'\)(?: && S\.mode === 'get')?\) \{ S\.amt = params\.get\('amount'\)/.test(s), `${f} reads no amount unbounded`);
    assert.match(s, /params\.get\('amount'\)\.length <= 64/, `${f} bounds the amount`);
  }
  assert.match(page('trade/app.js'), /const amount = \(params\.get\('amount'\) \|\| ''\)\.length <= 64 \? params\.get\('amount'\) : null;/, 'and so does the trade page\'s handler for a link opened on it');
});
