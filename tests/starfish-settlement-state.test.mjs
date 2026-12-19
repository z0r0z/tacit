import assert from 'node:assert/strict';
import { settlementStillCurrent } from '../starfish-leader/settlement-state.mjs';
import { calldata, hexOf } from '../starfish-leader/abi.mjs';

import { mock } from 'node:test';
const waits = [];
const timers = mock.method(globalThis, 'setTimeout', (fn, ms) => { waits.push(ms); queueMicrotask(fn); });
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const selector = name => hexOf(calldata('TacitBlocksV2', name, []));
const parent = word(0xab);
function check(overrides, calls = []) {
  const replies = { head: {number:'0x64', hash:word(1)}, state: word(5), height: word(5), ...overrides };
  const rpc = {
    urls: ['primary'],
    async ask(url, method, params) {
      assert.equal(url, 'primary');
      let field = 'head';
      if (method === 'eth_getBlockByNumber') {
        assert.deepEqual(params, [params[0] !== "latest" ? '0x64' : 'latest', false]);
        if (params[0] !== "latest") { calls.push('recheck'); return replies.head; }
      } else {
        assert.equal(method, 'eth_call');
        field = params[0].data === selector('state') ? 'state' : 'height';
        assert.deepEqual(params, [{ to: 'chain', data: selector(field) }, '0x64']);
      }
      calls.push(field);
      if (replies[field] instanceof Error) throw replies[field];
      return replies[field];
    },
  };
  return settlementStillCurrent(rpc, 'chain', 5, parent);
}

for (const state of [parent, parent.replace('ab', 'AB'), word(3)]) {
  for (const height of [3, 4, 5, 6]) {
    const calls = [];
    const same = state.toLowerCase() === parent;
    assert.equal(await check({ height: word(height), state }, calls), same || height < 5);
    assert.deepEqual(calls, same ? ['head', 'state', 'recheck'] : ['head', 'state', 'height', 'recheck']);
  }
}
for (const field of ['head', 'state', 'height']) {
  await assert.rejects(check({ [field]: Error('offline') }), /offline/);
  for (const bad of [null, undefined, '0x', '0x01', 'junk', {}, false, [field === 'head' ? '0x64' : word(5)]]) {
    await assert.rejects(check({ [field]: bad }), new RegExp('invalid settlement ' + field));
  }
}
await assert.rejects(check({ height: word(1n << 64n) }), /invalid settlement height/);

// Restart at the fallback's own head even if the first endpoint failed at height.
for (const failed of ['head', 'state', 'height', 'malformed', 'none', 'all']) {
  const trace = [];
  const rpc = {
    urls: ['primary', 'secondary'],
    async ask(url, method, params, options) {
      const primary = url === 'primary';
      const tag = primary ? '0x64' : '0x65';
      const field = method === 'eth_getBlockByNumber' ? (params[0]==='latest' ? 'head' : 'recheck') : params[0].data === selector('state') ? 'state' : 'height';
      trace.push([url, field, options.tries, options.timeoutMs, params[1]]);
      if (failed === 'all' || (primary && failed === field)) throw Error(url + ' offline');
      if (field === 'head' || field === 'recheck') return {number:tag, hash:word(1)};
      if (field === 'state') return word(7);
      if (primary && failed === 'malformed') return '0x';
      return word(primary ? 4 : 5);
    },
  };
  const result = settlementStillCurrent(rpc, 'chain', 5, parent);
  if (failed === 'all') await assert.rejects(result, /secondary offline/);
  else assert.equal(await result, failed === 'none');
  const fields = ['head', 'state', 'height', 'recheck'];
  const first = { head: 1, state: 2, all: 1, none: 4 }[failed] ?? 3;
  const second = failed === 'none' ? 0 : failed === 'all' ? 1 : 4;
  const round = [
    ...fields.slice(0, first).map(f => ['primary', f]),
    ...fields.slice(0, second).map(f => ['secondary', f]),
  ];
  assert.deepEqual(trace.map(([url, field]) => [url, field]), failed === "all" ? [...round,...round,...round] : round);
  for (const [url, field, tries, timeout, tag] of trace) {
    assert.equal(tries, 0);
    assert.ok(timeout > 0 && timeout <= 5000);
    if (field !== 'head' && field !== 'recheck') assert.equal(tag, url === 'primary' ? '0x64' : '0x65');
  }
}

// A well-formed but falsely advanced first answer still wins. No quorum is attempted.
const seen = [];
const ahead = {
  urls: ['primary', 'secondary'],
  async ask(url, method, params) {
    seen.push(url);
    if (method === 'eth_getBlockByNumber') return {number:'0x64',hash:word(1)};
    if (url === 'secondary') return parent;
    return params[0].data === selector('state') ? word(7) : word(100);
  },
};
assert.equal(await settlementStillCurrent(ahead, 'chain', 5, parent), false);
assert.deepEqual(seen, Array(4).fill('primary'));
console.log('settlement state: 12 decisions, 25 malformed responses, 3 read failures, 6 endpoint cases and false advance passed');

for (const failures of [0,1,2,3,4,5,6]) {
  waits.length=0;
  const urls=[];
  const r=settlementStillCurrent({urls:['p','s'],async ask(url,method,params){
    if (method !== "eth_call" && params[0] !== "latest") return {number:"0x64", hash:word(1)};
    if (method === 'eth_call') return word(5);
    urls.push(url);
    if(urls.length<=failures)throw Error('refused');
    return {number:"0x64", hash:word(1)};
  }},'chain',5,parent);
  if(failures===6)await assert.rejects(r,/refused/);
  else assert.equal(await r,false);
  assert.deepEqual(urls,['p','s','p','s','p','s'].slice(0,failures+1));
  assert.deepEqual(waits,[500,1000].slice(0,Math.floor(failures/2)));
}
await assert.rejects(settlementStillCurrent({urls:[]},'chain',5,parent),/no settlement endpoint/);
for (const initial of [true, false]) {
  let n = 0;
  const rpc = {urls:['p'], async ask(url, method, params) {
    if (method === 'eth_getBlockByNumber') {
      assert.deepEqual(params, [n % 2 ? '0x64' : 'latest', false]);
      return {number:'0x64', hash:word(n++ ? 2 : 1)};
    }
    if (params[0].data === selector('state')) return (n === 1) === initial ? parent : word(2);
    return word(5);
  }};
  assert.equal(await settlementStillCurrent(rpc, 'chain', 5, parent), !initial);
  assert.equal(n, 4);
}
for (const bad of [null, {number:'0x65',hash:word(1)}, {number:'0x64',hash:'0x01'}, Error('offline')]) {
  let n = 0;
  const rpc = {urls:['p','s'], async ask(url, method, params) {
    if (method === 'eth_call') return url === 'p' ? parent : word(5);
    if (url === 'p' && params[0] !== 'latest') {
      if (bad instanceof Error) throw bad;
      return bad;
    }
    n++;
    return {number:'0x64',hash:word(1)};
  }};
  assert.equal(await settlementStillCurrent(rpc,'chain',5,parent),false);
  assert.equal(n,3);
}
let changes=0;
await assert.rejects(settlementStillCurrent({urls:['p'],async ask(url,method) {
  return method === 'eth_call' ? parent : {number:'0x64',hash:word(++changes)};
}}, 'chain',5,parent),/changed twice/);
assert.equal(changes,12);
timers.mock.restore();
