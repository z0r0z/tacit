import assert from 'node:assert/strict';
import { createV2Ui } from '../dapp/starfish/wallet/starfish-v2.js';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const feeBody = { assets: [{ asset: 1, least: '1000', tip: '17168', fee: '18000', depositFee: '17200', pool: '250000000', shares: '250000000', cap: '1000000000' }] };
const stateBody = { height: 3, pools: [{ asset: 1, pool: '250000000', cap: '1000000000' }] };
function mount(options = {}, { nodeUp = true } = {}) {
  globalThis.__tacitV2 = { enabled: true, routeFetch: (url, opts) => globalThis.fetch(url.replace('https://api.tacit.finance/v2-beta', 'http://127.0.0.1:1'), opts) };
  const net = { up: nodeUp, reads: 0 };
  globalThis.fetch = async (url) => {
    net.reads++;
    if (!net.up) return { ok: false, status: 503 };
    const path = new URL(url).pathname;
    return { ok: true, json: async () => (path === '/fee' ? feeBody : path === '/state' ? stateBody : {}) };
  };
  let handler = null;
  const root = { innerHTML: '', querySelector: () => null, addEventListener: (t, f) => { if (t === 'click') handler = f; } };
  const ui = createV2Ui(options);
  ui.render({ root });
  const press = (attr, dataset = {}) => handler({ target: { closest: (sel) => (sel === `[${attr}]` ? { dataset } : null) } });
  const goDisabled = () => /data-v2-go\s+disabled/.test(root.innerHTML);
  return { ui, root, press, net, goDisabled, html: () => root.innerHTML, end: () => { globalThis.fetch = undefined; delete globalThis.__tacitV2; } };
}

// Losing a wallet response must not turn a pre-announced proof into a success card.
{
  const row = { id: 'lost', kind: 'deposit', asset: 3, amount: '30000000000', acceptedAt: 1700000000000, uncertain: true, payload: '0x01', status: 'queued' };
  let rows = [], landed = false;
  const binding = {
    pending: async options => {
      if (landed) options.onStage('landed', { ...row, receipt: { status: 'landed', id: row.id, height: 7 } });
      return rows;
    },
    deposit: async (_, amount, options) => {
      options.onStage('wallet', row);
      rows = [row];
      throw Object.assign(new Error('Your deposit may have been sent.'), { said: true, uncertain: row });
    },
  };
  const open = () => mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  const m = open();
  await m.ui.refresh();
  m.ui.state.amount = '1';
  m.press('data-v2-go'); await tick(30);
  assert.match(m.html(), /Deposit unconfirmed/);
  m.end();
  const n = open();
  await n.ui.refresh();
  assert.match(n.html(), /300 DAI deposit started at/);
  assert.match(n.html(), /class="v2-fee-on">, added on top/);
  assert.doesNotMatch(n.html(), /Room:/, 'a pool below 80% leaves room for recovery');
  n.ui.state.amount = '9';
  n.ui.render();
  assert.match(n.html(), /Room:/, 'show available room when the typed deposit exceeds it');
  assert.ok(n.html().includes(new Date(row.acceptedAt).toLocaleString()));
  assert.match(n.html(), /Check your wallet activity/);
  assert.doesNotMatch(n.html(), /so far|Send it yourself|Nothing was sent/);
  rows = []; landed = true;
  n.ui.state.readAt = 0; await n.ui.refresh();
  assert.match(n.html(), /block 7 took it\. Your wallet is checking that block against Ethereum before it counts\./);
  n.end();
  const cold = open();
  await cold.ui.refresh();
  assert.match(cold.html(), /block 7 took it\. Your wallet is checking that block against Ethereum before it counts\./, 'already landed when the tab reopens');
  cold.end();
}

// Recovery remains reachable for a second deposit even when another card is active.
{
  const rows = ['first', 'second'].map(id => ({ id, asset: 1, kind: 'deposit', amount: '300000', acceptedAt: 1, uncertain: true, reclaim: {}, status: 'refused' }));
  const reclaimed = [];
  const binding = {
    pending: async () => rows.map(r => ({ ...r })),
    reclaim: async id => { reclaimed.push(id); return {}; },
    reviewDeposit: async id => { rows.find(r => r.id === id).reviewed = true; },
  };
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  await m.ui.refresh();
  assert.match(m.html(), /seven days/);
  assert.match(m.html(), /data-v2-reclaim="second"/);
  assert.doesNotMatch(m.html(), /Send it yourself/);
  m.press('data-v2-reclaim', { v2Reclaim: 'second' }); await tick();
  assert.deepEqual(reclaimed, ['second']);
  globalThis.confirm = () => false;
  m.press('data-v2-review-deposit', { v2ReviewDeposit: 'first' }); await tick();
  assert.ok(!rows[0].reviewed);
  globalThis.confirm = () => true;
  m.press('data-v2-review-deposit', { v2ReviewDeposit: 'first' }); await tick();
  delete globalThis.confirm;
  assert.equal(rows[0].reviewed, true);
  assert.match(m.html(), /data-v2-reclaim="first"/);
  assert.doesNotMatch(m.html(), /data-v2-review-deposit="first"/);
  assert.match(m.html(), /data-v2-review-deposit="second"/);
  m.end();
}

// The row is stored as uncertain before the wallet prompt opens. A refresh that reads it then must not
// warn about a deposit this page is still sending, or has sent. Only a lost reply brings the warning.
for (const ends of ['during the prompt', 'after the hash', 'after the next deposit starts', 'after a lost reply']) {
  const row = { id: 'own', kind: 'deposit', asset: 1, amount: '300000', acceptedAt: 1700000000000, uncertain: true, reclaim: {}, payload: '0x01', status: 'queued' };
  let stored = [], answer, reply, reads = 0, deposits = 0;
  const binding = {
    pending: () => { const rows = stored.map(r => ({ ...r })); return reads++ ? new Promise(r => { answer = () => r(rows); }) : rows; },
    deposit: async (_, amount, options) => {
      if (deposits++) return new Promise(() => {}); // the next one is still proving
      stored = [row];
      options.onStage('wallet', row);
      await new Promise((ok, lost) => { reply = { ok, lost }; });
      stored = [{ ...row, uncertain: false }];
      options.onStage('accepted', { ...stored[0] });
      return new Promise(() => {}); // still waiting for a block
    },
  };
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  await m.ui.refresh();
  m.ui.state.amount = '0.003';
  m.press('data-v2-go'); await tick();
  assert.match(m.html(), /Nothing moves until you do/);
  m.ui.state.readAt = 0;
  const read = m.ui.refresh(); await tick();
  const lost = ends === 'after a lost reply';
  if (ends === 'during the prompt') { answer(); await read; }
  else {
    if (lost) reply.lost(Object.assign(new Error('Your deposit may have been sent.'), { said: true, uncertain: row }));
    else reply.ok();
    await tick();
    if (ends === 'after the next deposit starts') { m.ui.state.amount = '0.003'; m.press('data-v2-go'); await tick(); assert.equal(deposits, 2); }
    answer(); await read;
  }
  if (lost) {
    assert.match(m.html(), /Deposit unconfirmed/, ends);
    assert.match(m.html(), /data-v2-reclaim="own"/, ends);
  } else assert.doesNotMatch(m.html(), /Deposit recovery|Deposit unconfirmed|may have been sent/, ends);
  if (ends === 'after the hash') assert.match(m.html(), /over a day so far/);
  m.end();
}

// A refresh reads the rows when it begins and shows them when its slowest read is done. What the page learned in between is newer.
{
  const base = { kind: 'deposit', asset: 1, amount: '300000', acceptedAt: 1700000000000, reclaim: {}, payload: '0x01', status: 'queued' };
  const first = { ...base, id: 'first', uncertain: false }, second = { ...base, id: 'second', uncertain: true };
  let verified = false, stored, gated, answers, proved, reply, deposits, next, land, accept, cancel;
  const binding = {
    pending: ({ onStage }) => {
      // As the wallet does: a landed row is removed and reported once.
      const gone = stored.find(r => r.id === land);
      if (gone) { stored = stored.filter(r => r !== gone); onStage('landed', { ...gone, seen: verified, scannedDeposit: verified, receipt: { status: 'landed', id: land, height: 7 } }); }
      const rows = stored.map(r => ({ ...r })); return gated ? new Promise(r => answers.push(() => r(rows))) : rows;
    },
    deposit: async (_, amount, options) => {
      if (deposits++) return next(options);
      await new Promise(r => { proved = r; });
      stored = [...stored, second];
      options.onStage('wallet', second);
      await new Promise((ok, lost) => {
        accept = ok;
        cancel = () => { stored = stored.filter(r => r.id !== 'second'); lost(Object.assign(new Error('You cancelled.'), { said: true, dropped: true, droppedId: 'second' })); };
        reply = () => lost(Object.assign(new Error('Your deposit may have been sent.'), { said: true, uncertain: second }));
      });
      stored = stored.map(r => (r.id === 'second' ? { ...r, uncertain: false } : r));
      options.onStage('accepted', { ...second, uncertain: false });
      return new Promise(r => { next.landed = () => { options.onStage('landed', { ...second, receipt: { status: 'landed', id: 'second', height: 8 } }); r({ receipt: { status: 'landed', id: 'second', height: 8 } }); }; });
    },
    // Simulate a reopened form directly. Freeze now refuses to interrupt a busy wallet.
    reviewDeposit: async id => { stored = stored.map(r => (r.id === id ? { ...r, reviewed: true } : r)); },
  };
  const open = async rows => {
    stored = rows; gated = false; answers = []; deposits = 0; land = null; next = () => new Promise(() => {});
    const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
    await m.ui.refresh();
    m.read = () => { m.ui.state.readAt = 0; return m.ui.refresh(); };
    m.go = async () => { m.ui.state.amount = '0.003'; m.press('data-v2-go'); await tick(); };
    return m;
  };
  const warned = /Deposit unconfirmed[\s\S]*data-v2-reclaim="second"/;

  // The read began before the second deposit was saved, and ends after its reply is lost.
  let m = await open([first]);
  assert.match(m.html(), /over a day so far/);
  gated = true;
  let read = m.read();
  await m.go(); proved(); await tick(); reply(); await tick();
  assert.match(m.html(), warned);
  answers[0](); await read; await tick();
  assert.match(m.html(), warned, 'an older read does not replace the warning');
  assert.equal(answers.length, 2, 'the rows are read again at once');
  answers[1](); await tick();
  assert.match(m.html(), warned);
  assert.equal(answers.length, 2, 'and only once');
  m.end();

  // A read that began before a dismissal does not bring the warning back.
  m = await open([second]);
  assert.match(m.html(), warned);
  gated = true; read = m.read(); await tick();
  globalThis.confirm = () => true;
  m.press('data-v2-review-deposit', { v2ReviewDeposit: 'second' }); await tick();
  delete globalThis.confirm;
  assert.match(m.html(), /data-v2-reclaim="second"/, 'reclaim stays while the rows are read again');
  answers[0](); await read; await tick();
  assert.doesNotMatch(m.html(), /Deposit unconfirmed|data-v2-review-deposit/);
  assert.match(m.html(), /data-v2-reclaim="second"/);
  m.end();

  // A newer deposit owns the card. The older one is still known to be in its prompt, and its lost reply still counts.
  m = await open([]);
  await m.go(); m.ui.state.busy = false; await tick(); await m.go();
  assert.equal(deposits, 2);
  proved(); await tick(); await m.read();
  assert.doesNotMatch(m.html(), /Deposit recovery|may have been sent/);
  reply(); await tick();
  assert.match(m.html(), /data-v2-reclaim="second"/);
  m.end();

  // The same, with a read that began before the older one was saved.
  m = await open([]);
  await m.go(); m.ui.state.busy = false; await tick(); await m.go();
  gated = true; read = m.read(); proved(); await tick(); reply(); await tick();
  answers[0](); await read; await tick();
  assert.match(m.html(), /data-v2-reclaim="second"/);
  m.end();

  // If the card shows the older deposit, its ending changes the card.
  for (const lost of [true, false]) {
    m = await open([]);
    await m.go(); proved(); await tick(); m.ui.state.busy = false; await tick();
    next = async () => { throw Object.assign(new Error('You cancelled.'), { said: true }); };
    await m.go(); await m.read();
    if (lost) reply(); else cancel();
    await tick();
    if (lost) assert.match(m.html(), warned);
    else assert.doesNotMatch(m.html(), /so far|data-v2-reclaim="second"/);
    m.end();
  }

  // Starting a repeat and cancelling it leaves the lost deposit's recovery in place, with or without a read during its prompt.
  for (const during of [true, false]) {
    m = await open([]);
    next = async () => { throw Object.assign(new Error('You cancelled.'), { said: true }); };
    await m.go(); proved(); await tick();
    if (during) await m.read();
    reply(); await tick();
    assert.match(m.html(), warned);
    await m.go();
    assert.match(m.html(), /You cancelled/);
    assert.match(m.html(), /data-v2-reclaim="second"[\s\S]*data-v2-review-deposit="second"/, 'read during the prompt: ' + during);
    m.end();
  }

  // A landing seen by a read that is then out of date is not lost.
  m = await open([{ ...first, uncertain: true, acceptedAt: second.acceptedAt + 1 }, second]);
  assert.match(m.html(), /Deposit unconfirmed[\s\S]*data-v2-reclaim="first"/);
  gated = true; land = 'first'; read = m.read(); await tick();
  globalThis.confirm = () => true;
  m.press('data-v2-review-deposit', { v2ReviewDeposit: 'second' }); await tick();
  delete globalThis.confirm;
  answers[0](); await read; await tick();
  assert.match(m.html(), /block 7 took it\. Your wallet is checking that block against Ethereum before it counts\./);
  assert.doesNotMatch(m.html(), /Deposit unconfirmed|data-v2-reclaim="first"/);
  answers[1](); await tick();
  assert.match(m.html(), /block 7 took it\. Your wallet is checking that block against Ethereum before it counts\./);
  m.end();

  // An older read does not take a landing back.
  m = await open([]);
  await m.go(); proved(); await tick(); accept(); await tick();
  assert.match(m.html(), /over a day so far/);
  gated = true; read = m.read(); await tick();
  next.landed(); await tick();
  answers[0](); await read; await tick();
  assert.match(m.html(), /block 8 took it\. Your wallet is checking that block against Ethereum before it counts\./);
  m.end();

  // A refused deposit can still land (it may be posted to Ethereum directly).
  for (const posted of [false, true]) {
    m = await open([{ ...first, status: 'refused' }]);
    assert.match(m.html(), /The node refused this submission/);
    if (posted) m.ui.state.progress = { ...m.ui.state.progress, stage: 'forced' };
    land = 'first'; await m.read();
    assert.match(m.html(), /block 7 took it\. Your wallet is checking that block against Ethereum before it counts\./, 'posted: ' + posted);
    assert.doesNotMatch(m.html(), /refused/);
    m.end();
  }

  // Seen to land during its own prompt. The wallet reports that once, so whichever way the prompt then ends, the card says it landed.
  for (verified of [true, false]) for (const lost of [true, false]) {
    m = await open([]);
    await m.go(); proved(); await tick();
    land = 'second'; await m.read();
    assert.match(m.html(), /Nothing moves until you do/);
    if (lost) reply(); else accept();
    await tick();
    assert.match(m.html(), verified ? /Final on Ethereum/ : /block 7 took it\. Your wallet is checking that block against Ethereum before it counts\./, 'reply lost: ' + lost);
    assert.doesNotMatch(m.html(), /so far|Deposit unconfirmed|data-v2-reclaim="second"/, 'reply lost: ' + lost);
    assert.ok(!m.goDisabled(), 'another deposit can be made');
    m.end();
  }

  // An older deposit lands after a newer press took the card. A read that began before does not bring it back.
  m = await open([]);
  await m.go(); proved(); await tick(); accept(); await tick();
  const { landed } = next;
  gated = true; read = m.read(); await tick();
  next = async () => { throw Object.assign(new Error('You cancelled.'), { said: true }); };
  await m.go(); landed(); await tick();
  answers[0](); await read; await tick();
  assert.match(m.html(), /You cancelled/);
  assert.doesNotMatch(m.html(), /so far/);
  m.end();

  // An older deposit's lost reply is listed, but does not take the card from a newer deposit.
  m = await open([]);
  await m.go(); m.ui.state.busy = false; await tick();
  next = async options => { options.onStage('wallet', { ...second, id: 'third' }); return new Promise(() => {}); };
  await m.go(); proved(); await tick(); reply(); await tick();
  assert.match(m.html(), /Nothing moves until you do/);
  assert.doesNotMatch(m.html(), /Deposit unconfirmed/);
  assert.match(m.html(), /data-v2-reclaim="second"/);
  m.end();
}

// An older transaction reverted, but the later deposit landed after 72 minutes.
{
  const old = { id: 'old', kind: 'deposit', asset: 1, amount: '300000', acceptedAt: Date.now() - 1197 * 60000, status: 'queued', payload: '0xaa', reclaim: {} };
  const later = { ...old, id: 'later', acceptedAt: Date.now() - 72 * 60000 };
  let rows = [old, later], landed = false;
  const binding = {
    pending: async ({ onStage }) => {
      if (landed) onStage('landed', { ...later, receipt: { id: later.id, status: 'landed', height: 123 } });
      return rows;
    },
    reviewDeposit: async id => { assert.equal(id, old.id); rows = [{ ...rows[0], reviewed: true }]; },
  };
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  await m.ui.refresh();
  assert.match(m.html(), /72 min so far/, 'the newest deposit has priority');
  rows = [old];
  m.ui.state.progress = null;
  m.ui.state.readAt = 0; await m.ui.refresh();
  assert.match(m.html(), /19 h 57 min so far/);
  landed = true;
  rows = [{ ...old, revertedTx: '0x' + 'ab'.repeat(32) }];
  let scrolls = 0;
  m.root.querySelector = sel => sel === '#deposit-recovery' ? { scrollIntoView() { scrolls++; } } : null;
  globalThis.location = { hash: '#deposit-recovery' };
  try {
    m.ui.state.readAt = 0; await m.ui.refresh();
    m.ui.render();
    assert.equal(scrolls, 1);
    assert.match(m.html(), /id="deposit-recovery"/);
  } finally { delete globalThis.location; }
  assert.doesNotMatch(m.html(), /19 h 57 min|Send it yourself|in the queue and safe/);
  assert.match(m.html(), /Ethereum transaction reverted/);
  assert.match(m.html(), /data-v2-review-deposit="old"/);
  globalThis.confirm = () => true;
  try { m.press('data-v2-review-deposit', { v2ReviewDeposit: 'old' }); await tick(); }
  finally { delete globalThis.confirm; }
  assert.doesNotMatch(m.html(), /data-v2-review-deposit="old"|Ethereum transaction reverted|19 h 57 min/);
  assert.match(m.html(), /data-v2-reclaim="old"/);
  m.end();
}

for (const status of ['unsent', 'effects']) {
  const row = { id: 'send', kind: 'send', status: 'queued', payload: '0x01', acceptedAt: Date.now() };
  let first = true;
  const binding = { pending: async ({ onStage }) => {
    if (first) { first = false; return [row]; }
    if (status === 'unsent') return [{ ...row, status }];
    onStage('landed', { ...row, receipt: { id: row.id, status: 'landed', matched: 'effects', height: 28 } });
    return [];
  } };
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  try {
    await m.ui.refresh();
    m.ui.state.readAt = 0;
    await m.ui.refresh();
    if (status === 'unsent') {
      assert.match(m.html(), /Not accepted/);
      assert.match(m.html(), /data-v2-force/);
      assert.doesNotMatch(m.html(), /Accepted[., ·]/);
    } else assert.match(m.html(), /Landed in block 28 \(a block by another Starfish leader\)/);
  } finally { m.end(); }
}

// A leader report must survive reopening with its recovery bytes intact.
// Only the wallet's own evidence should retire the controls.
for (const kind of ['deposit', 'send']) {
  for (const stale of [false, true]) {
    const row = { id: 'saved', kind, payload: '0x01', acceptedAt: Date.now() - 8 * 86400000,
      ...(kind === 'deposit' ? { reclaim: {}, onChain: true, reclaimNow: true } : {}) };
    const receipt = { id: row.id, status: 'landed', height: 7 };
    let phase = 'leader';
    const binding = { pending: async ({ onStage }) => {
      if (phase === 'scan') {
        phase = 'done';
        if (stale) m.ui.state.rowsSeq++;
        onStage('landed', { ...row, receipt, seen: true, scannedDeposit: kind === 'deposit', scannedSend: kind === 'send' });
        return [];
      }
      if (phase === 'done') return [];
      if (phase === 'leader') onStage('landed', { ...row, receipt });
      if (phase === 'reopened') return [{ ...row, status: 'queued' }];
      return [{ ...row, status: 'landed', receipt }];
    } };
    const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
    const refresh = async () => { m.ui.state.readAt = 0; await m.ui.refresh(); };
    try {
      await m.ui.refresh();
      assert.match(m.html(), /Confirming on Ethereum/);
      assert.match(m.html(), /Send it yourself/);
      if (kind === 'deposit') assert.match(m.html(), /Take it back/);
      phase = 'offline';
      await refresh();
      assert.match(m.ui.state.status, /Confirming on Ethereum/);
      phase = 'reopened';
      await refresh();
      assert.equal(m.ui.state.progress.stage, 'accepted');
      phase = 'leader';
      await refresh();
      assert.equal(m.ui.state.progress.stage, 'landed');
      m.ui.state.busy = stale;
      m.ui.state.keepStatus = Date.now() + 60000;
      phase = 'scan';
      await refresh();
      await tick();
      m.ui.state.busy = false; m.ui.render();
      if (!stale) assert.equal(m.ui.state.keepStatus, 0, 'a verified landing clears the kept message');
      assert.match(m.html(), /Final on Ethereum/);
      assert.doesNotMatch(m.html(), /Send it yourself|Take it back|Confirming on Ethereum/);
    } finally { m.end(); }
  }
}

// A scan can finish before the outstanding send poll or forced submission returns.
for (const end of ['landed', 'timeout', 'force']) {
  const row = { id: 'late', kind: 'send', status: 'queued', acceptedAt: Date.now() - 7200000, payload: '0x01' };
  let finish, scanned = false;
  const binding = {
    pending: async ({ onStage }) => {
      if (!scanned) return end === 'force' ? [row] : [];
      onStage('landed', { ...row, seen: true, scannedSend: true });
      return [];
    },
    send: async (_, amount, to, { onStage }) => {
      onStage('accepted', row);
      return new Promise(resolve => { finish = resolve; });
    },
    force: async () => new Promise(resolve => { finish = resolve; }),
  };
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  try {
    await m.ui.refresh();
    Object.assign(m.ui.state, { mode: 'send', amount: '0.003', recipient: '0x' + '11'.repeat(20) });
    m.press(end === 'force' ? 'data-v2-force' : 'data-v2-go'); await tick();
    assert.equal(typeof finish, 'function');
    scanned = true;
    m.ui.state.readAt = 0; await m.ui.refresh();
    finish(end === 'landed' ? { id: row.id, receipt: { id: row.id, status: 'landed' } } : { id: row.id });
    await tick();
    assert.match(m.html(), /Final on Ethereum/);
    assert.doesNotMatch(m.html(), /Confirming on Ethereum|waiting for a block to take it|Send it yourself/);
    m.ui.state.status = 'error:Separate wallet warning';
    m.ui.render();
    assert.match(m.html(), /Separate wallet warning/);
  } finally { m.end(); }
}
