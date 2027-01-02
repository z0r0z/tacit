// The TAC/ETH pair's points terms (dapp/trade/lp-campaign.js readLpS2): one answer for everything on a page that asks at about the same time.
//   node --test tests/lp-read-once.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

let n = 0;
async function reader(t, answer) {
  const was = globalThis.fetch, asked = [];
  t.after(() => { globalThis.fetch = was; });
  globalThis.fetch = async (u) => { asked.push(u); return answer(asked.length); };
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  return { ...await import(`../dapp/trade/lp-campaign.js?once${++n}`), asked };
}
const ok = (v) => ({ ok: true, json: async () => v });

test('two parts of a page that ask at once share one read, and so does one that asks just after it', async (t) => {
  const r = await reader(t, (k) => ok({ enabled: true, k }));
  assert.deepEqual(await Promise.all([r.readLpS2(), r.readLpS2()]), [{ enabled: true, k: 1 }, { enabled: true, k: 1 }]);
  t.mock.timers.tick(4_900);
  assert.equal((await r.readLpS2()).k, 1);
  assert.equal(r.asked.length, 1);
});
test('later it is read again', async (t) => {
  const r = await reader(t, (k) => ok({ enabled: true, k }));
  await r.readLpS2(); t.mock.timers.tick(5_000);
  assert.equal((await r.readLpS2()).k, 2);
});
test('one that did not come is asked for again at once', async (t) => {
  const r = await reader(t, (k) => (k === 1 ? { ok: false } : ok({ enabled: true, k })));
  assert.equal(await r.readLpS2(), null);
  assert.equal((await r.readLpS2()).k, 2);
});
