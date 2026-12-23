// The Join and Leave panel (dapp/spx/tide-lp-ui.js) drawn in jsdom over a fake chain and a fake wallet: what it shows signed out and signed in, the quote it sets, the
// bounds it passes on, what it refuses, and that every read goes through the chain reader it is given (the page's private route).
//   node tests/spx-tide-lp-ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as L from '../dapp/spx/tide-lp.js';
import * as deps from '../dapp/vendor/tacit-deps.min.js';

const dom = new JSDOM('<!doctype html><html data-page="spx"><body><div id="root"></div></body></html>', { url: 'https://tacit.finance/spx/' });
Object.assign(globalThis, { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const sel = L.selectorsWith(deps.keccak_256);
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const ME = '0x' + '5a'.repeat(20);

// the chain, answering the reads the panel makes, and noting each
const reads = [];
let failWith = null;   // set to an error: the quote read then fails with it
const wethFirst = (d) => BigInt(d.weth) < BigInt(d.slots[1].token);
const chain = {
  rpc: async (m, p) => { reads.push([m]); if (m === 'eth_getCode') return '0x6001'; if (m === 'eth_call') return '0x' + word(1); throw new Error('unexpected ' + m); },
  read: async (to, data) => {
    const s = data.slice(2, 10); reads.push(['read', to, s]);
    if (s === sel.quoteInV2) { if (failWith) throw failWith; return '0x' + word(5_000_000_000n); }
    if (s === sel.lpPerUnit) return '0x' + word(1_000_000n);
    if (s === sel.quoteOut) return '0x' + word(2n * 10n ** 18n);
    if (s === sel.boxCodeHash) return '0x' + '11'.repeat(32);
    if (s === sel.boxOf) return '0x' + word(0xabcdef);   // overwritten below by the real worked-out box
    if (s === sel.getReserves) return '0x' + word(2000n * 10n ** 18n) + word(10n ** 15n) + word(0);
    if (s === sel.totalSupply) return '0x' + word(3n * 10n ** 17n);
    throw new Error('unexpected read ' + s);
  },
};
// a box the node names as the page worked it out: answer boxOf with the same CREATE2
const baseRead = chain.read;
chain.read = async (to, data) => {
  if (data.slice(2, 10) === sel.boxOf) {
    const e = data.slice(10), t = { kind: Number(BigInt('0x' + e.slice(0, 64))), recipient: '0x' + e.slice(88, 128), minOut: BigInt('0x' + e.slice(128, 192)), deadline: BigInt('0x' + e.slice(192, 256)), salt: '0x' + e.slice(256, 320), tip: 0n, settler: '0x' + e.slice(408, 448) };
    reads.push(['read', to, sel.boxOf]);
    return '0x' + word(BigInt(L.boxOfLocal(t, { exitBoxes: to, codeHash: '0x' + '11'.repeat(32), keccak: deps.keccak_256 })));
  }
  return baseRead(to, data);
};
const calls = { deposit: [], send: [] };
const wallet = {
  balances: async () => ({ 1: '300000000000', 2: '0', 3: '0', 4: '0' }),
  sendable: async () => ({ send: 1000n }),
  exitPays: async (id, v) => v - 1n,
  zapDeposit: async (id, units, o) => { calls.deposit.push([id, units, o]); return { ok: true }; },
  send: async (id, units, to, o) => { calls.send.push([id, units, to, o]); return {}; },
};
globalThis.__tacitTide = { deployment: {}, chain, walletFactory: { forRoot: () => wallet } };
globalThis.confirm = () => true;
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith };
const tideSrc = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const T = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n` + tideSrc).toString('base64'));
globalThis.__ui = { ...T, selectors: async () => sel, deps, L };
const uiSrc = readFileSync(new URL('../dapp/spx/tide-lp-ui.js', import.meta.url), 'utf8')
  .replace(/^import \{ ([^}]*) \} from '\/spx\/tide\.js[^']*';\n/m, 'const { $1 } = globalThis.__ui;\n')
  .replace(/^import \{ ([^}]*) \} from '\/spx\/tide-lp\.js[^']*';\n/m, 'const { $1 } = globalThis.__ui.L;\n')
  .replace("import('/vendor/tacit-deps.min.js')", 'Promise.resolve(globalThis.__ui.deps)');
const UI = await import('data:text/javascript;base64,' + Buffer.from(uiSrc).toString('base64'));

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 12; i++) await sleep(60); };
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const btn = (root, label) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const type = (input, v) => { input.value = v; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };

let signed = false, hasRoot = false;
const host = { pub: () => (signed ? 'pubkey0123456789abcdef' : null), root: () => (hasRoot ? new Uint8Array(32) : null), canResign: () => false, resign: async () => {}, address: () => (signed ? ME : null), provider: () => null, signIn: () => { signed = true; hasRoot = true; } };
const root = document.getElementById('root');
const m = UI.mountTideLp(root, host);

await check('signed out: the pitch and a sign-in button, no balance and no numbers made up', async () => {
  await tick();
  const t = text(root);
  assert.match(t, /JOIN THE TIDE/); assert.ok(btn(root, 'SIGN IN TO JOIN OR LEAVE')); assert.ok(!/YOUR SPX\/ETH POSITION/.test(t));
  assert.equal(btn(root, 'JOIN THE TIDE POOL').disabled, true);
  assert.ok(root.classList.contains('tide-lp'));
  assert.match(t, /SPX/); assert.ok(!/PEPE|BOLD|TAC/.test(t.replace(/TACIT/gi, '')), 'only SPX/ETH is advertised');
});
await check('signed in: the private position, as LP and as what it is worth at the pair\'s reserves', async () => {
  signed = true; hasRoot = true; m.refresh(); await tick();
  const t = text(root);
  assert.match(t, /YOUR SPX\/ETH POSITION, PRIVATE/); assert.match(t, /≈ 0\.3 LP|≈ 0\.3000 LP/); assert.match(t, /10,000,000 SPX/); assert.match(t, /2,000 ETH|2000 ETH|2,000\.0 ETH|2,000 ETH/);
});
await check('typing an amount shows the zap\'s own quote less the 0.3% limit, and JOIN passes that bound to the wallet', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  type(input, '1'); await sleep(500); await tick();
  const t = text(root);
  assert.match(t, /YOU GET, AT LEAST/); assert.match(t, /price limit 0\.3%/); assert.match(t, /change comes back to your wallet/);
  const b = btn(root, 'JOIN THE TIDE POOL'); assert.equal(b.disabled, false);
  b.click(); await tick();
  assert.equal(calls.deposit.length, 1);
  const [id, units, o] = calls.deposit[0];
  assert.equal(id, 1); assert.equal(units, 4985n, '5,000,000,000 quoted, 0.3% under, in units of 1e6');
  assert.equal(o.pay.kind, 'eth'); assert.equal(o.pay.amount, 10n ** 18n);
  assert.match(text(root), /Joined/);
});
await check('paying in SPX takes the token\'s own decimals, and the approval is explained', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  root.querySelector('input[name="tl-pay"][value="token"]').checked = true; root.querySelector('input[name="tl-pay"][value="token"]').dispatchEvent(new dom.window.Event('change'));
  type(input, '1000.5'); await sleep(500); await tick();
  btn(root, 'JOIN THE TIDE POOL').click(); await tick();
  const [, , o] = calls.deposit.at(-1);
  assert.equal(o.pay.kind, 'token'); assert.equal(o.pay.amount, 100_050_000_000n); assert.equal(o.pay.via, 'permit2'); assert.match(o.more, /exactly this amount for Permit2/);
  type(input, '1.123456789'); await sleep(500); await tick();
  assert.equal(btn(root, 'JOIN THE TIDE POOL').disabled, true, 'more places than SPX has: no quote, no button');
});
await check('LEAVE: the plan names the least and the settler, the box is the one worked out here, and TAKE IT OUT sends the private exit to it', async () => {
  btn(root, 'LEAVE').click(); await tick(); await tick();
  const t = text(root);
  assert.match(t, /YOU GET, AT LEAST/); assert.match(t, /limit 0\.3% under the pool's own quote/); assert.match(t, /settled by 0x5a5a…5a5a/);
  const go = btn(root, 'TAKE IT OUT'); assert.equal(go.disabled, false);
  go.click(); await tick();
  assert.equal(calls.send.length, 1);
  const [id, units, to] = calls.send[0];
  assert.equal(id, 1); assert.equal(units, 1000n); assert.match(to, /^0x[0-9a-f]{40}$/);
  const recs = L.readExits('pubkey0123456789abcdef', globalThis.localStorage);
  assert.equal(recs.length, 1); assert.equal(recs[0].box, to); assert.equal(L.exitTerms(recs[0]).settler, ME);
  assert.ok(btn(root, 'SETTLE'), 'the exit waits to be settled');
});
await check('a dead-end payout address is refused with no button, and nothing is sent', async () => {
  const to = root.querySelector('input[aria-label^="Pay out to"]');
  for (const bad of [L.slotsOf(T.TIDE)[1].pair, T.TIDE.weth, T.TIDE.chain, '0x' + '0'.repeat(40)]) {
    type(to, bad); await sleep(500); await tick();
    assert.match(text(root), /lost/, bad); assert.equal(btn(root, 'TAKE IT OUT').disabled, true);
  }
  assert.equal(calls.send.length, 1);
  type(to, ''); await sleep(500); await tick();
  assert.equal(btn(root, 'TAKE IT OUT').disabled, false);
});
await check('a failing Ethereum read is told in plain words: never a status, a parse error, a node name or raw JSON', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  const raw = [new Error('http 503'), new SyntaxError('Unexpected token \'<\', "<html>clou"... is not valid JSON'), new Error('header not found'), new TypeError('Failed to fetch'),
    new Error('{"code":-32000,"message":"execution reverted","data":"0x08c379a0000000000000000000000000000000000000000000000000000000000000002"}'), new Error('rpc eth_call: 0x08c379a0 reverted')];
  let k = 0;
  for (const err of raw) {
    failWith = err; type(input, `0.${++k}`); await sleep(500); await tick();
    const t = text(root);
    assert.ok(!/http|Unexpected|<html|header not found|Failed to fetch|[{}]|0x[0-9a-f]{6}|execution reverted|rpc |SyntaxError|TypeError/i.test(t), `raw text shown for ${err.message}: ${t.slice(0, 200)}`);
    assert.match(t, /could not be read|Try again/, `no plain words for ${err.message}`);
  }
  failWith = null; type(input, '1'); await sleep(500); await tick();
  assert.match(text(root), /YOU GET, AT LEAST/, 'the quote comes back once Ethereum answers');
});
await check('every read the panel made went through the chain reader it was given', () => {
  assert.ok(reads.length > 8);
  assert.ok(reads.every((r) => ['read', 'eth_call', 'eth_getCode'].includes(r[0])));
});
console.log(`${n} passed`);
process.exit(0);
