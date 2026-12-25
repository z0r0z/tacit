// Offline adapter with synthetic notes and the shipped WASM pricing.
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { __test: W } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const { sweepGift } = await import('../dapp/starfish/wallet/gift.js');

// The spend lock distinguishes an empty history from an unreadable one.
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
test.after(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete globalThis.localStorage;
});

const word = n => BigInt(n).toString(16).padStart(64, '0');
const priv = 'tacit2:' + 'a'.repeat(100), eth = '0x' + 'bb'.repeat(20);
function fixture(pool = 100000000n, fee = 2000000n, asset = 3) {
  const calls = [], notes = [400000000, 600000000, 500000000, 0].map(value => ({ asset: 3, value }));
  notes.push({ asset: 3, value: 900000000, spent: 0 }, { asset: 1, value: 900000000 });
  const wallet = {
    shortAddress: () => 'tacit2:test', height: () => 0n,
    balance: id => notes.filter(n => n.asset === id && n.spent == null).reduce((sum, n) => sum + BigInt(n.value), 0n),
    notes() { calls.push('notes'); return JSON.stringify(notes); },
    send(...args) { calls.push(['send', ...args.slice(2)]); throw Error('stop at build'); },
    exit(...args) { calls.push(['exit', ...args.slice(2)]); throw Error('stop at build'); },
  };
  globalThis.__tacitV2 = { routeFetch: async url => {
    const path = new URL(url, 'https://offline.invalid').pathname.split('/').pop();
    calls.push(path);
    const data = { state: { height: 0 }, fee: { assets: [{ asset, fee: String(fee), least: String(fee), tip: "0" }] },
      deposits: { deposits: [] }, 'pending-notes': { leaves: [], memos: [] } };
    assert.ok(path in data, path);
    return { ok: true, json: async () => data[path] };
  } };
  W.configure({
    maxTip: undefined,
    keccak: () => '0x' + word(1),
    read: async (_, data) => {
      if (data === '0x054f7d9c') return '0x' + word(0);
      if (data === '0xa7c7a872') return '0x' + word(126976);
      if (data.startsWith('0xf4c04d8f')) {
        // The fixture router returns distinct escrows for distinct intent nonces.
        const nonce = data.slice(10 + 10 * 64, 10 + 11 * 64);
        return '0x' + (nonce === word(2) ? '35' : '34').repeat(20).padStart(64, '0');
      }
      if (!data.startsWith('0xb5217bb4')) return '0x' + word(1);
      calls.push('pool');
      return '0x' + word(pool) + word(100000000);
    },
  });
  return { wallet, calls, notes };
}

for (const [id, symbol, decimals, balance, max] of [
  [1, 'SPX/ETH LP', 22, '0.0014985', '0.001098'],
  [4, 'TAC/ETH LP', 17, '149.85', '109.8'],
]) test(symbol + ' uses deployment decimals for send and exit limits', async () => {
  const { wallet, notes } = fixture(100000000n, 2000000n, id);
  notes.pop(); // Remove the unrelated asset before moving the live notes to the LP slot.
  for (const n of notes) n.asset = id;
  W.configure({ assets: [{ id, symbol, decimals }] });
  try {
    for (const to of [priv, eth]) {
      await assert.rejects(W.send(wallet, id, 1500000001n, to), e => e.message.includes('You have ' + balance + '. Nothing was sent.'));
      const limit = 'Maximum amount for one spend after the node fee: ' + max + ' ' + symbol + '.';
      await assert.rejects(W.send(wallet, id, 1098000001n, to), e => e.message.includes('two notes') && e.message.endsWith(limit));
      await assert.rejects(W.send(wallet, id, 1098000000n, to, { confirm(info) {
        assert.ok(info.note.includes(limit));
        return false;
      } }), /Cancelled/);
    }
  } finally { W.configure({ assets: undefined }); }
});

test('an exact Tide exit proves the planned shares and rejects a changed payout before confirmation', async () => {
  const { wallet, calls } = fixture(100000000n, 2000000n, 1);
  const exitShares = 499000000n, exitPaid = 498501000n;
  let confirmations = 0;
  const confirm = info => {
    confirmations++;
    assert.equal(info.exitProceeds, String(exitPaid));
    return true;
  };
  const send = paid => W.send(wallet, 1, 500000000n, eth, { exitShares, exitPaid: paid, confirm });
  await assert.rejects(send(exitPaid + 1n), e => e.rateMoved === true);
  assert.equal(confirmations, 0);
  await assert.rejects(send(exitPaid), /stop at build/);
  assert.equal(confirmations, 1);
  assert.deepEqual(calls.filter(Array.isArray), [['exit', exitShares, 2000000n]]);
});

test('Max uses two notes after fees while the private balance shows all three', async () => {
  const { createV2Ui, assetOf } = await import('../dapp/starfish/wallet/starfish-v2.js');
  const { wallet, calls } = fixture();
  globalThis.__tacitV2.enabled = true;
  const binding = { spendBalances: quote => W.balances(wallet, quote) };
  let click;
  const root = { innerHTML: '', querySelector: () => null, addEventListener(type, fn) { if (type === 'click') click = fn; } };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  Object.assign(ui.state, { mode: 'send', asset: assetOf(3), recipient: eth });
  ui.render({ root });
  await ui.refresh();
  assert.match(root.innerHTML, /Private: 14\.985 DAI/);
  assert.match(root.innerHTML, /data-v2-max/);
  ui.state.amount = '12';
  ui.render();
  assert.match(root.innerHTML, /After the fee, you can send up to 10\.98 DAI in one payment\. If you have more than two notes, only the two largest count/);
  assert.match(root.innerHTML, /disabled[^>]*>Above payment limit/);
  click({ target: { closest: s => s === '[data-v2-max]' ? {} : null } });
  assert.doesNotMatch(root.innerHTML, /After the fee, you can send up to/);
  assert.equal(ui.state.amount, '10.98');
  assert.equal(calls.filter(x => x === 'notes').length, 1);
  assert.equal(calls.filter(x => x === 'fee').length, 1);
  assert.equal((await W.balances(wallet))[3], '1498500000');
});

test('a single note can fall short on fees without hitting the two-note limit', async () => {
  const { createV2Ui, assetOf } = await import('../dapp/starfish/wallet/starfish-v2.js');
  const { wallet, notes } = fixture();
  notes.splice(0, notes.length, { asset: 3, value: 100000000 });
  globalThis.__tacitV2.enabled = true;
  const binding = { spendBalances: quote => W.balances(wallet, quote) };
  const root = { innerHTML: '', querySelector: () => null, addEventListener() {} };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  Object.assign(ui.state, { mode: 'send', asset: assetOf(3), recipient: eth, amount: '0.9985' });
  ui.render({ root });
  await ui.refresh();
  assert.match(root.innerHTML, /After the fee, you can send up to 0\.98 DAI in one payment\. If you have more than two notes/);
  assert.match(root.innerHTML, /disabled[^>]*>Above payment limit/);
  ui.state.amount = '0.98';
  ui.render();
  assert.doesNotMatch(root.innerHTML, /Above payment limit|After the fee, you can send up to/);
});

test('a malformed fee hides only its own Max and preserves every scanned balance', async () => {
  const { wallet } = fixture();
  const before = await W.balances(wallet);
  for (const fee of ['1.5', 'abc', 1.5, {}, false, '', -1, '18446744073709551616']) {
    const quote = Promise.resolve({ assets: [{ asset: 1, fee }, { asset: 3, fee: '2000000' }] });
    const { balances, limits } = await W.balances(wallet, quote);
    assert.deepEqual(balances, before);
    assert.equal(limits[1], undefined);
    assert.equal(limits[3], '1098000000');
  }
});

test('a late balance and Max response cannot populate a different wallet', async () => {
  const { createV2Ui, assetOf } = await import('../dapp/starfish/wallet/starfish-v2.js');
  fixture();
  globalThis.__tacitV2.enabled = true;
  let finish;
  const old = { spendBalances: () => new Promise(resolve => { finish = resolve; }) };
  let current = old;
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => current });
  const root = { innerHTML: '', querySelector: () => null, addEventListener() {} };
  Object.assign(ui.state, { mode: 'send', asset: assetOf(3) });
  ui.render({ root });
  const pending = ui.refresh();
  current = {};
  finish({ balances: { 3: '1500000000' }, limits: { 3: '1098000000' } });
  await pending;
  assert.equal(ui.state.balances?.[3], undefined);
  assert.equal(ui.state.limits?.[3], undefined);
  assert.doesNotMatch(root.innerHTML, /Private: 15 DAI|data-v2-max/);
});

for (const to of [priv, eth]) {
  const exit = to === eth;
  test((exit ? 'Exit' : 'Send') + ' checks the same two notes and fee before consent', async () => {
    const { wallet, calls } = fixture();
    const confirm = info => { calls.push('confirm'); return true; };
    await assert.rejects(W.send(wallet, 3, 1098000001n, to, { confirm }), /Not enough in two notes.*10\.98 DAI/);
    assert.deepEqual(calls.filter(x => ['state', 'fee', 'pool', 'notes', 'confirm'].includes(x) || Array.isArray(x)), ['state', 'pool', 'fee', 'notes']);
    await assert.rejects(W.send(wallet, 3, 1098000000n, to, { confirm(info) {
      assert.match(info.note, /10\.98 DAI/);
      assert.equal(info.exit, exit);
      assert.equal(info.exitProceeds, exit ? '1096902000' : undefined);
      return confirm(info);
    } }), /stop at build/);
    assert.deepEqual(calls.slice(-2), ['confirm', [exit ? 'exit' : 'send', 1098000000n, 2000000n]]);
    await assert.rejects(W.send(wallet, 3, 500000000n, to, { confirm: () => false }), /Cancelled/);
  });
}

test('combining prices the two largest notes, confirms the numeric fee and keeps the spend ceiling', async () => {
  const { wallet, calls, notes } = fixture();
  const quote = await W.sendable(wallet, 3);
  assert.deepEqual([quote.send, quote.count, quote.canCombine], [1098000000n, 3, true]);
  wallet.address = () => priv;
  const prompts = [];
  await assert.rejects(W.combine(wallet, 3, { confirm(info) { prompts.push(info); return false; } }), /Cancelled/);
  assert.deepEqual(prompts, [{ kind: 'combine', asset: 'DAI', amount: '1096902000', fee: '1998000', notes: 3, after: 2 }]);
  await assert.rejects(W.combine(wallet, 3, { maxTip: 1997999n, confirm() { assert.fail('above the fee cap'); } }), /more than the [\d.]+ (?:DAI|TAC) this allows/);
  assert.deepEqual(calls.filter(Array.isArray), []);
  await assert.rejects(W.combine(wallet, 3, { confirm: () => true }), /stop at build/);
  assert.deepEqual(calls.filter(Array.isArray), [['send', 1098000000n, 2000000n]]);
  notes.shift();
  assert.equal((await W.sendable(wallet, 3)).canCombine, false);
});

test('a queued combine locks the next spend but does not count as money leaving', async t => {
  const { readRows, totalsOf } = await import('../dapp/starfish/wallet/activity.js');
  const { wallet } = fixture(), store = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete globalThis.localStorage; });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k),
  } });
  wallet.address = () => priv;
  wallet.send = (_, to) => {
    assert.equal(to, priv);
    return { payload: () => Buffer.from(spendBytes(1, 2).slice(2), 'hex'), body: () => new Uint8Array(32) };
  };
  const route = globalThis.__tacitV2.routeFetch, posts = [];
  globalThis.__tacitV2.routeFetch = async (url, init) => {
    if (url.endsWith('/spend')) posts.push(JSON.parse(init.body).payload);
    else if (!url.includes('/receipt/')) return route(url, init);
    return { ok: true, status: 200, json: async () => ({ id: 'aa11', status: 'queued' }) };
  };
  const result = await W.combine(wallet, 3, { confirm: () => true, timeoutMs: 0 });
  assert.equal(result.fee, '1998000');
  assert.deepEqual(result.notes, { before: 3, after: 2 });
  const rows = readRows(localStorage, wallet.shortAddress());
  assert.deepEqual(rows.map(r => [r.kind, r.units]), [['combine', '1098900000']]);
  assert.deepEqual(totalsOf(rows), {});
  assert.equal(W.pendingRead(wallet.shortAddress())[0].combine, true);
  await assert.rejects(W.send(wallet, 3, 100000000n, priv), /still landing/);
  assert.deepEqual(posts, [spendBytes(1, 2)]);
});

test('at 1.5 units per share the last rounded unit fits, the next does not', async () => {
  const { wallet } = fixture(200000000n, 5000000n);
  const { send, gross, partial } = await W.sendable(wallet, 3);
  assert.deepEqual([send, gross, partial], [1642500001n, 2250000001n, true]);
  await assert.rejects(W.send(wallet, 3, send + 1n, priv), /16\.42500001 DAI/);
  await assert.rejects(W.send(wallet, 3, send, priv, { confirm: () => true }), /stop at build/);
});

test('Gift still retries a smaller amount when the quoted fee rises', async () => {
  const { wallet, calls } = fixture();
  const adapter = {
    balances: async () => ({}), sendable: async () => ({ send: 1098000001n }),
    send: (...args) => W.send(wallet, ...args),
  };
  await assert.rejects(sweepGift(adapter, { asset: 3, to: priv, feeUnits: 2000000n }), /stop at build/);
  assert.equal(calls.filter(x => x === 'fee').length, 2);
});

test('card and wallet show the limit separately from the net exit quote', async () => {
  const { runInNewContext } = await import('node:vm');
  const { formatValue } = await import('../dapp/starfish/wallet/starfish-v2.js');
  const load = (file, name) => {
    const src = readFileSync(new URL('../dapp/starfish/' + file, import.meta.url), 'utf8');
    const start = src.indexOf('function ' + name + '(');
    return runInNewContext('(' + src.slice(start, src.indexOf('\n}', start) + 2) + ')', { formatValue, askYes: text => text, confirm: text => text, reloadAdvice: name === 'plain' ? load(file, 'reloadAdvice') : undefined });
  };
  const card = load('card.js', 'confirmSpend'), plain = load('card.js', 'plain');
  const walletConfirm = load('wallet/starfish-v2.js', 'confirmV2Spend');
  const { wallet } = fixture();
  await assert.rejects(W.send(wallet, 3, 1000000000n, eth, { confirm(info) {
    for (const text of [card(info), walletConfirm(info)]) {
      assert.match(text, /9\.99 DAI/);
      assert.match(text, /Maximum amount for one spend after the node fee: 10\.98 DAI/);
    }
    return false;
  } }), /Cancelled/);
  await assert.rejects(W.send(wallet, 3, 1100000000n, eth), e => {
    assert.match(plain(e), /10\.98 DAI/);
    assert.equal(plain(e), e.message);
    assert.match(e.limitNote, /10\.98 DAI/);
    return true;
  });
});

test('no usable notes beyond the fee means zero available', async () => {
  const { wallet, notes } = fixture();
  notes.splice(0, 3, { asset: 3, value: 2000000 });
  assert.equal((await W.sendable(wallet, 3)).send, 0n);
  await assert.rejects(W.send(wallet, 3, 100000000n, priv), /more than your private DAI/);
  notes.splice(0, notes.length, ...Array.from({ length: 103 }, () => ({ asset: 3, value: 1000000 })));
  await assert.rejects(W.send(wallet, 3, 100000000n, priv), /maximum .* 0 DAI/i);
});

test('high rates do not truncate the limit at four units per share', async () => {
  const { wallet } = fixture(900000000n);
  const max = 1098000000n * 5n + 4n;
  assert.equal((await W.sendable(wallet, 3)).send, 1098000000n * 4n + 1000n, 'Gift keeps its original ceiling');
  await assert.rejects(W.send(wallet, 3, max, priv, { confirm: () => false }), /Cancelled/);
  await assert.rejects(W.send(wallet, 3, max + 1n, priv), /54\.90000004 DAI/);
});

test('checked price overflow cannot make an oversized amount look affordable', async () => {
  const top = (1n << 64n) - 1n;
  const { wallet, notes } = fixture(top);
  notes.splice(0, notes.length, { asset: 3, value: String(top) });
  W.configure({ read: async (_, data) => data.startsWith('0xb5217bb4') ? '0x' + word(top) + word(top) : '0x' + word(1) });
  const last = ((1n << 128n) - 1n) / (top + 100000000n);
  assert.equal((await W.sendable(wallet, 3)).send, 10n ** 16n);
  await assert.rejects(W.send(wallet, 3, last, priv, { confirm: () => false }), /Cancelled/);
  await assert.rejects(W.send(wallet, 3, last + 1n, priv), /Not enough in two notes/);
});

function tacFixture(total = 1000000000n) {
  const f = fixture(100000000n, 100000000n, 2);
  f.notes.splice(0, f.notes.length, { asset: 2, value: 400000000 }, { asset: 2, value: Number(total - 400000000n) });
  // Enough total balance for the new preflight, without increasing the two largest notes.
  f.notes.push(...Array.from({ length: 25 }, () => ({ asset: 2, value: 400000000 })));
  return f;
}

test('Tide applies its slot fee floor to the requested amount and falls back when unpriced', async () => {
  const { feeCap, unitWorth, FEE_CAP_WEI } = await import('../dapp/spx/tide.js');
  const { wallet } = tacFixture();
  W.configure({ maxTip: feeCap });
  const stop = { confirm: () => false };
  try {
    assert.equal(feeCap(2, 900000000n), undefined);
    await assert.rejects(W.send(wallet, 2, 900000000n, priv, stop), /more than the [\d.]+ (?:DAI|TAC) this allows/);
    // This fixture's fee costs 99,900,000 value units, above 5% of the amount.
    unitWorth[2] = { sample: 99900000n, wei: FEE_CAP_WEI };
    assert.equal(feeCap(2, 3000000000n), 150000000n);
    await assert.rejects(W.send(wallet, 2, 900000000n, priv, stop), /Cancelled/);
    unitWorth[2].sample--;
    await assert.rejects(W.send(wallet, 2, 900000000n, priv, stop), /more than the [\d.]+ (?:DAI|TAC) this allows/);
  } finally {
    delete unitWorth[2];
    W.configure({ maxTip: undefined });
  }
});

for (const to of [priv, eth]) {
  test((to === eth ? 'Exit' : 'Send') + ' never suggests a two-note maximum below the fee threshold', async () => {
    const { wallet, calls } = tacFixture();
    const stages = [];
    await assert.rejects(W.send(wallet, 2, 10000000000n, to, {
      confirm: () => assert.fail('unexpected confirmation'), onStage: stage => stages.push(stage),
    }), e => {
      assert.equal(e.said, true);
      assert.match(e.message, /fee.*too high/i);
      assert.doesNotMatch(e.message, /9 TAC|maximum/i);
      return true;
    });
    assert.equal(stages.filter(s => s === 'fee').length, 1);
    assert.equal(calls.filter(c => c === 'fee').length, 1);
    assert.ok(!calls.some(Array.isArray));
    await assert.rejects(W.send(wallet, 2, 900000000n, to), /more than 5% of this amount/);
  });
}

test('use the fee in value units and include the exact 5% boundary', async () => {
  // One TAC in fee shares pays out 0.999 TAC. 19.98 TAC is the first amount that fits.
  for (const delta of [-1n, 0n]) {
    const { wallet } = tacFixture(2098000000n + delta);
    await assert.rejects(W.send(wallet, 2, 10000000000n, priv), delta ? /fee.*too high/i : /19\.98 TAC/);
    if (!delta) await assert.rejects(W.send(wallet, 2, 1998000000n, priv, { confirm: () => false }), /Cancelled/);
  }
});

test('fixed overrides allow the maximum, dynamic policies are evaluated only for the requested amount', async () => {
  const { wallet } = tacFixture();
  const seen = [];
  W.configure({ maxTip: (_, amount) => { seen.push(amount); return amount / 20n; } });
  await assert.rejects(W.send(wallet, 2, 10000000000n, priv), e => {
    assert.match(e.message, /not enough in two notes/i);
    assert.doesNotMatch(e.message, /9 TAC|maximum/i);
    assert.ok(!e.limitNote);
    return true;
  });
  await assert.rejects(W.send(wallet, 2, 10000000000n, priv, { maxTip: 100000000n }), /9 TAC/);
  assert.deepEqual(seen, [10000000000n]);
  W.configure({ maxTip: { 2: 100000000n } });
  await assert.rejects(W.send(wallet, 2, 10000000000n, priv), /9 TAC/);
});

// Exercise the actual exit path, using a synthetic proof and stopping before posting.
function swapFixture() {
  const { wallet, calls } = fixture();
  wallet.exit = () => {
    calls.push('prove');
    let sized = false;
    return { payload() {
      if (sized) { calls.push(['exit']); throw Error('stop before posting'); }
      sized = true;
      return new Uint8Array(400);
    } };
  };
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k),
  } });
  const hash = '0x' + word(10), receipt = { transactionHash: hash, blockHash: '0x' + word(11), status: '0x1' };
  const rows = () => W.intentsRead(wallet.shortAddress());
  W.configure({ owner: eth, exitAndCall: true, pollMs: 0,
    sendTx: async () => { calls.push('publish'); return hash; },
    intentReceipt: async () => receipt });
  function swap(options = {}, amount = 1000000000n, to = eth, nonce = 1n) {
    return W.exitAndCall(wallet, 3, amount, { nonce, to, refund: eth, deadline: Math.floor(Date.now()/1000) + 3600 }, options);
  }
  return { calls, rows, swap, receipt, wallet };
}

test('publication needs a matching mined receipt before the withdrawal', async () => {
  for (const outcome of ['success', 'mismatch', 'revert', 'lost']) {
    const { calls, rows, swap, receipt } = swapFixture();
    let reads = 0;
    W.configure({ intentReceipt: async () => {
      if (!reads++) throw Error('temporary failure');
      if (outcome === 'mismatch') return { ...receipt, transactionHash: '0x' + word(99) };
      if (outcome === 'revert') return { ...receipt, status: '0x0' };
      if (outcome === 'lost') return {};
      return receipt;
    } });
    await assert.rejects(swap(), outcome === 'success' ? /stop before posting/ : outcome === 'revert' ? /refused/ : /unconfirmed/);
    assert.equal(reads, 2);
    assert.equal(calls.filter(x => x === 'publish').length, 1);
    assert.ok(calls.indexOf('prove') >= 0 && calls.indexOf('prove') < calls.indexOf('publish'));
    assert.equal(calls.some(Array.isArray), outcome === 'success');
    assert.equal(rows()[0]?.status, outcome === 'success' ? 'announced' : outcome === 'revert' ? undefined : 'saved');
  }
});

test('local-only backup precedes withdrawal and a stale decision leaves no draft', async () => {
  const { calls, rows, swap } = swapFixture();
  const to = '0x' + '33'.repeat(20);
  let active = true;
  await assert.rejects(swap({ current: () => active, publishIntent() { active = false; return true; } }, undefined, to), /Wallet changed/);
  assert.deepEqual(rows(), []);
  await assert.rejects(swap({ publishIntent: () => false, backupIntent(text) {
    const [item] = JSON.parse(text).intents;
    assert.equal(item.escrow, rows()[0].escrow);
    assert.equal(item.intent.to, to);
    calls.push('backup');
  } }, undefined, to), /stop before posting/);
  assert.deepEqual(calls.filter(x => x === 'publish' || x === 'backup' || Array.isArray(x)).map(x => Array.isArray(x) ? x[0] : x), ['backup', 'exit']);
});

test('two-note refusal comes before any publication or draft', async () => {
  const { calls, rows, swap } = swapFixture();
  await assert.rejects(swap({}, 1098000001n), /Not enough in two notes/);
  assert.deepEqual(rows(), []);
  assert.ok(!calls.includes('publish'));
});

for (const source of ['recover', 'restore']) {
  test(source + ' preserves a local withdrawal saved during escrow validation', async () => {
    const { swap, rows } = swapFixture();
    const wallet = { shortAddress: () => 'tacit2:test' };
    const escrow = '0x' + '56'.repeat(20);
    const intent = { asset: '0x' + word(3), amount: '1000', bounty: '0', nonce: '7', deadline: '9999999999',
      calls: [], outTokens: [], minOuts: [], to: eth, refund: eth, canceller: eth };
    let resume;
    const result = new Promise(resolve => { resume = resolve; });
    let entered;
    const validating = new Promise(resolve => { entered = resolve; });
    const logs = [{ topics: ['', '0x' + word(escrow)], data: '0x' + word(32) + W.encodeIntent(intent) }];
    W.configure({ getLogs: async () => logs, readEach: async () => { entered(); return result; } });
    const lookup = source === 'recover' ? W.recoverIntents(wallet) : W.importIntents(wallet, JSON.stringify([{ escrow, intent }]));
    await validating;
    W.configure({ readEach: undefined });
    await assert.rejects(swap({ announce: false }), /stop before posting/);
    const first = rows()[0].escrow;
    resume(Array(3).fill('0x' + word(escrow)));
    await lookup;
    assert.deepEqual(JSON.parse(W.exportIntents(wallet)).intents.map(r => r.escrow), [first, escrow]);
  });
}

test('publication removes only a known unsent draft and preserves an ambiguous submission', async () => {
  for (const phase of ['prepare', 'submit', 'unknown']) {
    const { rows, swap, calls } = swapFixture();
    const error = Object.assign(new Error('request already pending'), { code: -32002 });
    W.configure({ sendTx: async ({ onWalletPhase }) => {
      if (phase !== 'unknown') onWalletPhase('prepare');
      if (phase === 'submit') onWalletPhase('submit');
      throw error;
    } });
    await assert.rejects(swap(), e => phase === 'prepare'
      ? e.cause === error && /request open/.test(e.message)
      : /unconfirmed/.test(e.message));
    assert.deepEqual(rows().map(r => r.status), phase === 'prepare' ? [] : ['saved']);
    assert.equal(calls.some(Array.isArray), false);
  }
});

test('a new nonce cannot silently republish a saved unsent withdrawal', async () => {
  const { calls, rows, swap } = swapFixture();
  await assert.rejects(swap(), /stop before posting/);
  W.pendingPut('tacit2:test', { id: 'local:old', status: 'unsent', kind: 'send', asset: 3,
    amount: '1000000000', recipient: rows()[0].escrow, payload: '0x01' });
  for (const options of [{}, { confirmNewSwap: () => false }, { confirmNewSwap: async () => false }]) {
    await assert.rejects(swap(options, undefined, eth, 2n), /unsent withdrawal/);
  }
  assert.equal(calls.filter(x => x === 'publish').length, 1);
  assert.equal(rows().length, 1);
  await assert.rejects(swap({ confirmNewSwap: () => true }, undefined, eth, 2n), /stop before posting/);
  assert.equal(calls.filter(x => x === 'publish').length, 2);
  assert.equal(rows().length, 2);
});

test('repeat withdrawal accepts only background completions during consent and proving', async () => {
  const short = 'tacit2:test', key = 'tacit-v2-intents:' + short;
  for (const mode of ['complete', 'mixed', 'noHash', 'cancel', 'stale', 'revert']) {
    const { calls, rows, swap, receipt } = swapFixture();
    await assert.rejects(swap(), /stop before posting/);
    const [saved] = JSON.parse(localStorage.getItem(key));
    W.pendingPut(short, { id: 'local:old', status: 'unsent', kind: 'send', asset: 3,
      amount: '1000000000', recipient: saved.escrow, payload: '0x01' });
    const older = [1, 2, 3].map(i => ({ ...saved, escrow: '0x' + String(i).repeat(40),
      status: 'pending', attempt: String(i), txHash: receipt.transactionHash }));
    if (mode === 'noHash') older[0].txHash = null;
    localStorage.setItem(key, JSON.stringify([saved, ...older]));
    W.configure({ intentReads: async () => Array(3).fill('0x' + word(0)) });
    let active = true, prompts = 0, expected;
    const attempt = swap({
      current: () => active,
      async confirmNewSwap() {
        prompts++;
        for (const i of [2, 3]) assert.equal((await W.refreshIntent(short, rows()[i], () => true)).state, 'done');
        const history = JSON.parse(localStorage.getItem(key));
        if (mode === 'mixed') history[0].intent.to = older[0].escrow;
        if (mode === 'noHash') history[1].status = 'done';
        if (mode === 'stale') active = false;
        expected = JSON.stringify(history);
        localStorage.setItem(key, expected);
        return mode !== 'cancel';
      },
      onStage(stage) {
        if (stage !== 'proof') return;
        const history = JSON.parse(localStorage.getItem(key));
        history[1].status = 'done';
        if (mode === 'revert') history[2].status = 'pending';
        expected = JSON.stringify(history);
        localStorage.setItem(key, expected);
      },
    }, undefined, eth, 2n);
    await assert.rejects(attempt, mode === 'complete' ? /stop before posting/ : mode === 'cancel' ? /unsent withdrawal/
      : mode === 'stale' ? /Wallet changed/ : /Saved swaps changed/);
    assert.equal(prompts, 1);
    assert.equal(calls.filter(x => x === 'prove').length, ['complete', 'revert'].includes(mode) ? 2 : 1);
    assert.equal(calls.filter(x => x === 'publish').length, mode === 'complete' ? 2 : 1);
    if (mode === 'complete') {
      assert.deepEqual(JSON.parse(localStorage.getItem(key)).slice(0, 4), [saved, ...older.map(r => ({ ...r, status: 'done' }))]);
      assert.equal(rows().length, 5);
      assert.equal(rows()[4].status, 'announced');
    } else assert.equal(localStorage.getItem(key), expected);
  }
});

for (const when of ['unrelated in prompt', 'original in prompt', 'original in proof']) {
  test('repeat withdrawal completion guard: ' + when, async () => {
    const { calls, rows, swap, receipt } = swapFixture();
    const short = 'tacit2:test', key = 'tacit-v2-intents:' + short;
    await assert.rejects(swap(), /stop before posting/);
    const [original] = JSON.parse(localStorage.getItem(key));
    Object.assign(original, { status: 'pending', txHash: receipt.transactionHash });
    const other = { ...original, escrow: '0x' + '77'.repeat(20) };
    localStorage.setItem(key, JSON.stringify([original, other]));
    W.pendingPut(short, { id: 'local:original', status: 'unsent', kind: 'send', asset: 3,
      amount: '1000000000', recipient: original.escrow.toUpperCase(), payload: '0x01' });
    W.configure({ intentReads: async () => Array(3).fill('0x' + word(0)) });
    calls.length = 0;
    let prompts = 0;
    const allowed = when === 'unrelated in prompt';
    const attempt = swap({
      async confirmNewSwap() {
        prompts++;
        for (const i of when === 'original in prompt' ? [1, 0] : [1]) {
          assert.equal((await W.refreshIntent(short, rows()[i], () => true)).state, 'done');
        }
        return true;
      },
      onStage(stage) {
        if (stage === 'proof' && when === 'original in proof') {
          const history = JSON.parse(localStorage.getItem(key));
          history[0].status = 'done';
          localStorage.setItem(key, JSON.stringify(history));
        }
      },
    }, undefined, eth, 2n);
    await assert.rejects(attempt, allowed ? /stop before posting/ : /Saved swaps changed/);
    assert.equal(prompts, 1);
    assert.equal(calls.filter(x => x === 'prove').length, when === 'original in prompt' ? 0 : 1);
    assert.equal(calls.filter(x => x === 'publish').length, allowed ? 1 : 0);
    const kept = JSON.parse(localStorage.getItem(key));
    assert.deepEqual(kept.slice(0, 2), [allowed ? original : { ...original, status: 'done' }, { ...other, status: 'done' }]);
    assert.equal(kept.length, allowed ? 3 : 2);
    assert.equal(W.pendingRead(short)[0].id, 'local:original');
  });
}

// A scan retires a pending spend independently of its saved swap history.
for (const when of ['prompt', 'proof', 'prepare', 'receipt', 'status', 'payload', 'unrelated']) {
  test('repeat consent rechecks every matched pending withdrawal: ' + when, async () => {
    const { calls, rows, swap, receipt } = swapFixture();
    const short = 'tacit2:test', key = 'tacit-v2-pending:' + short;
    await assert.rejects(swap(), /stop before posting/);
    const original = { kind: 'send', status: 'unsent', asset: 3, amount: '1000000000',
      recipient: rows()[0].escrow, payload: '0x01' };
    W.pendingPut(short, { ...original, id: 'first' });
    W.pendingPut(short, { ...original, id: 'second', payload: '0x02' });
    W.pendingPut(short, { ...original, id: 'other', amount: '42' });
    const retire = id => localStorage.setItem(key, JSON.stringify(W.pendingRead(short).filter(p => p.id !== id)));
    calls.length = 0;
    if (when === 'prepare') W.configure({ sendTx: async ({ onWalletPhase }) => {
      onWalletPhase('prepare');
      retire('second');
      onWalletPhase('submit');
      calls.push('publish');
      return receipt.transactionHash;
    } });
    if (when === 'receipt') W.configure({ intentReceipt: async () => { retire('second'); return receipt; } });
    let prompts = 0;
    const attempt = swap({
      confirmNewSwap() {
        prompts++;
        if (when === 'prompt') retire('second');
        if (when === 'unrelated') retire('other');
        if (when === 'status') W.pendingPut(short, { id: 'second', status: 'landed' });
        if (when === 'payload') W.pendingPut(short, { id: 'second', payload: '0x03' });
        return true;
      },
      onStage(stage) { if (stage === 'proof' && when === 'proof') retire('second'); },
    }, undefined, eth, 2n);
    const allowed = when === 'unrelated', published = allowed || when === 'receipt';
    await assert.rejects(attempt, allowed ? /stop before posting/ : /Previous withdrawal changed/);
    assert.equal(prompts, 1);
    assert.equal(calls.includes('prove'), published || when === 'proof' || when === 'prepare');
    assert.equal(calls.filter(x => x === 'publish').length, Number(published));
    assert.equal(calls.some(x => x[0] === 'exit'), allowed);
    assert.equal(rows().length, published ? 2 : 1);
    assert.equal(rows().at(-1).status, 'announced');
    assert.equal(W.pendingRead(short)[0].id, 'first');
  });
}

// Forced header and ten public words. Vary both input positions.
const spendBytes = (first, second) => '0x' + '00'.repeat(65) + word(0).repeat(3) + word(first) + word(second) + word(0).repeat(5);

function verifiedInput(wallet, nf, available) {
  const block = { height: 1, noteRoot: '0x' + word(0), nullifiers: ['0x' + nf] };
  const list = (tag, items = '') => createHash('sha256').update('tacit-v2-list')
    .update(Buffer.from([tag])).update(word(items.length / 64).slice(-16) + items, 'hex').digest('hex');
  const pv = Array(17).fill(word(0));
  pv[4] = list(1);
  pv[5] = list(2, nf);
  pv[7] = list(4);
  W.configure({ getLogs: async () => [{ topics: ['', '0x1'],
    data: '0x' + word(64) + word(0) + word(32 * pv.length) + pv.join('') }] });
  let scanned = 0;
  wallet.height = () => BigInt(scanned);
  wallet.scan = () => { scanned++; };
  const route = globalThis.__tacitV2.routeFetch;
  globalThis.__tacitV2.routeFetch = async url => {
    const path = new URL(url, 'https://offline.invalid').pathname;
    if (path.endsWith('/state')) return { ok: true, json: async () => ({ height: Number(available()) }) };
    if (path.endsWith('/blocks')) return { ok: true, json: async () => ({ blocks: [block] }) };
    return route(url);
  };
  return () => scanned;
}

// A verified block can arrive before the next pending-record reconciliation.
for (const when of ['before prompt', 'during prompt', 'unrelated']) {
  test('repeat swap uses verified inputs without a storage update: ' + when, async () => {
    const { wallet, calls, rows, swap } = swapFixture();
    await assert.rejects(swap(), /stop before posting/);
    const short = wallet.shortAddress();
    const payload = spendBytes(73, 0);
    W.pendingPut(short, { id: 'old', kind: 'send', status: 'unsent', asset: 3,
      amount: '1000000000', recipient: rows()[0].escrow, payload });
    W.pendingPut(short, { ...W.pendingRead(short)[0], id: 'second', payload: spendBytes(71, 72) });
    const saved = W.pendingRead(short);
    let available = when === 'before prompt', prompts = 0;
    const scanned = verifiedInput(wallet, word(when === 'unrelated' ? 74 : when === 'before prompt' ? 73 : 72), () => available);
    calls.length = 0;
    const attempt = swap({ confirmNewSwap() { prompts++; available = true; return true; } }, undefined, eth, 2n);
    const allowed = when === 'unrelated';
    await assert.rejects(attempt, allowed ? /stop before posting/ : /Previous withdrawal changed/);
    assert.equal(scanned(), 1);
    assert.equal(prompts, Number(when !== 'before prompt'));
    assert.deepEqual(W.pendingRead(short), saved);
    assert.equal(calls.includes('publish'), allowed);
    assert.equal(calls.some(x => x[0] === 'exit'), allowed);
    assert.equal(rows().length, allowed ? 2 : 1);
  });
}

test('damaged original withdrawal gives a readable refusal before consent', async () => {
  const { wallet, calls, rows, swap } = swapFixture();
  await assert.rejects(swap(), /stop before posting/);
  W.pendingPut(wallet.shortAddress(), { id: 'local:old', kind: 'send', status: 'unsent', asset: 3,
    amount: '1000000000', recipient: rows()[0].escrow, payload: '0xzz' });
  calls.length = 0;
  await assert.rejects(swap({ confirmNewSwap: () => assert.fail('stale prompt') }, undefined, eth, 2n),
    /Cannot read the previous withdrawal/);
  assert.ok(!calls.includes('publish'));
});

for (const mode of ['503', 'lost', 'session', 'history', 'unrelated', 'replacement spent', 'late acceptance',
  'missing', 'evicted', 'retry refused', 'valid missing', 'active refresh', 'landed first', 'reload', 'refusal', 'no id', 'timeout', 'late receipt']) {
  test('repeat swap after submission: ' + mode, async () => {
    const { wallet, calls, rows, swap } = swapFixture();
    await assert.rejects(swap(), /stop before posting/);
    const short = wallet.shortAddress(), bodies = [];
    W.pendingPut(short, { id: 'local:old', kind: 'send', status: 'unsent', asset: 3,
      amount: '1000000000', recipient: rows()[0].escrow, payload: spendBytes(73, 0) });
    const replacement = spendBytes(75, 0);
    wallet.exit = () => {
      calls.push('build');
      return { payload: () => Buffer.from(replacement.slice(2), 'hex'), body: () => new Uint8Array(32) };
    };
    const retired = ['replacement spent', 'late acceptance', 'late receipt'].includes(mode);
    let current = true, available = false, reload = false, landed = false, concurrent;
    verifiedInput(wallet, word(retired ? 75 : mode === 'unrelated' ? 74 : 73), () => available);
    const route = globalThis.__tacitV2.routeFetch;
    const reply = (status, data) => ({ status, ok: status === 200, json: async () => data });
    const queued = () => reply(200, { id: 'new1', status: 'queued' });
    async function observe() {
      available = true;
      await W.scanWallet(wallet);
      if (mode !== '503') await W.reconcilePending(wallet);
    }
    globalThis.__tacitV2.routeFetch = async (url, init) => {
      if (url.includes('/receipt/')) {
        if (!reload && (mode === 'active refresh' || mode === 'landed first')) {
          reload = true;
          landed = mode === 'landed first';
          concurrent = (await W.reconcilePending(wallet)).find(r => r.id === 'new1');
          return reply(404, {});
        }
        if (landed) return reply(200, { id: 'new1', status: 'landed' });
        if (reload || mode === 'valid missing' || mode === 'retry refused') return reply(404, {});
        if (!available && ['missing', 'evicted', 'late receipt'].includes(mode)) {
          await observe();
          if (mode === 'late receipt') return reply(200, { id: 'new1', status: 'landed' });
          if (mode === 'evicted') return reply(200, { status: 'refused', error: 'mempool is full' });
          return reply(404, {});
        }
        return queued();
      }
      if (!url.endsWith('/spend')) return route(url, init);
      bodies.push(init.body);
      if (bodies.length > 1 && mode === 'retry refused') return reply(400, { error: 'invalid' });
      if (bodies.length > 1) return queued();
      if (mode === 'refusal') return reply(400, { error: 'invalid' });
      if (mode === 'no id') return reply(200, {});
      if (mode === 'timeout') throw Error('lost response');
      if (mode === 'session') current = false;
      else if (mode === 'history') {
        const key = 'tacit-v2-intents:' + short, history = JSON.parse(localStorage.getItem(key));
        history[0].status = 'done';
        localStorage.setItem(key, JSON.stringify(history));
      }
      else if (['503', 'lost', 'unrelated', 'replacement spent', 'late acceptance'].includes(mode)) await observe();
      else return queued();
      if (mode === 'lost') throw Error('lost response');
      return mode === 'late acceptance' ? queued() : reply(503, { error: 'starting' });
    };
    calls.length = 0;
    const attempt = swap({ current: () => current, confirmNewSwap: () => true,
      postDelayMs: 0, postTries: mode === 'timeout' ? 0 : 1, timeoutMs: 0 }, undefined, eth, 2n);
    if (mode === 'refusal') await assert.rejects(attempt, /400/);
    else if (['503', 'lost', 'session', 'history', 'replacement spent', 'late acceptance', 'timeout', 'no id'].includes(mode))
      await assert.rejects(attempt, /may already have reached/);
    else {
      const result = await attempt;
      if (mode === 'retry refused') {
        assert.equal(result.receipt.retryPaused, true);
        const saved = W.pendingRead(short).find(r => r.id === 'new1');
        assert.equal(saved.leader, 'paused');
        assert.equal(saved.status, 'queued');
        await assert.rejects(swap({}, undefined, eth, 2n), /earlier spend is still landing/i);
      }
      if (mode === 'active refresh') {
        assert.equal(concurrent.retryActive, true);
        assert.notEqual(concurrent.leader, 'paused');
      }
      if (mode === 'landed first') assert.equal(result.receipt.status, 'landed');
      if (mode === 'late receipt') assert.equal(result.receipt.retryPaused, undefined);
      if (['missing', 'evicted'].includes(mode)) assert.equal(result.receipt.retryPaused, true);
    }
    if (mode === 'reload') {
      reload = true;
      const reopened = { shortAddress: () => short };
      const refreshed = await W.reconcilePending(reopened);
      assert.equal(refreshed.find(r => r.id === 'new1').leader, 'paused');
      await assert.rejects(W.resendNow(reopened, 'new1'), /may already have reached/);
      landed = true;
      await W.reconcilePending(reopened);
      assert.equal(W.pendingRead(short).find(r => r.id === 'new1').status, 'landed');
    }
    assert.equal(bodies.length, ['unrelated', 'valid missing', 'active refresh', 'retry refused'].includes(mode) ? 2 : 1);
    assert.ok(bodies.every(body => body === JSON.stringify({ payload: replacement })));
    assert.equal(calls.filter(x => x === 'build').length, 1);
    assert.equal(calls.filter(x => x === 'publish').length, 1);
    assert.equal(rows().at(-1).status, 'announced');
    const kept = W.pendingRead(short).filter(r => r.payload === replacement);
    assert.equal(kept.length, retired ? 0 : 1);
    if (!retired) assert.equal(kept[0].repeatSwap, true);
  });
}

test('a saved refusal wins over a stale receipt poll for the same replacement', async () => {
  const { wallet } = swapFixture();
  const short = wallet.shortAddress();
  const row = { id: 'replacement', short, kind: 'send', repeatSwap: true, status: 'queued', payload: spendBytes(73, 0) };
  W.pendingPut(short, row);
  const receipt = { id: row.id, status: 'refused', error: 'leader declined' };
  globalThis.__tacitV2.routeFetch = async () => {
    W.pendingPut(short, { ...row, status: 'refused', receipt });
    return { ok: true, json: async () => ({ id: row.id, status: 'queued' }) };
  };
  assert.deepEqual(await W.waitReceipt(row, { timeoutMs: 0 }), receipt);
});

test('a refused older escrow still warns before direct submission after its replacement is gone', async t => {
  const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
  const { wallet, rows, swap } = swapFixture();
  await assert.rejects(swap(), /stop before posting/);
  const short = wallet.shortAddress(), id = 'original', payload = spendBytes(75, 0);
  W.pendingPut(short, { id, short, payload, kind: 'send', asset: 3, amount: '1000000000',
    recipient: rows()[0].escrow, status: 'queued', acceptedAt: Date.now() - 7200000 });
  const route = globalThis.__tacitV2.routeFetch;
  globalThis.__tacitV2.enabled = true;
  globalThis.__tacitV2.routeFetch = (url, init) => url.endsWith('/receipt/' + id)
    ? { ok: true, json: async () => ({ id, status: 'refused', error: 'invalid fee' }) }
    : route(url, init);
  const forces = [], prompts = [];
  const prior = globalThis.confirm;
  t.after(() => { globalThis.confirm = prior; });
  globalThis.confirm = question => { prompts.push(question); return false; };
  const binding = { pending: opts => W.reconcilePending(wallet, opts), force: async p => { forces.push(p); return {}; } };
  // Both the first refusal and the saved refusal after reopening must be guarded.
  for (let i = 0; i < 2; i++) {
    let click;
    const root = { innerHTML: '', querySelector: () => null, addEventListener(type, fn) { if (type === 'click') click = fn; } };
    const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
    ui.render({ root });
    await ui.refresh();
    assert.equal(ui.state.progress.stage, 'refused');
    assert.equal(ui.state.progress.repeatSwap, undefined);
    assert.equal(ui.state.progress.legacySwap, true);
    assert.match(root.innerHTML, /data-v2-force[ >]/);
    click({ target: { closest: s => s === '[data-v2-force]' ? {} : null } });
    assert.match(prompts[i], /Both payments could go through/);
    assert.deepEqual(forces, []);
  }
});

for (const mode of ['repeat', 'legacy', 'first', 'ordinary']) {
  test('review a missing withdrawal after reload: ' + mode, async t => {
    const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');
    const { wallet, rows, swap } = swapFixture();
    await assert.rejects(swap(), /stop before posting/);
    const short = wallet.shortAddress(), started = Date.now();
    let now = started, posts = 0, landed = false;
    t.mock.method(Date, 'now', () => now);
    const row = { id: 'second', short, kind: 'send', status: 'queued', asset: 3, acceptedAt: started,
      recipient: mode === 'ordinary' ? eth : rows()[0].escrow, amount: '1000000000', payload: spendBytes(75, 0) };
    if (mode === 'repeat' || mode === 'first') row.repeatSwap = mode === 'repeat';
    W.pendingPut(short, row);
    const route = globalThis.__tacitV2.routeFetch;
    globalThis.__tacitV2.enabled = true;
    globalThis.__tacitV2.routeFetch = async (url, init) => {
      if (url.endsWith('/spend')) posts++;
      else if (url.endsWith('/receipt/second') && !landed) return { ok: false, status: 404 };
      else if (!url.endsWith('/receipt/second')) return route(url, init);
      return { ok: true, json: async () => ({ id: 'second', status: landed ? 'landed' : 'queued' }) };
    };
    if (mode === 'first' || mode === 'ordinary') {
      await W.reconcilePending(wallet);
      assert.equal(posts, 1);
      return;
    }
    const forced = [], reviews = [];
    const confirmPost = info => { reviews.push(info.fee); return true; };
    const binding = { force: async (payload, options) => { assert.equal(await options.confirmPost({ fee: 42n }), true); forced.push(payload); return {}; },
      pending: opts => W.reconcilePending(wallet, opts),
      releaseWithdrawal: (p, confirm) => W.releaseWithdrawal(wallet, p, confirm) };
    const open = async () => {
      let click;
      const root = { innerHTML: '', querySelector: () => null, addEventListener(type, fn) { if (type === 'click') click = fn; } };
      const ui = createV2Ui({ confirmPost, getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
      ui.render({ root });
      await ui.refresh();
      return { root, ui, press: (key, dataset = {}) => click({ target: { closest: s => s === '[' + key + ']' ? { dataset } : null } }) };
    };
    const initial = await open();
    assert.match(initial.root.innerHTML, /data-v2-unlock/);
    assert.doesNotMatch(initial.root.innerHTML, /data-v2-force[ >]/);
    assert.equal(W.sendLocked(wallet), true);
    await assert.rejects(W.send(wallet, 3, 500000000n, eth), /earlier spend/);
    now += 3600000;
    assert.match((await open()).root.innerHTML, /data-v2-force[ >]/);
    now += 47 * 3600000;
    W.pendingPut(short, { ...row, id: 'local:other', payload: spendBytes(74, 0), recipient: eth,
      acceptedAt: now, status: 'unsent', repeatSwap: false });
    const page = await open();
    assert.match(page.root.innerHTML, /data-v2-withdrawal="second"/);
    page.press('data-v2-withdrawal', { v2Withdrawal: 'second' });
    assert.match(page.root.innerHTML, /data-v2-force[ >]/);
    const selected = page.ui.state.progress;
    assert.throws(() => W.releaseWithdrawal(wallet, { ...selected, payload: '0xdead' }, () => true), /changed/);
    assert.throws(() => W.releaseWithdrawal(wallet, selected, () => {
      W.pendingPut(short, { id: row.id, leader: null });
      return true;
    }), /changed/);
    W.pendingPut(short, { id: row.id, leader: 'paused' });
    const prior = globalThis.confirm;
    t.after(() => { globalThis.confirm = prior; });
    globalThis.confirm = () => false;
    page.press('data-v2-unlock');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(W.sendLocked(wallet), true);
    globalThis.confirm = question => { assert.match(question, /does not cancel/); return true; };
    page.press('data-v2-unlock');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(page.root.innerHTML, /Sending is unlocked/);
    assert.equal(W.sendLocked(wallet), false);
    await assert.rejects(W.send(wallet, 3, 500000000n, eth, { confirm: () => false }), /Cancelled/);
    const retained = (await W.reconcilePending(wallet)).find(r => r.id === row.id);
    assert.equal(retained.payload, row.payload);
    assert.equal(retained.released, true);
    assert.throws(() => W.releaseWithdrawal(wallet, retained, () => true), /changed/);
    let prompts = 0;
    await assert.rejects(swap({ confirmNewSwap: () => { prompts++; return false; } }, undefined, eth, 2n), /unsent withdrawal/);
    assert.equal(prompts, 1);
    const warnings = [];
    globalThis.confirm = question => { warnings.push(question); return false; };
    page.press('data-v2-force');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Both payments could go through/);
    assert.deepEqual(forced, []);
    // The older original remains reachable alongside the newer replacement.
    W.pendingPut(short, { id: 'local:other', acceptedAt: started - 1 });
    const reopened = await open();
    assert.equal(reopened.ui.state.progress.id, row.id);
    assert.match(reopened.root.innerHTML, /data-v2-withdrawal="local:other"/);
    reopened.press('data-v2-withdrawal', { v2Withdrawal: 'local:other' });
    await reopened.ui.refresh();
    assert.equal(reopened.ui.state.progress.id, 'local:other');
    assert.match(reopened.root.innerHTML, /data-v2-force[ >]/);
    reopened.press('data-v2-force');
    assert.equal(warnings.length, 2);
    assert.deepEqual(forced, []);
    globalThis.confirm = () => true;
    reopened.press('data-v2-force');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(forced, [spendBytes(74, 0)]);
    assert.deepEqual(reviews, [42n], 'the duplicate warning does not replace escrow review');
    landed = true;
    assert.equal((await W.reconcilePending(wallet)).find(r => r.id === row.id).status, 'landed');
    // After a scan retires the replacement, the original is the only row left.
    localStorage.setItem('tacit-v2-pending:' + short, JSON.stringify(W.pendingRead(short).filter(p => p.id !== row.id)));
    const alone = await open();
    assert.equal(alone.ui.state.progress.id, 'local:other');
    assert.match(alone.root.innerHTML, /data-v2-force[ >]/);
    globalThis.confirm = question => { warnings.push(question); return false; };
    alone.press('data-v2-force');
    assert.match(warnings[2], /Both payments could go through/);
    assert.deepEqual(forced, [spendBytes(74, 0)]);
    assert.deepEqual(reviews, [42n], 'the duplicate warning does not replace escrow review');
    assert.equal(posts, 0);
  });
}
