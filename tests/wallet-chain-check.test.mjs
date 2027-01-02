// What a page sends from the Ethereum wallet goes out on the chain the page means: the wallet is asked where it is, switched if it is elsewhere, and asked again, since a wallet
// can answer the switch without making it. The Starfish card's, the Starfish wallet page's and the Tornado notes page's own functions are cut out of their files and run here; the wallet the app pages
// share (dapp/trade/wallet.js) also names the chain in the transaction.
//   node --test tests/wallet-chain-check.test.mjs
import './register-site-loader.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ET = new EventTarget();
globalThis.addEventListener = ET.addEventListener.bind(ET); globalThis.removeEventListener = ET.removeEventListener.bind(ET); globalThis.dispatchEvent = ET.dispatchEvent.bind(ET);
const mem = new Map(); globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { makeWallet } = await import('../dapp/trade/wallet.js');

const me = '0x' + 'aa'.repeat(20), to = '0x' + 'bb'.repeat(20), hash = '0x' + '01'.repeat(32);
const wallet = (chainId, { switches = true } = {}) => {
  const w = { chainId, asked: [], sent: [] };
  w.request = async ({ method, params }) => {
    w.asked.push(method);
    if (method === 'eth_chainId') return '0x' + w.chainId.toString(16);
    if (method === 'wallet_switchEthereumChain') { if (switches) w.chainId = Number(params[0].chainId); return null; }
    if (method === 'eth_sendTransaction') { w.sent.push(params[0]); return hash; }
    throw new Error(`unexpected ${method}`);
  };
  return w;
};
const cut = (file, from) => { const s = readFileSync(new URL(`../dapp/${file}`, import.meta.url), 'utf8'), a = s.indexOf(from), b = s.indexOf('\n}\n', a); assert.ok(a >= 0 && b > a, `${file} has ${from}`); return s.slice(a, b + 2); };
const card = cut('starfish/card.js', 'async function onEthereum(p) {'), page = cut('starfish/wallet/page.js', 'async function onEthereum() {');
const onCard = (w, address = me) => new Function('S', `${card}\nreturn onEthereum;`)({ address })(w);
const onPage = (w, address = me) => new Function('S', 'provider', `${page}\nreturn onEthereum;`)({ address }, () => w)();
const move = (() => { const t = readFileSync(new URL('../dapp/tornado/page.js', import.meta.url), 'utf8'), from = '    const onEthereum = async () => {', i = t.indexOf(from), j = t.indexOf('\n    };\n', i); assert.ok(i >= 0 && j > i, `tornado/page.js has ${from}`); return t.slice(i, j + 7); })();
const onMove = (w, address = me) => new Function('S', 'evm', `${move}\nreturn onEthereum;`)({ address, provider: w }, { provider: () => null })();

for (const [name, on] of [['the Starfish card', onCard], ['the Starfish wallet page', onPage], ['the Tornado notes page', onMove]]) {
  test(`${name}: on Ethereum the wallet is asked nothing more; on another chain it is switched and asked again`, async () => {
    const here = wallet(1); assert.equal(await on(here), here); assert.deepEqual(here.asked, ['eth_chainId']);
    const moved = wallet(8453); assert.equal(await on(moved), moved); assert.deepEqual(moved.asked, ['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']); assert.equal(moved.chainId, 1);
  });
  test(`${name}: a wallet that answers the switch without making it is sent nothing`, async () => {
    await assert.rejects(on(wallet(8453, { switches: false })), /Switch your wallet to Ethereum, then try again\. Nothing was sent\./);
    await assert.rejects(on(wallet(1), null), /Connect an Ethereum wallet first\./);
  });
}

const shared = (prov) => { const w = makeWallet({ rpc: async () => '0x0' }); Object.assign(w.state, { prov, account: me, chain: '0x1' }); return w; };
const BASE = { id: 8453, name: 'Base', rpc: ['https://mainnet.base.org'], explorer: 'https://basescan.org' };
test('the shared wallet names the chain it means: Ethereum, or the one asked for', async () => {
  const a = wallet(1); assert.equal(await shared(a).sendTx({ to, data: '0xabcd' }), hash); assert.equal(a.sent[0].chainId, '0x1');
  const b = wallet(1); await shared(b).sendTx({ to, data: '0xabcd', chain: BASE }); assert.equal(b.sent[0].chainId, '0x2105'); assert.equal(b.chainId, 8453);
  const c = wallet(8453); await shared(c).sendTx({ to, data: '0xabcd' }); assert.equal(c.sent[0].chainId, '0x1');
});
test('the shared wallet sends nothing where the switch was not made', async () => {
  const a = wallet(8453, { switches: false }); await assert.rejects(shared(a).sendTx({ to, data: '0xabcd' }), /Switch your wallet to Ethereum mainnet\./); assert.deepEqual(a.sent, []);
  const b = wallet(1, { switches: false }); await assert.rejects(shared(b).sendTx({ to, data: '0xabcd', chain: BASE }), /Switch your wallet to Base, then try again\./); assert.deepEqual(b.sent, []);
});
