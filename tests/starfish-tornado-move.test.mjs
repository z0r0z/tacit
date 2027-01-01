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
import { register } from 'node:module';
// the page's modules import each other by site path ("/x.js?cb="); this maps those to dapp/
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));

const { makeFlow, formatEther } = await import('../dapp/fixed-pool-flow.js');
const { FIXED_POOLS, parseNoteString } = await import('../dapp/fixed-pool-notes.js');
const POOLS = FIXED_POOLS[1];
const note = (amount, c) => `tornado-eth-${amount}-1-0x${c.repeat(124)}`;
let T;   // this test's world
const flow = {
  spent: async (_p, h) => T.checking ?? T.spent.has(h),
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
  keccak_256: (x) => x, bytesToHex: (x) => String(x), hexToBytes: (x) => x, walletRpcFetch: () => null, bundlerFetch: () => null, poolHistory: () => null,
  jsonRpc: () => async () => { throw new Error('unused'); },
  V2_CONTRACTS: { chain: '0x' + '1a'.repeat(20), boxes: '0x' + '4a'.repeat(20) }, feeShown: () => T.sfFee, formatValue: (u, d) => String(+(Number(u) / 1e8).toFixed(d)), readV2Fee: async () => ({ assets: [{ asset: 1 }] }),
  relayQuote: async () => { if (T.relayDown) throw new Error('The relay is not answering right now.'); return { relay: '0x' + '66'.repeat(20), tip: 10n ** 14n }; },
  relaySubmit: async () => { throw Object.assign(new Error('The relay answered: busy. Press again in a minute.'), { definite: true, busy: true }); }, injectCss: () => {}, askYes: async (t) => { T.asked.push(t); return !!T.yes; },
  parseNoteString, FIXED_POOLS, formatEther,
  makeFlow: (options) => T.realSpent ? { ...flow, spent: makeFlow(options).spent } : flow, newSession: () => ({}), describeNote: (x) => x, workerProver: () => { T.provers++; return { close() {} }; },
  MAX_FEE_PERCENT: 3n, readFallbackGasPrice: async () => ({ maxFeePerGas: 1n }), worstCaseFee: () => T.gas || 10n ** 14n,
  earnControl: () => document.createElement('div'), claimControl: () => document.createElement('div'), linkBox: async () => {},
  completeEthBox: async ({ address, maxFee, submit }) => { if (T.busy > 0) { T.busy--; await submit('0x', {}); } T.maxFee = maxFee; T.completed.push(address); T.box.set(address, { code: '0x60', bal: 0n }); },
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

const upload = (root, file) => {
  const input = root.querySelector('input[name=backup]');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new window.Event('change'));
};
await check('backup import matches withdrawal denominations and accepts adjacent notes without rounding', async () => {
  const good = ['0.01', '0.1', '1', '10', '100'].map((a) => note(a, 'a'));
  assert.deepEqual(M.notesIn(good.join('')), good);
  for (const t of good) assert.equal(formatEther(M.noteWei(t)), parseNoteString(t).amount);
  for (const amount of ['1.0', '1..2', '1.00001', '01', '0.5', '0']) assert.throws(() => M.noteWei(note(amount, 'a')));
  const t = good[2];
  for (const bad of [t.slice(0, -1), t + 'f', t + 'z', t.replace('-1-0x', '-5-0x'), t.replace('eth', 'dai')]) {
    assert.deepEqual(M.notesIn(bad), []);
  }
});
await check('mixed JSON, paste and CSV count duplicates across sources and keep skipped entries out of totals', async () => {
  world();
  const { root, m } = mount();
  const a = note('1', 'a'), b = note('10', 'b');
  upload(root, { text: async () => JSON.stringify([a, note('1', 'A'), b, note('1.0', 'c'), a.slice(0, -3), b.replace('eth', 'dai')]) });
  await until(() => /Move 11 ETH/.test(text(root)), 'mixed import');
  assert.match(text(root), /Added: 2\. Duplicates: 1\. Unsupported or incomplete: 3/);
  paste(root, note('1', 'A'));
  assert.match(text(root), /Added: 0\. Duplicates: 1/);
  paste(root, note('1..2', 'c'));
  assert.match(text(root), /No supported note/);
  upload(root, { text: async () => [a, b].join(',') });
  await until(() => /Duplicates: 2/.test(text(root)), 'csv');
  assert.equal(m.state.notes.length, 2);
  assert.ok(!root.outerHTML.includes(a) && !JSON.stringify(localStorage).includes(a));
  root.remove();
});
await check('read failures, oversized files, empty files and unsupported entries have distinct outcomes', async () => {
  world();
  const { root } = mount();
  upload(root, { size: 5000001 });
  assert.match(text(root), /too large/);
  upload(root, { text: async () => { throw Error('private detail'); } });
  await until(() => /Could not read/.test(text(root)), 'read error');
  assert.doesNotMatch(text(root), /private detail/);
  upload(root, { text: async () => '' });
  await until(() => /No Tornado/.test(text(root)), 'empty');
  upload(root, { text: async () => note('1.0', 'a') });
  await until(() => /Unsupported or incomplete: 1/.test(text(root)), 'unsupported');
  assert.equal(go(root).disabled, true);
  root.remove();
});
await check('a pending backup blocks moving the old total and a second upload cannot replace it', async () => {
  world();
  const { root } = mount();
  paste(root, note('1', 'a'));
  await until(() => !go(root).disabled, 'first note');
  let finish;
  upload(root, { text: () => new Promise(resolve => { finish = resolve; }) });
  assert.ok(go(root).disabled);
  go(root).click();
  upload(root, { text: async () => note('10', 'c') });
  assert.match(text(root), /Wait for the current backup/);
  finish(note('1', 'b'));
  await until(() => /Move 2 ETH/.test(text(root)), 'updated total');
  assert.equal(T.withdrawals.length, 0);
  root.remove();
});
await check('real flow rejects missing and malformed spent replies, retries only unknown notes and waits for checks', async () => {
  world({ realSpent: true });
  const rpc = globalThis.__tacitV2.tornadoRpc;
  let release;
  const replies = [null, '0x', '0x0', '0x' + w64(2), new Error('offline'), '0x' + w64(1), new Promise(r => { release = r; })];
  let calls = 0;
  globalThis.__tacitV2.tornadoRpc = async (method, params) => {
    if (method !== 'eth_call' || !POOLS.some(p => p.address === params[0].to)) return rpc(method, params);
    calls++;
    if (!replies.length) return '0x' + w64(0);
    const result = replies.shift();
    if (result instanceof Error) throw result;
    return result;
  };
  const { root, m } = mount();
  try {
    paste(root, [...'abcdef1'].map(c => note('1', c)).join(' '));
    await until(() => calls === 7, 'reads');
    assert.ok(go(root).disabled);
    assert.ok([...root.querySelectorAll('.sft-note input')].every(i => i.disabled && !i.checked));
    release('0x' + w64(0));
    await until(() => !go(root).disabled, 'unspent');
    assert.match(go(root).textContent, /Move 1 ETH/);
    assert.equal(m.state.notes.filter(x => x.spent === 'unknown').length, 5);
    assert.match(text(root), /Already withdrawn/);
    [...root.querySelectorAll('button')].find(b => /Retry unchecked/.test(b.textContent)).click();
    assert.ok(go(root).disabled);
    await until(() => /Move 6 ETH/.test(text(root)), 'retry');
    assert.equal(calls, 12);
    assert.equal(T.withdrawals.length, 0);
  } finally { globalThis.__tacitV2.tornadoRpc = rpc; root.remove(); }
});
for (const stage of ['ready', 'file', 'check']) {
  await check(`an old sign-in click cannot move notes when the wallet opens before repaint (${stage})`, async () => {
    world({ w: null });
    const { root, m } = mount();
    paste(root, note('1', 'a'));
    await until(() => m.state.notes[0].spent === false, 'first note checked');
    let finish;
    if (stage === 'file') upload(root, { text: () => new Promise(resolve => { finish = resolve; }) });
    if (stage === 'check') {
      T.checking = new Promise(resolve => { finish = resolve; });
      paste(root, note('1', 'b'));
    }
    const sign = go(root);
    assert.equal(sign.textContent, 'Sign to open Starfish');
    T.w = wallet;
    sign.click();
    assert.equal(m.state.busy, false);
    assert.equal(T.connects || 0, 0);
    assert.notEqual(go(root), sign);
    if (stage !== 'ready') {
      assert.ok(go(root).disabled);
      // Exercise the action guard independently of the disabled attribute.
      go(root).disabled = false;
      go(root).click();
      assert.equal(m.state.busy, false);
      finish(stage === 'file' ? note('1', 'b') : false);
    }
    const count = stage === 'ready' ? 1 : 2;
    await until(() => !go(root).disabled && go(root).textContent === `Move ${count} ETH to Starfish`, 'fresh move');
    sign.click();
    assert.equal(m.state.busy, false);
    assert.equal(T.withdrawals.length, 0);
    go(root).click();
    await until(() => T.completed.length === count && !m.state.busy, 'explicit move');
    assert.equal(T.withdrawals.length, count);
    root.remove();
  });
}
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
  world({ spent: new Set([parseNoteString(note('1', 'a')).nullifierHash]) });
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
  await until(() => root.querySelector('.sft-sum'), 'checked estimate');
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
await check('spaced out: offered for several notes, the second waits its turn and can be sent at once or left untouched', async () => {
  for (const way of ['go', 'stop', 'time']) {
    world();
    globalThis.__tacitV2.tornadoGap = way === 'time' ? [30, 60] : [6e5, 6e5];
    const { root, m } = mount();
    paste(root, note('1', 'a'));
    assert.equal(root.querySelector('input[name=spread]'), null);
    paste(root, note('1', 'b') + note('1', 'c'));
    await until(() => root.querySelector('input[name=spread]'), 'checked notes');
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
console.log(`${n} checks passed`);
process.exit(0);
