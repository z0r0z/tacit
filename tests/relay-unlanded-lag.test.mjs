// A relayed wrap whose deposit the relay's node has not seen yet (a node a few blocks behind the page's) must be waited
// for, not failed: the user's deposit is on chain and only Finish is left. A virtual clock stands in for the wait.
// Offline: node tests/relay-unlanded-lag.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

Object.assign(process.env, {
  WORKER_BASE: 'http://127.0.0.1:1', BOX_TOKEN: 'x', RPC_URL: 'http://127.0.0.1:1',
  RELAY_KEY: '0x0000000000000000000000000000000000000000000000000000000000000001',
});
const { skipUnlanded } = await import('../worker-relay/src/settle-relay.js');

const op = JSON.parse(readFileSync(new URL('../contracts/sp1/confidential/fixtures/wrap_op.json', import.meta.url), 'utf8'));
const job = { jobId: '0xjob', type: 'wrap', op };

// The node reports the deposit missing (status 0) until `lagSeconds` of waiting have passed, then recorded (1).
function lagging(lagSeconds) {
  const t = { now: 0, acks: [] };
  return {
    t,
    ctx: {
      client: { readContract: async () => (t.now >= lagSeconds ? 1 : 0) },
      wait: async (s) => { t.now += s; },
      ack: async (a) => { t.acks.push(a); },
    },
  };
}

let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok  ' + name); };

await ok('a node 30 s behind: the job is not failed, it goes on to be proved', async () => {
  const { t, ctx } = lagging(30);
  assert.equal(await skipUnlanded(job, ctx), false);
  assert.equal(t.acks.length, 0);
});
await ok('a node 60 s behind: still waited for', async () => {
  const { t, ctx } = lagging(60);
  assert.equal(await skipUnlanded(job, ctx), false);
  assert.equal(t.acks.length, 0);
});
await ok('a deposit that is on chain at once is not delayed', async () => {
  const { t, ctx } = lagging(0);
  assert.equal(await skipUnlanded(job, ctx), false);
  assert.equal(t.now, 0);
});
await ok('a deposit never recorded: failed without proving, and the error never says to send it again', async () => {
  const { t, ctx } = lagging(1e9);
  assert.equal(await skipUnlanded(job, ctx), true);
  assert.equal(t.acks.length, 1);
  assert.ok(t.now >= 60, `waited ${t.now} s`);
  assert.ok(/do not send the deposit twice/i.test(t.acks[0].error), t.acks[0].error);
  assert.ok(!/send it again/i.test(t.acks[0].error), t.acks[0].error);
});
console.log(`${pass} passed`);
