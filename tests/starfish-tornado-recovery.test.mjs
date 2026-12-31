// Offline UI regressions. Start after a withdrawal was requested. No notes,
// signatures, proving or real RPC. A mined deposit alone is not private credit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const src = readFileSync(new URL('../dapp/starfish/wallet/tornado.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const eth = 10n ** 18n;
const word = n => BigInt(n).toString(16).padStart(64, '0');
const box = n => '0x' + word(n + 1).slice(-40);
const key = 'tacit-starfish-tornado-v1:acct';
const success = /Moved\. Your ETH is private in Starfish/;
const holding = /1 ETH in your box/;
const pending = /Your ETH is on its way in/;
const moduleSource = `export function create(env) {
  const { document, localStorage, globalThis, setInterval, injectCss, keccak_256, hexToBytes, bytesToHex,
    V2_CONTRACTS, formatValue, readV2Fee, feeShown, relayQuote, readFallbackGasPrice, worstCaseFee,
    earnControl, claimControl, workerProver, askYes, completeEthBox } = env;
  ${src.replace(/^export /gm, '')}
  return { mountTornado, TORNADO_BASE };
}`;
const { create } = await import('data:text/javascript;base64,' + Buffer.from(moduleSource).toString('base64'));

async function open(t, { earlyInbox = false, reserved = [], blocked = false, boxes = [], logged = false, waits = true, unavailable = false } = {}) {
  const { window } = new JSDOM('<body><div></div></body>', { url: 'https://example.test/', pretendToBeVisual: true });
  const { document, localStorage } = window;
  const root = document.querySelector('div');
  const state = { boxes: new Map(boxes), logged, waits, unavailable, calls: [], pendingReads: 0, head: 26750504, scans: [], errors: [] };
  if (reserved.length) localStorage.setItem(key, JSON.stringify({ boxes: reserved.map(n => ({ n, at: Date.now() })) }));
  const rpc = async (method, args) => {
    const b = state.boxes.get(args[0]);
    if (method === 'eth_getBalance') return '0x' + (b?.balance ?? 0n).toString(16);
    if (method === 'eth_getCode') return b?.created ? '0x60' : '0x';
    if (method === 'eth_blockNumber') return '0x' + state.head.toString(16);
    if (method === 'eth_getLogs') {
      if (state.unavailable) throw new Error('history temporarily unavailable');
      const height = 26750503n;
      if (!state.logged || BigInt(args[0].fromBlock) > height || (args[0].toBlock !== 'latest' && BigInt(args[0].toBlock) < height)) return [];
      return (state.bodies || [7]).map(body => ({ blockNumber: '0x' + height.toString(16), data: '0x' + [1, 100000000, body, box(0)].map(word).join('') }));
    }
    if (method === 'eth_call') {
      const selector = args[0].data.slice(0, 10);
      if (selector === '0x1808eeb8') {
        state.pendingReads++;
        if (state.malformed) return '0x';
        if (state.bodies) return '0x' + word(args[0].data.includes(word(state.waitingBody || 999)) ? 1 : 0);
        return '0x' + word(state.waits ? 1 : 0);
      }
      if (selector === '0x6cc6a48c') return '0x' + word(10n ** 12n);
      if (['0x72245946', '0x8e9f8087'].includes(selector)) return '0x' + word(0);
    }
    state.errors.push(method);
    throw new Error('unexpected read ' + method);
  };
  // Scope the doubles and the module's deposit cache to one simulated page.
  const env = {
    document, localStorage: blocked ? { getItem() { throw new Error('blocked'); } } : localStorage,
    globalThis: { __tacitV2: { tornadoRpc: rpc } }, setInterval: () => {}, injectCss() {},
    keccak_256: x => x, hexToBytes: x => x, bytesToHex: x => x,
    V2_CONTRACTS: { chain: box(900), boxes: box(901) }, formatValue: u => String(Number(u) / 1e8),
    readV2Fee: async () => ({}), feeShown: () => 0, relayQuote: async () => ({ tip: 1n }),
    readFallbackGasPrice: async () => ({ maxFeePerGas: 1n }), worstCaseFee: () => 1n,
    earnControl() {}, claimControl() {}, workerProver: () => ({}), askYes: async () => false,
    completeEthBox: async ({ address }) => {
      state.calls.push(address);
      state.boxes.set(address, { created: true, balance: 0n });
      if (state.lost) throw new Error('relay reply lost');
      return { pending: { reclaim: { amount: '100000000', body: '0x' + word(7) } }, receipt: { status: 'waiting' } };
    },
  };
  t.after(() => { window.close(); assert.deepEqual(state.errors, []); });
  const mod = create(env);
  const wallet = { depositSeen: async body => { state.scans.push(body); if (state.delay) await state.delay; if (state.scanFailed) throw new Error("scan offline"); return body === state.credit; }, shortAddress: async () => 'acct', boxAt: async i => box(i - mod.TORNADO_BASE) };
  const m = mod.mountTornado(root, { wallet: () => wallet, address: () => null });
  async function idle() {
    for (let i = 0; i < 50; i++) {
      await new Promise(resolve => setImmediate(resolve));
      if (!m.state.looking && !m.state.busy) return;
    }
    assert.fail('panel did not settle');
  }
  if (earlyInbox) [...root.querySelectorAll('button')].find(b => b.textContent.includes("Withdraw from Tornado’s own site")).click();
  await idle();
  return { state, root, idle, look: m.look, poll: async () => { await m.look(); await idle(); }, text: () => root.textContent, refresh: async () => { await m.look(true); await idle(); } };
}

const funded = { balance: eth, created: false };
const emptied = { balance: 0n, created: true };

test('an uncertain withdrawal stays under observation and completes only its own box', async t => {
  const page = await open(t, { reserved: [0] });
  assert.deepEqual(page.state.calls, []);
  assert.doesNotMatch(page.text(), success);
  page.state.boxes.set(box(0), funded);
  page.state.logged = true;
  await page.refresh();
  await page.refresh();
  assert.deepEqual(page.state.calls, [box(0)]);
  assert.match(page.text(), pending);
  assert.doesNotMatch(page.text(), success);
});

for (const blocked of [false, true]) {
  test('funded box is recoverable without automatic submission with ' + (blocked ? 'blocked' : 'empty') + ' storage', async t => {
    const page = await open(t, { blocked, boxes: [[box(0), funded]] });
    assert.match(page.text(), holding);
    assert.match(page.text(), /Move into Starfish/);
    assert.doesNotMatch(page.text(), success);
    assert.deepEqual(page.state.calls, []);
  });
}

test('a box funded after the initial empty scan is discoverable without a local reservation', async t => {
  const page = await open(t);
  assert.doesNotMatch(page.text(), holding);
  page.state.boxes.set(box(0), funded);
  await page.refresh();
  assert.deepEqual(page.state.calls, []);
  assert.match(page.text(), holding);
});

test('waiting receipt and delayed deposit logs must not announce private credit', async t => {
  const page = await open(t, { reserved: [0], boxes: [[box(0), funded]] });
  assert.deepEqual(page.state.calls, [box(0)]);
  const beforeLogs = page.text();
  page.state.logged = true;
  await page.refresh();
  assert.ok(page.state.pendingReads > 0);
  assert.match(page.text(), pending);
  assert.doesNotMatch(page.text(), success);
  assert.doesNotMatch(beforeLogs, success);
});

test('a pending deposit and another funded box remain distinct', async t => {
  const page = await open(t, { logged: true, boxes: [[box(0), emptied], [box(1), funded]] });
  assert.match(page.text(), pending);
  assert.match(page.text(), holding);
  assert.doesNotMatch(page.text(), success);
  assert.deepEqual(page.state.calls, []);
});

test('a returned deposit reappears even when its box was previously empty', async t => {
  const page = await open(t, { logged: true, reserved: [0], boxes: [[box(0), emptied]] });
  assert.match(page.text(), pending);
  // A stale, over-cap or frozen deposit can return immediately. Exercise the next timer tick.
  page.state.waits = false;
  page.state.boxes.set(box(0), { created: true, balance: eth });
  await page.poll();
  assert.ok(page.state.pendingReads >= 2);
  assert.doesNotMatch(page.text(), pending);
  assert.deepEqual(page.state.calls, []);
  assert.match(page.text(), holding);
  assert.doesNotMatch(page.text(), success);
});

test('a full return is visible when opening a fresh page without local records', async t => {
  const page = await open(t, { logged: true, waits: false, boxes: [[box(0), { created: true, balance: eth }]] });
  assert.ok(page.state.pendingReads > 0);
  assert.match(page.text(), holding);
  assert.doesNotMatch(page.text(), success);
  assert.deepEqual(page.state.calls, []);
});

test('an unavailable deposit history after relay submission must not announce credit', async t => {
  const page = await open(t, { unavailable: true, reserved: [0], boxes: [[box(0), funded]] });
  assert.deepEqual(page.state.calls, [box(0)]);
  const duringFailure = page.text();
  assert.match(duringFailure, /Having trouble reading/);
  Object.assign(page.state, { unavailable: false, logged: true });
  await page.refresh();
  assert.match(page.text(), pending);
  assert.doesNotMatch(page.text(), success);
  assert.doesNotMatch(duringFailure, success);
});

test('only the scanned deposit body confirms credit after pending clears', async t => {
  const page = await open(t, { logged: true, reserved: [0], boxes: [[box(0), funded]] });
  assert.match(page.text(), pending);
  page.state.waits = false;
  page.state.head += 21;
  page.state.credit = '0x' + word(8);
  await page.refresh();
  assert.doesNotMatch(page.text(), success);
  assert.deepEqual(page.state.scans, ['0x' + word(7)]);
  page.state.credit = '0x' + word(7);
  await page.refresh();
  assert.match(page.text(), success);
  assert.deepEqual(page.state.calls, [box(0)]);
});

test('blocked storage: an inbox opened from the panel still discovers a late transfer', async t => {
  const page = await open(t, { blocked: true });
  const button = [...page.root.querySelectorAll('button')].find(b => b.textContent.includes("Withdraw from Tornado’s own site"));
  assert.ok(button);
  button.click();
  await page.idle();
  assert.equal(page.root.querySelector('code').textContent, box(0));
  assert.doesNotMatch(page.text(), /moves in by itself/);
  page.state.boxes.set(box(0), funded);
  await page.poll();
  assert.match(page.text(), holding);
  assert.deepEqual(page.state.calls, []);
});

test('a deposit returned after seven days is available for manual recovery', async t => {
  const page = await open(t, { logged: true, reserved: [0], boxes: [[box(0), emptied]] });
  assert.match(page.text(), pending);
  page.state.head += 50500;
  page.state.waits = false;
  page.state.boxes.set(box(0), { created: true, balance: eth });
  await page.refresh();
  assert.match(page.text(), holding);
  assert.doesNotMatch(page.text(), success);
  assert.deepEqual(page.state.calls, []);
});

test('a fresh page follows a pending deposit through wallet inclusion without submitting', async t => {
  const page = await open(t, { logged: true, boxes: [[box(0), emptied]] });
  assert.match(page.text(), pending);
  page.state.waits = false;
  await page.poll();
  assert.doesNotMatch(page.text(), success);
  page.state.credit = '0x' + word(7);
  await page.poll();
  assert.match(page.text(), success);
  assert.deepEqual(page.state.calls, []);
});

test('a returned deposit with a stale reservation is not submitted again', async t => {
  const page = await open(t, { logged: true, waits: false, reserved: [0], boxes: [[box(0), { created: true, balance: eth }]] });
  assert.match(page.text(), holding);
  assert.deepEqual(page.state.calls, []);
  assert.doesNotMatch(page.text(), success);
});

test('unused inbox reservation does not mask a separate credited deposit', async t => {
  const page = await open(t, { reserved: [0, 1], boxes: [[box(0), funded]] });
  page.state.credit = '0x' + word(7);
  await page.refresh();
  assert.match(page.text(), /Moved\. Confirmed deposits/);
  assert.deepEqual(page.state.calls, [box(0)]);
});

test('a known body can be credited even when its log missed the overlap window', async t => {
  const page = await open(t, { reserved: [0], boxes: [[box(0), funded]] });
  page.state.head += 30;
  await page.refresh();
  assert.doesNotMatch(page.text(), success);
  page.state.logged = true;
  page.state.credit = '0x' + word(7);
  await page.refresh();
  assert.equal(page.state.pendingReads, 0);
  assert.match(page.text(), success);
  page.state.boxes.set(box(0), { created: true, balance: eth * 25n / 10000n });
  await page.refresh();
  assert.match(page.text(), success);
  assert.match(page.text(), /0\.0025 ETH unused/);
  assert.doesNotMatch(page.text(), /ETH in your box/);
  page.state.boxes.set(box(0), { created: true, balance: eth });
  await page.refresh();
  assert.match(page.text(), holding);
  assert.doesNotMatch(page.text(), success);
  assert.deepEqual(page.state.calls, [box(0)]);
});

test('after a refund and lost relay response, follow the new pending body in the same box', async t => {
  const page = await open(t, { logged: true, reserved: [0], boxes: [[box(0), emptied]] });
  assert.match(page.text(), pending);
  page.state.waits = false;
  page.state.boxes.set(box(0), { created: true, balance: eth });
  await page.refresh();
  assert.match(page.text(), holding);
  Object.assign(page.state, { bodies: [7, 8], waitingBody: 8, lost: true });
  page.root.querySelector('button.sfm-go').click();
  await page.idle();
  assert.deepEqual(page.state.calls, [box(0)]);
  assert.match(page.text(), pending);
  page.state.waitingBody = null;
  page.state.credit = '0x' + word(7);
  await page.refresh();
  assert.doesNotMatch(page.text(), success);
  assert.equal(page.state.scans.at(-1), '0x' + word(8));
  page.state.credit = '0x' + word(8);
  await page.refresh();
  assert.match(page.text(), success);
});

test('a malformed pending answer cannot confirm a deposit', async t => {
  const page = await open(t, { logged: true, reserved: [0], boxes: [[box(0), emptied]] });
  Object.assign(page.state, { malformed: true, credit: '0x' + word(7) });
  await page.refresh();
  assert.match(page.text(), /Having trouble reading/);
  assert.doesNotMatch(page.text(), success);
});

test('a scan failure does not block another reserved box funded later', async t => {
  const page = await open(t, { reserved: [0, 1], boxes: [[box(0), emptied]], logged: true });
  Object.assign(page.state, { waits: false, scanFailed: true });
  page.state.boxes.set(box(1), funded);
  await page.refresh();
  assert.ok(page.state.scans.length);
  assert.deepEqual(page.state.calls, [box(1)]);
  assert.doesNotMatch(page.text(), success);
});

test('an inbox requested before the first account read survives a refresh without storage', async t => {
  const page = await open(t, { blocked: true, earlyInbox: true });
  await page.refresh();
  assert.equal(page.root.querySelector('code')?.textContent, box(0));
  page.state.boxes.set(box(0), funded);
  await page.poll();
  assert.match(page.text(), holding);
  assert.deepEqual(page.state.calls, []);
});

test('a pending wallet scan does not prevent a later poll completing a reserved box', async t => {
  const page = await open(t, { reserved: [0, 1], boxes: [[box(0), emptied]], logged: true });
  let release;
  page.state.delay = new Promise(resolve => { release = resolve; });
  page.state.waits = false;
  const slow = page.look(true);
  try {
    await page.idle();
    assert.equal(page.state.scans.length, 1);
    page.state.boxes.set(box(1), funded);
    const next = page.look(true);
    await page.idle();
    assert.deepEqual(page.state.calls, [box(1)]);
    release();
    await next;
  } finally { release(); await slow; }
  assert.doesNotMatch(page.text(), success);
});

for (const ambiguous of [false, true]) {
  test('lost reply after refund requires a unique fresh settled body, ambiguous=' + ambiguous, async t => {
    const page = await open(t, { logged: true, reserved: [0], boxes: [[box(0), emptied]] });
    page.state.waits = false;
    page.state.boxes.set(box(0), { created: true, balance: eth });
    await page.refresh();
    assert.match(page.text(), holding);
    Object.assign(page.state, { bodies: ambiguous ? [7, 8, 9] : [7, 8], lost: true, credit: '0x' + word(7) });
    page.root.querySelector('button.sfm-go').click();
    await page.idle();
    assert.doesNotMatch(page.text(), success);
    page.state.credit = '0x' + word(8);
    await page.refresh();
    if (ambiguous) assert.doesNotMatch(page.text(), success);
    else assert.match(page.text(), success);
    assert.deepEqual(page.state.calls, [box(0)]);
  });
}
