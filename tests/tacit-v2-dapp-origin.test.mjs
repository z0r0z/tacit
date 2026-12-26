// The one-file dapp: which origins keep its settings and records in the browser's own storage (an origin that serves this page alone), and which
// share their storage with other pages (records then live in memory and in one sealed entry). src/shared-store.js decides when it is first loaded.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
let n = 0;
async function privateAt(href) {
  const u = new URL(href);
  globalThis.location = { protocol: u.protocol, hostname: u.hostname, origin: u.protocol === 'file:' ? 'null' : u.origin, pathname: u.pathname };
  return (await import(`../build/tacit-v2-dapp/src/shared-store.js?origin=${++n}`)).PRIVATE_ORIGIN;
}
const ADDR = '0x00000009daff44d0496aa5e2c3c0ef133b2e4abb';

test('the page stored on Ethereum, at its contract\'s own address, keeps its settings: that host serves this one page', async () => {
  assert.equal(await privateAt(`https://${ADDR}.w4eth.io/`), true);
  assert.equal(await privateAt(`https://${ADDR}.w3eth.io/#send`), true);
});

test('hosts that are not one page\'s own stay shared', async () => {
  for (const href of [
    `https://${ADDR.slice(2)}.w4eth.io/`,          // without 0x the gateway serves another page
    'https://0xabc.w4eth.io/',                      // not an address
    `https://${ADDR}.w4eth.io.evil.example/`,
    `https://x${ADDR}.w4eth.io/`,
    'https://w4eth.io/', 'https://tacit.wei.limo/', 'https://tacit.gwei.limo/', 'https://tacit.finance/starfish/app/',
    'https://gateway.example/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/',
    'file:///Users/x/tacit-v2.html',
  ]) assert.equal(await privateAt(href), false, href);
});

test('this computer, a CID host and an .eth name host are private, as before', async () => {
  for (const href of ['http://localhost:8080/', 'http://127.0.0.1:8765/tacit-v2.html', 'https://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi.ipfs.dweb.link/', 'https://tacit.eth.limo/']) assert.equal(await privateAt(href), true, href);
});
