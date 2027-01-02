// The Tornado move (dapp/starfish/wallet/tornado.js) in jsdom, over doubles of the wallet, the node, the relay and the withdrawal: notes are taken before signing in, several move in one
// press, each to a box of its own, and a box whose withdrawal may still land is never forgotten or handed out again.
//   node tests/starfish-tornado-move.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { JSDOM } = await import('./_jsdom.mjs');
const { window } = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
Object.assign(globalThis, { document: window.document, localStorage: window.localStorage });
const every = globalThis.setInterval;
globalThis.setInterval = (f, ms) => { const t = every(f, ms); t.unref?.(); return t; };

const E = 10n ** 18n, w64 = (x) => BigInt(x).toString(16).padStart(64, '0');
const POOLS = [['0.1', 1], ['1', 2], ['10', 3]].map(([a, i]) => ({ denomination: BigInt(Math.round(Number(a) * 10)) * E / 10n, address: `0x${String(i).repeat(40)}` }));
const note = (amount, c) => `tornado-eth-${amount}-1-0x${c.repeat(124)}`;
let T, bundlerAsk;   // this test's world; what the page answers when the private route to the bundler fails
const flow = {
  spent: async (_p, h) => T.spent.has(h),
  warmPool: async ({ pool }) => { T.warmed.push(pool.address); },
  withdrawSponsored: async ({ noteText, recipient, confirm, onStep }) => {
    T.withdrawals.push({ noteText, recipient });
    onStep({ step: 'prove' });
    if (!(await confirm({ fee: T.fee, denomination: E }))) throw new Error('Cancelled. Nothing was sent.');
    const f = T.fail?.shift?.();
    if (f) { if (f.wait) onStep({ step: 'wait' }); throw new Error(f.message); }
    onStep({ step: 'wait' });
    if (T.slow) { T.peak = Math.max(T.peak || 0, ++T.out || (T.out = 1)); await new Promise((r) => setTimeout(r, 40)); T.out--; }
    T.box.set(recipient, { code: '0x', bal: E });
  },
};
const stubs = {
  keccak_256: (x) => x, bytesToHex: (x) => String(x), hexToBytes: (x) => x, walletRpcFetch: () => null, bundlerFetch: (o) => { bundlerAsk = o?.ask; return null; }, poolHistory: () => null,
  jsonRpc: () => async () => { throw new Error('unused'); },
  V2_CONTRACTS: { chain: '0x' + '1a'.repeat(20), boxes: '0x' + '4a'.repeat(20) }, feeShown: () => T.sfFee, formatValue: (u, d) => String(+(Number(u) / 1e8).toFixed(d)), readV2Fee: async () => ({ assets: [{ asset: 1 }] }),
  relayQuote: async () => { if (T.relayDown) throw new Error('The relay is not answering right now.'); return { relay: '0x' + '66'.repeat(20), tip: 10n ** 14n }; },
  relaySubmit: async () => { throw Object.assign(new Error('The relay answered: busy. Press again in a minute.'), { definite: true, busy: true }); }, injectCss: () => {}, askYes: async (t) => { T.asked.push(t); return !!T.yes; },
  parseNoteString: (t) => { const m = /^tornado-eth-([\d.]+)-(\d+)-0x([0-9a-f]{124})$/.exec(t); if (!m) throw new Error('bad'); return { chainId: Number(m[2]), amount: m[1], nullifierHash: m[3][0] }; },
  FIXED_POOLS: { 1: POOLS }, makeFlow: () => flow, newSession: () => ({}), describeNote: (x) => x, workerProver: () => { T.provers++; return { close() {} }; },
  MAX_FEE_PERCENT: 3n, readFallbackGasPrice: async () => ({ maxFeePerGas: 1n }), worstCaseFee: () => T.gas || 10n ** 14n,
  earnControl: () => document.createElement('div'), claimControl: () => document.createElement('div'), linkBox: async () => {},
  completeEthBox: async ({ address, maxFee, submit }) => { if (T.hold) { T.holding = true; await T.hold; } if (T.busy > 0) { T.busy--; await submit('0x', {}); } T.maxFee = maxFee; T.completed.push(address); T.box.set(address, { code: '0x60', bal: 0n }); },
};
globalThis.__tornadoStubs = stubs;
const src = readFileSync(new URL('../dapp/starfish/wallet/tornado.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const M = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(stubs).join(', ')} } = globalThis.__tornadoStubs;\n${src}`).toString('base64'));
globalThis.__tacitV2 = { tornadoRpc: async (m, p) => {
  if (m === 'eth_getCode') return T.box.get(p[0])?.code || '0x';
  if (m === 'eth_getBalance') return '0x' + (T.box.get(p[0])?.bal || 0n).toString(16);
  if (m === 'eth_blockNumber') return '0x' + (26_650_000).toString(16);
  if (m === 'eth_getLogs') { T.logs++; return (T.made || []).map(({ box, units, block = 26_600_000 }, i) => ({ blockNumber: '0x' + block.toString(16), data: '0x' + w64(i + 1) + w64(units) + w64(7) + w64(box) })); }
  if (m === 'eth_call') return '0x' + (p[0].data.startsWith('0x6cc6a48c') ? w64(T.cap) : p[0].data.startsWith('0x1808eeb8') && T.pending ? w64(1) : w64(0));
  throw new Error(m);
} };
const box = (i) => '0x' + (0x20 + i).toString(16).repeat(20);
const wallet = { shortAddress: async () => 'acct', boxAt: async (i) => box(i - M.TORNADO_BASE) };
const world = (o = {}) => { localStorage.clear(); T = { spent: new Set(), warmed: [], withdrawals: [], completed: [], asked: [], box: new Map(), logs: 0, provers: 0, fee: 10n ** 14n, sfFee: 10n ** 4n, cap: 10n ** 12n, w: wallet, ...o }; };
const mount = () => { const root = document.createElement('div'); document.body.append(root); const m = M.mountTornado(root, { wallet: () => T.w, address: () => '0x' + '99'.repeat(20), provider: () => null, connect: () => { T.connects = (T.connects || 0) + 1; } }); return { root, m }; };
const until = async (f, what) => { const end = Date.now() + 5000; while (Date.now() < end) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } throw new Error(`never: ${what}`); };
const paste = (root, t) => { const i = root.querySelector('input[name="note"]'); i.value = t; i.dispatchEvent(new window.Event('input', { bubbles: true })); };
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const go = (root) => [...root.querySelectorAll('button.sfm-go')].at(-1);
let n = 0;
const check = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };

await check('signed out: a note is taken, its pool is warmed, and the button opens the wallet; the note is still there after signing in', async () => {
  world({ w: null });
  const { root, m } = mount();
  paste(root, note('1', 'a'));
  assert.equal(root.querySelectorAll('.sft-note').length, 1);
  assert.equal(root.querySelector('input[name="note"]').value, '');
  await until(() => T.warmed.includes(POOLS[1].address), 'the pool to be warmed');
  go(root).click();
  assert.equal(T.connects, 1);
  T.w = wallet; await m.look(true);
  assert.match(go(root).textContent, /Move 1 ETH to Starfish/);
  root.remove();
});
await check('several notes pasted as one run of text move in one press, each to a box of its own', async () => {
  world();
  const { root } = mount();
  paste(root, note('1', 'a') + note('0.1', 'b') + '\n' + note('1', 'c'));
  assert.equal(root.querySelectorAll('.sft-note').length, 3);
  await until(() => /You get, private/.test(text(root)), 'the costs');
  assert.match(go(root).textContent, /Move 2\.1 ETH/);
  go(root).click();
  await until(() => T.completed.length === 3, 'three completions');
  assert.equal(new Set(T.withdrawals.map((x) => x.recipient)).size, 3);
  assert.deepEqual([...T.completed].sort(), T.withdrawals.map((x) => x.recipient).sort());
  await until(() => /Moved\./.test(text(root)), 'the end');
  assert.deepEqual(M.readRecs('acct'), []);
  assert.equal(T.asked.length, 0);
  root.remove();
});
await check('a note that was already withdrawn is marked and left out', async () => {
  world({ spent: new Set(['a']) });
  const { root } = mount();
  paste(root, note('1', 'a') + ' ' + note('1', 'b'));
  await until(() => /Already withdrawn/.test(text(root)), 'the mark');
  assert.match(go(root).textContent, /Move 1 ETH/);
  root.remove();
});
await check('a withdrawal that may still land keeps its box, which no other note is given, and is completed when it lands', async () => {
  world({ fail: [{ wait: true, message: 'Not confirmed yet. The withdrawal may still go through (operation 0x1); check the pool before trying again.' }] });
  const { root, m } = mount();
  paste(root, note('1', 'a') + ' ' + note('1', 'b'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => T.completed.length === 1 && !m.state.busy, 'the second note');
  const [first, second] = T.withdrawals.map((x) => x.recipient);
  assert.notEqual(first, second);
  assert.deepEqual(M.readRecs('acct').map((r) => box(r.n)), [first]);
  assert.match(text(root), /carries on by itself/);
  T.box.set(first, { code: '0x', bal: E });
  m.state.autoAt = 0;
  await until(() => { m.look(true); return T.completed.includes(first); }, 'the late box');
  root.remove();
});
await check('a withdrawal that was refused leaves the note in the list and forgets the box', async () => {
  world({ fail: [{ message: 'The bundler did not accept the withdrawal: no. Nothing was sent.' }] });
  const { root, m } = mount();
  paste(root, note('1', 'a'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => T.withdrawals.length && !m.state.busy, 'the refusal');
  assert.deepEqual(M.readRecs('acct'), []);
  assert.equal(root.querySelectorAll('.sft-note').length, 1);
  assert.match(text(root), /Nothing was sent/);
  root.remove();
});
await check('nothing is withdrawn when the relay is down or Starfish has no room', async () => {
  for (const [o, re] of [[{ relayDown: true }, /untouched/], [{ cap: 10n ** 7n }, /has room for/]]) {
    world(o);
    const { root, m } = mount();
    paste(root, note('1', 'a'));
    await until(() => !go(root).disabled, 'ready');
    go(root).click();
    await until(() => re.test(text(root)) && !m.state.busy, String(re));
    assert.equal(T.withdrawals.length, 0);
    root.remove();
  }
});
await check('a fee far over what was shown is asked about, and a no sends nothing', async () => {
  world({ fee: 10n ** 16n });
  const { root, m } = mount();
  paste(root, note('1', 'a'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => T.asked.length === 1 && !m.state.busy, 'the question');
  assert.equal(T.box.size, 0);
  root.remove();
});
await check('a Starfish fee over a twentieth of the note is agreed to before the note is spent, and carried to the completion', async () => {
  for (const yes of [false, true]) {
    world({ sfFee: 10n ** 7n, yes });   // 0.1 ETH of a 1 ETH note
    const { root, m } = mount();
    paste(root, note('1', 'a'));
    await until(() => !go(root).disabled, 'ready');
    go(root).click();
    await until(() => T.asked.length === 1 && !m.state.busy, 'the question');
    assert.equal(T.withdrawals.length, yes ? 1 : 0);
    if (yes) { assert.equal(T.completed.length, 1); assert.equal(T.maxFee, 15n * 10n ** 6n); }
    root.remove();
  }
});
await check('a move begun before this version (one box on record) is picked up', async () => {
  world();
  localStorage.setItem('tacit-starfish-tornado-v1:acct', JSON.stringify({ n: 0, at: Date.now() }));
  T.box.set(box(0), { code: '0x', bal: E });
  const { root } = mount();
  await until(() => T.completed.includes(box(0)), 'the completion');
  root.remove();
});
await check('what a deposit did not use is told apart from ETH that waits for a move: it is folded away, never moved by itself, and the move is complete', async () => {
  world({ made: [{ box: box(0), units: 10n ** 8n }, { box: box(1), units: 10n ** 8n }] });
  localStorage.setItem('tacit-starfish-tornado-v1:acct', JSON.stringify({ boxes: [{ n: 0, at: Date.now() }] }));   // the page was closed before it saw the end
  T.box.set(box(0), { code: '0x60', bal: 25n * E / 10_000n });   // 1 ETH went in, 0.0025 came back
  T.box.set(box(1), { code: '0x60', bal: E });                   // and here a whole deposit was sent back: that does wait for a move
  const { root, m } = mount();
  await until(() => /0\.0025 ETH unused from your move/.test(text(root)), 'the change');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(T.completed.length, 0);
  assert.deepEqual(M.readRecs('acct'), []);
  assert.equal((text(root).match(/ETH in your box/g) || []).length, 1);
  assert.match(text(root), /1 ETH in your box/);
  assert.match(root.querySelector('details[data-k=change]').textContent, /Add it to Starfish/);   // a cost of 0.0002 ETH
  assert.equal(m.state.used.length, 2);
  root.remove();
});
await check('deposits waiting for a block are said to be on their way with no amount of their own: the balance above says what arrives', async () => {
  world({ made: [{ box: box(0), units: 9_944_355n }], pending: true });
  T.box.set(box(0), { code: '0x01', bal: 0n });
  const { root } = mount();
  await until(() => /Your ETH is on its way in/.test(text(root)), 'the tile');
  assert.doesNotMatch(text(root), /0\.09\d* ETH/);
  root.remove();
});
await check('the estimate counts what comes back: the canary of 2026-12-31 (0.1 ETH note, 0.098669 arrived) is within a tenth of a percent of the note', async () => {
  // its figures: 0.0998587 reached the box, the relay took 0.00008333, the fee was 0.00086 ETH
  world({ sfFee: 86_200n });
  const { root, m } = mount();
  await until(() => m.state.quote && m.state.gas, 'the prices');
  m.state.quote = { relay: '0x', tip: 83_326_031_335_830n }; m.state.gas = 141_303_968_664_170n;
  paste(root, note('0.1', 'a'));
  const got = Number(/about ([\d.]+) ETH/.exec(root.querySelector('.sft-sum').textContent)[1]);
  assert.ok(Math.abs(got - 0.098669) < 0.0001, String(got));
  assert.match(root.querySelector('.sft-sum').textContent, /back to your box afterabout 0\.0002 ETH/);
  root.remove();
});
await check('a relay that is busy: the ETH is said to be safe and to be tried again by itself, and it is', async () => {
  world({ busy: 1 });
  const { root, m } = mount();
  paste(root, note('1', 'a'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => /The relay is busy/.test(text(root)) && !m.state.busy, 'the wait');
  assert.match(text(root), /tries again by itself/);
  assert.doesNotMatch(text(root), /Needs a look|press again/i);
  assert.equal(M.readRecs('acct').length, 1);
  m.state.autoAt = 0;
  await until(() => { m.look(true); return T.completed.length === 1; }, 'the second try');
  await until(() => !m.state.run.length && /Moved\./.test(text(root)), 'the end');
  root.remove();
});
await check('a withdrawal reaches its bundler through the private route or not at all: a direct send is never offered', async () => {
  assert.equal(await bundlerAsk?.('Send the withdrawal to the bundler directly?'), false);
  const page = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(/connect-src[^;]*/.exec(page)[0], /pimlico|candide/, 'the page could not reach one directly either');
});
await check('each try the page makes by itself that fails doubles the wait before the next', async () => {
  world({ busy: 1e6 });
  const { root, m } = mount();
  paste(root, note('1', 'a'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => /The relay is busy/.test(text(root)) && !m.state.busy && !m.state.looking, 'the wait');
  const waits = [];
  for (let i = 0; i < 5; i++) {
    waits.push(m.state.autoWait / 1000); const left = T.busy; m.state.autoAt = Date.now() - m.state.autoWait - 1;
    m.look(true);
    await until(() => T.busy < left && !m.state.busy && !m.state.looking, 'the next try');
  }
  assert.deepEqual(waits, [90, 180, 360, 720, 900]);
  root.remove();
});
await check('ETH sent out of its box to an Ethereum address is not moved into Starfish behind that, and never called moved there', async () => {
  const out = [];
  world({ busy: 1e6, yes: true, w: { ...wallet, reclaimBox: async (i, _a, to) => { out.push([i - M.TORNADO_BASE, to]); return { txHash: '0x1' }; } } });
  const { root, m } = mount();
  paste(root, note('1', 'a'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => root.querySelector('input[name="to0"]') && !m.state.busy && !m.state.looking, 'the box tile');
  root.querySelector('input[name="to0"]').value = '0x' + 'e1'.repeat(20);
  [...root.querySelectorAll('button')].find((b) => b.textContent === 'Send it there').click();
  await until(() => out.length && !m.state.busy, 'the send');
  assert.deepEqual(out, [[0, '0x' + 'e1'.repeat(20)]]);
  assert.deepEqual(M.readRecs('acct'), []);
  T.busy = 0; m.state.autoAt = 0;   // the relay is free again, and the send is not mined yet
  for (let i = 0; i < 3; i++) { await m.look(true); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(T.completed.length, 0);
  T.box.set(box(0), { code: '0x60', bal: 0n });
  await m.look(true); await until(() => !m.state.looking, 'the look');
  assert.doesNotMatch(text(root), /Moved/);
  root.remove();
});
await check('a browser that keeps nothing: two notes moved together still get a box each', async () => {
  world({ slow: true });
  const real = window.Storage.prototype.setItem;
  window.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    const { root, m } = mount();
    paste(root, note('1', 'a') + note('1', 'b'));
    await until(() => !go(root).disabled, 'ready');
    go(root).click();
    await until(() => T.completed.length === 2 && !m.state.busy, 'both');
    assert.equal(new Set(T.withdrawals.map((x) => x.recipient)).size, 2);
    assert.deepEqual(M.readRecs('acct'), []);
    root.remove();
  } finally { window.Storage.prototype.setItem = real; }
});
await check('another account opened while a box is completed keeps its own box, and is not told that its ETH was moved', async () => {
  world();
  let end; const real = stubs.completeEthBox;
  T.box.set(box(0), { code: '0x', bal: E });
  localStorage.setItem('tacit-starfish-tornado-v1:acct', JSON.stringify({ boxes: [{ n: 0, at: Date.now() }] }));
  localStorage.setItem('tacit-starfish-tornado-v1:two', JSON.stringify({ boxes: [{ n: 0, at: Date.now() }] }));
  T.hold = new Promise((ok) => { end = ok; });
  const { root, m } = mount();
  await until(() => T.holding, 'the completion');
  T.w = { ...wallet, shortAddress: async () => 'two', boxAt: async (i) => box(9 + i - M.TORNADO_BASE) };
  await until(() => !m.state.looking, 'idle'); await m.look(true);
  end(); await until(() => !m.state.busy, 'the end');
  assert.deepEqual(M.readRecs('acct'), []);
  assert.deepEqual(M.readRecs('two').map((r) => r.n), [0]);
  assert.equal(m.state.done, false);
  root.remove();
});
await check('spaced out: offered for several notes, the second waits its turn and can be sent at once or left untouched', async () => {
  for (const way of ['go', 'stop', 'time']) {
    world();
    globalThis.__tacitV2.tornadoGap = way === 'time' ? [30, 60] : [6e5, 6e5];
    const { root, m } = mount();
    paste(root, note('1', 'a'));
    assert.equal(root.querySelector('input[name=spread]'), null);
    paste(root, note('1', 'b') + note('1', 'c'));
    root.querySelector('input[name=spread]').click();
    await until(() => !go(root).disabled, 'ready');
    go(root).click();
    if (way !== 'time') {
      await until(() => /Leaves in about 10 min/.test(text(root)) && T.completed.length === 1, 'the wait');
      assert.equal(T.withdrawals.length, 1);
      [...root.querySelectorAll('.sft-gap button')][way === 'go' ? 0 : 1].click();
    }
    await until(() => !m.state.busy, 'the end');
    assert.equal(T.withdrawals.length, way === 'stop' ? 1 : 3);
    assert.equal(root.querySelectorAll('.sft-note').length, way === 'stop' ? 2 : 0);
    assert.equal(M.readRecs('acct').length, 0);
    root.remove();
  }
  delete globalThis.__tacitV2.tornadoGap;
});
await check('a page opened again after the block took the deposit in says the move is over, for a day, and not while new notes are listed', async () => {
  // (the test above has read the deposits up to the head: these come after)
  for (const [block, over] of [[26_649_990, true], [26_649_990 - 7300, false]]) {
    world({ made: [{ box: box(over ? 3 : 4), units: 77n + BigInt(block), block }] });
    T.box.set(box(over ? 3 : 4), { code: '0x01', bal: 0n });
    const { root, m } = mount();
    await until(() => m.state.lookedAt, 'the read');
    assert.equal(/Moved\. Your ETH is private/.test(text(root)), over);
    paste(root, note('1', 'a'));
    assert.doesNotMatch(text(root), /Moved\./);
    root.remove();
  }
});
await check('the next note is proved while the one before it confirms, never beside its proof; each still gets a box of its own and all are completed', async () => {
  world({ slow: true });
  const { root, m } = mount();
  paste(root, note('1', 'a') + note('1', 'b') + note('1', 'c'));
  await until(() => !go(root).disabled, 'ready');
  go(root).click();
  await until(() => T.completed.length === 3 && !m.state.busy, 'three completions');
  assert.ok(T.peak > 1, `only ${T.peak} on its way at once`);
  assert.equal(new Set(T.withdrawals.map((x) => x.recipient)).size, 3);
  assert.deepEqual(M.readRecs('acct'), []);
  assert.equal(m.state.run.length, 0);
  root.remove();
});
await check('gas too high for a small note is said before the press; the larger notes go first, and the small ones are not each made to wait it out', async () => {
  world({ gas: 4n * E / 1000n, fail: [null, { message: 'Gas is high right now: the fee could come to over 3% of the note. Nothing was sent; try again in a few minutes.' }] });
  const { root, m } = mount();
  paste(root, note('0.1', 'a') + note('0.1', 'b') + note('1', 'c'));
  await until(() => /Gas is high for a 0\.1 ETH note right now/.test(text(root)), 'the warning');
  go(root).click();
  await until(() => T.completed.length === 1 && !m.state.busy, 'the large one');
  assert.match(T.withdrawals[0].noteText, /eth-1-/);
  assert.equal(T.withdrawals.length, 2);   // the second small note is not tried
  assert.equal((text(root).match(/Not moved/g) || []).length, 2);
  assert.equal(root.querySelectorAll('.sft-note').length, 2);
  assert.deepEqual(M.readRecs('acct'), []);
  root.remove();
});
await check('laid out in steps (/tornado/): each part is drawn in its own place, a whole move runs, and the page is told where it stands', async () => {
  world();
  const root = document.createElement('div'), places = {}, seen = [];
  for (const k of ['notes', 'move', 'state']) { places[k] = document.createElement('div'); root.append(places[k]); }
  const mark = document.createElement('h2'); root.prepend(mark); document.body.append(root);
  const m = M.mountTornado(root, { places, wallet: () => T.w, address: () => '0x' + '99'.repeat(20), provider: () => null, connect: () => {}, landed: () => {}, painted: (x) => seen.push(x.facts()) });
  paste(root, note('1', 'a') + note('0.1', 'b'));
  assert.equal(places.notes.querySelectorAll('.sft-note').length, 2);
  await until(() => /You get, private/.test(text(places.move)) && !go(places.move).disabled, 'the costs in their step');
  assert.match(go(places.move).textContent, /Move 1\.1 ETH/);
  assert.equal(places.notes.querySelector('.sfm-go'), null);
  assert.equal(seen.at(-1).notes, 2); assert.equal(seen.at(-1).total, 11n * E / 10n);
  go(places.move).click();
  await until(() => T.completed.length === 2 && !m.state.busy, 'two completions');
  await until(() => /Moved\./.test(text(places.state)), 'the end in its step');
  assert.ok(seen.some((f) => f.moving) && seen.at(-1).done && !seen.at(-1).moving && !seen.at(-1).stuck && !seen.at(-1).notes);
  assert.equal(mark.parentNode, root);   // what the page drew itself is left alone
  root.remove();
});
console.log(`${n} checks passed`);
process.exit(0);
