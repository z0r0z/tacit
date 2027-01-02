// The TAC move as the page runs it by itself (dapp/starfish/wallet/move.js): what it does when nobody is there to answer, when the box was sent elsewhere, when the account
// changes half way, when a read or the browser's storage fails, and when the relay never got what was handed to it. The real panel runs in jsdom over doubles of the
// wallet, the node and the relay.
//   node tests/starfish-move-page.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const { window } = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://tacit.finance/starfish/wallet/', pretendToBeVisual: true });
const asked = []; let yes = true;
Object.assign(globalThis, { document: window.document, localStorage: window.localStorage, confirm: (t) => { asked.push(t); return yes; } });
const every = globalThis.setInterval;
globalThis.setInterval = (f, ms) => { const t = every(f, ms); t.unref?.(); return t; };   // the panel's poll must not hold the process open

const E18 = 10n ** 18n, w64 = (x) => BigInt(x).toString(16).padStart(64, '0'), word = (x) => '0x' + w64(x);
const node = { head: 0n, windows: [], logs: [], down: false };
globalThis.__moveStubs = {
  keccak_256: () => new Uint8Array(32), bytesToHex: () => 'ab'.repeat(32), hexToBytes: () => new Uint8Array(),
  apiFetch: () => () => Promise.reject(new Error('unused')), walletRpcFetch: () => 'held',
  jsonRpc: () => async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + node.head.toString(16);
    if (m === 'eth_getLogs') { node.windows.push(BigInt(p[0].fromBlock)); if (node.down) throw new Error('no answer'); return node.logs; }
    return '0x';
  },
  V2_CONTRACTS: { chain: '0x' + '1a'.repeat(20), boxes: '0x' + '4a'.repeat(20) }, feeShown: () => 0n, formatValue: (u) => String(Number(u) / 1e8), parseUnits: (t) => BigInt(Math.round(Number(t) * 1e8)),
  readV2Fee: async () => null, rememberBox: () => {}, tacRoom: async () => ({ room: 10n ** 30n }), earnControl: () => document.createElement('div'),
};
const src = readFileSync(new URL('../dapp/starfish/wallet/move.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const M = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__moveStubs).join(', ')} } = globalThis.__moveStubs;\n${src}`).toString('base64'));

const quote = (tip) => async () => ({ ok: true, json: async () => ({ ready: tip != null, relay: '0x' + '66'.repeat(20), tip: String(tip ?? 0) }) });
const box = (i) => '0x' + (0x20 + i).toString(16).repeat(20);
const chain = new Map(), at = (a) => chain.get(a) || { code: '0x', bal: 0n };
const account = (short, over = {}) => ({ shortAddress: async () => short, boxAt: async (i) => box(i - M.MOVE_BASE + (short === 'one' ? 0 : 20)), completeBox: async () => ({}), reclaimBox: async () => ({ txHash: '0x1' }), ...over });
let w;
const env = {
  wallet: () => w, connect() {}, address: () => '0x' + '99'.repeat(20), getLogs: async () => [],
  read: async (_to, data) => (data.startsWith('0x70a08231') ? word(at('0x' + data.slice(-40)).bal) : data.startsWith('0x1808eeb8') ? word(1) : word(0)),
  rpc: async (m, p) => (m === 'eth_getCode' ? at(p[0]).code : '0x'),
};
const key = (short) => `tacit-starfish-move-v1:${short}`, rec = (short) => JSON.parse(localStorage.getItem(key(short)));
const begun = (short, n, tip = E18) => localStorage.setItem(key(short), JSON.stringify({ n, units: '50000000000', tip: String(tip), fee: '0', auto: true, src: 'chain', at: Date.now() }));
const tick = (ms = 20) => new Promise((ok) => setTimeout(ok, ms));
const until = async (f, what) => { const end = Date.now() + 5000; while (Date.now() < end) { const v = f(); if (v) return v; await tick(5); } throw new Error(`never: ${what}`); };
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const press = (root, t) => [...root.querySelectorAll('button')].find((b) => b.textContent === t).click();
const idle = (m) => until(() => !m.state.busy && !m.state.looking, 'idle');
const look = async (m) => { await idle(m); await m.look(); await tick(); await idle(m); };
const mount = (e = env) => { const root = document.createElement('div'); document.body.append(root); return { root, m: M.mountMove(root, e) }; };
let n = 0;
async function check(name, f) {
  localStorage.clear(); chain.clear(); asked.length = 0; yes = true; w = account('one');
  globalThis.__tacitV2 = { movePollMs: 3_600_000, moveFetch: quote(E18) };
  await f(); document.body.replaceChildren(); n++; console.log(`ok - ${name}`);
}

await check('TAC sent out of its box to an Ethereum address is not moved into Starfish behind that, and never called moved there', async () => {
  const done = [], out = [];
  w = account('one', { completeBox: async (i) => { done.push(i); return {}; }, reclaimBox: async (_i, _a, to) => { out.push(to); return { txHash: '0x1' }; } });
  begun('one', 0); chain.set(box(0), { code: '0x', bal: 500n * E18 });
  globalThis.__tacitV2.moveFetch = quote(null);   // the relay takes nothing when the TAC arrives
  const { root, m } = mount();
  await until(() => root.querySelector('input[name="to0"]') && !m.state.busy, 'the arrived tile');
  root.querySelector('input[name="to0"]').value = '0x' + 'e1'.repeat(20);
  press(root, 'Send it there');
  await until(() => out.length, 'the send'); await idle(m);
  assert.equal(rec('one'), null);
  globalThis.__tacitV2.moveFetch = quote(E18); m.state.autoAt = 0;
  await look(m);   // the send is not mined yet, and the relay is back
  assert.equal(done.length, 0);
  chain.set(box(0), { code: '0x60', bal: 0n });
  m.state.scanned = false; await look(m);
  assert.doesNotMatch(text(root), /Moved/);
});

await check('a move that goes on by itself asks nothing: it says what has changed and waits for a press, and the press asks', async () => {
  const done = []; w = account('one', { completeBox: async (i) => { done.push(i); return {}; } });
  begun('one', 0, E18 / 2n); chain.set(box(0), { code: '0x', bal: 500n * E18 });   // half a TAC was agreed, the relay asks one
  const { root, m } = mount();
  await until(() => /Gas has risen/.test(text(root)), 'the sentence'); await idle(m);
  assert.match(text(root), /Gas has risen: the relay now takes 1 TAC\. Your TAC waits in your box: press Move into Starfish to go on\./);
  for (let i = 0; i < 3; i++) { m.state.autoAt = 0; await look(m); }
  assert.deepEqual([asked.length, done.length], [0, 0]);
  assert.ok(rec('one'), 'the move is still on record');
  press(root, 'Move into Starfish');
  await until(() => done.length, 'the completion'); await idle(m);
  assert.equal(asked.length, 1);
  assert.equal(rec('one'), null);
});

await check('each automatic try that fails doubles the wait before the next, up to a quarter of an hour; a press starts over', async () => {
  w = account('one', { completeBox: async () => { throw new Error('The relay answered: busy.'); } });
  begun('one', 0); chain.set(box(0), { code: '0x', bal: 500n * E18 });
  const { root, m } = mount(), waits = [];
  await until(() => /busy/.test(text(root)), 'the first try'); await idle(m);
  for (let i = 0; i < 5; i++) { waits.push(m.state.autoWait / 1000); m.state.autoAt = Date.now() - m.state.autoWait - 1; await look(m); }
  assert.deepEqual(waits, [180, 360, 720, 900, 900]);
  press(root, 'Move into Starfish'); await tick(); await idle(m);
  assert.equal(m.state.autoWait, 90_000);
});

await check('another account opened while a completion waits for Ethereum keeps its own move', async () => {
  let end; w = account('one', { completeBox: () => new Promise((ok) => { end = ok; }) });
  begun('one', 0); begun('two', 3); chain.set(box(0), { code: '0x', bal: 500n * E18 });
  const { m } = mount();
  await until(() => end, 'the completion');
  w = account('two'); await until(() => !m.state.looking, 'idle'); await m.look();
  end({}); await idle(m);
  assert.equal(rec('one'), null);
  assert.equal(rec('two').n, 3);
  assert.equal(m.state.done, false, 'the other account is not told that its TAC was moved');
});

await check('"Change the amount" after the payment was sent: the TAC that arrives is still found', async () => {
  begun('one', 0);
  const { root, m } = mount();
  await until(() => root.querySelector('.sfm-link'), 'the waiting tile'); await idle(m);
  press(root, 'Change the amount');
  assert.match(text(root), /Where is your TAC/);
  chain.set(box(0), { code: '0x', bal: 500n * E18 });
  await look(m);
  assert.match(text(root), /500 TAC arrived/);
});

await check('the deposits are read from the launch once, then only what is new; a read that fails neither stops the move nor calls it taken in', async () => {
  const { getLogs, ...bare } = env, done = [];
  w = account('one', { completeBox: async (i) => { done.push(i); chain.set(box(0), { code: '0x60', bal: 0n }); return {}; } });
  chain.set(box(1), { code: '0x60', bal: 0n });   // a move finished earlier, so the deposits are asked about
  begun('one', 0); chain.set(box(0), { code: '0x', bal: 500n * E18 });
  node.head = 26_645_808n + 200_000n; node.down = true;
  const { root, m } = mount(bare);
  await until(() => done.length, 'the move, with the deposits unread'); await idle(m); await look(m);
  assert.doesNotMatch(text(root), /Moved/, 'not said before the deposits could be read');
  node.down = false; node.windows.length = 0;
  await look(m);
  const whole = node.windows.length;
  assert.ok(whole > 20, `from the launch: ${whole} windows`);
  assert.match(text(root), /Moved/);
  node.head += 100n; node.windows.length = 0;
  // a deposit of this box, seen in the newest window, waits for a block: it is kept although the next read starts after it
  node.logs = [{ data: '0x' + w64(7) + w64(50_000_000_000n) + w64(1) + w64(box(0)) }];
  await look(m);
  assert.deepEqual([node.windows.length, node.windows[0] > node.head - 200n], [1, true]);
  assert.match(text(root), /500 TAC/);
  node.logs = []; node.head += 5000n; await look(m);
  assert.match(text(root), /500 TAC/);
});

await check('a browser that keeps nothing still shows where to send the TAC, for as long as the page is open', async () => {
  const real = window.Storage.prototype.setItem;
  window.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    const { root, m } = mount();
    await until(() => root.querySelector('.sfm-amt'), 'the form'); await idle(m);
    const i = root.querySelector('.sfm-amt'); i.value = '500'; i.dispatchEvent(new window.Event('input', { bubbles: true }));
    press(root, 'Move to Starfish');
    await until(() => root.querySelector('.sfm-tile code')?.textContent === box(0), 'the box and its link');
    await look(m); await look(m);
    assert.equal(root.querySelector('.sfm-tile code')?.textContent, box(0));
    press(root, 'Change the amount'); await look(m);
    assert.equal(root.querySelector('.sfm-tile code'), null, 'let go of, it stays let go of');
  } finally { window.Storage.prototype.setItem = real; }
});

// ── what is handed to the relay ──
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
async function hand(post, status = () => reply(404, { error: 'no such completion' })) {
  let posts = 0, asks = 0;
  globalThis.__tacitV2 = { moveFetch: async (_url, init) => (init?.method === 'POST' ? post(++posts) : status(++asks)) };
  const r = await M.relaySubmit('0xabcd', { pollMs: 5, waitMs: 400, againMs: 20 }).then((hash) => ({ hash }), (e) => ({ error: e }));
  return { ...r, posts };
}
await check('a completion the relay never got is handed over again, and then said not to have reached it', async () => {
  for (const lost of [() => { throw new Error('the private route is not answering'); }, () => reply(502, { error: 'could not finish' })]) {
    const r = await hand(lost);
    assert.equal(r.posts, 4);
    assert.match(r.error.message, /The relay could not be reached\. Your funds are in your box/);
    assert.deepEqual([!!r.error.definite, !!r.error.ambiguous], [true, false]);
  }
  const back = await hand((i) => { if (i < 3) throw new Error('down'); return reply(200, { state: 'mined', txHash: '0xbeef' }); });
  assert.deepEqual([back.hash, back.posts], ['0xbeef', 3]);
});
await check('one the relay has is not handed over twice, however long it takes', async () => {
  const taken = await hand(() => reply(200, { state: 'sent' }), (i) => (i < 3 ? reply(200, { state: 'sent' }) : reply(404, {})));
  assert.equal(taken.posts, 1);
  assert.equal(taken.error.ambiguous, true);
  const answerLost = await hand(() => { throw new Error('down'); }, () => reply(200, { state: 'sent' }));
  assert.equal(answerLost.posts, 1);
  const silent = await hand(() => { throw new Error('down'); }, () => { throw new Error('down'); });
  assert.deepEqual([silent.posts, silent.error.ambiguous], [1, true], 'no answer at all is not "never heard of it"');
});
console.log(`${n} checks passed`);
process.exit(0);
