import assert from 'node:assert/strict';
import {
  V2_ASSETS, V2_CONTRACTS, V2_NODE_URL, V2_FORCE_DELAY_SECONDS, capRoom, classifyRecipient, createV2Ui, feeShown, feeValue, formatUnits, formatValue, isWholeV2Address, landingEstimateSeconds, parseUnits,
  shortV2Address, v2Enabled, v2Fetch, v2NodeUrl, V2_DEFAULT_ON, V2_ENABLED_STORAGE,
} from '../dapp/starfish-v2.js';

assert.deepEqual(V2_ASSETS.map((a) => a.symbol), ['ETH', 'TAC', 'DAI', 'wstETH']);
assert.equal(V2_ASSETS.find((a) => a.id === 2).least, '0.01');
assert.equal(V2_FORCE_DELAY_SECONDS, 3600);
assert.equal(V2_CONTRACTS.chain, '0x0000000000000c9e1d42cbd694a1dd3715e22d83');
assert.equal(formatUnits(parseUnits('1.234567', 18), 18, 6), '1.234567');
assert.equal(formatUnits(parseUnits('0.000010', 18), 18, 6), '0.00001');
assert.throws(() => parseUnits('1.0000000000000000001', 18), /decimal places/);

const short = `tacit2:${'ab'.repeat(32)}`;
const whole = `tacit2:${'cd'.repeat(1254)}`;
assert.equal(shortV2Address(short), short);
assert.equal(isWholeV2Address(whole), true);
assert.equal(classifyRecipient(short).kind, 'v2-short');
assert.equal(classifyRecipient(whole).kind, 'v2-whole');
assert.equal(classifyRecipient('tacit1abc').kind, 'tacit1');
assert.equal(classifyRecipient('st:eth:0xabc').kind, 'stealth');
assert.equal(classifyRecipient('0x0000000000000000000000000000000000000001').kind, 'ethereum');
assert.equal(classifyRecipient('alice.wei').kind, 'name');
assert.equal(classifyRecipient('not a recipient').kind, 'unknown');

// GET /fee as the node serves it (contracts/starfish/node/src/serve.rs `fee_quote`): value in units of 1e-8 of a token, fees in shares
const ethFee = { asset: 1, least: '1000', leastFee: '1000', tip: '11600', fee: '12600', pool: '250000000', shares: '250000000', cap: '1000000000' };
assert.equal(feeValue(ethFee), 12600n, 'least plus tip, in value units');
assert.equal(formatValue(feeValue(ethFee)), '0.000126', '0.00001 ETH least + 0.000116 ETH tip');
assert.equal(feeValue({ least: '200000' }), 200000n, 'no tip quoted: the least alone');
assert.equal(feeValue({}), null);
assert.deepEqual(capRoom(ethFee), { cap: 1_000_000_000n, pool: 250_000_000n, room: 750_000_000n });
assert.equal(formatValue(capRoom(ethFee).room, 6), '7.5', '10 ETH cap, 2.5 ETH in: 7.5 ETH of room');
assert.equal(capRoom({ cap: String((1n << 64n) - 1n), pool: '5' }).room, null, 'u64 max is no cap');
assert.equal(capRoom({ cap: '10', pool: '12' }).room, 0n, 'a lowered cap leaves no room');
assert.equal(capRoom({}, { cap: '100', pool: '40' }).room, 60n, 'from /state when /fee has not answered');
assert.equal(landingEstimateSeconds({ estimateSeconds: 90 }, {}, {}), 90, 'the node estimate drives the landing progress');
assert.equal(landingEstimateSeconds({}, {}, {}), 300, 'the landing progress has a five-minute fallback');

// a node that is not on this machine is reached through the private route or not at all
{
  const realFetch = globalThis.fetch; let direct = 0;
  globalThis.fetch = async () => { direct++; return { ok: true, json: async () => ({}) }; };
  for (const node of ['https://api.tacit.finance/v2', 'http://10.0.0.5:8797', 'not a url']) {
    globalThis.__tacitV2 = { node };
    await assert.rejects(v2Fetch('/fee'), /private route/, node);
  }
  globalThis.__tacitV2 = { node: 'http://127.0.0.1:8797' };
  await v2Fetch('/fee');
  assert.equal(direct, 1, 'only the loopback node was fetched directly');
  let routed = 0;
  globalThis.__tacitV2 = { node: 'https://api.tacit.finance/v2', routeFetch: async () => { routed++; return { ok: true, json: async () => ({ ok: 1 }) }; } };
  assert.deepEqual(await v2Fetch('/fee'), { ok: 1 });
  assert.equal(routed, 1); assert.equal(direct, 1);
  globalThis.fetch = realFetch; delete globalThis.__tacitV2; delete globalThis.__tacitRelayFetch;
}

globalThis.location = { href: 'https://tacit.finance/?v2=1' };
assert.equal(v2NodeUrl(), V2_NODE_URL, 'deployed pages use the routed production node');
delete globalThis.location;

// the one switch: v2 is off in a browser that did not turn it on, and the build default is off
{
  assert.equal(V2_DEFAULT_ON, false, 'v2 ships off: flipping V2_DEFAULT_ON is the one line that turns it on for everyone');
  const keep = { location: globalThis.location, localStorage: globalThis.localStorage, v2: globalThis.__tacitV2 };
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  delete globalThis.__tacitV2; delete globalThis.location;
  assert.equal(v2Enabled(), false, 'no page address, nothing stored: off');
  globalThis.location = { href: 'https://tacit.finance/' };
  assert.equal(v2Enabled(), false, 'an ordinary page address: off');
  globalThis.location = { href: 'https://tacit.finance/?v2=0' };
  assert.equal(v2Enabled(), false, 'v2=0 is not on');
  globalThis.location = { href: 'https://tacit.finance/?v2=1' };
  assert.equal(v2Enabled(), true, '?v2=1 turns it on');
  globalThis.location = { href: 'https://tacit.finance/' };
  store.set(V2_ENABLED_STORAGE, '1');
  assert.equal(v2Enabled(), true, 'the stored flag turns it on');
  store.set(V2_ENABLED_STORAGE, '0');
  assert.equal(v2Enabled(), false, 'a stored 0 is not on');
  assert.equal(V2_ENABLED_STORAGE, 'tacit-v2-enabled');
  globalThis.__tacitV2 = { enabled: true };
  assert.equal(v2Enabled(), true, 'the preview hook still turns it on');
  // off: nothing is drawn, no node is asked, no key is opened, no stylesheet is added
  delete globalThis.__tacitV2; store.clear();
  const realFetch = globalThis.fetch; let asked = 0;
  globalThis.fetch = async () => { asked++; return { ok: false, status: 503 }; };
  globalThis.__tacitV2 = { routeFetch: async () => { asked++; return { ok: false, status: 503 }; } };
  const host = { hidden: false, innerHTML: 'x' }, root = { innerHTML: '<b>old</b>', querySelector: () => null, addEventListener: () => { asked++; } };
  const accountRoot = { querySelector: (q) => (q === '#v2-account' ? host : null), append: () => { asked++; }, addEventListener: () => { asked++; } };
  const ui = createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => { asked++; return null; } });
  ui.render({ root, accountRoot }); ui.sync(); await ui.refresh();
  assert.equal(ui.enabled(), false);
  assert.equal(root.innerHTML, '', 'the tile is emptied');
  assert.equal(host.hidden, true, 'the account block stays hidden');
  assert.equal(asked, 0, 'v2 off: no node request, no wallet binding, no listener, nothing appended');
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete globalThis[k === 'v2' ? '__tacitV2' : k]; else globalThis[k === 'v2' ? '__tacitV2' : k] = v; }
}

// the card's main button, with no DOM: a stand-in root that keeps the click handler
async function click({ wallet, binding = null, amount = '1' }) {
  globalThis.__tacitV2 = { enabled: true, node: 'http://127.0.0.1:1' };
  const realFetch = globalThis.fetch; globalThis.fetch = async () => ({ ok: false, status: 503 });
  let handler = null, connected = 0;
  const root = { innerHTML: '', querySelector: () => null, addEventListener: (t, f) => { if (t === 'click') handler = f; } };
  const ui = createV2Ui({ getWallet: () => wallet, getBinding: () => binding, connect: () => { connected++; } });
  ui.render({ root });
  ui.state.amount = amount;
  const failed = [];
  const onRej = (e) => failed.push(e); process.on('unhandledRejection', onRej);
  handler({ target: { closest: (sel) => (sel === '[data-v2-go]' ? {} : null) } });
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onRej); globalThis.fetch = realFetch; delete globalThis.__tacitV2;
  assert.deepEqual(failed, [], 'the click handler threw');
  return { status: ui.state.status, connected, html: root.innerHTML };
}
assert.equal((await click({ wallet: null })).connected, 1, 'signed out: the button opens the sign-in once');
assert.match((await click({ wallet: { priv: '01' } })).status, /gives no v2 key/, 'a sign-in with no v2 root says so');
assert.match((await click({ wallet: { v2Root: new Uint8Array(32) } })).status, /not loaded yet\. Nothing was sent/);
{
  let asked = null;
  const binding = { deposit: async (asset, amount) => { asked = { asset, amount }; return {}; } };
  const r = await click({ wallet: { v2Root: new Uint8Array(32) }, binding });
  assert.deepEqual(asked, { asset: 1, amount: 10n ** 8n }, 'the binding is asked for the deposit in node value units');
  assert.match(r.status, /Built locally/);
}

// ---- the card's behaviour with a stand-in root, node and binding
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const feeBody = { assets: [{ asset: 1, least: '1000', tip: '17168', fee: '18000', depositFee: '17200', pool: '250000000', shares: '250000000', cap: '1000000000' }] };
const stateBody = { height: 3, pools: [{ asset: 1, pool: '250000000', cap: '1000000000' }] };
function mount(options = {}, { nodeUp = true } = {}) {
  globalThis.__tacitV2 = { enabled: true, node: 'http://127.0.0.1:1' };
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
  const press = (attr) => handler({ target: { closest: (sel) => (sel === `[${attr}]` ? {} : null) } });
  const goDisabled = () => /data-v2-go\s+disabled/.test(root.innerHTML);
  return { ui, root, press, net, goDisabled, html: () => root.innerHTML, end: () => { globalThis.fetch = undefined; delete globalThis.__tacitV2; } };
}

// A refresh can reconcile a deposit after the sending page was closed.
{
  const timers = new Set(), start = globalThis.setTimeout, stop = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const timer = start(fn, ms, ...args);
    if (ms === 60_000) timers.add(timer);
    return timer;
  };
  globalThis.clearTimeout = timer => { timers.delete(timer); stop(timer); };
  try {
    const row = { id: 'a', kind: 'deposit', status: 'queued', acceptedAt: Date.now() };
    const root = new Uint8Array(32).fill(1);
    let read = () => [row];
    const wallet = { pending: async options => read(options) };
    const m = mount({ getWallet: () => ({ v2Root: root }), getBinding: () => wallet });
    await m.ui.refresh();
    const again = async fn => { read = fn; m.ui.state.readAt = 0; await m.ui.refresh(); };
    const landed = (id, rows = [], receiptId = id) => options => {
      options?.onStage?.('landed', { id, receipt: { id: receiptId, status: 'landed', height: 5 } });
      return rows;
    };
    for (const fn of [() => [], () => { throw Error('offline'); }, landed('b'), landed('a', [], 'b')]) {
      await again(fn);
      assert.equal(m.ui.state.progress.stage, 'accepted', 'only a matching receipt proves settlement');
      assert.equal(timers.size, 1);
    }
    await again(options => {
      const rows = landed('a')(options);
      m.ui.state.progress = { ...row, id: 'new', stage: 'accepted' };
      return rows;
    });
    assert.equal(m.ui.state.progress.id, 'new', 'a late refresh cannot replace a newer card');
    await again(() => [row]);
    await again(landed('a'));
    assert.equal(m.ui.state.progress.stage, 'landed');
    assert.match(m.html(), /Final on Ethereum in block 5/);
    assert.doesNotMatch(m.html(), /Accepted, landing/);
    assert.equal(timers.size, 0, 'no minute timer left after settlement');
    await again(() => [row]);
    await again(landed('a', [{ ...row, id: 'b' }]));
    assert.equal(m.ui.state.progress.id, 'b', 'another pending operation remains visible');
    assert.equal(timers.size, 1);
    await again(() => [{ ...row, id: 'b', status: 'refused' }]);
    assert.equal(m.ui.state.progress.stage, 'refused');
    assert.equal(timers.size, 0);
    m.end();
  } finally {
    for (const timer of timers) stop(timer);
    globalThis.setTimeout = start;
    globalThis.clearTimeout = stop;
  }
}

// D6: no fee is shown until the node has quoted one (not the asset's least), a deposit shows its own fee, and a failed first read tries again
assert.equal(feeShown(null, 'deposit'), null);
assert.equal(feeShown(feeBody.assets[0], 'deposit'), 17168n, 'a deposit pays the tip alone');
assert.equal(feeShown(feeBody.assets[0], 'send'), 18168n, 'a spend of notes pays the least and the tip');
{
  const m = mount({}, { nodeUp: false });
  await tick(50);
  assert.match(m.html(), /<b>Reading…<\/b>/, 'no number before the node has quoted');
  assert.doesNotMatch(m.html(), /0\.00001 ETH/, 'the least is not shown as the fee');
  assert.match(m.html(), /The node did not answer\. Trying again…/);
  m.net.up = true;
  await tick(3300);
  assert.match(m.html(), /<b>0\.00017168 ETH<\/b>/, 'the retry found the fee (a deposit: the tip alone)');
  assert.match(m.html(), /7.5 ETH room left/);
  m.end();
}

// D3 / FR-5: a sign-in that lacks the v2 key (a fresh Ethereum sign-in does not ask for it; a reloaded page does not keep it) asks for it when the v2 wallet is used; it is not saved
{
  const keyless = { mode: 'eth', priv: '01' };
  const state = { wallet: keyless };
  let signed = 0, deposits = 0;
  const binding = { deposit: async () => { deposits++; return {}; } };
  const resign = async ({ onStep }) => { signed++; onStep('Sign the v2 wallet message in your wallet.'); state.wallet = { mode: 'eth', priv: '01', v2Root: new Uint8Array(32) }; };
  const m = mount({ getWallet: () => state.wallet, getBinding: () => binding, canResign: () => true, resign });
  await tick();
  assert.match(m.html(), /data-v2-resign>Sign to open<\/button>/, 'a way forward is on the tile');
  assert.match(m.html(), /one signature of its own message/, 'it says what is asked');
  assert.doesNotMatch(m.html(), /gives no v2 key/);
  m.ui.state.amount = '1';
  m.press('data-v2-go'); await tick(60);
  assert.equal(signed, 1, 'the main button signs again');
  assert.equal(deposits, 1, 'and goes on with what was pressed');
  assert.doesNotMatch(m.html(), /Sign to open/);
  m.end();
}
{
  let signed = 0;
  const state = { wallet: { mode: 'eth', priv: '01' } };
  const m = mount({ getWallet: () => state.wallet, canResign: () => true, resign: async () => { signed++; state.wallet = { mode: 'eth', priv: '01', v2Root: new Uint8Array(32) }; } });
  m.press('data-v2-resign'); await tick(40);
  assert.equal(signed, 1); assert.match(m.ui.state.status, /^info:Your v2 account is open/);
  m.end();
}
{
  // a sign-in that cannot give a v2 key says so and offers no loop; one that signs and still has none is not asked again
  const m = mount({ getWallet: () => ({ mode: 'btc', priv: '01' }), canResign: () => false, resign: async () => { throw new Error('never'); } });
  await tick();
  assert.match(m.html(), /gives no v2 key/); assert.doesNotMatch(m.html(), /data-v2-resign/);
  m.end();
  let signed = 0; const w = { mode: 'passkey', priv: '01' };
  const n = mount({ getWallet: () => w, canResign: () => true, resign: async () => { signed++; } });
  n.ui.state.amount = '1';
  n.press('data-v2-go'); await tick(40);
  assert.equal(signed, 1); assert.match(n.ui.state.status, /gives no v2 key/);
  assert.doesNotMatch(n.html(), /data-v2-resign/, 'not offered again for the same sign-in');
  n.press('data-v2-go'); await tick(40);
  assert.equal(signed, 1, 'and not asked again');
  n.end();
  // a cancelled signature is a calm line, not an error
  const c = mount({ getWallet: () => ({ mode: 'eth', priv: '01' }), canResign: () => true, resign: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  c.press('data-v2-resign'); await tick(40);
  assert.match(c.ui.state.status, /^info:Cancelled\. Nothing was changed\.$/);
  assert.equal(c.ui.state.busy, false);
  c.end();
  // a failed one goes through the page's own words
  const f = mount({ getWallet: () => ({ mode: 'eth', priv: '01' }), canResign: () => true, errorText: () => 'Switch your wallet to the account you opened with.', resign: async () => { throw new Error('signature is from 0xabc, not 0xdef'); } });
  f.press('data-v2-resign'); await tick(40);
  assert.equal(f.ui.state.status, 'error:Switch your wallet to the account you opened with.');
  f.end();
}

// D5: a deposit the node has accepted frees the button (and keeps its card); a newer press owns the card, and an older one finishing late does not take it back
{
  const root32 = new Uint8Array(32);
  const calls = [];
  const finish = [], accepts = [];
  const binding = { deposit: (asset, amount, options) => new Promise((resolve) => {
    const n = calls.push({ asset, amount }); options.onStage('sending', {}); options.onStage('wallet', {});
    const accept = () => options.onStage('accepted', { id: `id${n}`, acceptedAt: Date.now() });
    if (n === 1) setTimeout(accept, 5); else accepts.push(accept);
    finish.push(() => { options.onStage('landed', { receipt: { status: 'landed', height: 5 } }); resolve({ id: `id${n}`, receipt: { status: 'landed', height: 5 }, pending: { id: `id${n}` } }); });
  }) };
  const m = mount({ getWallet: () => ({ v2Root: root32 }), getBinding: () => binding });
  m.ui.state.amount = '1';
  m.press('data-v2-go'); await tick(2);
  assert.equal(m.goDisabled(), true, 'busy while it asks the wallet');
  assert.match(m.html(), /Waiting for your wallet/);
  await tick(40);
  assert.equal(m.goDisabled(), false, 'accepted: the button is back');
  assert.match(m.html(), /Accepted, landing in ~\d+ min/, 'and the card stays');
  m.press('data-v2-go'); await tick(2);
  assert.equal(calls.length, 2, 'a second deposit may be made while the first waits');
  assert.equal(m.goDisabled(), true);
  finish[0](); await tick(20);
  assert.equal(m.goDisabled(), true, 'the first one landing late does not free the second');
  assert.match(m.html(), /Waiting for your wallet/, 'nor take its card');
  accepts[0](); await tick(10);
  assert.equal(m.goDisabled(), false, 'the second one accepted: the button is back');
  assert.match(m.html(), /Accepted, landing in/);
  finish[1](); await tick(20);
  assert.equal(m.goDisabled(), false);
  assert.match(m.html(), /Landed/);
  m.end();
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
  assert.ok(n.html().includes(new Date(row.acceptedAt).toLocaleString()));
  assert.match(n.html(), /Check your wallet activity/);
  assert.doesNotMatch(n.html(), /Accepted, landing|Send it yourself|Nothing was sent/);
  rows = []; landed = true;
  n.ui.state.readAt = 0; await n.ui.refresh();
  assert.match(n.html(), /Final on Ethereum in block 7/);
  n.end();
  const cold = open();
  await cold.ui.refresh();
  assert.match(cold.html(), /Final on Ethereum in block 7/, 'already landed when the tab reopens');
  cold.end();
}

// D7: a deposit whose send failed leaves no card, no record in the list, and says why in plain words
{
  const root32 = new Uint8Array(32);
  const raw = '{"jsonrpc":"2.0","error":{"code":-32602,"message":"Archive requests require a personal token."}}';
  let pendingRows = [{ id: 'dropped-1', status: 'queued', payload: '0x01', kind: 'deposit' }];
  const binding = {
    pending: async () => pendingRows,
    deposit: async (asset, amount, options) => {
      options.onStage('sending', {}); options.onStage('wallet', {});
      throw Object.assign(new Error('Your wallet could not reach Ethereum to set up this deposit. Nothing was sent. Try again in a moment.'), { said: true, dropped: true, droppedId: 'dropped-1' });
    },
  };
  const m = mount({ getWallet: () => ({ v2Root: root32 }), getBinding: () => binding });
  m.ui.state.amount = '1';
  m.press('data-v2-go'); await tick(30);
  assert.equal(m.ui.state.progress, null, 'the card is gone');
  assert.doesNotMatch(m.html(), /v2-progress-card/);
  assert.equal(m.ui.state.status, 'error:Your wallet could not reach Ethereum to set up this deposit. Nothing was sent. Try again in a moment.');
  assert.equal(m.goDisabled(), false);
  assert.equal(m.ui.state.amount, '1', 'the amount stays');
  // a read that began before the failure cannot bring the row back as a card
  m.ui.state.readAt = 0; await m.ui.refresh(); await tick(10);
  assert.equal(m.ui.state.progress, null); assert.deepEqual(m.ui.state.pending, []);
  m.end();
  // an error that is not in plain words goes through the page's translation, never raw
  const n = mount({ getWallet: () => ({ v2Root: root32 }), getBinding: () => ({ deposit: async () => { throw new Error(raw); } }), errorText: () => 'The network took too long to answer. Try again.' });
  n.ui.state.amount = '1';
  n.press('data-v2-go'); await tick(30);
  assert.equal(n.ui.state.status, 'error:The network took too long to answer. Try again.');
  assert.doesNotMatch(n.html(), /jsonrpc/);
  assert.equal(n.ui.state.progress, null, 'the "Sending" card of a send that never went is cleared too');
  n.end();
}



// Distinguish a match on published effects from a direct receipt. A refusal
// from this node cannot establish whether the peer already included the spend.
for (const receipt of [
  { status: 'refused', error: 'a note it spends, or its deposit, is spent' },
  { status: 'landed', matched: 'effects', height: 6 },
]) {
  const m = mount({ getWallet: () => ({ v2Root: new Uint8Array(32) }),
    getBinding: () => ({ deposit: async () => ({ receipt, id: 'ab' }) }) });
  m.ui.state.amount = '1';
  m.press('data-v2-go');
  await tick(20);
  assert.doesNotMatch(m.html() + m.ui.state.status, /Nothing has landed|Your notes are not spent|Final on Ethereum/);
  assert.match(m.html(), receipt.matched ? /could not confirm the exact submission/ : /Check your wallet history/);
  m.end();
}

// A spent refusal can come from admission or from pruning. Keep the separate
// reclaim option, and guard the click handler against a stale force button.
for (const [error, spent] of [
  ['a note it spends, or its deposit, is spent', true],
  ['no longer takeable: a note or deposit it spends is spent', true],
  ['nullifier already spent', true],
  ['its deposit was not made on Ethereum in time', false],
]) {
  let calls = 0;
  const binding = {
    deposit: async () => ({ id: 'ab', payload: '0x1234', pending: { kind: 'deposit', reclaim: {} },
      receipt: { status: 'refused', error } }),
    force: async (_, options) => {
      calls++;
      assert.equal(options.refusal, error);
      if (!options.confirmAnyway(error)) throw new Error('Cancelled');
      return {};
    },
  };
  const prompts = [];
  const m = mount({ confirmAnyway: why => { prompts.push(why); return false; }, getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => binding });
  m.ui.state.amount = '1';
  m.press('data-v2-go');
  await tick(20);
  assert.equal(m.html().includes('data-v2-force'), !spent, error);
  assert.equal(m.html().includes('data-v2-review-force'), spent);
  assert.match(m.html(), /data-v2-reclaim/);
  assert.match(m.html(), /unclaimed deposit/i);
  m.press('data-v2-force');
  await tick(10);
  assert.equal(calls, spent ? 0 : 1);
  if (spent) {
    m.press('data-v2-review-force');
    await tick(10);
  }
  assert.deepEqual(prompts, [error]);
  assert.match(m.html(), /Cancelled/);
  m.end();
}
console.log('starfish UI: all passed');
