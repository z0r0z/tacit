// Real wallet terms and default confirmation. Cancel before proof construction.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '../dapp/tacit_wallet_v2.js';
import { __test as wallet } from '../dapp/starfish-v2-wallet.js';
import { createV2Ui, V2_ASSETS } from '../dapp/starfish-v2.js';

initSync({ module: readFileSync(new URL('../dapp/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const owner = '0x' + '11'.repeat(20), fresh = '0x' + '22'.repeat(20);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const pool = '0x' + word(124_682_500_000n) + word(124_680_245_305n);
const asset = V2_ASSETS.find(a => a.symbol === 'TAC');
const fee = { asset: asset.id, fee: '999982', tip: '0' };
globalThis.__tacitV2 = { enabled: true, node: 'http://127.0.0.1:1' };
globalThis.fetch = async url => {
  const path = new URL(url).pathname;
  assert(['/state', '/fee'].includes(path), path);
  return { ok: true, json: async () => path === '/state' ? { height: 4, pools: [] } : { assets: [fee] } };
};
wallet.configure({ owner, read: async (_, data) => {
  switch (data.slice(0, 10)) {
    case '0xb5217bb4': return pool;
    case '0x6cc6a48c': return '0x' + word(2n ** 64n - 1n);
    case '0xa7bd6f1b': // owed(asset, address), in ERC-20 base units
      return '0x' + word(data.endsWith(owner.slice(2)) ? 3_125_000_000_000_000_000n : 0n);
    default: throw new Error('Unexpected contract read');
  }
} });
let built = 0;
const stub = { shortAddress: () => 'tacit2:'+'ab'.repeat(32), height: () => 4n, exit: () => built++, send: () => built++ };
const binding = { send: (...args) => wallet.send(stub, ...args) };
const ui = createV2Ui({ getWallet: () => ({v2Root: new Uint8Array(32)}), getBinding: () => binding });
let click;
ui.render({ root: { innerHTML: '', querySelector: () => null, addEventListener(type, fn) { if (type === 'click') click = fn; } } });
await ui.refresh();

async function dialog(recipient, amount = '100') {
  const prompts = [];
  globalThis.confirm = text => { prompts.push(text); return false; };
  Object.assign(ui.state, { mode: 'send', asset, amount, recipient });
  click({ target: { closest: selector => selector === '[data-v2-go]' ? {} : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.state.status, /Cancelled/);
  assert.equal(built, 0);
  assert.equal(prompts.length, 1);
  return prompts[0];
}

// W1 pays a fresh address. W2 may collect an existing 3.125 TAC refund
// alongside the exit. Only the new exit credit belongs in this confirmation.
for (const recipient of [fresh, owner]) {
  const text = await dialog(recipient);
  assert.match(text, /Withdraw 100 TAC to Ethereum/);
  assert.match(text, /Recipient credit at settlement: 99\.89999999 TAC/);
  assert.match(text, /0\.1% exit fee and rounding/);
  assert.match(text, /Additional node fee: 0\.00999 TAC/);
  assert(text.includes('To: ' + recipient));
  assert(!text.includes('103.02499999'));
}
const privateSend = await dialog('tacit2:'+'cd'.repeat(1254));
assert.match(privateSend, /^Send privately 100 TAC\nNode fee: 0\.00999 TAC/);
assert.doesNotMatch(privateSend, /exit|Additional/);
// A different fee quote must not be deducted again from the exit.
fee.fee = '2000000';
const other = await dialog(fresh, '50.00000001');
assert(other.includes('Withdraw 50.00000001 TAC to Ethereum'));
assert(other.includes('Recipient credit at settlement: 49.95 TAC'));
assert(other.includes('Additional node fee: 0.01998036 TAC'));
console.log('PASS fresh and refund addresses, private send and cancellation');
