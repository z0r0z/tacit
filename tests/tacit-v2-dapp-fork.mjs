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
const RPC_HOSTS = new Set(['tacit-node-gw.onrender.com', 'rpc.mevblocker.io', 'public-eth.nownodes.io', 'ethereum-rpc.publicnode.com', 'mainnet.rpc.buidlguidl.com']);
const LEADER_HOST = 'api.tacit.finance';
const FORWARDERS = new Set(['tacit-evm-pool-forwarder.onrender.com', 'tacit-evm-pool-forwarder-2.onrender.com']);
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
  // a balance kept in a mapping at one of the first slots, or as Solady's ERC20 keeps it (TAC): keccak(owner, 8 zero bytes, 0x87a211a2)
  const keys = [...Array(24).keys()].map((slot) => '0x' + hex(keccak_256(Buffer.from(pad32(who) + pad32(slot.toString(16)), 'hex'))));
  keys.push('0x' + hex(keccak_256(Buffer.from(who.replace(/^0x/, '').toLowerCase() + '0000000000000000' + '87a211a2', 'hex'))));
  for (const [slot, key] of keys.entries()) {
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
await deal(TOKENS.tac, address, 1000n * 10n ** 18n);
await deal(TOKENS.wsteth, address, 10n ** 18n);


browser = await chromium.launch({ executablePath: CHROME, headless: true });
const log = { hosts: new Map(), refused: [], errors: [], csp: [], sent: [], spends: [], dialogs: [], forwarded: 0, unanswered: 0, turnedDown: 0, visits: 1 };
// the stand-in leader's answer to a spend: 'take' (as a leader that took it), 'refuse' (a 400 with its reason), 'gone' (no answer at all)
const leader = { mode: 'take' };
const ctx = await browser.newContext({ viewport: { width: 520, height: 1300 } });
// no Nostr relay carries a test spend to the real leader either (the route's second way): every WebSocket is closed as it opens
await ctx.routeWebSocket(/.*/, (ws) => ws.close());
await ctx.exposeFunction('__personalSign', personal);
await ctx.exposeFunction('__signTyped', signTyped);
await ctx.exposeFunction('__rpc', async (method, params) => {
  if (method !== 'eth_sendTransaction') return rpc(method, params);
  const t = params[0]; log.sent.push(t);   // (counted from the press; its hash is added once the fork has it)
  t.hash = await rpc(method, params);
  return t.hash;
});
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
    // instead (same chain), asked at the block the fork was made at: a price read at the node's own latest block is minutes ahead of the fork, and when ETH
    // moved in between by more than the swap's room (0.3%) the fork refused the swap (seen: 0.415% in eight blocks). The swap itself, the zap and every
    // transaction still run on the fork.
    const upstream = async (b) => { const r = await fetch(FORK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id, method: b.method, params: [b.params[0], '0x' + forkBlock.toString(16), ...b.params.slice(2)] }) }); return r.json(); };
    const one = async (b) => { if (b.method === 'eth_call' && String(b.params?.[0]?.to || '').toLowerCase() === QUOTER) return upstream(b); if (log.noLogs && b.method === 'eth_getLogs') return { jsonrpc: '2.0', id: b.id, error: { code: -32000, message: 'the test serves nothing here just now' } }; try { return { jsonrpc: '2.0', id: b.id, result: await rpc(b.method, b.params) }; } catch (e) { return { jsonrpc: '2.0', id: b.id, error: { code: -32000, message: String(e.message) } }; } };
    const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(out) });
  }
  if (u.host === LEADER_HOST) {
    if (req.method() === 'POST' && u.pathname.endsWith('/spend')) {
      // a stand-in for the leader's POST /spend: the real leader is never sent a test spend. It answers as a leader that took the spend.
      const body = JSON.parse(req.postData() || '{}');
      if (leader.mode === 'gone') { log.unanswered++; return route.abort(); }
      if (leader.mode === 'refuse' || leader.mode === 'refuse-new') { log.turnedDown++; return route.fulfill({ status: 400, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: 'refused by the stand-in leader' }) }); }
      log.spends.push(String(body.payload || '').length / 2);
      const idHex = createHash('sha256').update(String(body.payload || '')).digest('hex');
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: idHex, status: 'pending', queued: true }) });
    }
    if (leader.mode === 'gone') { log.unanswered++; return route.abort(); }   // (gone: nothing on its host answers, reads included)
    if (req.method() !== 'GET') { log.refused.push(`${req.method()} ${u.pathname}`); return route.fulfill({ status: 500, headers: cors, body: '{}' }); }
    if (/\/receipt\//.test(u.pathname)) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(leader.mode === 'refuse' ? { status: 'refused', error: 'refused by the stand-in leader' } : { status: 'pending' }) });
    // (the real leader's answer; a network fault of this machine's is the leader not answering, not the end of the run)
    let r = null;
    for (let tries = 0; tries < 3 && !r; tries++) r = await fetch(u.href, { headers: { accept: 'application/json' } }).catch(() => null);
    if (!r) return route.abort();
    return route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: await r.text() });
  }
  // the private route's forwarders never get a test spend: none answers here, so the page asks before it reaches the (stand-in) house leader straight
  if (FORWARDERS.has(u.host)) { log.forwarded++; return route.abort(); }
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
// what the card says about the deposit in hand: its status line and its open progress card, not the list of earlier deposits under them
const saying = async () => (await page.evaluate(() => [...document.querySelectorAll('#card .v2-status, #card .v2-progress-card')].map((e) => e.textContent).join(' | '))).replace(/\s+/g, ' ');
console.log('card after sign-in:', await card());

// helper: pick the DAI/ETH chip by its key, fill an amount, click go, wait for the card to say something final
async function deposit({ chip, amount, payStable, ethSwap, max }) {
  await page.click('[data-tab="deposit"]');
  await page.waitForTimeout(500);
  await page.locator(`[data-v2-asset="${chip.toLowerCase()}"]`).first().click();
  await page.waitForTimeout(400);
  // the card keeps these choices between runs: put them back first
  if (await page.locator('[data-v2-pay]').count()) await page.click(`[data-v2-pay="${ethSwap ? 'eth' : payStable || ''}"]`);
  // Max: the page's own figure for all the wallet holds (the fee comes out of it)
  if (max) { await page.waitForSelector('[data-v2-max]', { timeout: 60000 }); await page.click('[data-v2-max]'); } else await page.fill('#v2-amount', String(amount));
  await page.waitForTimeout(2500); // quote
  const before = await card(); const sent0 = log.sent.length; const typed = await page.inputValue('#v2-amount');
  await page.click('[data-v2-go]');
  // once the card has said the transaction is sent, it must not go back to asking for the wallet (a second transaction, an approval first, may)
  let after = '', sawSent = false, stale = false, sentN = 0;
  for (let i = 0; i < 720; i++) { await page.waitForTimeout(1000); after = await saying(); if (/Sent\. Waiting for Ethereum|on its way to Ethereum/.test(after)) { sawSent = true; sentN = log.sent.length; } else if (sawSent && log.sent.length === sentN && /Waiting for your wallet/.test(after)) stale = true; if (/Accepted|Landed|Posted|refused|returned|failed|Could not|cannot|Nothing was sent|moved while/i.test(after) && !/Confirm in your wallet/i.test(after)) break; if (log.sent.length > sent0 && /Accepted|Landed|Posted|reverted|failed|Could not/i.test(after)) break; }
  return { before, after, stale, typed };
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
  // the coin itself, from the wallet, with no swap
  ['DAI deposit (the coin itself)', { chip: 'DAI', amount: '30' }, async (b) => (await balanceOf(TOKENS.dai, CORE)) - b.dai > 0n],
  ['TAC deposit (the coin itself)', { chip: 'TAC', amount: '300' }, async (b) => (await balanceOf(TOKENS.tac, CORE)) - b.tac > 0n],
  ['wstETH deposit (the coin itself)', { chip: 'wstETH', amount: '0.02' }, async (b) => (await balanceOf(TOKENS.wsteth, CORE)) - b.wsteth > 0n],
  // Max: all the TAC the wallet still holds goes in, the fee out of it, and none is left behind
  ['TAC deposit, Max', { chip: 'TAC', max: true }, async (b) => (await balanceOf(TOKENS.tac, CORE)) - b.tac > 0n && (await balanceOf(TOKENS.tac, address)) < 10n ** 10n],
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
  // Max: what the sheet says leaves the wallet is the figure Max filled, which is all the wallet held (the fee and the room come out of it, so less lands)
  if (args.max) { const pay = /You pay\s*([\d.]+)/.exec(shown)?.[1] || 'none'; check(`${name}: "You pay" is the figure Max filled (${res.typed})`, pay !== 'none' && String(res.typed).startsWith(pay.replace(/0+$/, '')), `sheet ${pay}, Max ${res.typed}`); }
}


// PATHS=0 leaves out what follows the deposits here: a leader that refuses, a leader that is gone and comes back (with a reload in between), Max of ETH,
// and coins sent to a deposit address and completed from the wallet.
const PATHS = process.env.PATHS !== '0';
const cardSays = async (re, ms = 180000) => { const end = Date.now() + ms; let t = ''; while (Date.now() < end) { t = await card(); if (re.test(t)) return t; await page.waitForTimeout(1000); } return t; };
const receipt = async (h) => { for (let i = 0; i < 120 && h; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; await new Promise((ok) => setTimeout(ok, 500)); } return null; };
const toCore = (from) => log.sent.slice(from).filter((t) => String(t.to).toLowerCase() === CORE);
if (PATHS) {
  // A deposit is paid on Ethereum only after a leader has taken its spend. So: a leader that refuses, or is gone, when the deposit is pressed costs
  // nothing and the card says so; and one that took the spend and then refuses it, or goes away, leaves the coins with the contract, where the card
  // says they are safe, keeps the deposit over a reload, sends it again when the leader is back, and offers "Send it yourself" (`force`).
  const pressDeposit = async (amount) => {
    await page.click('[data-tab="deposit"]');
    await page.waitForTimeout(500);
    await page.locator('[data-v2-asset="eth"]').first().click();
    await page.waitForTimeout(400);
    await page.fill('#v2-amount', String(amount));
    await page.waitForTimeout(2500);
    await page.click('[data-v2-go]');
  };
  const whole = async () => (await page.textContent('#card')).replace(/\s+/g, ' ');
  const until = async (ok, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await page.waitForTimeout(1000); } return false; };
  for (const [mode, amount, says] of [['refuse-new', '0.0111', /did not take this deposit \(it said: "refused by the stand-in leader"\)\. Nothing was sent and nothing was taken/], ['gone', '0.0112', /The leader is not answering just now, so this deposit was not started\. Nothing was sent and nothing was taken/]]) {
    try {
      leader.mode = mode;
      const b = await coreEth(), s0 = log.sent.length, asked0 = mode === 'gone' ? log.unanswered : log.turnedDown;
      await pressDeposit(amount);
      let t = '';
      // (a deposit reads the leader's fee before it proves anything, so a leader that is gone is found out at once; one that goes away after the
      // proof is asked again for about five minutes, which the unit tests cover)
      await until(async () => { t = await whole(); return says.test(t); }, 420000);
      leader.mode = 'take';
      // the next step begins only once this press is over
      await until(async () => !/Proving on this device|Making the proof/.test(await saying()), 120000);
      const at = t.search(says);
      console.log(`-- a leader that ${mode === 'gone' ? 'is gone' : 'refuses'} when a deposit is pressed | card:`, t.slice(Math.max(0, at - 160), at + 260));
      check(`Leader ${mode === 'gone' ? 'gone' : 'refuses'} at the press: nothing is paid, and the card says nothing was sent`, says.test(t) && toCore(s0).length === 0 && (await coreEth()) === b && (mode === 'gone' ? log.unanswered : log.turnedDown) > asked0, `payments ${toCore(s0).length}, leader asked ${(mode === 'gone' ? log.unanswered : log.turnedDown) - asked0} time(s)`);
    } catch (e) { leader.mode = 'take'; console.log(`   leader-${mode} step failed:`, e.message); check(`Leader ${mode} at the press: nothing is paid`, false); }
  }

  // ---- taken, paid, then refused: "Send it yourself" posts the same spend to the contract, after sheets that say what the leader said and what it costs
  try {
    const b = await coreEth();
    const res = await deposit({ chip: 'ETH', amount: '0.0113' });
    check('Taken then refused: the deposit was taken and paid first', (await coreEth()) - b > 0n && /Accepted/.test(res.after), res.after.slice(-120));
    leader.mode = 'refuse';
    let t = '';
    const refused = await until(async () => { await page.click('[data-v2-refresh]').catch(() => {}); t = await whole(); return /refused by the stand-in leader|The leader did not accept|refused/i.test(t) && /safe on Ethereum/.test(t) && await page.locator('#card [data-v2-force]').count() === 1; }, 300000);
    // (when the card never says so: what the wallet holds about each waiting spend, without its bytes)
    if (!refused) console.log('   waiting spends as stored:', JSON.stringify(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tacit-v2-pending:')).flatMap((k) => { try { return JSON.parse(localStorage.getItem(k)).map(({ payload, reclaim, ...x }) => ({ ...x, id: String(x.id).slice(0, 10) })); } catch { return []; } })).catch((e) => String(e))).slice(0, 6000), '\n   card alone:', (await card()).slice(0, 700));
    const at = t.search(/refused by the stand-in leader|The leader did not accept|refused/i);
    console.log('-- taken, paid, then refused | card:', t.slice(Math.max(0, at - 200), at + 500));
    check('Taken then refused: the card says the leader refused it and that the deposit is safe on Ethereum, and offers "Send it yourself"', refused && /safe on Ethereum/.test(t), t.slice(Math.max(0, at - 100), at + 200));
    const s1 = log.sent.length, d1 = log.dialogs.length;
    await page.locator('#card [data-v2-force]').first().click();
    let said = '';
    await until(async () => { said = await whole(); return /Posted to Ethereum\. A block must now take it|Nothing was posted|did not accept it|Ethereum refused/i.test(said); }, 300000);
    const tx = toCore(s1)[0] || {}, rc = await receipt(tx.hash), sheets = log.dialogs.slice(d1).join(' || ');
    const feeNow = BigInt(await rpc('eth_call', [{ to: CORE, data: '0xe6a772b5' }, 'latest']).catch(() => '0x0'));
    console.log('   sheets:', sheets.slice(0, 900), '\n   tx:', String(tx.data).slice(0, 10), 'value', Number(BigInt(tx.value || 0)) / 1e18, 'ETH | the chain asks', Number(feeNow) / 1e18, '| status', rc?.status, '| bytes', (String(tx.data).length - 2) / 2);
    check('Send it yourself: the sheets say what the leader said and what posting costs, before anything is sent', /Post it to Ethereum anyway\?/.test(sheets) && /refused by the stand-in leader/.test(sheets) && /Post your spend to Ethereum\?/.test(sheets) && /Escrow/.test(sheets), sheets.slice(0, 300));
    check('Send it yourself: one transaction, force(spend) to the Starfish contract with the escrow the chain asks, which Ethereum ran', toCore(s1).length === 1 && String(tx.data).startsWith('0x4965c9d5') && rc?.status === '0x1' && BigInt(tx.value || 0) >= feeNow && BigInt(tx.value || 0) <= 10n ** 16n, `status ${rc?.status}, value ${tx.value}`);
    check('Send it yourself: the card says it is posted and that a block must still take it', /Posted to Ethereum\. A block must now take it/.test(said), said.slice(said.search(/Posted to Ethereum/) - 20, said.search(/Posted to Ethereum/) + 120));
  } catch (e) { console.log('   taken-then-refused step failed:', e.message); check('Taken then refused: the deposit can be posted from the page', false); }
  leader.mode = 'take';

  // ---- taken, paid, then the leader is gone. The card says the deposit is safe; a reload keeps it and pays nothing more; and when the leader is back
  // the same spend is sent to it again.
  try {
    const b = await coreEth(), s0 = log.sent.length;
    const res = await deposit({ chip: 'ETH', amount: '0.0114' });
    check('Taken then gone: the deposit was taken and paid first', (await coreEth()) - b > 0n && /Accepted/.test(res.after) && toCore(s0).length === 1, res.after.slice(-120));
    leader.mode = 'gone';
    const gone0 = log.unanswered;
    await page.reload();
    log.visits++;
    await page.click('#card [data-v2-go]');
    await page.waitForFunction(() => /Ether/.test(document.querySelector('#acct')?.textContent || ''), null, { timeout: 180000 }).catch(() => {});
    let t = '';
    const safe = await until(async () => { t = await whole(); return /0\.0114 ETH/.test(t) && /safe on Ethereum/.test(t); }, 240000);
    const at = t.search(/safe on Ethereum/);
    console.log('-- taken, paid, then gone, after a reload | card:', t.slice(Math.max(0, at - 260), at + 300));
    check('Taken then gone: after a reload the deposit is shown, said to be safe on Ethereum', safe, t.slice(Math.max(0, at - 120), at + 160));
    await page.waitForTimeout(60000);
    check('Taken then gone: the page goes on asking the leader, and pays nothing twice', log.unanswered > gone0 && toCore(s0).length === 1, `asked ${log.unanswered - gone0} time(s), ${toCore(s0).length} payment`);
    // The leader is back. This is a new visit and the private route does not answer here, so the page does not ask the leader about the spend on its
    // own (a receipt names what the reader did: it waits for the route, or for the reader's yes). "Resend now" is the reader's way on: the page asks
    // once whether to reach the leader straight, and the same spend goes to it again. Nothing is paid a second time.
    const spends0 = log.spends.length, d0 = log.dialogs.length;
    leader.mode = 'take';
    await page.locator('#card [data-v2-resend]').first().click();
    const again = await until(async () => log.spends.length > spends0, 300000);
    let now = '';
    const cleared = await until(async () => { await page.click('[data-v2-refresh]').catch(() => {}); now = await saying(); return !/The leader is restarting/.test(now) && /0\.0114 ETH/.test(now); }, 180000);
    console.log('   leader back, "Resend now" | spends taken:', log.spends.length - spends0, '| asked:', log.dialogs.slice(d0).filter((x) => /private route/i.test(x)).length, '| card:', now.slice(0, 400));
    check('Leader back: "Resend now" asks once about the private route, then the same spend reaches the leader again, with no second payment', again && toCore(s0).length === 1 && log.dialogs.slice(d0).filter((x) => /The private route is not answering/.test(x)).length <= 1, `spends taken ${log.spends.length - spends0}`);
    check('Leader back: the card stops saying the leader is restarting', cleared, now.slice(0, 200));
  } catch (e) { console.log('   taken-then-gone step failed:', e.message); check('Taken then gone: the deposit waits and is sent again', false); }
  leader.mode = 'take';

  // ---- Max of ETH, from a wallet that holds little: the deposit leaves enough for its own gas, and Ethereum runs it
  try {
    await rpc('anvil_setBalance', [address, '0x' + (6n * 10n ** 16n).toString(16)]);
    // the page reads the wallet's balance again by itself: Max is pressed once the card shows the new one
    await page.click('[data-tab="deposit"]');
    await page.locator('[data-v2-asset="eth"]').first().click();
    let seen = '';
    for (let i = 0; i < 90 && !/In your wallet: 0\.06 ETH/.test(seen); i++) { await page.waitForTimeout(2000); if (i % 10 === 9) await page.click('[data-v2-refresh]').catch(() => {}); seen = ((await page.textContent('#card .v2-avail').catch(() => '')) || '').replace(/\s+/g, ' '); }
    console.log('   the card, with 0.06 ETH in the wallet, shows:', seen);
    const b = await coreEth(), s0 = log.sent.length, d0 = log.dialogs.length;
    const res = await deposit({ chip: 'ETH', max: true });
    const tx = toCore(s0)[0] || {}, rc = await receipt(tx.hash), left = BigInt(await rpc('eth_getBalance', [address, 'latest']));
    const shown = log.dialogs.slice(d0).find((t) => /Review deposit/.test(t)) || '';
    console.log('-- Max of ETH from 0.06 ETH | Max filled:', res.typed, '| sent value:', Number(BigInt(tx.value || 0)) / 1e18, '| left in the wallet:', Number(left) / 1e18, '| status', rc?.status, '\n   sheet:', shown.slice(0, 260), '\n   card:', res.after.slice(-200));
    check('Max of ETH: Ethereum ran the deposit, and the wallet kept enough for its gas', rc?.status === '0x1' && (await coreEth()) - b > 0n && Number(res.typed) > 0.04 && Number(res.typed) < 0.06, `Max ${res.typed}, left ${Number(left) / 1e18}`);
  } catch (e) { console.log('   Max of ETH failed:', e.message); check('Max of ETH: deposited', false); }
  await rpc('anvil_setBalance', [address, '0x' + (50n * 10n ** 18n).toString(16)]);

  // ---- a deposit address: coins sent to it from another account (as an exchange would), then "Complete with my wallet" (no relay)
  const PAYER = '0x' + 'e1'.repeat(20);
  await rpc('anvil_setBalance', [PAYER, '0x' + (10n * 10n ** 18n).toString(16)]);
  await rpc('anvil_impersonateAccount', [PAYER]);
  for (const [sym, id, token, amount] of [['ETH', 1, null, 3n * 10n ** 16n], ['DAI', 3, TOKENS.dai, 40n * 10n ** 18n]]) {
    try {
      const holds = async (who) => (token ? balanceOf(token, who) : BigInt(await rpc('eth_getBalance', [who, 'latest'])));
      await page.click('[data-tab="receive"]');
      await page.waitForSelector(`[data-box-asset="${id}"]`, { timeout: 60000 });
      await page.click(`[data-box-asset="${id}"]`);
      if (await page.locator('[data-box-show]').count()) await page.click('[data-box-show]');
      await page.waitForSelector('#r-box', { timeout: 90000 });
      const box = (await page.textContent('#r-box')).trim();
      if (token) await deal(token, PAYER, amount);
      const paid = await rpc('eth_sendTransaction', [token ? { from: PAYER, to: token, data: '0xa9059cbb' + pad32(box) + pad32(amount.toString(16)) } : { from: PAYER, to: box, value: '0x' + amount.toString(16) }]);
      const paidRc = await receipt(paid);
      // the page reads what arrived when the coin is picked again
      for (let i = 0; i < 30 && !(await page.locator('[data-box-self]:not([disabled])').count()); i++) { await page.click(`[data-box-asset="${id}"]`); await page.waitForTimeout(3000); }
      const arrived = ((await page.textContent('#p-receive')) || '').replace(/\s+/g, ' ');
      check(`Deposit address (${sym}): the address is shown, takes the coins, and the page says what arrived`, /^0x[0-9a-fA-F]{40}$/.test(box) && paidRc?.status === '0x1' && await holds(box) === amount && new RegExp(`${sym} arrived`).test(arrived), `${box} | ${arrived.slice(arrived.indexOf('arrived') - 30, arrived.indexOf('arrived') + 10)}`);
      const b = await holds(CORE), s0 = log.sent.length, d0 = log.dialogs.length, spends0 = log.spends.length;
      await page.click('[data-box-self]');
      await page.waitForFunction(() => { const t = document.querySelector('#p-receive [role="status"]')?.textContent || ''; return /Sent\. It shows under Deposit|refused|Cancelled|Nothing|cannot|could not|not |failed/i.test(t) && !/Reading what arrived/.test(t); }, null, { timeout: 420000 }).catch(() => {});
      const said = ((await page.textContent('#p-receive [role="status"]').catch(() => '')) || '').replace(/\s+/g, ' ');
      const txs = log.sent.slice(s0), rcs = []; for (const t of txs) rcs.push(await receipt(t.hash));
      const sheets = log.dialogs.slice(d0).join(' || '), got = (await holds(CORE)) - b, leftAt = await holds(box);
      console.log(`-- deposit address (${sym}) completed from the wallet | page said:`, said, '\n   sheets:', sheets.slice(0, 600), '\n   txs:', txs.map((t, i) => `${String(t.to).slice(0, 10)} ${String(t.data).slice(0, 10)} v=${t.value || 0} ${rcs[i]?.status}`).join(' | '), '\n   contract got:', Number(got) / 1e18, sym, '| left at the address:', Number(leftAt) / 1e18);
      check(`Deposit address (${sym}): completed from the wallet, the coins are with the Starfish contract and none is left at the address`, txs.length >= 1 && rcs.every((r) => r?.status === '0x1') && got > 0n && got <= amount && leftAt === 0n, `got ${Number(got) / 1e18} of ${Number(amount) / 1e18}`);
      check(`Deposit address (${sym}): the page says it was sent, and its spend reached the leader`, /Sent\. It shows under Deposit/.test(said) && log.spends.length > spends0, said);
    } catch (e) { console.log(`   deposit address (${sym}) failed:`, e.message); check(`Deposit address (${sym}): completed from the wallet`, false); }
  }
  await page.click('[data-tab="deposit"]').catch(() => {});
}

// SWAPS=0 leaves out the price lines and the executed swaps (a short run of what comes after them, with ONLY naming the deposits to make first)
const SWAPS = process.env.SWAPS !== '0';
if (SWAPS) {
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
}

// ---- a payout the contract could not deliver -------------------------------------------------------------------------------------------------
// A withdrawal of ETH to a contract that refuses it is not paid as its block lands: the contract holds it for that address (`owed`), and the page's
// Settings panel "A withdrawal that did not arrive" finds it and sends it on with the real `withdraw`. No block lands on this fork, so the credit is written
// into the contract's storage as a refused payout leaves it (owed[asset][address] and totalOwed[asset]); the read, the transaction and the payment are real.
try {
  const REFUSER = '0x' + hex(keccak_256(new TextEncoder().encode('tacit-v2-dapp-fork refuses eth')).slice(-20)), HELD = 10n ** 16n;
  await rpc('anvil_setCode', [REFUSER, '0x60006000fd']);   // every call to it reverts: it cannot be sent ETH the ordinary way
  const call = async (data) => BigInt(await rpc('eth_call', [{ to: CORE, data }, 'latest']));
  const owedOf = () => call('0xa7bd6f1b' + pad32('1') + pad32(REFUSER)), totalOwed = () => call('0x83033426' + pad32('1'));
  const k = (...words) => '0x' + hex(keccak_256(Buffer.from(words.map(pad32).join(''), 'hex')));
  // the two mappings' slots are found as the test finds a token's balances: write, read the getter, undo a miss
  const write = async (keyFor, read, value) => {
    for (let slot = 0; slot < 160; slot++) {
      const key = keyFor(slot.toString(16)), prev = await rpc('eth_getStorageAt', [CORE, key, 'latest']);
      await rpc('anvil_setStorageAt', [CORE, key, '0x' + value.toString(16).padStart(64, '0')]);
      if (await read() === value) return slot;
      await rpc('anvil_setStorageAt', [CORE, key, prev]);
    }
    throw new Error('slot not found');
  };
  const totalBefore = await totalOwed();
  await write((slot) => k(REFUSER, k('1', slot)), owedOf, HELD);
  await write((slot) => k('1', slot), totalOwed, totalBefore + HELD);
  await page.click('#gear').catch(() => {}); await page.waitForTimeout(500);
  if (!(await page.locator('#p-settings').isVisible())) await page.click('#gear');
  await page.evaluate(() => { const d = document.querySelector('#d-owed'); d.open = true; d.scrollIntoView(); });
  await page.waitForSelector('#o-addr', { timeout: 15000 });
  await page.fill('#o-addr', REFUSER);
  await page.click('#o-form button[type="submit"]');
  await page.waitForSelector('[data-owed="1"]', { timeout: 90000 });
  const shown = (await page.textContent('#p-owed')).replace(/\s+/g, ' ');
  check('Held payout: the panel shows what the contract holds for the address', /0\.01 ETH is held for/.test(shown) && shown.toLowerCase().includes(REFUSER), shown.slice(0, 260));
  const before = BigInt(await rpc('eth_getBalance', [REFUSER, 'latest'])), sentBefore = log.sent.length, dialogsBefore = log.dialogs.length;
  await page.click('[data-owed="1"]');
  // (the panel's standing text says "refused" too: the answer is read from its status line, and it is final once it no longer asks for the wallet)
  await page.waitForFunction(() => { const t = document.querySelector('#p-owed [role="status"]')?.textContent || ''; return !!t && !/Confirm in your wallet|Reading/.test(t); }, null, { timeout: 180000 }).catch(() => {});
  const said = (await page.textContent('#p-owed')).replace(/\s+/g, ' '), sheet = log.dialogs.slice(dialogsBefore).find((t) => /Send it on\?/.test(t)) || '';
  const tx = log.sent.slice(sentBefore).find((t) => String(t.to).toLowerCase() === CORE) || {};
  console.log('   held payout: sheet:', sheet.slice(0, 300), '| page said:', said.slice(-160), '| tx data:', String(tx.data).slice(0, 74));
  check('Held payout: the sheet says the amount, the address, and that the ETH is delivered even if refused', /0\.01 ETH/.test(sheet) && sheet.toLowerCase().includes(REFUSER) && /delivered even if the address refuses it/.test(sheet), sheet.slice(0, 200));
  check('Held payout: one transaction, withdraw(ETH, that address), with no ETH attached', String(tx.data).toLowerCase() === '0x1b258d50' + pad32('1') + pad32(REFUSER) && BigInt(tx.value || 0) === 0n);
  check('Held payout: the address received exactly what was held, and the contract holds nothing more for it', BigInt(await rpc('eth_getBalance', [REFUSER, 'latest'])) - before === HELD && await owedOf() === 0n && await totalOwed() === totalBefore && /Sent on to 0x/.test(said), said.slice(-120));
} catch (e) { console.log('   held payout failed:', e.message); check('Held payout: found and sent on from the page', false); }

// ---- a deposit no block took, found without this browser's record ------------------------------------------------------------------------------
// The deposits above paid the contract and no block landed on this fork, so the contract holds each of them. Settings, "A deposit that did not arrive",
// finds them from the contract's `Deposited` events alone (the page's own records are not asked), says a block may still take them, and, once the
// contract's seven days have passed on the fork's clock, takes one back with the real `reclaim`. Last: it moves the fork's clock a week on.
try {
  const call = (data) => rpc('eth_call', [{ to: CORE, data }, 'latest']);
  const look = async () => {
    await page.evaluate(() => { const d = document.querySelector('#d-held'); d.open = true; d.scrollIntoView(); });
    await page.waitForSelector('#h-addr', { timeout: 15000 });
    await page.fill('#h-addr', address);
    await page.click('#h-form button[type="submit"]');
    // (the rows of the look before stay on the page while this one reads: it is over when its button is free again)
    await page.waitForFunction(() => { const b = document.querySelector('#h-form button[type="submit"]'); return !!b && !b.disabled; }, null, { timeout: 240000 });
    return { text: (await page.textContent('#p-held')).replace(/\s+/g, ' '), rows: await page.locator('[data-held]').count(), ready: await page.locator('[data-held]:not([disabled])').count() };
  };
  if (!(await page.locator('#p-settings').isVisible())) await page.click('#gear');
  const young = await look();
  check('Held deposit: the deposits no block took are found from the chain alone, each said to be one a block may still take', young.rows >= 1 && young.ready === 0 && /A block may still take it/.test(young.text), `${young.rows} found | ${young.text.slice(0, 240)}`);
  await rpc('evm_increaseTime', [7 * 24 * 3600 + 120]); await rpc('evm_mine', []);
  const old = await look();
  check('Held deposit: seven days on (Ethereum\'s clock), each can be taken back', old.rows === young.rows && old.ready === old.rows && /It can be taken back now/.test(old.text), old.text.slice(0, 200));
  // one take-back from the page: the row's button, the sheet, the wallet's one transaction, and what the page says when Ethereum has run it
  const takeBack = async (n) => {
    const sentBefore = log.sent.length, dialogsBefore = log.dialogs.length, rows = await page.locator('[data-held]').count();
    const label = ((await page.locator('[data-held]').nth(n).locator('xpath=..').textContent()) || '').replace(/\s+/g, ' ');
    const was = ((await page.textContent('#p-held [role="status"]').catch(() => '')) || '');
    await page.locator('[data-held]').nth(n).click();
    // (the status line still holds the last take-back's answer: this press's begins once its sheet has been shown or the line has changed)
    for (let i = 0; i < 120 && log.dialogs.length === dialogsBefore && ((await page.textContent('#p-held [role="status"]').catch(() => '')) || '') === was; i++) await page.waitForTimeout(500);
    await page.waitForTimeout(1500);
    // (the panel's standing text says "taken back:" too: the answer is its status line, final once it no longer asks for the wallet and the rows are read again)
    await page.waitForFunction(() => { const t = document.querySelector('#p-held [role="status"]')?.textContent || '', b = document.querySelector('#h-form button[type="submit"]'); return !!t && !/Confirm in your wallet|Reading/.test(t) && !!b && !b.disabled; }, null, { timeout: 240000 }).catch(() => {});
    const said = (await page.textContent('#p-held')).replace(/\s+/g, ' '), sheet = log.dialogs.slice(dialogsBefore).find((t) => /Take the deposit back\?/.test(t)) || '';
    const tx = log.sent.slice(sentBefore).find((t) => String(t.to).toLowerCase() === CORE) || {}, d = String(tx.data || '').slice(10);
    console.log('   held deposit:', label.slice(0, 60), '| sheet:', sheet.slice(0, 240), '| page said:', said.slice(-200), '| tx data:', String(tx.data).slice(0, 74));
    return { said, sheet, tx, d, rows, label, sent: log.sent.length - sentBefore };
  };
  const word = (d, i) => BigInt('0x' + d.slice(64 * i, 64 * (i + 1)));
  const ethBefore = BigInt(await rpc('eth_getBalance', [address, 'latest']));
  const one = await takeBack(0);
  check('Held deposit: the sheet says the amount and the address it goes back to', /Back to/.test(one.sheet) && one.sheet.toLowerCase().includes(address.toLowerCase()), one.sheet.slice(0, 200));
  check('Held deposit: one transaction, reclaim(asset, shares, amount, body, refund) naming this wallet, with no ETH attached', one.sent === 1 && String(one.tx.data).startsWith('0x1daa57fb') && one.d.length === 64 * 5 && word(one.d, 4) === BigInt(address) && BigInt(one.tx.value || 0) === 0n);
  const key = await call('0x0aea3f4f' + one.d);
  check('Held deposit: the contract holds that deposit no more, and the page says where it went', /^0x0{64}/.test(await call('0x1808eeb8' + key.slice(2))) && /Taken back:/.test(one.said) && (await page.locator('[data-held]').count()) === one.rows - 1, one.said.slice(-160));
  if (word(one.d, 0) === 1n) {
    const got = BigInt(await rpc('eth_getBalance', [address, 'latest'])) - ethBefore, amount = word(one.d, 2) * 10n ** 10n;   // (the contract counts in units of 1e10 wei)
    // (the wallet paid the transaction's fee out of the same balance: what came back is the deposit less a fee far smaller than it)
    check('Held deposit: the ETH came back to the wallet that paid', got > amount - 10n ** 15n && got <= amount, `back ${Number(got) / 1e18} of ${Number(amount) / 1e18} ETH`);
  }
  // and a coin: a DAI deposit (paid through a zap) goes back as DAI, in full, to the wallet that paid
  const rowsNow = await page.locator('[data-held]').count();
  let dai = -1;
  for (let i = 0; i < rowsNow && dai < 0; i++) if (/ DAI deposited/.test((await page.locator('[data-held]').nth(i).locator('xpath=..').textContent()) || '')) dai = i;
  if (dai >= 0) {
    const daiBefore = await balanceOf(TOKENS.dai, address);
    // this time the endpoints serve no logs once the take-back is out, so the look that follows it fails: the list must stay, less the deposit given back
    const sentAt = log.sent.length, off = setInterval(() => { if (log.sent.length > sentAt) log.noLogs = true; }, 50);
    let two;
    try { two = await takeBack(dai); } finally { clearInterval(off); }
    const kept = await page.locator('[data-held]').count();
    log.noLogs = false;
    check('Held deposit (DAI): when the look after a take-back fails, the other deposits stay listed and the one given back is gone', /Taken back:/.test(two.said) && kept === two.rows - 1 && kept > 0, `${kept} of ${two.rows} rows left`);
    const fresh = await look();
    check('Held deposit (DAI): a fresh look finds the same deposits', fresh.rows === kept, `${fresh.rows} found`);
    const got = (await balanceOf(TOKENS.dai, address)) - daiBefore;
    check('Held deposit (DAI): one reclaim naming this wallet, and exactly the deposited DAI comes back to it', two.sent === 1 && String(two.tx.data).startsWith('0x1daa57fb') && word(two.d, 4) === BigInt(address) && word(two.d, 0) === 3n && got === word(two.d, 2) * 10n ** 10n && got > 0n && /Taken back:/.test(two.said), `back ${Number(got) / 1e18} DAI | ${two.said.slice(-120)}`);
  }
} catch (e) { console.log('   held deposit failed:', e.message); check('Held deposit: found and taken back from the page', false); }

// the house leader over the private route: with no forwarder answering, the first spend waited for a yes (given once), and only then went to the leader straight
{
  const asked = log.dialogs.filter((t) => /The private route is not answering/.test(t));
  check('Private route: tried first, and the reader was asked once a visit before a spend went to the house leader straight', log.forwarded > 0 && asked.length >= 1 && asked.length <= log.visits && /will then see your internet address/.test(asked[0] || ''), `forwarder requests ${log.forwarded}, asked ${asked.length} in ${log.visits} visit(s)`);
}

const html = readFileSync(FILE, 'utf8');
check('no page errors', log.errors.length === 0, JSON.stringify(log.errors.slice(0, 3)));
check('no CSP violations', log.csp.length === 0, JSON.stringify(log.csp.slice(0, 2)));
// the on-chain registry (read on the fork) adds endpoints of its own; the page may ask them too (here they are refused, not answered)
const REGISTRY_HOSTS = new Set(['mainnet.rpc.buidlguidl.com', 'public-eth.nownodes.io', 'eth-mainnet.nodereal.io', 'eth.drpc.org', '1rpc.io']);
check('only the page endpoints, the registry\'s, the private route\'s forwarders and the leader were contacted', [...log.hosts.keys()].every((h) => RPC_HOSTS.has(h) || REGISTRY_HOSTS.has(h) || FORWARDERS.has(h) || h === LEADER_HOST), JSON.stringify([...log.hosts.keys()]));
console.log('spends posted to the stand-in leader (payload bytes):', JSON.stringify(log.spends));
console.log('refused (any other POST or host):', JSON.stringify(log.refused.slice(0, 6)));
console.log('transactions the page sent to the fork:', log.sent.map((t) => `${t.to.slice(0, 10)} ${String(t.data).slice(0, 10)} v=${t.value || 0}`).join(' | '));
console.log('sha256 of the file:', createHash('sha256').update(html).digest('hex'));
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
await finish(failed ? 1 : 0);
