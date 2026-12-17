// A stage's recipe is kept in the browser before the stage is sent, stays while its activation has not been seen, and goes once it has
// (dapp/confidential-stage.js keepStage, STAGES_KEY); the swap card lists a kept one whose escrow still holds its ETH (swap/card.js checkExits).
//
// Run: node tests/confidential-stage-recipe.test.mjs
import assert from 'node:assert/strict';
import { makeConfidentialStage, STAGES_KEY } from '../dapp/confidential-stage.js';

const ETH_ID = '0x' + '3c'.repeat(32), ROUTER = '0x000000005dA3E3B73726af3c774Deeb9472D4992', ESC = '0x' + 'ab'.repeat(20), JOB = '0x' + '77'.repeat(32);
const memStore = (fail = false) => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { if (fail) throw new Error('quota'); m.set(k, String(v)); } }; };
function mkUx({ activation, log }) {
  return {
    cfg: { router: ROUTER },
    assetByTicker: { cETH: { assetId: ETH_ID } },
    router: { escrowAddressForCalldata: () => '0xcall', exitRecipeEscrow: () => ESC, activateExitCalldata: () => '0x12345678' },
    ethCall: async () => '0x' + '00'.repeat(12) + ESC.slice(2),
    rpc: async () => '0xb2d05e00',
    quoteOpFee: async () => 1000n,
    quoteUnwrapFee: () => ({ net: 900n, fee: 100n }),
    nextWrapIndex: async () => 3,
    releaseWrapIndex: ({ index }) => log.push(['release', index]),
    buildWrap: () => ({ commit: '0x' + '11'.repeat(32), depositId: '0xd' }),
    buildUnwrap: () => ({ op: { fee: '100', recipient: ESC } }),
    relay: {
      ownProving: () => false,
      submitOp: async (spec) => { log.push(['submit', !!spec.exit]); return { jobId: JOB }; },
      waitForSettle: async () => ({ txHash: '0x' + '55'.repeat(32) }),
      status: async () => (activation === 'done' ? { activation: 'done', activateTx: '0x' + '66'.repeat(32) } : { activation: 'failed', activateError: 'the gas price rose' }),
    },
  };
}
const args = { note: { asset: ETH_ID, value: 1000n }, walletPriv: '0x' + '22'.repeat(32), minFee: 1n, waitOpts: { sleep: async () => {} } };
const kept = (store) => JSON.parse(store.getItem(STAGES_KEY) || '[]');

let pass = 0;
const test = async (label, fn) => { await fn(); console.log(`  PASS  ${label}`); pass++; };

await test('a stage whose activation fails keeps its recipe, with its job, and the error carries it', async () => {
  const store = memStore(), log = [];
  let seenAtSubmit = null;
  const ux = mkUx({ activation: 'failed', log });
  const submit = ux.relay.submitOp;
  ux.relay.submitOp = async (spec, o) => { seenAtSubmit = kept(store); return submit(spec, o); };
  const st = makeConfidentialStage({ ux, store, now: () => 1_800_000_000 });
  const e = await st.stageNote(args).then(() => null, (x) => x);
  assert.ok(e && /did not wrap/.test(e.message));
  assert.equal(seenAtSubmit.length, 1, 'kept before it was sent');
  assert.equal(seenAtSubmit[0].escrow, ESC);
  const [rec] = kept(store);
  assert.equal(rec.jobId, JOB);
  assert.equal(rec.recipe.deadline, String(1_800_000_000 + 30 * 86400));
  assert.equal(rec.recipe.nonce, e.stuck.recipe.nonce, 'the very recipe sent');
  assert.equal(e.stuck.escrow, ESC);
  assert.deepEqual(st.kept().map((x) => x.escrow), [ESC]);
});

await test('a stage whose activation is seen lets its recipe go', async () => {
  const store = memStore(), log = [];
  const st = makeConfidentialStage({ ux: mkUx({ activation: 'done', log }), store, now: () => 1_800_000_000 });
  const r = await st.stageNote(args);
  assert.ok(r.activateTx);
  assert.deepEqual(kept(store), []);
});

await test('a browser that cannot keep the recipe sends nothing, and gives the wrap index back', async () => {
  const store = memStore(true), log = [];
  const st = makeConfidentialStage({ ux: mkUx({ activation: 'done', log }), store, now: () => 1_800_000_000 });
  await assert.rejects(st.stageNote(args), /could not keep the stage’s recipe, so nothing was sent/);
  assert.deepEqual(log, [['release', 3]]);
});

await test('no kept recipe is pushed out by newer ones: thirty stages all stay', async () => {
  const store = memStore(), old = Array.from({ length: 30 }, (_, i) => ({ escrow: '0x' + (i + 1).toString(16).padStart(40, '0'), recipe: { deadline: '1' }, jobId: null, at: i }));
  store.setItem(STAGES_KEY, JSON.stringify(old));
  const st = makeConfidentialStage({ ux: mkUx({ activation: 'failed', log: [] }), store, now: () => 1_800_000_000 });
  await st.stageNote(args).catch(() => {});
  assert.equal(kept(store).length, 31);
  assert.ok(old.every((x) => kept(store).some((y) => y.escrow === x.escrow)));
});

await test('where site data is blocked (reading localStorage throws) the stage module still loads, lists nothing and sends nothing', async () => {
  const d = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  try {
    const log = [], st = makeConfidentialStage({ ux: mkUx({ activation: 'done', log }), now: () => 1_800_000_000 });
    assert.deepEqual(st.kept(), []);
    await assert.rejects(st.stageNote(args), /could not keep the stage’s recipe, so nothing was sent/);
    assert.deepEqual(log, [['release', 3]]);
  } finally { if (d) Object.defineProperty(globalThis, 'localStorage', d); else delete globalThis.localStorage; }
});

console.log(`\n${pass} passed`);
