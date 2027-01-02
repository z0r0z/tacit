// The connection drops and comes back (dapp/swap/card.js): the card says that it is the connection, and has a price again as soon as there is one, with nothing pressed, for a public swap and for
// "Swap privately". The real card in jsdom (tests/lib/swap-card.mjs) over a stand-in chain, and a stand-in for the private way (dapp/swap/hop.js).
//   node --test tests/swap-back-online.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { openCard, sleep, until, word } from './lib/swap-card.mjs';

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return s.startsWith('/swap/hop.js') ? { url: 'data:text/javascript,' + encodeURIComponent('export const makeHops = () => globalThis.__hops;'), format: 'module', shortCircuit: true } : next(s, c);
}`));
const ROUTE = '0x00000065e3e51af95d330fb6932ca3e87912c554', AMM = '0x00000000e36c7ec997cc59dcda9e03673b448119', ZROUTER = '0x000000000000fb114709235f1ccbffb925f600e4', ONE = 10n ** 18n;
let online = true, drops = 0, asked = 0;
const cut = () => { if (!online || drops > 0) { drops--; return true; } return false; };
globalThis.__hops = { rows: () => [], html: () => '', tick: async () => {}, warm: async () => {}, busy: () => false, goes: () => false, ready: async () => {}, fits: async () => null,
  quote: async (_from, units) => { asked++; if (cut()) throw Object.assign(new Error('The price could not be read just now. Try again in a minute.'), { again: true });
    return { depositFee: 40_000n, sendFee: 40_000n, bounty: 90_000n, floor: units * 2900n * 10n ** 10n, about: units * 2990n * 10n ** 10n }; } };
const p = await openCard({ url: 'https://tacit.finance/swap?from=ETH&to=cUSD', call: async (to, data) => {
  if (to === ROUTE) return '0x' + word(BigInt(AMM));
  if (to === AMM) return '0x' + word(BigInt('0x' + data.slice(10 + 64 * 3, 10 + 64 * 4)) * 3000n);
  if (to === ZROUTER) return '0x' + word(32) + word(1) + word(32) + word(32) + word(3000n * ONE);
  return data.startsWith('0x70a08231') ? '0x' + word(0) : null;
} });
const open = globalThis.fetch; globalThis.fetch = p.w.fetch = async (...a) => { if (cut()) throw new TypeError('Failed to fetch'); return open(...a); };
Object.defineProperty(p.w.navigator, 'onLine', { get: () => online, configurable: true });
const line = (up) => { online = up; p.w.dispatchEvent(new p.w.Event(up ? 'online' : 'offline')); };
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });
const { $, type, go } = p, out = () => ($('#out').classList.contains('busy') || $('#out').classList.contains('ph') ? '' : $('#out').textContent), timed = async (f, ms) => { const t = Date.now(); return (await until(f, ms)) ? Date.now() - t : Infinity; };

test('a public swap: what is said while there is no connection, and a price as soon as there is', async () => {
  p.card.load(new URLSearchParams('from=ETH&to=cUSD')); type('#amt', '1');
  assert.ok(await until(() => out() === '3,000'), $('#out').textContent);
  line(false); type('#amt', '2');
  assert.ok(await until(() => /^You are offline\. The price comes back with your connection\.$/.test(p.said().trim()), 20000), p.said());
  assert.equal(out(), '', 'and no figure of before is passed off as the price of now');
  await sleep(300); line(true);
  const ms = await timed(() => out() === '6,000', 6000); assert.ok(ms < 2000, `${ms} ms after the connection came back`); assert.equal(p.said().trim(), '');
});
test('a line that still drops what is sent in its first moments is asked again within seconds, not at the next turn of the clock', async () => {
  line(false); type('#amt', '3'); assert.ok(await until(() => /You are offline/.test(p.said()), 20000), p.said());
  drops = 1e9; line(true); assert.ok(await until(() => /^Could not read the price just now/.test(p.said().trim()), 20000), p.said()); drops = 0;
  const ms = await timed(() => out() === '9,000', 12000); assert.ok(ms < 9000, `${ms} ms`);
});
test('"Swap privately": the same, and its price is read again by itself too', async () => {
  p.card.load(new URLSearchParams('from=ETH&to=USDC&private=swap')); assert.ok(await until(() => $('#hop-on')?.getAttribute('aria-checked') === 'true'));
  const says = () => $('#hop-line')?.textContent || ''; type('#amt', '1'); assert.ok(await until(() => /^About /.test(says())), says());
  line(false); type('#amt', '2'); assert.ok(await until(() => /^You are offline\. The price comes back with your connection\.$/.test(says()), 15000), says());
  const was = asked; await sleep(1500); assert.equal(asked, was, 'three tries, then it waits');
  line(true); const ms = await timed(() => /^About /.test(says()), 6000); assert.ok(ms < 1500, `${ms} ms after the connection came back`);
  assert.equal(p.sent.length, 0);
});
