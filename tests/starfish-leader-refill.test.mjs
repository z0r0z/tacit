// node --require ./tools/noweb.cjs --test tests/starfish-leader-refill.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { refillPass } from '../starfish-leader/refill.mjs';

const WSTETH = '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0';
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';
const USD = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419';
const QUOTER = '0x000000bd2db80567c23e353ca95a251c573cbf9b';
const ROUTER = '0x000000000000fb114709235f1ccbffb925f600e4';
const me = '0x' + 'ab'.repeat(20), hash = '0x' + '34'.repeat(32);
const E = 10n ** 18n, milli = E / 1000n, now = 1_800_000_000;
const word = n => BigInt(n).toString(16).padStart(64, '0');
const route = 'abcdef01' + word(me);
const approval = (token, amount) => [token, '0x095ea7b3' + word(ROUTER) + word(amount)];
const swap = [ROUTER, '0x' + route];
const request = (token, amount) => '0xe7798987' + [me, 0, token, 0, amount, 100, now + 900].map(word).join('');

// buildBestSwap returns a four-word quote, dynamic router bytes, minimum output and msg.value.
// Use a non-word-aligned payload so a send that includes the ABI padding fails.
function quote({ amount = E, out = 1250n * milli, least = out, value = 0, data = route, gap = 0 } = {}) {
  return '0x' + [1, 30, amount, out, 224 + 32 * gap, least, value, ...Array(gap).fill(0), data.length / 2].map(word).join('')
    + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
}

function fixture({ eth = 0n, wst = E, dai = 0n, usd = 2000n * 10n ** 8n,
  quotes = [quote()], proceeds = [], fail = [], outage } = {}) {
  const reads = [], requests = [], sends = [], logs = [];
  const rpc = { async call(method, [arg, block]) {
    assert.equal(block, 'latest');
    if (method === 'eth_getBalance') {
      assert.equal(arg, me);
      if (outage === 'after sale' && sends.some(([to]) => to === ROUTER)) throw Error('balance offline');
      reads.push('ETH');
      return '0x' + eth.toString(16);
    }
    assert.equal(method, 'eth_call');
    const { to, data } = arg;
    if (to === QUOTER) {
      requests.push(data);
      const reply = quotes.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    }
    if (to === WSTETH && data === '0x035faf82') {
      if (outage === 'after quote' && requests.length) throw Error('rate offline');
      return '0x' + word(1250n * milli);
    }
    if (to === USD && data === '0x50d25bcd') return '0x' + word(usd);
    // The balance allowlist deliberately excludes TAC and all other assets.
    reads.push(to);
    assert.ok(to === WSTETH || to === DAI);
    assert.equal(data, '0x70a08231' + word(me));
    return '0x' + word(to === WSTETH ? wst : dai);
  } };
  async function send(to, bytes) {
    sends.push([to, '0x' + Buffer.from(bytes).toString('hex')]);
    if (fail.includes(sends.length)) throw Error('send failed ' + sends.length);
    if (to === ROUTER) eth += proceeds.shift() ?? 0n;
    return { transactionHash: hash };
  }
  const run = (options = {}) => refillPass({ rpc, me, send, log: entry => logs.push(entry),
    below: E, to: 2n * E, now: () => now, ...options });
  return { run, reads, requests, sends, logs };
}

test('off makes no RPC calls, and a balance at or above the trigger needs no sale', async () => {
  for (const [eth, below, reads] of [[0n, 0n, []], [E, E, ['ETH']], [E + 1n, E, ['ETH']]]) {
    const f = fixture({ eth });
    assert.deepEqual(await f.run({ below }), []);
    assert.deepEqual(f.reads, reads);
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.sends, []);
  }
});

test('size wstETH at 1.25 ETH, add 2% to the shortfall and stop at the target', async () => {
  // 1.5 ETH shortfall -> 1.53 ETH -> 1.224 wstETH.
  const amount = 1224n * milli, least = 1500n * milli;
  const f = fixture({ eth: E / 2n, wst: 3n * E, dai: 5000n * E, proceeds: [least],
    quotes: [quote({ amount, out: 1530n * milli, least })] });
  const sale = { token: WSTETH, amount: String(amount), least: String(least), tx: hash };
  assert.deepEqual(await f.run(), [sale]);
  assert.deepEqual(f.logs, [{ refilled: sale }]);
  assert.deepEqual(f.requests, [request(WSTETH, amount)]);
  assert.deepEqual(f.sends, [approval(WSTETH, amount), swap]);
  assert.ok(!f.reads.includes(DAI));
});

test('re-read ETH after wstETH and sell only enough DAI for the remaining gap', async () => {
  // 1.25 ETH received exceeds the trigger but leaves 0.75 ETH to the target.
  const amount = 1530n * E;
  const f = fixture({ dai: 4000n * E, proceeds: [1250n * milli, 760n * milli],
    quotes: [quote(), quote({ amount, out: 765n * milli, least: 760n * milli })] });
  const sales = await f.run();
  assert.deepEqual(sales.map(s => s.token), [WSTETH, DAI]);
  assert.deepEqual(f.requests, [request(WSTETH, E), request(DAI, amount)]);
  assert.deepEqual(f.sends, [approval(WSTETH, E), swap, approval(DAI, amount), swap]);
});

test('skip dust below 0.002 ETH but accept the exact minimum', async () => {
  const f = fixture({ wst: milli, dai: 4n * E, quotes: [quote({ amount: 4n * E, out: 2n * milli })] });
  assert.equal((await f.run()).length, 1);
  assert.deepEqual(f.requests, [request(DAI, 4n * E)]);
  assert.deepEqual(f.sends, [approval(DAI, 4n * E), swap]);
});

test('sell the whole holding only when the leftover would be below the minimum', async () => {
  // Target 2 ETH at $2000 with 2% headroom needs 4080 DAI. Four DAI is the minimum.
  for (const [held, sold] of [[4083n, 4083n], [4084n, 4080n]]) {
    const f = fixture({ wst: 0n, dai: held * E, quotes: [quote({ amount: sold * E, out: 2040n * milli })] });
    assert.equal((await f.run()).length, 1);
    assert.deepEqual(f.sends, [approval(DAI, sold * E), swap]);
  }
});

for (const [token, fair] of [[WSTETH, 1250n * milli], [DAI, E / 2n]]) {
  test((token === DAI ? 'DAI' : 'wstETH') + ' rejects a quote whose output and minimum both halve independent value', async () => {
    const amount = token === DAI ? 1000n * E : E;
    const f = fixture({ wst: token === WSTETH ? E : 0n, dai: token === DAI ? amount : 0n,
      quotes: [quote({ amount, out: fair / 2n, least: fair / 2n })] });
    assert.deepEqual(await f.run(), []);
    assert.deepEqual(f.requests, [request(token, amount)]);
    assert.deepEqual(f.sends, []);
    assert.equal(f.logs[0].refillFailed, token);
    assert.match(f.logs[0].error, /3%/);
  });

  test((token === DAI ? 'DAI' : 'wstETH') + ' minimum output accepts 97% of independent value but rejects one wei less', async () => {
    const floor = fair * 97n / 100n;
    const amount = token === DAI ? 1000n * E : E;
    for (const least of [floor, floor - 1n]) {
      const f = fixture({ wst: token === WSTETH ? E : 0n, dai: token === DAI ? amount : 0n,
        quotes: [quote({ amount, out: fair, least })] });
      const sales = await f.run();
      assert.equal(sales.length, least === floor ? 1 : 0);
      assert.deepEqual(f.sends, least === floor ? [approval(token, amount), swap] : []);
      if (least < floor) assert.match(f.logs[0].error, /3%/);
    }
  });
}

for (const [reason, reply, error] of [
  ['nonzero msg.value', quote({ value: 1 }), /no usable route/],
  ['zero output', quote({ out: 0n, least: 1250n * milli }), /no usable route/],
  ['short calldata', quote({ data: 'abcdef' }), /no usable route/],
  ['missing wallet', quote({ data: 'abcdef01' + word(42) }), /does not name this wallet/],
  ['unreadable quote', '0x', /BigInt|0x/],
]) {
  test(reason + ' never reaches approval', async () => {
    const f = fixture({ quotes: [reply] });
    assert.deepEqual(await f.run(), []);
    assert.deepEqual(f.requests, [request(WSTETH, E)]);
    assert.deepEqual(f.sends, []);
    assert.equal(f.logs[0].refillFailed, WSTETH);
    assert.match(f.logs[0].error, error);
  });
}

test('a missing DAI price aborts before any quote or approval', async () => {
  const f = fixture({ wst: 0n, dai: 100n * E, usd: 0n });
  await assert.rejects(f.run(), /no ETH\/USD price/);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.sends, []);
});

test('a quote RPC outage skips that asset and the next pass can retry', async () => {
  const f = fixture({ quotes: [Error('offline'), quote()] });
  assert.deepEqual(await f.run(), []);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.logs, [{ refillFailed: WSTETH, error: 'offline' }]);
  assert.equal((await f.run()).length, 1);
  assert.deepEqual(f.sends, [approval(WSTETH, E), swap]);
});

test('failed approval stops the swap, failed swap attempts zero approval even if cleanup fails', async () => {
  for (const fail of [[1], [2], [2, 3]]) {
    const f = fixture({ fail });
    assert.deepEqual(await f.run(), []);
    assert.deepEqual(f.sends, fail[0] === 1 ? [approval(WSTETH, E)]
      : [approval(WSTETH, E), swap, approval(WSTETH, 0)]);
    assert.deepEqual(f.logs, [{ refillFailed: WSTETH, error: 'send failed ' + fail[0] }]);
  }
});

test('one wei below the trigger checks only wstETH and DAI, even when both are empty', async () => {
  const f = fixture({ eth: E - 1n, wst: 0n });
  assert.deepEqual(await f.run(), []);
  assert.deepEqual(f.reads.filter(x => x !== 'ETH'), [WSTETH, DAI]);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.sends, []);
});

test('a rejected wstETH route still allows DAI in the same pass', async () => {
  const amount = 1000n * E;
  const f = fixture({ dai: amount, quotes: [quote({ value: 1 }), quote({ amount, out: E / 2n })] });
  const sales = await f.run();
  assert.deepEqual(sales.map(s => s.token), [DAI]);
  assert.deepEqual(f.requests, [request(WSTETH, E), request(DAI, amount)]);
  assert.deepEqual(f.sends, [approval(DAI, amount), swap]);
  assert.equal(f.logs[0].refillFailed, WSTETH);
  assert.deepEqual(f.logs[1], { refilled: sales[0] });
});

test('use the returned bytes offset and accept uppercase hex for the same wallet', async () => {
  const f = fixture({ quotes: [quote({ gap: 1, data: route.toUpperCase() })] });
  assert.equal((await f.run()).length, 1);
  assert.deepEqual(f.sends, [approval(WSTETH, E), swap]);
});

test('an independent rate outage after quoting prevents approval', async () => {
  const f = fixture({ outage: 'after quote' });
  assert.deepEqual(await f.run(), []);
  assert.deepEqual(f.requests, [request(WSTETH, E)]);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.logs, [{ refillFailed: WSTETH, error: 'rate offline' }]);
});

test('a balance outage after a sale leaves its receipt logged and stops before DAI', async () => {
  const f = fixture({ outage: 'after sale', dai: 4000n * E });
  await assert.rejects(f.run(), /balance offline/);
  assert.deepEqual(f.requests, [request(WSTETH, E)]);
  assert.deepEqual(f.sends, [approval(WSTETH, E), swap]);
  assert.deepEqual(f.logs, [{ refilled: { token: WSTETH, amount: String(E), least: String(1250n * milli), tx: hash } }]);
});
