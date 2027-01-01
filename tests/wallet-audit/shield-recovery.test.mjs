// Mount the real card with an in-memory DOM, storage, lock manager and EIP-1193 provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPoolV2Card } from '../../dapp/pool-v2/card.js';
import { SEL } from '../../dapp/pool-v2/abi.js';
import { fakeChain } from './harness.mjs';

const pool = '0x' + '77'.repeat(20),
  from = '0x' + 'aa'.repeat(20),
  hash = '0x' + 'ef'.repeat(32);
const mined = { from, to: pool, transactionHash: hash, blockHash: '0x' + 'cc'.repeat(32), status: '0x1' };
const tick = () => new Promise(setImmediate);

function browser() {
  const chain = fakeChain(),
    memory = new Map(),
    calls = [],
    locks = new Set();
  const sim = { calls, memory, receipt: () => mined, send: () => hash, network: '0x1' };
  globalThis.localStorage = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => {
      if (sim.full) throw Error('quota');
      memory.set(k, v);
    },
    removeItem: (k) => memory.delete(k),
  };
  // Node 20 (CI) has no global navigator, nor does the suite runner's --no-experimental-global-navigator
  if (typeof globalThis.navigator === 'undefined') Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {} });
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request(name, opts, fn) {
        assert.equal(opts.ifAvailable, true);
        if (locks.has(name)) return fn(null);
        locks.add(name);
        try {
          return await fn({ name });
        } finally {
          locks.delete(name);
        }
      },
    },
  });
  const provider = {
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return sim.network;
      if (method === 'eth_accounts') return sim.accounts ?? [from];
      if (method === 'eth_requestAccounts') return [from];
      // the alpha's caps read the pool's balance before a shield (card.js ALPHA_CAPS)
      if (method === 'eth_getBalance') return '0x0';
      if (method === 'eth_sendTransaction') {
        calls.push(params[0]);
        return sim.send();
      }
      if (method === 'eth_getTransactionReceipt') {
        assert.deepEqual(params, [hash]);
        return sim.receipt();
      }
      throw Error(method);
    },
  };
  sim.mount = async () => {
    const nodes = {};
    const card = {
      setAttribute() {},
      querySelectorAll: () => [],
      querySelector: (s) =>
        (nodes[s.split('"')[1]] ??= {
          classList: { toggle() {} },
          addEventListener(type, f) {
            this[type] = f;
          },
          reset() {
            this.resetCount = (this.resetCount ?? 0) + 1;
          },
        }),
    };
    globalThis.document = { querySelector: () => true, createElement: () => card };
    const wallet = mountPoolV2Card(
      { append() {} },
      {
        config: { chainId: 1, pool, layout: 'bls', api: 'mock' },
        snarkjs: {},
        getRoot: () => new Uint8Array(32).fill(5),
        getProvider: () => provider,
        fetchRpc: async (_, i) => {
          if (sim.offline) throw Error('scan offline');
          const { method, params } = JSON.parse(i.body);
          const result = params[0]?.data?.startsWith('0x' + SEL.unitOf)
            ? '0x' + (10n ** 10n).toString(16).padStart(64, '0')
            : await chain.rpc(method, params);
          return { json: async () => ({ result }) };
        },
      },
    ).wallet();
    nodes.shield.amount = { value: '0.01' };
    for (let i = 0; i < 1000 && nodes.status.textContent === 'Reading pool v2…'; i++) await tick();
    return {
      wallet,
      nodes,
      status: () => nodes.status.textContent,
      submit: () => nodes.shield.submit({ target: nodes.shield }),
    };
  };
  return sim;
}

test('only explicit refusal releases the number', async () => {
  const s = browser(),
    a = await s.mount();
  s.send = () => {
    throw { code: 4001 };
  };
  await a.submit();
  assert.equal(a.wallet.nextDeposit(), 0);
  assert.match(a.status(), /cancelled/);
  s.send = () => hash;
  await a.submit();
  assert.equal(s.calls.length, 2);
  assert.match(a.status(), /Shielded 0.01/);
});

test('lost reply survives reload, blocks retry and needs explicit acknowledgement', async () => {
  const s = browser(),
    a = await s.mount();
  s.send = () => {
    throw { code: 4900 };
  };
  await a.submit();
  const b = await s.mount();
  assert.equal(b.nodes.previous.hidden, false);
  await b.submit();
  assert.equal(s.calls.length, 1);
  assert.equal(b.wallet.nextDeposit(), 1);
  await b.nodes.ack.click();
  b.nodes.keep.click();
  await b.submit();
  assert.equal(s.calls.length, 1);
  await b.nodes.ack.click();
  await b.nodes.clear.click();
  assert.equal(s.calls.length, 1);
  s.send = () => hash;
  await b.submit();
  assert.equal(s.calls.length, 2);
  assert.notEqual(s.calls[0].data, s.calls[1].data);
});

test('known hash survives reload encrypted, receipt checks never resend', async () => {
  const s = browser(),
    a = await s.mount();
  s.receipt = () => {
    throw Error('offline');
  };
  await a.submit();
  assert.match(a.status(), /unknown/);
  assert(!JSON.stringify([...s.memory]).includes(hash));
  const b = await s.mount();
  assert(b.nodes.detail.textContent.includes(hash));
  await b.submit();
  s.receipt = () => null;
  await b.nodes.check.click();
  assert.match(b.status(), /pending/);
  for (const change of [
    { transactionHash: 'wrong' },
    { from: pool },
    { to: from },
    { status: '0x2' },
    { blockHash: null },
  ]) {
    s.receipt = () => ({ ...mined, ...change });
    await b.nodes.check.click();
    assert.match(b.status(), /unknown/);
  }
  s.network = '0x2';
  s.receipt = () => mined;
  await b.nodes.check.click();
  assert.match(b.status(), /Switch.*unknown/);
  s.network = '0x1';
  await b.nodes.check.click();
  assert.match(b.status(), /Shielded/);
  assert.equal(b.nodes.previous.hidden, true);
  assert.equal(s.calls.length, 1);
});

test('confirmed receipt survives refresh error', async () => {
  const s = browser(),
    a = await s.mount();
  s.receipt = () => {
    s.offline = true;
    return mined;
  };
  await a.submit();
  assert.match(a.status(), /Shielded .*Balance refresh failed/);
  assert.equal(a.nodes.shield.resetCount, 1);
});

test('revert clears warning and does not report success', async () => {
  const s = browser(),
    a = await s.mount();
  s.receipt = () => ({ ...mined, status: '0x0' });
  await a.submit();
  assert.match(a.status(), /reverted/);
  assert.equal(a.nodes.previous.hidden, true);
});

test('no submission with unavailable or unreadable storage', async () => {
  const s = browser(),
    a = await s.mount();
  s.full = true;
  await a.submit();
  assert.match(a.status(), /history/);
  s.full = false;
  s.memory.set(a.wallet.shieldHistory.name, 'bad');
  await a.submit();
  assert.match(a.status(), /history/);
  assert.equal(s.calls.length, 0);
});

test('journal exists before handoff and a competing tab cannot submit', async () => {
  const s = browser(),
    a = await s.mount(),
    b = await s.mount();
  s.send = async () => {
    assert.equal((await b.wallet.shieldHistory.read()).deposit, 0);
    await b.submit();
    return hash;
  };
  await a.submit();
  assert.match(b.status(), /Another tab/);
  assert.match(a.status(), /Shielded/);
  assert.equal(s.calls.length, 1);
});

test('a changed account does not receive the receipt query', async () => {
  const s = browser(),
    a = await s.mount();
  let queried = 0;
  s.receipt = () => {
    queried++;
    throw Error('offline');
  };
  await a.submit();
  s.accounts = [pool];
  await a.nodes.check.click();
  assert.match(a.status(), /Reconnect/);
  assert.equal(queried, 1);
});

test('hash write fails after broadcast: preserve the marker and display the hash in this tab', async () => {
  const s = browser(),
    a = await s.mount();
  s.send = () => {
    s.full = true;
    return hash;
  };
  await a.submit();
  assert.match(a.status(), /Save the transaction hash/);
  await a.submit();
  assert(a.nodes.detail.textContent.includes(hash));
  const b = await s.mount();
  await b.submit();
  assert.equal(s.calls.length, 1);
  assert.equal(b.nodes.previous.hidden, false);
  s.full = false;
  await a.nodes.check.click();
  assert.match(a.status(), /Shielded/);
});

test('invalid submission response cannot silently reopen the form', async () => {
  const s = browser(),
    a = await s.mount();
  s.send = () => null;
  await a.submit();
  await a.submit();
  assert.match(a.status(), /unknown/);
  assert.equal(s.calls.length, 1);
});

test('bundled success needs the exact Shielded event for this reservation', async () => {
  const s = browser(),
    a = await s.mount();
  const outer = { ...mined, from: pool, to: from };
  s.receipt = () => outer;
  await a.submit();
  const data = s.calls[0].data;
  const chain = fakeChain();
  chain.shield(10n, 1000000n, BigInt('0x' + data.slice(138, 202)));
  const raw = chain.logs[0].raw;
  const event = {
    ...raw,
    address: pool,
    blockHash: mined.blockHash,
    transactionHash: hash,
    topics: [raw.topics[0], raw.topics[1], '0x' + '00'.repeat(12) + from.slice(2)],
  };
  for (const patch of [
    { removed: true },
    { address: from },
    { transactionHash: 'wrong' },
    { blockHash: 'wrong' },
    { topics: raw.topics },
    { data: raw.data.slice(0, 194) + '0'.repeat(64) + raw.data.slice(258) },
  ]) {
    s.receipt = () => ({ ...outer, logs: [{ ...event, ...patch }] });
    await a.nodes.check.click();
    assert.match(a.status(), /unknown/);
  }
  s.receipt = () => ({ ...outer, logs: [event] });
  await a.nodes.check.click();
  assert.match(a.status(), /Shielded/);
  assert.equal(s.calls.length, 1);
});

test('advancing the counter during approval still saves the hash', async () => {
  const s = browser(),
    a = await s.mount();
  s.send = () => {
    a.wallet.reserveInner();
    return hash;
  };
  s.receipt = () => {
    throw Error('offline');
  };
  await a.submit();
  const b = await s.mount();
  assert.equal(b.wallet.nextDeposit(), 2);
  assert(b.nodes.detail.textContent.includes(hash));
});

test('corrupt warning reset requires separate consent, retains counter and other data', async () => {
  const s = browser(),
    a = await s.mount();
  s.send = () => null;
  await a.submit();
  const key = a.wallet.shieldHistory.name;
  s.memory.set(key, 'bad');
  const b = await s.mount();
  assert.match(b.nodes.detail.textContent, /unreadable/);
  await b.nodes.clear.click();
  assert.equal(s.memory.get(key), 'bad');
  await b.nodes.ack.click();
  s.memory.set(key, 'different');
  await b.nodes.clear.click();
  assert.equal(s.memory.get(key), 'different');
  await b.nodes.ack.click();
  await b.nodes.clear.click();
  assert.equal(s.memory.has(key), false);
  assert.equal(b.wallet.nextDeposit(), 1);
  assert.equal(s.calls.length, 1);
});

test('refresh reflects changes from another tab and invalidates stale consent', async () => {
  const s = browser(),
    a = await s.mount(),
    b = await s.mount();
  s.send = () => null;
  await a.submit();
  await b.nodes.refresh.click();
  assert.equal(b.nodes.previous.hidden, false);
  await b.nodes.ack.click();
  await a.nodes.ack.click();
  await a.nodes.clear.click();
  await a.submit();
  await b.nodes.clear.click();
  assert.equal(b.nodes.previous.hidden, false);
  await a.nodes.ack.click();
  await a.nodes.clear.click();
  await b.nodes.refresh.click();
  assert.equal(b.nodes.previous.hidden, true);
  assert.equal(s.calls.length, 2);
});

test('failed current sync refuses to shield even after a successful scan', async () => {
  const s = browser(),
    a = await s.mount();
  s.offline = true;
  await a.submit();
  assert.match(a.status(), /scan offline/);
  assert.equal(s.calls.length, 0);
});
