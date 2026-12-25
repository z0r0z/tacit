// The SPX page's move into the Tide Pool (dapp/spx/tide.js): what it plans from a V1 balance, the order it runs the V1 steps in, what it sends to
// the box, that a move pressed again goes on where it stopped, and what the completion signs for.
//   node tests/spx-tide-move.test.mjs
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as LP from '../dapp/spx/tide-lp.js';

const BOX = '0x' + '22'.repeat(20), ZAP = '0x' + '2a'.repeat(20), SPX = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39';
const WRAP = '0x' + '77'.repeat(20);
const sensitive = [];
globalThis.__tideStubs = {
  walletRpcFetch: (id, opts = {}) => { sensitive.push(opts.sensitive?.()); return 'routed'; },
  apiFetch: () => () => Promise.reject(new Error('unused')),
  jsonRpc: () => async () => { throw new Error('the test gives its own chain'); },
  poolLive: LP.poolLive, selectorsWith: LP.selectorsWith,
  stepWait: LP.stepWait, liveWaits: LP.liveWaits, waitText: LP.waitText, readWaits: LP.readWaits, patchWait: LP.patchWait, addWait: LP.addWait, stateText: LP.stateText, ensureMainnet: LP.ensureMainnet,
};
const deployment = { relayAddress: null, chain: '0x' + '1a'.repeat(20), boxes: '0x' + '4a'.repeat(20), zap: ZAP, wrapper: WRAP, tokens: [WRAP, '0x' + '02'.repeat(20), '0x' + '03'.repeat(20), '0x' + '04'.repeat(20)] };
const load = async (dep) => {
  globalThis.__tacitTide = dep ? { deployment: dep } : undefined;
  const src = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
  return import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n// ${Math.random()}\n` + src).toString('base64'));
};
const M = await load(deployment);
const Off = await load(null);
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');

// a chain that answers the box's balances and the zap's quote
function chainWith(box) {
  const reads = [];
  return {
    reads,
    rpc: async (method) => (method === 'eth_getCode' ? (box.created ? '0x60' : '0x') : method === 'eth_getBalance' ? '0x' + box.eth.toString(16) : '0x'),
    read: async (to, data) => {
      reads.push([to, data.slice(0, 10)]);
      if (data.startsWith('0x70a08231')) return '0x' + word(to === SPX ? box.spx : to === PAIR ? box.lp : to === WRAP ? box.wrapped : 0n);
      if (data.startsWith('0x1fa8f8cf')) return '0x' + word(57_523_065_775n);   // the boxes' price mark
      if (data.startsWith('0xf69efc19')) { const e = BigInt('0x' + data.slice(10, 74)), s = BigInt('0x' + data.slice(74, 138)); return '0x' + word(box.mint(e, s)); }
      throw new Error(`unexpected read ${data.slice(0, 10)}`);
    },
  };
}
// the V1 side, as front/main.js gives it: notes, and each step recorded in the order it ran
function v1({ spx = [], eth = [], fee = 100n, farmOut = 'out' } = {}) {
  const ran = [], st = { spx: [...spx], eth: [...eth] };
  return {
    ran, st,
    address: () => '0x' + '99'.repeat(20),
    feeOf: async (note) => (note.fee ?? fee),
    exitFarm: async (s) => { ran.push(['farm', s.key]); if (farmOut === 'out') st.eth.push({ key: `eth-from-${s.key}`, units: 5_000n, note: { v: 5_000n } }); st.spx.push({ key: `spx-from-${s.key}`, units: 7_000n, note: { v: 7_000n } }); return farmOut; },
    takeOut: async (s) => { ran.push(['lp', s.key]); st.eth.push({ key: `eth-from-${s.key}`, units: 3_000n, note: { v: 3_000n } }); st.spx.push({ key: `spx-from-${s.key}`, units: 4_000n, note: { v: 4_000n } }); return true; },
    withdraw: async (note, to) => { ran.push(['withdraw', note.v, to]); for (const k of ['spx', 'eth']) st[k] = st[k].filter((x) => x.note !== note); },
    rescan: async () => { ran.push(['rescan']); },
    spxNotes: async () => st.spx, ethNotes: async () => st.eth,
  };
}
const holdings = {
  spx: [{ key: 's1', units: 100_000n }],
  lps: [{ key: 'l1', pid: 7, pair: 'SPX/cETH', units: 10n, spx: 4_000n, other: 3_000n, otherKind: 'eth' }, { key: 'l2', pid: 8, pair: 'cETH/TAC', units: 10n, spx: 0n, other: 1n, otherKind: 'eth' }],
  farms: [
    { key: 'f1', pid: 7, pair: 'SPX/cETH', shares: 9n, unlockAt: 0, spx: 7_000n, other: 5_000n, otherKind: 'eth' },
    { key: 'f2', pid: 9, pair: 'SPX/TAC', shares: 9n, unlockAt: 0, spx: 2_000n, other: 900n, otherKind: 'tac' },
    { key: 'f3', pid: 7, pair: 'SPX/cETH', shares: 9n, unlockAt: 2_000_000_000, spx: 1n, other: 1n, otherKind: 'eth' },
  ],
};

await check('the plan takes every SPX holding, farms first, then liquidity, then the withdrawals and the box; locked farms wait', async () => {
  const p = M.planMove(holdings, 1_800_000_000);
  assert.deepEqual(p.steps.map((s) => s.id), ['farm:f1', 'farm:f2', 'lp:l1', 'spx', 'eth', 'box']);
  assert.equal(p.spx, 100_000n + 7_000n + 2_000n + 4_000n);
  assert.equal(p.eth, 5_000n + 3_000n, 'only ETH that sits beside SPX moves');
  assert.equal(p.tac, 900n, 'the TAC half of SPX/TAC stays in V1');
  assert.deepEqual(p.kept, [{ id: 'farm:f3', why: 'locked', until: 2_000_000_000 }]);
});
await check('what is left out is left out: a farm, the plain SPX notes', async () => {
  const p = M.planMove(holdings, 1_800_000_000, (id) => id !== 'farm:f1' && id !== 'spx');
  assert.deepEqual(p.steps.map((s) => s.id), ['farm:f2', 'lp:l1', 'spx', 'eth', 'box']);
  assert.equal(p.spx, 2_000n + 4_000n);
  assert.equal(M.planMove({ spx: [], lps: [], farms: [] }).steps.length, 0, 'nothing to move, no steps');
  assert.deepEqual(M.planMove({ spx: [{ key: 's', units: 5n }] }).steps.map((s) => s.id), ['spx', 'box'], 'SPX alone: no ETH step');
});
await check('a completion asks for ROOM_BPS under what the box makes, less the tip, in whole units', async () => {
  const made = 1_000_000n * M.UNIT;
  assert.equal(M.unitsFor(made), 999_000n);
  assert.equal(M.unitsFor(made, 1_000n * M.UNIT), 998_000n);
  assert.equal(M.unitsFor(10n, 100n), 0n);
});

const runOnce = async (over = {}) => {
  const plan = M.planMove(holdings, 1_800_000_000, over.pick);
  const side = v1(over.v1);
  const job = M.newJob(3, BOX, plan, ['e-old'], over.spx0 || []);
  side.st.spx.push({ key: 's1', units: 100_000n, note: { v: 100_000n } }, { key: 'dust', units: 50n, note: { v: 50n } });
  side.st.eth.push({ key: 'e-old', units: 9_999n, note: { v: 9_999n } });
  const box = { created: false, eth: 0n, spx: 0n, lp: 0n, wrapped: 0n, mint: (e, s) => (e + s) * 10n ** 9n };
  const c = chainWith(box);
  side.withdraw = ((w) => async (note, to) => { await w(note, to); box.eth += 1n; box.spx += 1n; })(side.withdraw);
  const signed = [], saved = [];
  const wallet = { completeBox: async (...a) => { signed.push(a); if (over.failBox) throw new Error('proof failed'); return {}; } };
  const args = { host: side, wallet, job, c, save: (j) => saved.push(JSON.parse(JSON.stringify(j))), confirm: over.confirm || (async () => true), waitMs: 0, pollMs: 0 };
  return { side, job, box, c, signed, saved, args, plan };
};

await check('the move runs the V1 steps in order, sends every SPX note and only the ETH it freed, and completes box MOVE_BASE + n', async () => {
  const r = await runOnce();
  await M.runMove(r.args);
  const kinds = r.side.ran.map((x) => x[0]);
  assert.deepEqual(kinds.slice(0, 3), ['farm', 'farm', 'lp']);
  const sent = r.side.ran.filter((x) => x[0] === 'withdraw');
  assert.ok(sent.every((x) => x[2] === BOX), 'every withdrawal pays the box');
  assert.deepEqual(sent.map((x) => x[1]), [100_000n, 7_000n, 7_000n, 4_000n, 5_000n, 5_000n, 3_000n], 'SPX notes first, then the ETH the farms and liquidity freed');
  assert.ok(!sent.some((x) => x[1] === 50n), 'a note under the relay fee stays in V1');
  assert.ok(!sent.some((x) => x[1] === 9_999n), 'ETH held before the move is not sent');
  assert.equal(r.signed.length, 1);
  const [index, asset, units, opts] = r.signed[0];
  assert.equal(index, M.MOVE_BASE + 3);
  assert.equal(asset, 1);
  assert.equal(opts.refund, BOX, 'the box is its own refund address');
  assert.equal(opts.tip, 0n); assert.equal(opts.tipTo, '0x' + '99'.repeat(20), 'it names the reader\'s own account, the only one the boxes contract lets send it'); assert.equal(opts.submit, undefined, 'no relay: the reader\'s wallet sends it');
  const made = (r.box.eth + r.box.spx) * 10n ** 9n * M.TIDE.scale;
  assert.equal(units, M.unitsFor(made));
  assert.deepEqual(r.job.done, r.job.steps.map((s) => s.id));
  assert.equal(r.c.reads.filter((x) => x[1] === '0xf69efc19').length, 1, 'the zap is asked what the box mints');
});
await check('a step that stops leaves the record where it was: pressed again, the move goes on from there and sends nothing twice', async () => {
  const r = await runOnce({ failBox: true });
  await assert.rejects(M.runMove(r.args), /proof failed/);
  const kept = r.saved.at(-1);
  assert.deepEqual(kept.done, ['farm:f1', 'farm:f2', 'lp:l1', 'spx', 'eth']);
  const before = r.side.ran.length;
  r.signed.length = 0;
  const again = { ...r.args, job: kept, wallet: { completeBox: async (...a) => { r.signed.push(a); return {}; } } };
  await M.runMove(again);
  assert.equal(r.side.ran.length, before, 'no V1 step ran again');
  assert.equal(r.signed.length, 1);
});
await check('a farm exit that waits on the reader stops the move before anything is sent', async () => {
  const r = await runOnce({ v1: { farmOut: 'offered' } });
  await assert.rejects(M.runMove(r.args), /waits on you/);
  assert.ok(!r.side.ran.some((x) => x[0] === 'withdraw'));
  assert.deepEqual(r.saved, [], 'nothing is marked done');
});
await check('with "Private SPX" left out, only the SPX the liquidity steps freed is sent', async () => {
  const r = await runOnce({ pick: (id) => id !== 'spx', spx0: ['s1', 'dust'] });
  await M.runMove(r.args);
  assert.ok(!r.side.ran.some((x) => x[0] === 'withdraw' && x[1] === 100_000n), 'the note held before the move stays');
});
await check('Move rejects a changed sender during approval or the subsequent price read', async () => {
  for (const stage of ['approval', 'price']) {
    const r = await runOnce();
    let sender = r.side.address(), approved = false;
    const host = { pub: () => 'first', address: () => sender, root: () => true };
    const change = () => { sender = '0x' + '55'.repeat(20); };
    const read = r.c.read;
    r.c.read = async (...args) => {
      if (approved && stage === 'price') change();
      return read(...args);
    };
    const session = M.spendSession(() => host, async () => {
      approved = true;
      if (stage === 'approval') change();
      return true;
    });
    await assert.rejects(M.runMove({ ...r.args, ...session }), /wallet changed/i);
    assert.ok(approved);
    assert.equal(r.signed.length, 0);
    assert.ok(!r.job.submitted);
  }
});

await check('the reader turning down the self-sent completion signs nothing', async () => {
  const r = await runOnce({ confirm: async () => false });
  await assert.rejects(M.runMove(r.args), /wait in your box/);
  assert.equal(r.signed.length, 0);
});
await check('with a relay, its tip is taken out of the units and the signed completion goes to it', async () => {
  const dep = { ...deployment, relay: '/tide-move' };
  const R = await load(dep);
  globalThis.__tacitTide.relayFetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/quote') ? { ready: true, relay: '0x' + '66'.repeat(20), tip: String(5n * R.UNIT) } : { state: 'mined', txHash: '0x' + 'ab'.repeat(32) }) });
  const plan = R.planMove({ spx: [{ key: 's', units: 10n }] });
  const job = R.newJob(0, BOX, plan, []);
  const box = { created: true, eth: 0n, spx: 10n ** 12n, lp: 0n, wrapped: 0n, mint: (e, s) => s };
  const signed = [];
  const side = v1(); side.st.spx.push({ key: 's', units: 10n, note: { v: 10n } }); side.feeOf = async () => 0n;
  await R.runMove({ host: side, job, c: chainWith(box), waitMs: 0, pollMs: 0, confirm: async () => { throw new Error('a relayed move asks no wallet'); },
    wallet: { completeBox: async (...a) => { signed.push(a); return a[3].submit('0x1234'); } } });
  const [, , units, opts] = signed[0];
  assert.equal(opts.tipTo, '0x' + '66'.repeat(20)); assert.equal(opts.tip, 5n * R.UNIT);
  assert.equal(units, R.unitsFor(10n ** 12n * R.TIDE.scale, 5n * R.UNIT));
  assert.equal(typeof opts.submit, 'function');
});
await check('with the relay not answering, the reader is asked before their own wallet sends it, and told the relay is down', async () => {
  globalThis.__tacitTide = undefined;   // no relay answers
  const asked = [];
  const r = await runOnce({ confirm: async (x) => { asked.push(x); return true; } });
  await M.runMove(r.args);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].kind, 'self'); assert.equal(asked[0].relayDown, true); assert.equal(asked[0].box, BOX);
  assert.equal(r.signed[0][3].tip, 0n);
});
await check('a relay tip over a twentieth of the move is signed only once the reader has seen it', async () => {
  const R = await load(deployment);
  const made = 10n ** 12n * R.TIDE.scale, tip = made / 10n / R.UNIT * R.UNIT;
  globalThis.__tacitTide.relayFetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/quote') ? { ready: true, relay: '0x' + '66'.repeat(20), tip: String(tip) } : { state: 'mined', txHash: '0x' + 'ab'.repeat(32) }) });
  const run = async (yes) => {
    const asked = [], signed = [];
    const side = v1(); side.st.spx.push({ key: 's', units: 10n, note: { v: 10n } }); side.feeOf = async () => 0n;
    const job = R.newJob(0, BOX, R.planMove({ spx: [{ key: 's', units: 10n }] }), []);
    const box = { created: true, eth: 0n, spx: 10n ** 12n, lp: 0n, wrapped: 0n, mint: (e, s) => s };
    const p = R.runMove({ host: side, job, c: chainWith(box), waitMs: 0, pollMs: 0, confirm: async (x) => { asked.push(x); return yes; }, wallet: { completeBox: async (...a) => { signed.push(a); return a[3].submit('0x1234'); } } });
    return { p, asked, signed };
  };
  const no = await run(false);
  await assert.rejects(no.p, /wait in your box/);
  assert.equal(no.asked[0].kind, 'tip'); assert.equal(no.asked[0].tip, tip); assert.equal(no.signed.length, 0);
  const yes = await run(true);
  await yes.p;
  assert.equal(yes.signed[0][3].tip, tip);
});
await check('a relay tip over a tenth of the move is never signed, and a relay address other than the deployment\'s is refused', async () => {
  const R = await load({ ...deployment, relayAddress: '0x' + '66'.repeat(20) });
  const made = 10n ** 12n * R.TIDE.scale;
  const run = async (relay, tip) => {
    globalThis.__tacitTide.relayFetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/quote') ? { ready: true, relay, tip: String(tip) } : { state: 'mined', txHash: '0x' + 'ab'.repeat(32) }) });
    const signed = [], asked = [];
    const side = v1(); side.st.spx.push({ key: 's', units: 10n, note: { v: 10n } }); side.feeOf = async () => 0n;
    const job = R.newJob(0, BOX, R.planMove({ spx: [{ key: 's', units: 10n }] }), []);
    const box = { created: true, eth: 0n, spx: 10n ** 12n, lp: 0n, wrapped: 0n, mint: (e, s) => s };
    const p = R.runMove({ host: side, job, c: chainWith(box), waitMs: 0, pollMs: 0, confirm: async (x) => { asked.push(x); return true; }, wallet: { completeBox: async (...a) => { signed.push(a); return a[3].submit ? a[3].submit('0x1234') : undefined; } } });
    return { p, signed, asked };
  };
  const big = await run('0x' + '66'.repeat(20), made / 4n / R.UNIT * R.UNIT);
  await assert.rejects(big.p, /more than a tenth/); assert.equal(big.signed.length, 0);
  const other = await run('0x' + '77'.repeat(20), 5n * R.UNIT);
  await other.p.catch(() => {});   // the quote is dropped as if the relay were down: the reader is asked before their own wallet sends, and the foreign address is never signed
  assert.equal(other.asked[0]?.kind, 'self'); assert.ok(other.signed.every((x) => x[3].tipTo !== '0x' + '77'.repeat(20)));
});
await check('a box the relay owes a completion signs no tip and moves that much more; a relay that does not say is paid as ever', async () => {
  const R = await load({ ...deployment, relayAddress: '0x' + '66'.repeat(20) });
  const tip = 5n * R.UNIT;
  const run = async (answer) => {
    const urls = [];
    globalThis.__tacitTide.relayFetch = async (url) => {
      urls.push(url);
      if (url.endsWith('/quote')) return { ok: true, status: 200, json: async () => ({ ready: true, relay: '0x' + '66'.repeat(20), tip: String(tip) }) };
      if (url.includes('/owed-')) return answer();
      return { ok: true, status: 200, json: async () => ({ state: 'mined', txHash: '0x' + 'ab'.repeat(32) }) };
    };
    const signed = [];
    const side = v1(); side.st.spx.push({ key: 's', units: 10n, note: { v: 10n } }); side.feeOf = async () => 0n;
    const job = R.newJob(0, BOX, R.planMove({ spx: [{ key: 's', units: 10n }] }), []);
    const box = { created: true, eth: 0n, spx: 10n ** 12n, lp: 0n, wrapped: 0n, mint: (e, s) => s };
    await R.runMove({ host: side, job, c: chainWith(box), waitMs: 0, pollMs: 0, confirm: async () => true, wallet: { completeBox: async (...a) => { signed.push(a); return a[3].submit ? a[3].submit('0x1234') : undefined; } } });
    return { signed, urls };
  };
  const free = await run(async () => ({ ok: true, status: 200, json: async () => ({ owed: true }) }));
  assert.equal(free.signed[0][3].tip, 0n);
  assert.equal(free.signed[0][3].tipTo, '0x' + '66'.repeat(20), 'the relay still sends it');
  assert.ok(free.urls.some((u) => u.endsWith(`/tide-move/owed-1/${BOX.toLowerCase()}`)), free.urls.join(' '));
  for (const answer of [async () => ({ ok: true, status: 200, json: async () => ({ owed: false }) }), async () => ({ ok: false, status: 404, json: async () => ({ error: 'not a relay call' }) }),
    async () => { throw new Error('down'); }, async () => ({ ok: true, status: 200, json: async () => ({ owed: 'yes' }) })]) {
    const paid = await run(answer);
    assert.equal(paid.signed[0][3].tip, tip);
    assert.ok(free.signed[0][2] > paid.signed[0][2], 'the free one deposits the tip too');
  }
});
await check('the node preflight fails before any withdrawal when the Tide node is not answering', async () => {
  const R = await load(deployment);
  globalThis.__tacitTide.nodeFetch = async () => { throw new Error('down'); };
  await assert.rejects(R.nodePreflight(), /Nothing was moved/);
  globalThis.__tacitTide.nodeFetch = async () => ({ ok: false, status: 404 });
  await assert.rejects(R.nodePreflight(), /Nothing was moved/);
  globalThis.__tacitTide.nodeFetch = async (u) => { assert.ok(u.endsWith('/fee')); return { ok: true, status: 200 }; };
  await R.nodePreflight();
  assert.equal(await Off.nodePreflight(), undefined, 'not deployed: nothing to check');
});
await check('with no relay and no connected account nothing is proved', async () => {
  globalThis.__tacitTide = undefined;
  const r = await runOnce({ confirm: async () => true });
  r.args.host.address = () => '';
  await assert.rejects(M.runMove(r.args), /Connect an Ethereum wallet first/);
  assert.equal(r.signed.length, 0);
});
await check('a job from another deployment stops before anything is sent, and the box step waits for every withdrawal that was sent', async () => {
  const R = await load(deployment);
  const side = v1(); side.st.spx.push({ key: 's', units: 10n, note: { v: 10n } }); side.feeOf = async () => 0n;
  const job = R.newJob(0, BOX, R.planMove({ spx: [{ key: 's', units: 10n }] }), []);
  assert.ok(job.dep.includes(':'), 'the job names its deployment');
  await assert.rejects(R.runMove({ host: side, job: { ...job, dep: '0x1:0x2' }, c: chainWith({ created: true, eth: 0n, spx: 0n, lp: 0n, wrapped: 0n }), waitMs: 0, pollMs: 0 }), /another Tide Pool deployment/);
  // SPX and ETH were both sent; only the ETH has landed: no completion yet
  const both = { ...job, kinds: ['spx', 'eth'], steps: [{ id: 'box', kind: 'box' }], done: [] };
  await assert.rejects(R.runMove({ host: side, job: both, c: chainWith({ created: true, eth: 10n ** 18n, spx: 0n, lp: 0n, wrapped: 0n, mint: (e, x) => e }), waitMs: 0, pollMs: 0, wallet: { completeBox: async () => { throw new Error('must not prove'); } } }), /One of your withdrawals has not landed/);
});
await check('a box a lost relay answer left completed finishes the job instead of wedging it', async () => {
  const R = await load(deployment);
  const side = v1();
  const job = { ...R.newJob(0, BOX, { steps: [{ id: 'box', kind: 'box' }] }, []), submitted: true };
  const sliver = { created: true, eth: 0n, spx: 0n, lp: 3n, wrapped: 0n, mint: (e, x) => 0n };
  const out = await R.runMove({ host: side, job, c: chainWith(sliver), waitMs: 0, pollMs: 0, wallet: { completeBox: async () => { throw new Error('must not prove'); } } });
  assert.ok(out.done.includes('box'));
  const fresh = { ...R.newJob(0, BOX, { steps: [{ id: 'box', kind: 'box' }] }, []) };   // never sent: the same sliver is just too small, and says so
  await assert.rejects(R.runMove({ host: side, job: fresh, c: chainWith(sliver), waitMs: 0, pollMs: 0, wallet: {} }), /less than the completion costs/);
});
await check('before the Tide Pool is on mainnet the box step holds, and the panel stays hidden without the flag', async () => {
  assert.equal(Off.deployed(), false);
  assert.equal(Off.tideOpen({ getItem: () => null }), false);
  assert.equal(Off.tideOpen({ getItem: (k) => (k === 'tacit-tide' ? '1' : null) }), true);
  const job = Off.newJob(0, BOX, { steps: [{ id: 'box', kind: 'box' }] }, []);
  await assert.rejects(Off.runMove({ host: v1(), wallet: {}, job, c: chainWith({ eth: 0n, spx: 0n, lp: 0n, wrapped: 0n }) }), /not on mainnet yet/);
});
await check('the box is read through the private route (its reads are marked sensitive)', async () => {
  M.chainOf();
  assert.ok(sensitive.length >= 1 && sensitive.every((x) => x === true));
});
await check('a record that is not this module\'s is not read as a move', async () => {
  const store = new Map([['tacit-tide-move-v1:abcdefabcdefabcd', JSON.stringify({ v: 1, n: 'x', box: BOX, steps: [] })]]);
  const s = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  assert.equal(M.readJob('abcdefabcdefabcdff', s), null);
  M.writeJob('abcdefabcdefabcdff', M.newJob(1, BOX, { steps: [] }, []), s);
  assert.equal(M.readJob('abcdefabcdefabcdff', s).n, 1);
  M.writeJob('abcdefabcdefabcdff', null, s);
  assert.equal(M.readJob('abcdefabcdefabcdff', s), null);
});
// old boxes: a chain holding several boxes at once, and a wallet whose box n is at address boxAddr(n)
const boxAddr = (k) => '0x' + (0x5000 + k).toString(16).padStart(40, '0');
function chainOfBoxes(boxes) {
  const at = (a) => boxes[a] || { eth: 0n, spx: 0n, lp: 0n, wrapped: 0n };
  return {
    rpc: async (method, params) => (method === 'eth_getCode' ? (at(params[0]).created ? '0x60' : '0x') : method === 'eth_getBalance' ? '0x' + at(params[0]).eth.toString(16) : '0x'),
    read: async (to, data) => {
      if (data.startsWith('0x70a08231')) { const b = at('0x' + data.slice(34, 74)); return '0x' + word(to === SPX ? b.spx : to === PAIR ? b.lp : to === WRAP ? b.wrapped : 0n); }
      if (data.startsWith('0x1fa8f8cf')) return '0x' + word(57_523_065_775n);   // the boxes' price mark
      if (data.startsWith('0xf69efc19')) return '0x' + word(BigInt('0x' + data.slice(10, 74)) + BigInt('0x' + data.slice(74, 138)));   // the zap: one LP per wei and per SPX unit
      if (data.startsWith('0x0902f1ac')) return '0x' + word(4_000n * 10n ** 18n) + word(8n * 10n ** 17n);                                  // WETH is token0
      if (data.startsWith('0x18160ddd')) return '0x' + word(10n ** 18n);
      throw new Error(`unexpected read ${data.slice(0, 10)}`);
    },
  };
}
const boxWallet = (extra = {}) => ({ boxAt: async (index) => boxAddr(index - M.MOVE_BASE), ...extra });
await check('old boxes: every used box that still holds something, but the move in progress, with what it makes and is worth', async () => {
  const boxes = {
    [boxAddr(0)]: { created: true, eth: 0n, spx: 0n, lp: 0n, wrapped: 0n },                  // used and emptied
    [boxAddr(1)]: { created: true, eth: 0n, spx: 0n, lp: 3n, wrapped: 0n },                  // the sliver a completion left
    [boxAddr(2)]: { created: true, eth: 0n, spx: 0n, lp: 0n, wrapped: 7n * M.TIDE.scale },   // a deposit that came back
    [boxAddr(3)]: { created: false, eth: 5n, spx: 9n, lp: 0n, wrapped: 0n },                  // the move in progress
  };
  const held = await M.boxesHeld(boxWallet(), chainOfBoxes(boxes), [boxAddr(3)]);
  assert.deepEqual(held.map((b) => b.n), [1, 2]);
  assert.equal(held[0].made, 3n * M.TIDE.scale);
  assert.equal(held[1].made, 7n * M.TIDE.scale);
  assert.equal(held[0].worth.eth, 3n * 4_000n * 10n ** 18n / 10n ** 18n, 'the pair\'s WETH share of the LP');
  assert.equal(held[0].worth.spx, 3n * 8n * 10n ** 17n / 10n ** 18n);
});
await check('a deposit no block took in shows from the wallet\'s records: how much, its box, and when it may go back', async () => {
  const day = 24 * 3600, t = 1_900_000_000;
  const rows = [
    { id: 'a', kind: 'deposit', asset: 1, reclaim: { amount: '40', refund: BOX.toUpperCase() }, onChain: true, reclaimAt: t + day },
    { id: 'b', kind: 'deposit', asset: 1, reclaim: { amount: '9', refund: BOX }, onChain: true, reclaimAt: t - 5 },
    { id: 'c', kind: 'deposit', asset: 1, reclaim: { amount: '9', refund: BOX }, onChain: true, reclaimAt: t + day, reclaimNow: true },
    { id: 'd', kind: 'deposit', asset: 1, reclaim: { amount: '9', refund: BOX }, onChain: false, reclaimAt: 0 },
    { id: 'e', kind: 'deposit', asset: 2, reclaim: { amount: '9', refund: BOX }, onChain: true, reclaimAt: t },
    { id: 'f', kind: 'send', asset: 1 },
  ];
  const got = await M.refundsOf({ pending: async () => rows }, t);
  assert.deepEqual(got.map((r) => [r.id, r.now]), [['a', false], ['b', true], ['c', true]]);
  assert.equal(got[0].units, 40n); assert.equal(got[0].refund, BOX); assert.equal(got[0].madeAt, t + day - 7 * day);
  assert.deepEqual(await M.refundsOf({ pending: async () => { throw new Error('node down'); } }, t), []);
});
// Exercise the actual panel callbacks with delayed prompts and a fake wallet. No DOM or network.
await check('take-out and send-back keep the initiating wallet through approval and wallet preparation', async () => {
  for (const file of ['spx/tide', 'spx/tide-lp-ui', 'bold/bold']) {
    const src = readFileSync(new URL('../dapp/' + file + '.js', import.meta.url), 'utf8');
    for (const name of file === 'spx/tide' ? ['takeOut', 'sendBack'] : ['doTakeOut', 'doReclaim']) {
      const start = src.indexOf('  const ' + name + ' = (');
      assert.notEqual(start, -1);
      const body = src.slice(start, src.indexOf('\n  });', start) + 6);
      for (const stage of ['switch', 'address', 'lock', 'disconnect', 'opening', 'request', 'cancel', 'control']) {
        const label = [file, name, stage].join(' ');
        let pub = 'first', from = BOX, open = true, sent = 0;
        const host = { pub: () => pub, address: () => from, root: () => open, provider: () => null };
        const ask = async () => {
          await Promise.resolve();
          if (stage === 'switch') pub = 'other';
          if (stage === 'address') from = ZAP;
          if (stage === 'lock') open = false;
          if (stage === 'disconnect') pub = null;
          return stage !== 'cancel';
        };
        const send = checkSession => {
          if (stage === 'request') from = ZAP;
          assert.equal(checkSession(), true);
          sent++;
        };
        const wallet = async () => {
          if (stage === 'opening') pub = 'other';
          return { reclaim: (_, current) => send(current) };
        };
        const run = runInNewContext(body + '\n' + name, {
          act: f => f(), h: () => host, m: { host }, ask, askYes: ask, spendSession: M.spendSession,
          wallet, walletNow: wallet, takeOutBox: o => send(o.checkSession), freshBox: (_, b) => b,
          holdsText: () => '1', shortAddr: a => a, isInbox: () => true, chainOf: () => ({}),
          ensureMainnet: async () => {}, main: { id: 1 }, rawLp: false, SLOT: 1, S: {}, say() {}, said: text => new Error(text),
        });
        const result = run({ id: '1', address: BOX, refund: BOX, eth: 1n });
        if (stage === 'control') await result;
        else await assert.rejects(result, stage === 'cancel' ? /Nothing was sent/ : /Wallet changed/, label);
        assert.equal(sent, stage === 'control' ? 1 : 0, label);
      }
    }
  }
});

await check('a wallet switch while waiting for the first token stops the remaining box transactions', async () => {
  let pub = 'original', sent = 0;
  const to = '0x' + '11'.repeat(20);
  const { checkSession } = M.spendSession(() => ({ pub: () => pub, address: () => to, root: () => true }), () => true);
  const wallet = { reclaimBox: async (_, slot, dest, opts) => {
    assert.equal(opts.checkSession, checkSession);
    sent++;
    return { txHash: '0x' + '12'.repeat(32) };
  } };
  const c = { rpc: async () => { pub = 'other'; return { status: '0x1' }; } };
  await assert.rejects(M.takeOutBox({ wallet, b: { n: 4, eth: 1n, lp: 3n }, to, c, checkSession }), /wallet changed/i);
  assert.equal(sent, 1);
});

await check('taking a box out reclaims each thing it holds to the reader\'s account, one signed reclaim each, ETH last', async () => {
  const calls = [];
  const w = { reclaimBox: async (...a) => { calls.push(a); return { txHash: '0x' + String(calls.length).repeat(64) }; } };
  const to = '0x' + '99'.repeat(20);
  // each reclaim is mined before the next is signed: the box's epoch, which the next one signs for, moves with it
  const mined = new Set(), asks = [];
  const c = { rpc: async (m, [h]) => { asks.push([m, h, calls.length]); if (mined.has(h)) return { status: '0x1' }; mined.add(h); return null; } };
  const out = await M.takeOutBox({ wallet: w, b: { n: 4, eth: 2n, spx: 0n, lp: 3n, wrapped: 5n }, to, c, pollMs: 0 });
  assert.equal(out.length, 3);
  assert.deepEqual(calls.map((c) => [c[0], c[1], c[2], c[3].token ?? null]), [[M.MOVE_BASE + 4, 1, to, WRAP], [M.MOVE_BASE + 4, 1, to, PAIR], [M.MOVE_BASE + 4, 1, to, null]]);
  for (const h of out) assert.ok(asks.filter((x) => x[1] === h).every((x) => x[2] === out.indexOf(h) + 1), 'nothing more signed while one is waited for');
  await assert.rejects(M.takeOutBox({ wallet: w, b: { n: 4, eth: 1n, spx: 0n, lp: 0n, wrapped: 0n }, to: null, c, pollMs: 0 }), /Connect an Ethereum wallet/);
  assert.equal(calls.length, 3, 'nothing signed with no account to send it to');
  // one Ethereum refuses stops the rest
  const refused = { rpc: async () => ({ status: '0x0' }) };
  await assert.rejects(M.takeOutBox({ wallet: w, b: { n: 4, eth: 1n, spx: 0n, lp: 3n, wrapped: 0n }, to, c: refused, pollMs: 0 }), /refused taking out the SPX\/ETH LP/);
  assert.equal(calls.length, 4, 'the ETH was not signed for after the LP was refused');
});
await check('moving an old box in completes that box, its own refund, through the relay with the tip taken out', async () => {
  const R = await load(deployment);
  globalThis.__tacitTide.relayFetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/quote') ? { ready: true, relay: '0x' + '66'.repeat(20), tip: String(R.UNIT) } : { state: 'mined', txHash: '0x' + 'ab'.repeat(32) }) });
  const b = { n: 6, address: boxAddr(6), eth: 0n, spx: 0n, lp: 0n, wrapped: 10n ** 14n };
  const signed = [];
  const units = await R.completeInto({ host: v1(), wallet: { completeBox: async (...a) => { signed.push(a); return a[3].submit('0x1234'); } }, n: b.n, box: b.address, b, c: chainOfBoxes({}),
    confirm: async () => { throw new Error('a relayed move with a small tip asks nothing'); } });
  assert.equal(signed[0][0], R.MOVE_BASE + 6);
  assert.equal(signed[0][3].refund, boxAddr(6));
  assert.equal(signed[0][3].tip, R.UNIT);
  assert.equal(units, R.unitsFor(10n ** 14n, R.UNIT));
  const tiny = { ...b, wrapped: R.UNIT };
  await assert.rejects(R.completeInto({ host: v1(), wallet: { completeBox: async () => { throw new Error('signed'); } }, n: 6, box: b.address, b: tiny, c: chainOfBoxes({}) }), /less than the completion costs/);
  globalThis.__tacitTide = undefined;
});
await check('a move\'s accepted spend is handed on once, with its receipt id and transaction, and a callback that fails never breaks the move', async () => {
  const R = await load(deployment);
  globalThis.__tacitTide.relayFetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/quote') ? { ready: true, relay: '0x' + '66'.repeat(20), tip: String(R.UNIT) } : { state: 'mined', txHash: '0x' + 'ab'.repeat(32) }) });
  const b = { n: 6, address: boxAddr(6), eth: 0n, spx: 0n, lp: 0n, wrapped: 10n ** 14n };
  const got = [], seen = [];
  const wallet = { completeBox: async (...a) => { const tx = await a[3].submit('0x1234'); a[3].onStage('proof', {}); a[3].onStage('accepted', { id: 'ab'.repeat(32), txHash: tx }); return tx; } };
  globalThis.lunaWait = { show: (st) => seen.push(st) };
  const units = await R.completeInto({ host: v1(), wallet, n: b.n, box: b.address, b, c: chainOfBoxes({}), onAccepted: (info) => got.push(info), confirm: async () => true });
  assert.equal(got.length, 1); assert.equal(got[0].id, 'ab'.repeat(32)); assert.ok(units > 0n);
  assert.deepEqual(seen, ['proof', 'accepted'], 'the animation is handed what the wallet reports');
  const again = await R.completeInto({ host: v1(), wallet, n: b.n, box: b.address, b, c: chainOfBoxes({}), onAccepted: () => { throw new Error('storage is full'); }, confirm: async () => true });
  assert.equal(again, units, 'following a spend is not the move');
  globalThis.lunaWait = { show: () => { throw new Error('the animation broke'); } };
  await R.completeInto({ host: v1(), wallet, n: b.n, box: b.address, b, c: chainOfBoxes({}), confirm: async () => true });
  delete globalThis.lunaWait; globalThis.__tacitTide = undefined;
});
await check('the relay\'s address is pinned, the animation is stopped by a refused or reverted spend, and a send is followed and labelled', async () => {
  const { relayAddress: _unset, ...asShipped } = deployment;
  const R = await load(asShipped);
  assert.equal(R.TIDE.relayAddress, '0x0D48F69393164031edF0D4f4bfCC812405cC2d64', 'the live relay is the one this page signs for');
  const log = [];
  globalThis.lunaWait = { show: (st, o) => log.push(['show', st, o]), stop: () => log.push(['stop']) };
  R.lunaShow('waiting', { since: 5 }); R.lunaShow('refused'); R.lunaShow('reverted'); R.lunaShow('nonsense'); R.lunaStop();
  assert.deepEqual(log, [['show', 'waiting', { since: 5 }], ['stop'], ['stop'], ['stop']], 'a known stage shows (with when it began), an ending stops, an unknown one is ignored');
  globalThis.lunaWait = { show: () => { throw new Error('the animation broke'); }, stop: () => { throw new Error('the animation broke'); } };
  R.lunaShow('refused'); R.lunaStop();
  delete globalThis.lunaWait;
});
await check('amounts read as their decimals say', async () => {
  assert.equal(M.amountText(123_456_789n, 8, 2), '1.23');
  assert.equal(M.amountText(10n ** 22n * 3n, 22, 4), '3');
  assert.equal(M.amountText(143_902n * 10n ** 8n, 8, 0), '143,902');
  assert.equal(M.sigText(23_456_789_000_000n, 18), '0.00002345', 'a small share of an LP keeps its digits');
  assert.equal(M.sigText(3n * 10n ** 18n, 18), '3');
  assert.equal(M.sigText(0n, 18), '0');
});
console.log(`\n${n} passed`);
