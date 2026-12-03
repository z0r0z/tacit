#!/usr/bin/env node
// The Discord gate's smart-account path against real Safe contracts, on a mainnet fork. The canonical factory, Safe and fallback handler are the ones
// deployed on mainnet; the owners sign the very typed data Safe{Wallet} puts in front of them (SafeMessage over the EIP-191 hash of the text); the
// API is the real worker, its Ethereum reads answered by the fork. Discord's REST is stood in for.
//
//   needs anvil (foundry) and viem (worker-relay/node_modules)
//   FORK=https://ethereum-rpc.publicnode.com node tests/discord-safe-fork.mjs
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';
import { discordGateMessage, discordGateAccountMessage } from '../dapp/discord/message.js';
import { DISCORD_VERIFY_BUTTON_ID } from '../discord/panel.js';
import { TAC as TAC_TOKEN, POOL } from '../dapp/trade/farm-read.js';

const { encodeFunctionData, parseAbi, hashMessage, hashTypedData, getAddress, concatHex } = await import('../worker-relay/node_modules/viem/_esm/index.js');
const { privateKeyToAccount, generatePrivateKey } = await import('../worker-relay/node_modules/viem/_esm/accounts/index.js');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); }
};

// ── the fork ──
const FORK = process.env.FORK || 'https://ethereum-rpc.publicnode.com';
const PORT = 23000 + Math.floor(Math.random() * 900);
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent'], { stdio: 'inherit' });
process.on('exit', () => anvil.kill());
const NODE = `http://127.0.0.1:${PORT}`;
const realFetch = globalThis.fetch;
async function rpc(method, params = []) {
  const j = await (await realFetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
for (let i = 0; ; i++) {
  try { await rpc('eth_chainId'); break; } catch (e) { if (i > 100) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 300)); }
}
const accounts = (await rpc('eth_accounts')).map((a) => getAddress(a));
async function send(from, to, data) {
  const hash = await rpc('eth_sendTransaction', [{ from, to, data, gas: '0x2dc6c0' }]);
  for (;;) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r) { if (r.status !== '0x1') throw new Error(`reverted: ${hash}`); return r; }
    await new Promise((res) => setTimeout(res, 100));
  }
}
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);

// ── the Safes ──
const abi = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
  'function getMessageHash(bytes message) view returns (bytes32)',
  'function VERSION() view returns (string)',
  'function signMessage(bytes data)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
]);
const RELEASES = {
  '1.3.0': { factory: '0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2', safe: '0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552', handler: '0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4', signLib: '0xA65387F16B013cf2Af4605Ad8aA5ec25a2cbA3a2' },
  '1.4.1': { factory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67', safe: '0x41675C099F32341bf84BFc5382aF534df5C7461a', handler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99', signLib: '0xd53cd0aB83D845Ac265BE939c57F53AD838012c9' },
  '1.5.0': { factory: '0x14F2982D601c9458F93bd70B218933A6f8165e7b', safe: '0xFf51A5898e281Db6DfC7855790607438dF2ca44b', handler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4', signLib: '0x4FfeF8222648872B3dE295Ba1e49110E61f5b5aa' },
};
const ZERO = '0x' + '0'.repeat(40);
let salt = Date.now();
async function makeSafe(release, owners, threshold) {
  const R = RELEASES[release];
  const initializer = encodeFunctionData({ abi, functionName: 'setup', args: [owners, BigInt(threshold), ZERO, '0x', R.handler, ZERO, 0n, ZERO] });
  const data = encodeFunctionData({ abi, functionName: 'createProxyWithNonce', args: [R.safe, initializer, BigInt(salt++)] });
  const address = getAddress('0x' + (await rpc('eth_call', [{ from: accounts[0], to: R.factory, data }, 'latest'])).slice(-40));
  await send(accounts[0], R.factory, data);
  return { address, owners, release };
}
const TAC = 10n ** 18n;
async function giveTac(to, amount) {   // out of the TAC/ETH pool's own reserve, on the fork
  await rpc('anvil_impersonateAccount', [POOL]);
  await rpc('anvil_setBalance', [POOL, '0xde0b6b3a7640000']);
  await send(POOL, TAC_TOKEN, encodeFunctionData({ abi, functionName: 'transfer', args: [to, amount] }));
  await rpc('anvil_stopImpersonatingAccount', [POOL]);
}
// what Safe{Wallet} asks each owner to sign for a dApp's personal_sign (its generateSafeMessageTypedData)
const safeTypedData = (safe, text) => ({
  domain: { chainId: 1, verifyingContract: safe },
  types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], SafeMessage: [{ name: 'message', type: 'bytes' }] },
  primaryType: 'SafeMessage',
  message: { message: hashMessage(text) },
});
const ownerSign = (owner, safe, text) => rpc('eth_signTypedData_v4', [owner, safeTypedData(safe, text)]);
// the preparedSignature: each owner's 65 bytes, in the order of the owners' addresses
async function safeSignature(safe, owners, text) {
  const sorted = [...owners].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const parts = [];
  for (const o of sorted) parts.push(await ownerSign(o, safe, text));
  return concatHex(parts);
}

// ── the worker ──
globalThis.caches = createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const driver = createMemDriver();
const env = buildEnv(driver);
env.DISCORD_PUBLIC_KEY = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
env.DISCORD_BOT_TOKEN = 'bot-token'; env.TAC_ROLE_ID = '323456789012345678';
env.GOV_TAC_ERC20_MAINNET = TAC_TOKEN.toLowerCase();
const api = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
await new Promise((r) => api.listen(0, r));
const API = `http://127.0.0.1:${api.address().port}`;
const roles = [];
globalThis.fetch = (url, init) => {
  const u = String(url);
  if (u.startsWith('https://discord.com/')) { if (!u.includes('/webhooks/')) roles.push(u); return Promise.resolve(new Response(null, { status: 204 })); }
  if (u.startsWith(API) || u.startsWith(NODE)) return realFetch(url, init);
  if (/^https:\/\/(ethereum-rpc\.publicnode\.com|rpc\.mevblocker\.io|eth\.merkle\.io|mainnet\.gateway\.tenderly\.co)/.test(u)) return realFetch(NODE, init);
  return Promise.reject(new Error(`unexpected request: ${new URL(u).host}`));
};

let clicks = 0;
async function link(user) {
  const body = JSON.stringify({ type: 3, application_id: '823456789012345678', token: `t-${++clicks}`, data: { component_type: 2, custom_id: DISCORD_VERIFY_BUTTON_ID }, guild_id: '223456789012345678', member: { user: { id: user } } });
  const ts = String(Math.floor(Date.now() / 1000));
  const r = await fetch(`${API}/discord/interaction`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature-ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex'), 'x-signature-timestamp': ts } });
  const nonce = /#gate=([0-9a-f]{32})/.exec((await r.json()).data.content)[1];
  const gate = await (await fetch(`${API}/discord/gate/${nonce}`)).json();
  return { nonce, tag: gate.account_tag, text: discordGateAccountMessage(gate.account_tag) };
}
async function verify(nonce, contract, sig) {
  const r = await fetch(`${API}/discord/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonce, eth_contract: contract, eth_sig: sig }) });
  return { status: r.status, ...(await r.json()) };
}
const refusedUnsigned = (r) => r.status === 403 && r.code === 'unsigned';

const [A, B, C, D] = accounts.slice(1, 5);
const USER = '123456789012345678', OTHER = '623456789012345678';

for (const release of Object.keys(RELEASES)) {
  console.log(`\nSafe ${release}`);
  const safe = await makeSafe(release, [A, B, C], 2);
  const version = await call(safe.address, encodeFunctionData({ abi, functionName: 'VERSION' }));
  ok(`the proxy answers as ${release}`, Buffer.from(version.slice(130), 'hex').toString().startsWith(release), version);
  await giveTac(safe.address, 150n * TAC);

  const first = await link(USER);
  ok('the gate read gives a 32-hex account tag', /^[0-9a-f]{32}$/.test(first.tag), first);
  // the Safe's own idea of the hash the owners sign, against the typed data they are shown
  const onChain = await call(safe.address, encodeFunctionData({ abi, functionName: 'getMessageHash', args: [hashMessage(first.text)] }));
  const { EIP712Domain, ...types } = safeTypedData(safe.address, first.text).types;
  ok('the typed data the owners sign is the Safe\'s own message hash', onChain === hashTypedData({ ...safeTypedData(safe.address, first.text), types }), onChain);

  const before = roles.length;
  ok('nothing signed on chain: the probe with no signature is refused', refusedUnsigned(await verify(first.nonce, safe.address, '0x')));
  ok('one signature of a 2-of-3 is refused', refusedUnsigned(await verify(first.nonce, safe.address, await safeSignature(safe.address, [A], first.text))));
  ok('two signatures with one from outside the Safe are refused', refusedUnsigned(await verify(first.nonce, safe.address, await safeSignature(safe.address, [A, D], first.text))));
  ok('owners\' signatures over the link message are not this path\'s', refusedUnsigned(await verify(first.nonce, safe.address, await safeSignature(safe.address, [A, B], discordGateMessage(first.nonce)))));
  ok('and none of those granted a role', roles.length === before);

  const sig = await safeSignature(safe.address, [A, C], first.text);
  const theirs = await link(OTHER);
  ok('another Discord account has another tag, and the Safe\'s signature does nothing there', theirs.tag !== first.tag && refusedUnsigned(await verify(theirs.nonce, safe.address, sig)), theirs.tag);

  const later = await link(USER);
  ok('a later link for the same account asks for the same message', later.nonce !== first.nonce && later.tag === first.tag);
  const good = await verify(later.nonce, safe.address, sig);
  ok('the signature collected under the first link is accepted on the later one', good.status === 200 && good.ok === true, good);
  ok('the role went to that member', roles.length === before + 1 && roles.at(-1).includes(`/members/${USER}/roles/`), roles.at(-1));
  const rec = await env.REGISTRY_KV.get(`dgate:${later.nonce}`, 'json');
  ok('the record names the Safe as holder', rec.status === 'verified' && rec.holder === `eth:${safe.address.toLowerCase()}`, rec);
  ok('the used link is refused', (await verify(later.nonce, safe.address, sig)).status === 409);

  // a Safe that signs on chain: SignMessageLib by delegatecall, then no signature at all
  const single = await makeSafe(release, [D], 1);
  await giveTac(single.address, 100n * TAC);
  const s = await link(USER);
  const one = await verify(s.nonce, single.address, await safeSignature(single.address, [D], s.text));
  ok('a 1-of-1 Safe\'s 65-byte signature is accepted, at exactly 100 TAC', one.status === 200, one);

  const onchain = await makeSafe(release, [D], 1);
  await giveTac(onchain.address, 120n * TAC);
  const o = await link(USER);
  ok('before it signs on chain the empty signature is refused', refusedUnsigned(await verify(o.nonce, onchain.address, '0x')));
  const record = encodeFunctionData({ abi, functionName: 'signMessage', args: [hashMessage(o.text)] });
  const approved = '0x' + D.slice(2).toLowerCase().padStart(64, '0') + '0'.repeat(64) + '01';   // "the sender is this owner"
  await send(D, onchain.address, encodeFunctionData({ abi, functionName: 'execTransaction', args: [RELEASES[release].signLib, 0n, record, 1, 0n, 0n, 0n, ZERO, ZERO, approved] }));
  const done = await verify(o.nonce, onchain.address, '0x');
  ok('after it signs on chain the empty signature is accepted', done.status === 200, done);

  const poor = await makeSafe(release, [D], 1);
  await giveTac(poor.address, 100n * TAC - 1n);
  const p = await link(USER);
  const short = await verify(p.nonce, poor.address, await safeSignature(poor.address, [D], p.text));
  ok('a Safe a wei under 100 TAC is told so, and the link stays good', short.status === 403 && !short.code && /less than the TAC required/.test(short.error) && (await env.REGISTRY_KV.get(`dgate:${p.nonce}`, 'json')).status === 'pending', short);
}

console.log('\nAccounts with a key, as before');
{
  const send1 = async (nonce, eth_sig) => { const r = await fetch(`${API}/discord/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nonce, eth_sig }) }); return { status: r.status, ...(await r.json()) }; };
  const holder = async (amount) => { const k = privateKeyToAccount(generatePrivateKey()); if (amount) await giveTac(k.address, amount); return k; };
  const rich = await holder(150n * TAC), poor = await holder(100n * TAC - 1n);
  let t = await link(USER);
  const before = roles.length;
  let r = await send1(t.nonce, await rich.signMessage({ message: discordGateMessage(t.nonce) }));
  ok('a key account with 150 TAC gets the role', r.status === 200 && r.ok === true && roles.length === before + 1, r);
  ok('and the record names it', (await env.REGISTRY_KV.get(`dgate:${t.nonce}`, 'json')).holder === `eth:${rich.address.toLowerCase()}`);
  t = await link(USER);
  r = await send1(t.nonce, await poor.signMessage({ message: discordGateMessage(t.nonce) }));
  ok('a key account a wei under 100 TAC does not', r.status === 403 && /less than the TAC required/.test(r.error), r);
  // EIP-7702: the same key, now with delegated code on its address
  await rpc('anvil_setCode', [rich.address, '0xef0100' + '11'.repeat(20)]);
  r = await send1(t.nonce, await rich.signMessage({ message: discordGateMessage(t.nonce) }));
  ok('a key account with delegated code is still verified by its key', r.status === 200, r);
}

console.log('\nAddresses that are not smart accounts');
{
  const t = await link(USER);
  const any = '0x' + '11'.repeat(65);
  ok('an account with a key, named as a contract, is refused', refusedUnsigned(await verify(t.nonce, A, any)));
  ok('the identity precompile, which echoes the magic selector back, is refused', refusedUnsigned(await verify(t.nonce, '0x' + '0'.repeat(39) + '4', any)));
  ok('the TAC token itself is refused', refusedUnsigned(await verify(t.nonce, TAC_TOKEN, any)));
  ok('a half byte of signature is not a signature', (await verify(t.nonce, A, '0x1')).status === 400);
  ok('an address that is not one is refused', (await verify(t.nonce, '0x1234', any)).status === 400);
}

globalThis.fetch = realFetch;
api.close();
anvil.kill();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
