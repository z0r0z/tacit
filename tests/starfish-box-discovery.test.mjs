// Real WASM, simulated Ethereum reads, no external requests or signing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '../dapp/tacit_wallet_v2.js';
import factory from '../dapp/starfish-v2-wallet.js';
import { createV2Ui } from '../dapp/starfish-v2.js';

initSync({ module: readFileSync(new URL('../dapp/tacit_wallet_v2_bg.wasm', import.meta.url)) });
globalThis.__tacitV2 = { enabled: true, node: 'http://127.0.0.1:1' };
const store = new Map(), requests = [], writes = [];
globalThis.localStorage = {
  getItem: k => store.get(k) ?? null,
  setItem(k,v) { writes.push(k); store.set(k,v); },
  removeItem(k) { writes.push(k); store.delete(k); },
};
globalThis.fetch = async () => { requests.push('fetch'); throw Error('unexpected network'); };
const word = n => '0x' + BigInt(n).toString(16).padStart(64,'0');
const tac = word(22), live = word(33);
let target, badLive = false, stall;
const reads = [];
factory.configure({
  contracts: { tac:null, switchedTac:null, dai:null, wsteth:null, boxHash:null },
  read: async (to,data) => {
    if (data === '0x2a92ee8b') return badLive ? '0x' : live;
    if (data === '0x5d0b5bdb') return tac;
    if (data.length === 10) return tac;
    const address = '0x' + data.slice(-40);
    reads.push(address);
    if (stall) await stall;
    if (data.startsWith('0xdf18e047')) {
      assert.equal(to,'0x'+live.slice(-40));
      return word(address === target[2] ? 1000n * 10n ** 18n : 0n);
    }
    assert.equal(data.slice(0,10),'0x70a08231');
    if (address === target[5]) return '0x';
    if (address === target[6]) throw Error('RPC offline');
    return word(address === target[3] ? 1 : 0);
  },
  getCode: async a => a === target[4] ? '0x6000' : a === target[7] ? null : '0x',
  sendTx: async () => requests.push('send'),
});
const key = {v2Root:new Uint8Array(32).fill(6)};
const adapter = factory.forRoot(key.v2Root);
const {wallet} = await adapter.ready;
target = Array.from({length:15},(_,i)=>'0x'+Buffer.from(wallet.boxAt(i,2)).toString('hex'));
const counters = Array.from(wallet.counters());
writes.length = 0;
let click, current = key;
const root = { innerHTML:'', querySelector:()=>null, addEventListener(t,f) { if (t==='click') click=f; } };
const ui = createV2Ui({getWallet:()=>current, getBinding:()=>factory});
ui.state.mode='move';
ui.state.asset={key:'tac',id:2,symbol:'TAC'};
ui.state.readAt = Date.now(); // skip the ordinary page-open refresh
ui.render({root});
ui.state.readAt = 0; // discovery itself must never trigger reconciliation
const press = name => click({target:{closest:s=>s==='[data-v2-'+name+']'?{}:null}});
const tick = () => new Promise(resolve=>setImmediate(resolve));
assert.match(root.innerHTML,/RPC providers/);
assert.equal(reads.length,0);
press('scan-boxes');
press('scan-boxes');
await tick();
assert.equal(reads.length,10);
assert.match(root.innerHTML,/V1 owes 1000 TAC/);
assert.match(root.innerHTML,/Held here 0\.000000000000000001 TAC/);
assert.match(root.innerHTML,/Contract deployed/);
assert(root.innerHTML.includes(target[2]) && !root.innerHTML.includes(target[0]));
press('scan-boxes');
await tick();
assert.equal(reads.length,20);
assert.match(root.innerHTML,/Checked boxes 0–9/);
assert.match(root.innerHTML,/Some reads failed/);
assert.match(root.innerHTML,/Code check unavailable/);
assert(root.innerHTML.includes(target[2]));
press('clear-boxes');
assert(!root.innerHTML.includes(target[2]));
badLive = true;
const partial = await adapter.scanTacBoxes();
assert(partial.every(r=>r.owed===null));
assert.equal(partial[3].held,1n);
badLive = false;
const empty = await adapter.scanTacBoxes(10);
assert(empty.every(r=>r.held===0n && r.owed===0n && r.deployed===false));
for (const bad of [-1,0.5,2**32-4]) await assert.rejects(adapter.scanTacBoxes(bad),RangeError);
let resume;
stall = new Promise(resolve=>{ resume=resolve; });
const before = reads.length;
press('scan-boxes');
await tick();
ui.state.readAt = Date.now();
current = null;
ui.render();
resume();
await tick();
assert.equal(reads.length,before+2,'stop after the in-flight address');
assert(!root.innerHTML.includes(target[2]) && !root.innerHTML.includes('data-v2-scan-boxes'));
assert.deepEqual(Array.from(wallet.counters()),counters);
assert.deepEqual(writes,[]);
assert.deepEqual(requests,[]);
console.log('PASS TAC discovery, paging, partial reads, account changes and read-only invariants');
