// The one-file Starfish wallet (build/tacit-v2-dapp/dist/tacit-v2.html) in real Chrome against a mainnet FORK (a local anvil, forked from our own node).
// Every Ethereum endpoint the page is set to is answered by the fork; the throwaway wallet's deposits are mined on the fork, never on mainnet.
// The leader's GET /state and /fee are real; any POST to a leader or any other host is refused and counted.
//   node build/tacit-v2-dapp/build.mjs && node tests/tacit-v2-dapp-fork.mjs
// Needs: anvil (foundry), Chrome, network to our node. Throwaway key only. Kills only the anvil it started.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import * as secp from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { register } from 'node:module';
import { answerAsks } from './helpers/ask-sheet.mjs';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const FILE = process.env.DAPP_FILE || fileURLToPath(new URL('../build/tacit-v2-dapp/dist/tacit-v2.html', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ANVIL = process.env.ANVIL || 'anvil';
const PORT = Number(process.env.FORK_PORT || 18950);
const FORK_URL = process.env.FORK_URL || 'https://node.tacit.finance/eth';
const LOCAL = `http://127.0.0.1:${PORT}`;
const RPC_HOSTS = new Set(['tacit-node-gw.onrender.com', 'rpc.mevblocker.io', 'public-eth.nownodes.io', 'ethereum-rpc.publicnode.com']);
const LEADER_HOST = 'api.tacit.finance';
const CORE = '0x000000000000001a8f86d612db457d7c0252a282';
const QUOTER = '0x000000bd2db80567c23e353ca95a251c573cbf9b';
const TOKENS = {
  dai: '0x6B175474E89094C44Da98b954EedeAC495271d0F', usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  usdt: '0xdAC17F958D2ee523a2206206994597C13D831ec7', usds: '0xdC035D45d973E3EC169d2276DDab16f1e407384F',
  usde: '0x4c9EDD5852cd905f086C759E8383e09bff1E68B3', bold: '0x6440f144b7e50D6a8439336510312d2F54beB01D',
  tac: '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', wsteth: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0',
};
const DECIMALS = { usdc: 6, usdt: 6, usds: 18, usde: 18, bold: 18, dai: 18, eth: 18, 'wsteth-eth': 18 };
const hex = (u) => Buffer.from(u).toString('hex');
const priv = sha256(new TextEncoder().encode('tacit-v2-dapp-fork-test-key'));
const address = '0x' + hex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(-20));
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

let id = 1;
async function rpc(method, params = []) {
  const r = await fetch(LOCAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
const pad32 = (h) => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const balanceOf = async (token, who) => BigInt(await rpc('eth_call', [{ to: token, data: '0x70a08231' + pad32(who) }, 'latest']));

// Give the test wallet an ERC-20 balance by finding the balances mapping slot that moves balanceOf.
async function deal(token, who, amount) {
  for (let slot = 0; slot < 24; slot++) {
    const key = '0x' + hex(keccak_256(Buffer.from(pad32(who) + pad32(slot.toString(16)), 'hex')));
    const prev = await rpc('eth_getStorageAt', [token, key, 'latest']);
    await rpc('anvil_setStorageAt', [token, key, '0x' + amount.toString(16).padStart(64, '0')]);
    if (await balanceOf(token, who) === amount) return slot;
    await rpc('anvil_setStorageAt', [token, key, prev]);
  }
  throw new Error('no balance slot found for ' + token);
}

// EIP-712 (eth_signTypedData_v4) by hand: enough for Permit2's PermitTransferFrom.
function typeDeps(types, t, seen = new Set()) {
  if (seen.has(t) || !types[t]) return seen;
  seen.add(t);
  for (const f of types[t]) typeDeps(types, f.type.replace(/\[\d*\]$/, ''), seen);
  return seen;
}
const encodeType = (types, t) => {
  const rest = [...typeDeps(types, t)].filter((x) => x !== t).sort();
  return [t, ...rest].map((n) => `${n}(${types[n].map((f) => `${f.type} ${f.name}`).join(',')})`).join('');
};
const be32 = (v) => Buffer.from(BigInt(v).toString(16).padStart(64, '0'), 'hex');
function encodeValue(types, type, v) {
  if (type.endsWith(']')) { const inner = type.replace(/\[\d*\]$/, ''); return Buffer.from(keccak_256(Buffer.concat(v.map((x) => encodeValue(types, inner, x))))); }
  if (types[type]) return hashStruct(types, type, v);
  if (type === 'string') return Buffer.from(keccak_256(Buffer.from(v, 'utf8')));
  if (type === 'bytes') return Buffer.from(keccak_256(Buffer.from(v.replace(/^0x/, ''), 'hex')));
  if (type === 'address') return Buffer.from(pad32(v), 'hex');
  if (type === 'bool') return be32(v ? 1 : 0);
  if (/^bytes\d+$/.test(type)) return Buffer.from(v.replace(/^0x/, '').padEnd(64, '0'), 'hex');
  return be32(v);
}
const hashStruct = (types, t, data) => Buffer.from(keccak_256(Buffer.concat([Buffer.from(keccak_256(Buffer.from(encodeType(types, t)))), ...types[t].map((f) => encodeValue(types, f.type, data[f.name]))])));
async function signTyped(typed) {
  const t = typeof typed === 'string' ? JSON.parse(typed) : typed;
  const types = { ...t.types };
  const dom = ['name:string', 'version:string', 'chainId:uint256', 'verifyingContract:address', 'salt:bytes32'].map((x) => x.split(':')).filter(([k]) => t.domain[k] != null).map(([name, type]) => ({ name, type }));
  types.EIP712Domain = dom;
  const digest = keccak_256(Buffer.concat([Buffer.from('1901', 'hex'), hashStruct(types, 'EIP712Domain', t.domain), hashStruct(types, t.primaryType, t.message)]));
  const s = await secp.signAsync(digest, priv, { lowS: true });
  return '0x' + hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
}
const personal = async (msgHex) => {
  const m = Buffer.from(msgHex.replace(/^0x/, ''), 'hex');
  const h = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m]));
  const s = await secp.signAsync(h, priv, { lowS: true });
  return '0x' + hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
};

const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(ok ? 'PASS' : 'FAIL', name, extra); };

// ---- start the fork (this process's own child, killed at the end by pid)
// a port already taken means another fork is still running: stop rather than test against its state
if (await fetch(`http://127.0.0.1:${PORT}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}' }).then(() => true, () => false)) { console.error(`port ${PORT} is already in use: stop that fork first`); process.exit(2); }
const anvil = spawn(ANVIL, ['--fork-url', FORK_URL, '--port', String(PORT), '--silent', '--no-rate-limit'], { stdio: ['ignore', 'ignore', 'inherit'] });
let browser;
const finish = async (code) => { try { await browser?.close(); } catch {} anvil.kill('SIGTERM'); process.exit(code); };
process.on('SIGINT', () => finish(130));
// an uncaught error must not leave the fork running on its port (the next run would reuse its old state)
process.on('exit', () => { try { anvil.kill('SIGTERM'); } catch {} });
process.on('uncaughtException', (e) => { console.error(e); finish(1); });
process.on('unhandledRejection', (e) => { console.error(e); finish(1); });
for (let i = 0; i < 120; i++) { try { await rpc('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const forkBlock = Number(await rpc('eth_blockNumber'));
console.log('fork at block', forkBlock, 'wallet', address);

await rpc('anvil_setBalance', [address, '0x' + (50n * 10n ** 18n).toString(16)]);
await rpc('anvil_impersonateAccount', [address]);
await deal(TOKENS.usdc, address, 5000n * 10n ** 6n);
await deal(TOKENS.usdt, address, 5000n * 10n ** 6n);
await deal(TOKENS.usds, address, 5000n * 10n ** 18n);
await deal(TOKENS.dai, address, 5000n * 10n ** 18n);
await deal(TOKENS.usde, address, 5000n * 10n ** 18n);
await deal(TOKENS.bold, address, 5000n * 10n ** 18n);


browser = await chromium.launch({ executablePath: CHROME, headless: true });
const log = { hosts: new Map(), refused: [], errors: [], csp: [], sent: [], spends: [], dialogs: [] };
const ctx = await browser.newContext({ viewport: { width: 520, height: 1300 } });
await ctx.exposeFunction('__personalSign', personal);
await ctx.exposeFunction('__signTyped', signTyped);
await ctx.exposeFunction('__rpc', async (method, params) => { if (method === 'eth_sendTransaction') log.sent.push(params[0]); return rpc(method, params); });
await ctx.addInitScript((who) => {
  localStorage.setItem('tacit-v2-dapp-settings', JSON.stringify({ rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth', 'https://rpc.mevblocker.io'], leaders: [{ url: 'https://api.tacit.finance/v2-beta', name: 'House', on: true }], source: 'chain', registry: false }));
  window.ethereum = { isMetaMask: true, request: async ({ method, params = [] }) => {
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [who];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'net_version') return '1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'personal_sign') return window.__personalSign(params[0]);
    if (method === 'eth_signTypedData_v4') return window.__signTyped(params[1]);
    if (method === 'eth_sendTransaction') return window.__rpc(method, [{ ...params[0], from: who }]);
    return window.__rpc(method, params);
  }, on() {}, removeListener() {} };
}, address);
await ctx.route('**/*', async (route) => {
  const req = route.request(), u = new URL(req.url());
  if (u.protocol === 'file:' || u.protocol === 'data:') return route.continue();
  log.hosts.set(u.host, (log.hosts.get(u.host) || 0) + 1);
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  if (RPC_HOSTS.has(u.host)) {
    const body = JSON.parse(req.postData() || '{}');
    // The ETH price (zQuoter) is a read that walks many pools; a cold fork fetches every slot one by one and did not answer in 15 minutes. That one read goes to our real node
    // instead (same chain, same moment); the swap itself, the zap and every transaction still run on the fork.
    const upstream = async (b) => { const r = await fetch(FORK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id, method: b.method, params: b.params }) }); return r.json(); };
    const one = async (b) => { if (b.method === 'eth_call' && String(b.params?.[0]?.to || '').toLowerCase() === QUOTER) return upstream(b); try { return { jsonrpc: '2.0', id: b.id, result: await rpc(b.method, b.params) }; } catch (e) { return { jsonrpc: '2.0', id: b.id, error: { code: -32000, message: String(e.message) } }; } };
    const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(out) });
  }
  if (u.host === LEADER_HOST) {
    if (req.method() === 'POST' && u.pathname.endsWith('/spend')) {
      // a stand-in for the leader's POST /spend: the real leader is never sent a test spend. It answers as a leader that took the spend.
      const body = JSON.parse(req.postData() || '{}');
      log.spends.push(String(body.payload || '').length / 2);
      const idHex = createHash('sha256').update(String(body.payload || '')).digest('hex');
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: idHex, status: 'pending', queued: true }) });
    }
    if (req.method() !== 'GET') { log.refused.push(`${req.method()} ${u.pathname}`); return route.fulfill({ status: 500, headers: cors, body: '{}' }); }
    if (/\/receipt\//.test(u.pathname)) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ status: 'pending' }) });
    const r = await fetch(u.href, { headers: { accept: 'application/json' } });
    return route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: await r.text() });
  }
  log.refused.push(`${req.method()} ${u.host}`);
  return route.abort();
});
const page = await ctx.newPage();
page.on('pageerror', (e) => log.errors.push(String(e.stack || e.message || e).split('\n').slice(0, 3).join(' | ')));
page.on('console', (m) => { const t = m.text(); if (/Content.Security.Policy|Refused to/i.test(t)) log.csp.push(t.slice(0, 200)); else if (m.type() === 'error' && process.env.VERBOSE) console.log('   console error:', t.slice(0, 200)); });
page.on('dialog', (d) => { log.dialogs.push(d.message().replace(/\s+/g, ' ')); d.accept(); });
await answerAsks(page, { accept: true, onText: (t) => log.dialogs.push(t.replace(/\s+/g, ' ')) });   // a yes or no asked in the page's own sheet (ask.js)
// the page asks with its own review sheet: its text is recorded like a dialog's and Confirm is pressed
const reviewer = setInterval(async () => {
  try {
    const t = await page.evaluate(() => {
      const d = document.querySelector('dialog.review[open]'); if (!d) return null;
      // the wallet picker: choose the injected test wallet, never the WalletConnect row
      if (d.classList.contains('wpick')) { const rows = [...d.querySelectorAll('.wrow')]; (rows.find((r) => !/WalletConnect/.test(r.textContent)) || rows[0])?.click(); return null; }
      const t = d.textContent.replace(/\s+/g, ' '); d.querySelector('.pill.go')?.click(); return t;
    });
    if (t) log.dialogs.push(t);
  } catch { /* page between loads */ }
}, 250);
process.on('exit', () => clearInterval(reviewer));

await page.goto('file://' + FILE);
await page.click('#card [data-v2-go]')   // signed out, the card's button is the one Connect (the header shows only the gear);
await page.waitForFunction(() => /Ether/.test(document.querySelector('#acct')?.textContent || ''), null, { timeout: 120000 }).catch(() => {});
await page.waitForTimeout(3000);
const card = async () => (await page.textContent('#card')).replace(/\s+/g, ' ').slice(-700);
console.log('card after sign-in:', await card());

// helper: pick the DAI/ETH chip by its key, fill an amount, click go, wait for the card to say something final
async function deposit({ chip, amount, payStable, ethSwap }) {
  await page.click('[data-tab="deposit"]');
  await page.waitForTimeout(500);
  await page.locator(`[data-v2-asset="${chip.toLowerCase()}"]`).first().click();
  await page.waitForTimeout(400);
  // the card keeps these choices between runs: put them back first
  if (await page.locator('[data-v2-pay]').count()) await page.click(`[data-v2-pay="${ethSwap ? 'eth' : payStable || ''}"]`);
  await page.fill('#v2-amount', String(amount));
  await page.waitForTimeout(2500); // quote
  const before = await card(); const sent0 = log.sent.length;
  await page.click('[data-v2-go]');
  // once the card has said the transaction is sent, it must not go back to asking for the wallet (a second transaction, an approval first, may)
  let after = '', sawSent = false, stale = false, sentN = 0;
  for (let i = 0; i < 720; i++) { await page.waitForTimeout(1000); after = await card(); if (/Sent\. Waiting for Ethereum|on its way to Ethereum/.test(after)) { sawSent = true; sentN = log.sent.length; } else if (sawSent && log.sent.length === sentN && /Waiting for your wallet/.test(after)) stale = true; if (/Accepted|Landed|Posted|refused|returned|failed|Could not|cannot|Nothing was sent|moved while/i.test(after) && !/Confirm in your wallet/i.test(after)) break; if (log.sent.length > sent0 && /Accepted|Landed|Posted|reverted|failed|Could not/i.test(after)) break; }
  return { before, after, stale };
}

const coreEth = async () => BigInt(await rpc('eth_getBalance', [CORE, 'latest']));
const cases = [
  ['ETH deposit', { chip: 'ETH', amount: '0.02' }, async (b) => (await coreEth()) - b.eth > 0n],
  ['DAI paid with ETH (pay-with-ETH zap)', { chip: 'DAI', amount: '25', ethSwap: true }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
  ['TAC paid with ETH (swapZapTac)', { chip: 'TAC', amount: '200', ethSwap: true }, async (b) => (await balanceOf(TOKENS.tac, CORE)) - b.tac > 0n],
  ['wstETH paid with ETH (swapZap, Lido or swap)', { chip: 'wstETH', amount: '0.01', ethSwap: true }, async (b) => (await balanceOf(TOKENS.wsteth, CORE)) - b.wsteth > 0n],
  ['DAI paid with USDC (stable zap, Permit2)', { chip: 'DAI', amount: '50', payStable: 'usdc' }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
  ['DAI paid with USDT (stable zap, USDT approve quirk)', { chip: 'DAI', amount: '50', payStable: 'usdt' }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
  ['DAI paid with USDS (stable zap, thin pool, small)', { chip: 'DAI', amount: '20', payStable: 'usds' }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
  ['DAI paid with USDe (Zap2, Curve USDe/DAI)', { chip: 'DAI', amount: '40', payStable: 'usde' }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
  ['DAI paid with BOLD (Zap2, BOLD to USDC to DAI)', { chip: 'DAI', amount: '40', payStable: 'bold' }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
];
const only = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null;
for (const [i, [name, args, verify]] of cases.entries()) {
  if (only != null && !only.includes(i)) continue;
  const b = { eth: await coreEth(), dai: await balanceOf(TOKENS.dai, CORE), tac: await balanceOf(TOKENS.tac, CORE), wsteth: await balanceOf(TOKENS.wsteth, CORE) };
  const mine = args.payStable ? await balanceOf(TOKENS[args.payStable], address) : null;
  const sentBefore = log.sent.length, dialogsBefore = log.dialogs.length;
  let res;
  // a fork fetches each storage slot from the upstream node on first touch, so a first price can be slower than the page waits: ask again (the fork keeps what it fetched)
  for (let attempt = 0; attempt < 5; attempt++) {
    try { res = await deposit(args); } catch (e) { res = { after: 'DRIVER ERROR ' + e.message }; }
    if (log.sent.length > sentBefore || !/no ETH price|could not be checked|price moved|Reading/i.test(res.after)) break;
    console.log('   (no price yet on a cold fork, asking again)');
    await page.waitForTimeout(20000);
  }
  const moved = await verify(b).catch(() => false);
  const after = { eth: await coreEth(), dai: await balanceOf(TOKENS.dai, CORE), tac: await balanceOf(TOKENS.tac, CORE), wsteth: await balanceOf(TOKENS.wsteth, CORE) };
  const landed = Object.entries(after).filter(([k, v]) => v !== b[k]).map(([k, v]) => `${k} +${Number(v - b[k]) / 1e18}`).join(', ');
  const paid = args.payStable ? ` | you paid ${Number(mine - await balanceOf(TOKENS[args.payStable], address)) / 10 ** DECIMALS[args.payStable]} ${args.payStable}` : '';
  console.log('--', name, '| txs sent:', log.sent.length - sentBefore, '| core moved:', moved, '| core got:', landed, paid, '\n   shown before confirming:', log.dialogs.slice(dialogsBefore).join(' || ').slice(0, 600), '\n   card:', res.after);
  check(name, moved);
  check(`${name}: the card never asks to confirm again once the transaction is sent`, !res.stale);
  // the review says what lands, the fee on top, and what leaves the wallet, in that order and without contradicting itself
  const shown = log.dialogs.slice(dialogsBefore).find((t) => /Review deposit/.test(t)) || '';
  const pays = args.ethSwap ? /You pay\s*at most [\d.]+ ETH \(swapped to [\d.,]+ \w+\), plus network gas/ : args.payStable ? /You pay\s*(up to|exactly) [\d.,]+ \w+ \(swapped to [\d.,]+ DAI\), plus network gas/ : /You pay\s*[\d.,]+ \w+, plus network gas/;
  check(`${name}: the review reads lands, fee on top, you pay`, /Lands private/.test(shown) && /added on top/.test(shown) && !/included above/.test(shown) && pays.test(shown), shown.slice(0, 220));
}

// zap-in for USDe and BOLD stays hidden until the second zap has an address
await page.click('[data-tab="deposit"]');
await page.locator('[data-v2-asset="dai"]').first().click();
await page.waitForTimeout(500);
const payOptions = await page.$$eval('[data-v2-pay]', (os) => os.map((o) => o.dataset.v2Pay));
check('the pay-with list offers USDC, USDT, USDS, USDe and BOLD', ['usdc', 'usdt', 'usds', 'usde', 'bold'].every((k) => payOptions.includes(k)), JSON.stringify(payOptions));

// Withdraw as: every coin gets a price line for a DAI amount (the swap itself needs a landed balance, which a fork has no leader to give)
await page.click('[data-tab="withdraw"]');
await page.locator('[data-v2-asset="dai"]').first().click();
await page.waitForTimeout(500);
await page.fill('#v2-amount', '10');
for (const [key, symbol] of [['usdc', 'USDC'], ['usdt', 'USDT'], ['usds', 'USDS'], ['usde', 'USDe'], ['bold', 'BOLD']]) {
  let line = '';
  for (let i = 0; i < 6 && !new RegExp(`for about [\\d,.]+ ${symbol} `).test(line); i++) {
    await page.click(`[data-out="${key}"]`).catch(() => {});
    await page.waitForTimeout(i ? 15000 : 6000);
    line = ((await page.textContent('#p-out').catch(() => '')) || '').replace(/\s+/g, ' ');
  }
  console.log('   withdraw as', symbol, '->', line.slice(-190));
  check(`Withdraw as ${symbol} shows a price for 10 DAI`, new RegExp(`for about [\\d,.]+ ${symbol} `).test(line));
}
// Withdraw as ETH: from DAI (key eth) and from wstETH (key wsteth-eth); the line names the withdrawn coin, not DAI, for wstETH
for (const [asset, key, amount] of [['DAI', 'eth', '10'], ['wstETH', 'wsteth-eth', '0.01']]) {
  await page.locator(`[data-v2-asset="${asset.toLowerCase()}"]`).first().click();
  await page.waitForTimeout(500);
  await page.fill('#v2-amount', amount);
  let line = '';
  for (let i = 0; i < 6 && !/for about [\d,.]+ ETH/.test(line); i++) {
    await page.click(`[data-out="${key}"]`).catch(() => {});
    await page.waitForTimeout(i ? 15000 : 6000);
    line = ((await page.textContent('[data-out-line]').catch(() => '')) || '').replace(/\s+/g, ' ');
  }
  console.log('   withdraw', asset, 'as ETH ->', line.slice(0, 220));
  check(`Withdraw ${amount} ${asset} as ETH shows a price in ETH and names ${asset}`, /for about [\d,.]+ ETH/.test(line) && line.startsWith(`Swaps `) && line.includes(` ${asset} for about`));
}

// ---- zap-out, executed. A fork has no leader to land an exit, so the intent is built by the wallet's own code (exitToStable, with its proving step stood
// in for), published on the fork by the wallet's own announce, the landed exit is stood in for by DAI dealt to its escrow, and the page's own
// "Recover swaps" and "Finish swap" run it. One more is refunded after its deadline.
const DAPP_DIR = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP_DIR)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP_DIR)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP_DIR)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const mem = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } } });
const { default: initWasm } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
await initWasm({ module_or_path: readFileSync(fileURLToPath(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url))) });
const { __test: W } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const receiptOf = async (h) => { for (let i = 0; i < 60; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; await new Promise((ok) => setTimeout(ok, 500)); } return null; };
W.configure({
  chainId: 1, exitAndCall: true, owner: () => address, keccak: keccak_256,
  read: (to, data) => rpc('eth_call', [{ to, data }, 'latest']),
  readEach: async (to, data) => { const r = await rpc('eth_call', [{ to, data }, 'latest']).catch(() => null); return [r, r]; },
  sendTx: async ({ to, data, value = 0n }) => rpc('eth_sendTransaction', [{ from: address, to, data, value: '0x' + BigInt(value).toString(16) }]),
  txStatus: async (h) => { const r = await receiptOf(h); return !r ? null : r.status === '0x1' ? 'mined' : 'reverted'; },
});
W.setScanner(async () => ({ incoming: [] }));
W.setSpender(async (_w, _asset, _value, escrow, opts) => { await opts.beforePost?.(); return { id: 'fork-stand-in', escrow }; });
const fakeWallet = { shortAddress: () => 'f0f0f0f0', height: () => 0, balance: () => 1n << 62n };
const UNIT = 10n ** 10n, outs = [];
// ETH is paid to a fresh address, so the gas the Finish swap costs the connected wallet does not blur what arrived
const ETH_TO = '0x' + '5a'.repeat(20);
const ethBal = async (who) => BigInt(await rpc('eth_getBalance', [who, 'latest']));
for (const [key, amount] of [['usdc', 10n * 10n ** 8n], ['usdt', 10n * 10n ** 8n], ['usds', 10n * 10n ** 8n], ['usde', 10n * 10n ** 8n], ['bold', 10n * 10n ** 8n], ['eth', 10n * 10n ** 8n], ['wsteth-eth', 10n ** 6n]]) {
  let info = null;
  const from = key === 'wsteth-eth' ? TOKENS.wsteth : TOKENS.dai, to = key.endsWith('eth') ? ETH_TO : address;
  try {
    // published on the fork (announce) so the page's Recover swaps finds it: the ETH ones pay another address, which the page would otherwise ask about
    const r = await W.exitToStable(fakeWallet, amount, key, to, { kind: 'exit-and-call', announce: true, confirm: async (i) => { info = i; return true; } });
    await deal(from, r.escrow, BigInt(info.exitProceeds) * UNIT);
    outs.push({ key, escrow: r.escrow, intent: r.intent, info, from, to });
    console.log(`   zap-out ${key}: intent for ${Number(r.intent.amount) / 1e18} ${from === TOKENS.dai ? 'DAI' : 'wstETH'}, escrow ${r.escrow.slice(0, 10)}, quoted ${Number(info.swap.quoted) / 10 ** DECIMALS[key]}, floor ${Number(info.swap.floor) / 10 ** DECIMALS[key]}, published ${r.published}`);
  } catch (e) { console.log(`   zap-out ${key}: the wallet would not build it: ${e.message}`); check(`Zap-out ${key}: intent built and published`, false); }
}
// Recover swaps looks for intents paid to the connected address or the one typed as recipient: type the ETH payee
await page.click('[data-tab="withdraw"]'); await page.waitForTimeout(500);
await page.fill('#v2-recipient', ETH_TO).catch((e) => console.log('   could not type the recipient:', e.message));
await page.click('#gear').catch(() => page.click('[data-tab="settings"]'));
await page.waitForTimeout(800);
await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
// one fork answers for every endpoint the page asks, so a log read can stall behind its other work: Recover is pressed again if it found none
for (let attempt = 1; attempt <= 3 && (await page.locator('[data-swap][data-act="run"]').count()) < outs.length; attempt++) {
  await page.click('[data-swap-tool="recover"]');
  for (let i = 0; i < 60 && (await page.locator('[data-swap][data-act="run"]').count()) < outs.length; i++) {
    await page.waitForTimeout(2000);
    if (i % 15 === 0) console.log(`   recover ${attempt} t+${i * 2}s: ${((await page.textContent('#p-swaps').catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 200)}`);
  }
}
console.log('   after Recover swaps:', ((await page.textContent('#p-swaps .swap-note').catch(() => '')) || (await page.textContent('#note')) || '').trim(), '| finish buttons:', await page.locator('[data-swap][data-act="run"]').count());
for (const o of outs) {
  const isEth = o.key.endsWith('eth'), coinOf = () => (isEth ? ethBal(o.to) : balanceOf(TOKENS[o.key], o.to));
  const coin0 = await coinOf(), dai0 = await balanceOf(o.from, o.to);
  const btn = page.locator(`[data-swap="${o.escrow}"][data-act="run"]`);
  if (!(await btn.count())) { check(`Zap-out ${o.key}: the page offers Finish swap`, false); continue; }
  await btn.click();
  // "Swap sent" only says the transaction is in the pool (a cold fork can take seconds to run it), and the note can still hold the last swap's "Swapped" line:
  // wait for the escrow to be emptied by the swap, or for the page to refuse it
  for (let i = 0; i < 90; i++) { await page.waitForTimeout(1000); if ((await balanceOf(o.from, o.escrow)) === 0n || /refused|could not|Nothing was sent/i.test((await page.textContent('#note')) || '')) break; }
  await page.waitForTimeout(1500);
  const got = (await coinOf()) - coin0, change = (await balanceOf(o.from, o.to)) - dai0, escrowLeft = await balanceOf(o.from, o.escrow);
  const surplus = BigInt(o.info.exitProceeds) * UNIT - BigInt(o.intent.amount);
  console.log(`   zap-out ${o.key}: page said "${((await page.textContent('#note')) || '').trim()}" | got ${Number(got) / 10 ** DECIMALS[o.key]} ${o.key} (floor ${Number(o.info.swap.floor) / 10 ** DECIMALS[o.key]}, quoted ${Number(o.info.swap.quoted) / 10 ** DECIMALS[o.key]}) | ${o.from === TOKENS.dai ? 'DAI' : 'wstETH'} change back ${Number(change) / 1e18} (expected ${Number(surplus) / 1e18}) | escrow left ${escrowLeft}`);
  check(`Zap-out ${o.key}: coin arrives at or above the floor, change returned, escrow empty`, got >= BigInt(o.info.swap.floor) && change === surplus && escrowLeft === 0n);
}
// the refund path: an intent past its deadline gives the DAI back to its refund address
try {
  let info = null;
  const r = await W.exitToStable(fakeWallet, 5n * 10n ** 8n, 'usdc', address, { kind: 'exit-and-call', confirm: async (i) => { info = i; return true; } });
  const funded = BigInt(info.exitProceeds) * UNIT;
  await deal(TOKENS.dai, r.escrow, funded);
  await rpc('evm_increaseTime', [6 * 3600 + 120]); await rpc('evm_mine', []);
  const dai0 = await balanceOf(TOKENS.dai, address);
  const res = await W.refundIntent(r.intent, TOKENS.dai);
  const back = (await balanceOf(TOKENS.dai, address)) - dai0;
  console.log(`   refund: outcome ${res?.outcome}, DAI back ${Number(back) / 1e18} of ${Number(funded) / 1e18}`);
  check('Refund after the deadline returns all the DAI', back === funded && res?.outcome === 'mined');
} catch (e) { console.log('   refund failed:', e.message); check('Refund after the deadline returns all the DAI', false); }
// and a wstETH-as-ETH intent past its deadline gives back wstETH (the token the page's Refund names for asset-4 intents)
try {
  let info = null;
  const r = await W.exitToStable(fakeWallet, 10n ** 6n, 'wsteth-eth', ETH_TO, { kind: 'exit-and-call', confirm: async (i) => { info = i; return true; } });
  const funded = BigInt(info.exitProceeds) * UNIT;
  await deal(TOKENS.wsteth, r.escrow, funded);
  await rpc('evm_increaseTime', [6 * 3600 + 120]); await rpc('evm_mine', []);
  const w0 = await balanceOf(TOKENS.wsteth, ETH_TO);
  const res = await W.refundIntent(r.intent, TOKENS.wsteth);
  const back = (await balanceOf(TOKENS.wsteth, ETH_TO)) - w0;
  console.log(`   wstETH refund: outcome ${res?.outcome}, wstETH back ${Number(back) / 1e18} of ${Number(funded) / 1e18}`);
  check('Refund of a wstETH-as-ETH swap after the deadline returns all the wstETH', back === funded && res?.outcome === 'mined');
} catch (e) { console.log('   wstETH refund failed:', e.message); check('Refund of a wstETH-as-ETH swap after the deadline returns all the wstETH', false); }

const html = readFileSync(FILE, 'utf8');
check('no page errors', log.errors.length === 0, JSON.stringify(log.errors.slice(0, 3)));
check('no CSP violations', log.csp.length === 0, JSON.stringify(log.csp.slice(0, 2)));
// the on-chain registry (read on the fork) adds endpoints of its own; the page may ask them too (here they are refused, not answered)
const REGISTRY_HOSTS = new Set(['mainnet.rpc.buidlguidl.com', 'public-eth.nownodes.io', 'eth-mainnet.nodereal.io', 'eth.drpc.org', '1rpc.io']);
check('only the page endpoints, the registry\'s and the leader were contacted', [...log.hosts.keys()].every((h) => RPC_HOSTS.has(h) || REGISTRY_HOSTS.has(h) || h === LEADER_HOST), JSON.stringify([...log.hosts.keys()]));
console.log('spends posted to the stand-in leader (payload bytes):', JSON.stringify(log.spends));
console.log('refused (any other POST or host):', JSON.stringify(log.refused.slice(0, 6)));
console.log('transactions the page sent to the fork:', log.sent.map((t) => `${t.to.slice(0, 10)} ${String(t.data).slice(0, 10)} v=${t.value || 0}`).join(' | '));
console.log('sha256 of the file:', createHash('sha256').update(html).digest('hex'));
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
await finish(failed ? 1 : 0);
