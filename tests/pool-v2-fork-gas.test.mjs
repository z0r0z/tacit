// The gas rules a pool v2 spend is priced by, before and after Glamsterdam: the fork is read off the head block, never off a date.
import assert from 'node:assert/strict';
import { forkOf, floorGas, txGasLimit } from '../dapp/pool-v2/dualmode.js';
import { ceilingGas } from '../dapp/pool-v2/wallet.js';
import * as relay from '../worker/src/pool-v2-relay.js';

assert.equal(forkOf({ requestsHash: '0x' + '00'.repeat(32) }), 'prague');
assert.equal(forkOf({ blockAccessListHash: '0x' + '00'.repeat(32) }), 'amsterdam');
assert.equal(forkOf({ slotNumber: '0x1' }), 'amsterdam');
assert.equal(floorGas(4 * 122_948), 21_000n + 40n * 122_948n);
assert.equal(floorGas(4 * 122_948, { fork: 'amsterdam', bytes: 122_948 }), 7_883_672n);
assert.equal(txGasLimit(4 * 122_948, 2_600_000n, 12_000, { fork: 'amsterdam', bytes: 122_948 }), 7_883_672n);
assert.ok(ceilingGas('transact', { layout: 'dual', fork: 'amsterdam' }) >= 7_883_672n);
assert.ok(relay.limitFor({ fork: 'amsterdam' }, 'pool', 2, 'slow') >= 1_513_479n);
assert.ok(relay.limitFor({ fork: 'amsterdam' }, 'pool', 2, 'fast') >= 7_883_672n);
console.log('pool-v2 fork gas: ok');
