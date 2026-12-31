// When the ETH <-> BTC swap is offered at all (pool-v2/swap-providers.js), and what a lane record says.
import assert from 'node:assert/strict';
import { swapSetup, SWAP_PROVIDERS } from '../dapp/pool-v2/swap-providers.js';
import { POOL_V2_DEPLOYMENTS } from '../dapp/pool-v2/deployments.js';
import { laneRecord } from '../dapp/pool-v2/swap-wire.js';
import { PAGE_MAX_UNITS } from '../dapp/pool-v2/swap.js';
import { SWAP_LP_BASE } from '../dapp/private-route.js';

let n = 0;
const test = (name, f) => { f(); n++; console.log(`ok ${n} - ${name}`); };
const A = (c) => '0x' + c.repeat(40);
const mainnet = {
  chainId: 1, deployBlock: 1, verifier: 'ceremony', contracts: { pool: A('1'), escrow: A('2') }, rpc: 'https://node.example', keeper: 'https://keeper.example', api: 'https://api.example',
  relayers: [A('3')], wasm: 'https://x/w', wasmSha256: 'a'.repeat(64), zkey: 'https://x/z', zkeySha256: 'b'.repeat(64),
};
const providers = [{ base: SWAP_LP_BASE, name: 'lp' }];
const at = (entry, p = providers) => swapSetup({ deployments: { 1: entry }, providers: p, override: null });

test('as shipped the swap is off: the mainnet deployment is listed and no provider is', () => {
  assert.equal(SWAP_PROVIDERS.length, 0);
  assert.ok(POOL_V2_DEPLOYMENTS['1'].contracts.escrow);
  assert.equal(swapSetup({ override: null }), null);
});
test('a pinned mainnet deployment with its escrow and a provider behind the private route turns it on', () => {
  const s = at(mainnet);
  assert.equal(s.deployment.escrow, A('2'));
  assert.equal(s.provider.base, SWAP_LP_BASE);
});
test('each thing missing keeps it off', () => {
  assert.equal(at(mainnet, []), null);
  for (const base of ['http://lp.example', 'https://lp.example', `${SWAP_LP_BASE}.evil.example`]) assert.equal(at(mainnet, [{ base }]), null); // only the one the route carries
  assert.equal(at({ ...mainnet, contracts: { pool: A('1') } }), null);
  assert.equal(at({ ...mainnet, verifier: 'dev' }), null);
  assert.equal(at({ ...mainnet, zkeySha256: undefined }), null);
  assert.equal(at({ ...mainnet, relayers: [] }), null);
  assert.equal(swapSetup({ deployments: {}, providers, override: null }), null);
});
test('an override is taken only when its node and provider are on this machine', () => {
  const local = { deployment: { rpc: 'http://127.0.0.1:1' }, provider: { base: 'http://localhost:2' } };
  assert.equal(swapSetup({ override: local }), local);
  for (const bad of [{ ...local, provider: { base: 'https://evil.example' } }, { ...local, deployment: { rpc: 'https://evil.example' } }, { ...local, provider: { base: 'http://127.0.0.1.evil.example' } }]) {
    assert.equal(swapSetup({ override: bad }), null);
  }
});
test('the page limit is 0.25 ETH', () => assert.equal(PAGE_MAX_UNITS, 25_000_000n));
test('records: steps, amounts, the gas action, and when a swap is over', () => {
  const r = laneRecord({ id: 'b:1', dir: 'b2e', at: 1, sats: '500000', units: '14000000', status: 'need-gas', needGas: { address: A('4'), wei: '1000000000000000' }, txid: 'f'.repeat(64) }, 2);
  assert.equal(r.state, 'working'); assert.equal(r.pay, 500000n); assert.equal(r.get, 14000000n);
  assert.deepEqual(r.steps.map((s) => s.state), ['done', 'done', 'active', 'todo']);
  assert.ok(r.act && r.detail.includes(A('4')));
  assert.equal(laneRecord({ id: 'e:1', dir: 'e2b', at: 1, sats: '1', units: '1', status: 'done' }, 2).state, 'done');
  assert.equal(laneRecord({ id: 'e:1', dir: 'e2b', at: 1, sats: '1', units: '1', status: 'refunded' }, 2).state, 'returned');
});
console.log(`\n${n} passed`);
