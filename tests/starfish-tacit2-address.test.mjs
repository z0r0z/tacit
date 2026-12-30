// The wallet's own tacit2 address (dapp/starfish/wallet/tacit2-id.js): on the Receive tab of /starfish/ (card.js) and under the balances of /starfish/wallet/
// (page.js). Shown only once the wallet is open, under the name of the deployment its checksum binds (the Starfish beta, or the Tide Pool for a wallet set
// up as the SPX page sets one up), showing the whole address, which Copy copies; nothing is sent and nothing is stored to show it.
// Real card.js, page.js and their markup in jsdom, the real Starfish wallet module and its wasm. The Ethereum wallet is a stub EIP-1193 provider that signs
// with a test key; Ethereum and the node are a stub fetch that answers every read with zeros and records every request.
//   node --test tests/starfish-tacit2-address.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));

const cardHtml = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
const pageHtml = readFileSync(new URL('../dapp/starfish/wallet/index.html', import.meta.url), 'utf8');
const dom = new JSDOM(cardHtml, { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['document', 'location', 'history', 'localStorage', 'sessionStorage', 'Event', 'CustomEvent', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- what leaves the tab: every request, every storage write, every IndexedDB open, every clipboard write ----
const sent = [], stored = [], opened = [], copied = [];
for (const m of ['setItem', 'removeItem', 'clear']) {
  const was = window.Storage.prototype[m];
  window.Storage.prototype[m] = function (...a) { stored.push(`${m}:${a[0] ?? ''}=${a[1] ?? ''}`); return was.apply(this, a); };
}
globalThis.indexedDB = { open(name) { opened.push(name); const r = { error: new Error('no IndexedDB in this test') }; setTimeout(() => r.onerror?.(), 0); return r; } };
// no socket leaves this test either (the private route would carry a request over Nostr relays when its forwarders do not answer)
const sockets = [];
globalThis.WebSocket = class { constructor(u) { sockets.push(String(u)); throw new Error('no sockets in this test'); } };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', language: 'en', clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true, writable: true });

const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const feeOf = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000', cap: '1000000000000000', depositRoom: '1' });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  sent.push({ url: u, body: typeof init.body === 'string' ? init.body : '' });
  const json = (v, status = 200) => ({ ok: status < 300, status, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v) });
  if (u.endsWith('/fee')) return json({ assets: [1, 2, 3, 4].map(feeOf), height: 1, feeTo: '0x' + '11'.repeat(20) });
  if (u.endsWith('/state')) return json({ height: 1, pools: [1, 2, 3, 4].map((a) => ({ asset: a, cap: '1000000000000000', pool: '250000000000', shares: '250000000000' })) });
  if (u.includes('tacit-points.onrender.com')) return json({ enabled: true, accounts: [], totals: { eth: 0 }, terms: {} });
  if (init.body) {
    let b; try { b = JSON.parse(init.body); } catch { return json({}, 404); }
    const calls = Array.isArray(b) ? b : [b];
    const out = calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' ? word(0) : c.method === 'eth_getLogs' ? [] : c.method === 'eth_getBlockByNumber' ? { number: '0x1', timestamp: '0x1' } : '0x1' }));
    return json(Array.isArray(b) ? out : out[0]);
  }
  return json({}, 404);
};
(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;

// the wasm, made ready before the wallet module asks for it (it would fetch it by URL)
const wasmJs = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
wasmJs.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const deps = await import('../dapp/vendor/tacit-deps.min.js');
const { v2IdentityMessage } = await import('../dapp/identity-message.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const { V2_DEPLOYMENTS } = await import('../dapp/starfish/wallet/starfish-v2.js');
const id = await import('../dapp/starfish/wallet/tacit2-id.js');
// every root the pages open their wallet with, as they ask the wallet module for it
const roots = [];
const forRoot = globalThis.__tacitV2Wallet.forRoot;
globalThis.__tacitV2Wallet.forRoot = (r) => { if (!roots.includes(r)) roots.push(r); return forRoot.call(globalThis.__tacitV2Wallet, r); };

// ---- an Ethereum wallet: one account, signing with a test key ----
const KEY = new Uint8Array(32).fill(0x42);
const ACCOUNT = '0x' + deps.bytesToHex(deps.keccak_256(deps.secp.getPublicKey(KEY, false).slice(1)).slice(12));
const signed = [];
window.ethereum = {
  on() {}, removeListener() {},
  async request({ method, params }) {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [ACCOUNT];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'personal_sign') {
      const m = deps.hexToBytes(params[0].slice(2)), pre = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`);
      signed.push(new TextDecoder().decode(m));
      const s = await deps.secp.signAsync(deps.keccak_256(new Uint8Array([...pre, ...m])), KEY);
      return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
    }
    if (method === 'eth_getCode') return '0x';
    throw Object.assign(new Error(`${method} is not in this test`), { code: 4200 });
  },
};

const $ = (x) => document.getElementById(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eventually = async (check, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) { try { return await check(); } catch (e) { if (Date.now() >= end) throw e; await sleep(40); } }
};
const text = (el) => [...el.childNodes].map((n) => n.textContent.trim()).filter(Boolean).join('\n');
// whether a request carried any of these strings, in its address or its body (case ignored: a node reads hex in either case)
const carries = (reqs, needles) => reqs.filter((r) => needles.some((n) => `${r.url}\n${r.body}`.toLowerCase().includes(String(n).toLowerCase().replace(/^tacit2:/, ''))));
const BETA = { name: 'Starfish beta', chainId: 1, chain: V2_DEPLOYMENTS.beta.chain };

await import('../dapp/starfish/card.js');
await sleep(1200);   // the card's first reads
const tab = (name) => document.querySelector(`#sf-card [data-tab="${name}"]`).click();

let beta = null;   // { w, address, short }: the card's wallet, once it is open

test('closed: the Receive tab shows no tacit2 address and no inbox line, and nothing was asked of the wallet module', async () => {
  tab('receive');
  await sleep(50);
  assert.equal($('sfc-id').hidden, true);
  assert.equal($('sfc-id').textContent, '');
  assert.equal($('sfc-inbox').hidden, true);
  assert.equal($('sfc-go').textContent, 'Connect wallet');
  assert.equal(roots.length, 0);
});

test('open: Receive shows "Your Tacit2 address" for Starfish beta, the whole address, its check, and the one line each', async (t) => {
  $('sfc-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await eventually(() => assert.equal($('sfc-id').hidden, false, `the card says: ${$('sfc-say').textContent}`));
  assert.ok(signed.length >= 1 && signed.every((m) => /^Tacit v2 wallet/.test(m)), 'the wallet\'s own message opened it (how many times it is asked is evm-wallet.js deriveV2Root\'s)');
  assert.equal(roots.length, 1, 'the card asked the wallet module for one wallet');
  const w = globalThis.__tacitV2Wallet.forRoot(roots[0]), address = await w.address(), short = await w.shortAddress();
  beta = { w, address, short };
  const box = $('sfc-id');
  assert.equal(box.querySelector('h3').firstChild.textContent.trim(), 'Your Tacit2 address');
  assert.equal(box.querySelector('.t2-net').textContent, 'Starfish beta');
  assert.equal(box.querySelector('.t2-full').textContent, address, 'the whole address is shown: the short form cannot be paid unless a node holds this one');
  assert.match(short, /^tacit2:[0-9a-f]{64}$/);
  assert.ok(wasmJs.shortAddressMatches(short, address), 'and it is the whole address\'s');
  assert.equal(box.querySelector('.t2-check b').textContent, `${address.slice(-8, -4)} ${address.slice(-4)}`, 'the check is the whole address\'s last 8 characters');
  assert.equal(box.querySelector('.t2-note').textContent, 'For people already on Starfish or Tacit. They pay it privately, with no public Ethereum address in the payment.');
  assert.equal($('sfc-inbox').hidden, false);
  assert.equal($('sfc-inbox').textContent, 'For ETH from any wallet or exchange: press Show my address.');
  assert.equal($('sfc-go').textContent, 'Show my address', 'the inbox is still offered, as before');
  assert.equal($('sfc-wei').hidden, false, 'and the .wei name below it, as before');
  const tile = $('sfc-tile');
  t.diagnostic(`Receive tab, wallet open:\n[${$('sfc-word').textContent} | ${document.querySelector('#sfc-coins [aria-checked="true"]').dataset.asset}]\n${$('sfc-inbox').textContent}\n[${$('sfc-go').textContent}]\n${$('sfc-line').textContent}\n---\n${text(box.querySelector('h3'))}\n${box.querySelector('.t2-full').textContent.slice(0, 40)}\n${text(box.querySelector('.t2-row'))}\n${box.querySelector('.t2-note').textContent}\n---\n${text($('sfc-wei').querySelector('h3'))} [${$('sfc-name').placeholder}] [${$('sfc-name-go').textContent}]\n${$('sfc-wei').querySelector('small').textContent}`);
  assert.ok(tile);
});

test('copy writes the whole address, not the short form', async () => {
  const before = copied.length;
  $('sfc-id').querySelector('.t2-copy').click();
  await eventually(() => assert.equal(copied.length, before + 1));
  assert.equal(copied.at(-1), beta.address);
  assert.equal(copied.at(-1).length, 'tacit2:'.length + 2508);
  assert.equal($('sfc-id').querySelector('.t2-copy').textContent, 'Copied');
});

test('a browser that will not write the clipboard gets the whole address in a box to copy by hand', async () => {
  const was = navigator.clipboard.writeText;
  navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  try {
    $('sfc-id').querySelector('.t2-copy').click();
    await eventually(() => assert.equal($('sfc-id').querySelector('.t2-whole')?.value, beta.address));
  } finally { navigator.clipboard.writeText = was; }
});

test('showing it sends nothing and stores nothing: leaving Receive and coming back, and Copy, add no request and no write', async () => {
  tab('deposit');
  assert.equal($('sfc-id').hidden, true, 'only on Receive');
  assert.equal($('sfc-inbox').hidden, true);
  await sleep(2500);   // the wallet's own reads after opening (its balances) settle
  const [n, s, o] = [sent.length, stored.length, opened.length];
  tab('receive');
  await eventually(() => assert.equal($('sfc-id').hidden, false));
  $('sfc-id').querySelector('.t2-copy').click();
  await sleep(200);
  assert.deepEqual(sent.slice(n).map((r) => r.url), [], 'no request');
  assert.deepEqual(stored.slice(s), [], 'no storage write');
  assert.deepEqual(opened.slice(o), [], 'no IndexedDB');
  // and in the whole session, from the first read to now, no request named the address, its short form or its check
  assert.deepEqual(carries(sent, [beta.address, beta.short, beta.address.slice(-8)]), []);
  assert.ok(sent.length > 0, 'the stub saw the card\'s own reads');
  assert.deepEqual(sockets, [], 'and no socket was opened');
});

test('a .gwei name is written at the .gwei contract and a .wei one at the .wei contract, with the short address', async () => {
  const was = window.ethereum.request, txs = [];
  window.ethereum.request = async (a) => { if (a.method === 'eth_sendTransaction') { txs.push(a.params[0]); return '0x' + '11'.repeat(32); } return was(a); };
  try {
    for (const [name, to] of [['alice.gwei', '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6'], ['alice.wei', '0x0000000000696760e15f265e828db644a0c242eb']]) {
      const n = txs.length;
      $('sfc-name').value = name;
      $('sfc-name-go').click();
      await eventually(() => assert.equal(txs.length, n + 1, `the card says: ${$('sfc-say').textContent}`));
      assert.equal(txs[n].to.toLowerCase(), to);
      assert.ok(txs[n].data.includes(Buffer.from(beta.short).toString('hex')));
    }
  } finally { window.ethereum.request = was; }
});

test('disconnecting takes it away', async () => {
  $('sfc-who').click();
  await eventually(() => assert.equal($('sfc-id').hidden, true));
  assert.equal($('sfc-id').textContent, '');
  assert.equal($('sfc-inbox').hidden, true);
});

test('the deployment label: the beta\'s address is labelled Starfish beta and never Tide Pool, and the Tide Pool\'s the other way round', async () => {
  const { TIDE } = await import('../dapp/spx/tide.js');
  const TIDE_POOL = { name: 'Tide Pool', chainId: TIDE.chainId, chain: TIDE.chain };
  // the wallet module set up for the Tide Pool as the SPX page sets it up (spx/tide.js loadWallet): its chain id, its own store, its contracts
  const answer = (to, data) => {
    const d = String(data).toLowerCase();
    if (String(to).toLowerCase() === TIDE.chain && d.startsWith('0xbae667bc')) return word(BigInt(TIDE.tokens[Number(BigInt('0x' + d.slice(10))) - 1]));
    return word(0);
  };
  wm.configureV2Wallet({
    chainId: TIDE.chainId, storeTag: 'tide',
    contracts: { chain: TIDE.chain, boxes: TIDE.boxes, zap: TIDE.zap, registry: TIDE.registry, tokens: TIDE.tokens, noCaps: true },
    read: async (to, data) => answer(to, data), readEach: async (to, data) => [answer(to, data), answer(to, data)],
  });
  const tide = globalThis.__tacitV2Wallet.forRoot(roots[0]);
  assert.notEqual(tide, beta.w, 'another deployment, another wallet');
  const [n, s] = [sent.length, stored.length];
  const onTide = await id.tacit2Id(tide, TIDE_POOL);
  assert.equal(onTide?.name, 'Tide Pool');
  assert.equal(onTide.short, await tide.shortAddress());
  assert.notEqual(onTide.address, beta.address, 'the same root has another address on the Tide Pool');
  assert.equal(await id.tacit2Id(tide, BETA), null, 'the Tide Pool\'s address is never labelled Starfish beta');
  assert.equal((await id.tacit2Id(beta.w, BETA))?.name, 'Starfish beta');
  assert.equal(await id.tacit2Id(beta.w, TIDE_POOL), null, 'and the beta\'s never Tide Pool');
  assert.equal(await id.bindsDeployment(beta.address, { ...BETA, chainId: 5 }), false, 'the chain id is bound too');
  // drawn: the Tide Pool's under its name; the beta's name on the Tide Pool's wallet draws nothing
  const host = document.createElement('div');
  document.body.append(host);
  id.paintTacit2(host, tide, TIDE_POOL, { note: 'x' });
  await eventually(() => assert.equal(host.hidden, false));
  assert.equal(host.querySelector('.t2-net').textContent, 'Tide Pool');
  assert.equal(host.querySelector('.t2-full').textContent, onTide.address);
  const wrong = document.createElement('div');
  document.body.append(wrong);
  id.paintTacit2(wrong, tide, BETA, { note: 'x' });
  await sleep(200);
  assert.equal(wrong.hidden, true);
  assert.equal(wrong.textContent, '');
  assert.deepEqual(stored.slice(s), [], 'working out and drawing a label stores nothing');
  assert.deepEqual(carries(sent.slice(n), [onTide.address, onTide.short]), []);
});

test('an alpha (version 1) address and a malformed one are never shown', async () => {
  const b = (h) => deps.hexToBytes(h.replace(/^0x/, '')), Z = new Uint8Array(20);
  const alpha = new wasmJs.Wallet(wasmJs.seedFromRoot(new Uint8Array(32).fill(9)), 1n, b(V2_DEPLOYMENTS.alpha.chain), Z, Z, Z, Z, b(V2_DEPLOYMENTS.alpha.boxes), new Uint8Array(32));
  const w = { address: async () => alpha.address(), shortAddress: async () => alpha.shortAddress() };
  assert.equal(await id.tacit2Id(w, { name: 'Starfish alpha', chainId: 1, chain: V2_DEPLOYMENTS.alpha.chain }), null);
  const bad = { address: async () => beta.address.slice(0, -1) + (beta.address.at(-1) === '0' ? '1' : '0'), shortAddress: async () => beta.short };
  assert.equal(await id.tacit2Id(bad, BETA), null, 'a checksum that does not match');
  const other = { address: async () => beta.address, shortAddress: async () => 'tacit2:' + '0'.repeat(64) };
  assert.equal(await id.tacit2Id(other, BETA), null, 'a short form that is not the address\'s');
});

test('the wallet page: no Receive view, so the address shows under the balances once open, with the way to the inbox', async (t) => {
  wm.configureV2Wallet({ chainId: 1, storeTag: undefined, contracts: undefined });
  document.body.innerHTML = new JSDOM(pageHtml).window.document.body.innerHTML;
  history.replaceState(null, '', '/starfish/wallet/');
  await import('../dapp/starfish/wallet/page.js');
  await sleep(300);
  assert.equal($('tacit2').hidden, true, 'closed: nothing');
  assert.equal($('tacit2').textContent, '');
  const [n, s] = [sent.length, stored.length];
  $('connect').click();
  await eventually(() => assert.equal($('tacit2').hidden, false));
  const w = globalThis.__tacitV2Wallet.forRoot(roots.at(-1)), short = await w.shortAddress(), address = await w.address();
  assert.equal(address, beta.address, 'the same account opens the same beta address on both pages');
  assert.equal($('tacit2').querySelector('.t2-net').textContent, 'Starfish beta');
  assert.equal($('tacit2').querySelector('.t2-full').textContent, address);
  const note = $('tacit2').querySelector('.t2-note');
  assert.equal(note.textContent, 'For people already on Starfish or Tacit. They pay it privately, with no public Ethereum address in the payment. From any wallet or exchange: use Receive on the Starfish page.');
  assert.equal(note.querySelector('a').getAttribute('href'), '/starfish/');
  const before = copied.length;
  $('tacit2').querySelector('.t2-copy').click();
  await eventually(() => assert.equal(copied.length, before + 1));
  assert.equal(copied.at(-1), address);
  assert.deepEqual(carries(sent.slice(n), [address, short, address.slice(-8)]), [], 'no request named it');
  assert.deepEqual(stored.slice(s).filter((x) => [address, short, address.slice(-8)].some((n) => x.toLowerCase().includes(n.replace(/^tacit2:/, '')))), [], 'nothing of it stored');
  t.diagnostic(`Wallet page, open:\n${text($('tacit2').querySelector('h3'))}\n${$('tacit2').querySelector('.t2-full').textContent.slice(0, 40)}…\n${text($('tacit2').querySelector('.t2-row'))}\n${note.textContent}`);
});

after(() => setTimeout(() => process.exit(), 500));   // the card's timers would keep the process alive; the exit code is the runner's
