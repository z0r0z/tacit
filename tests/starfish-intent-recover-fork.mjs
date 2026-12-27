// A Withdraw-as swap whose browser copy is lost, recovered from Ethereum with the wallet alone, then refunded, on a mainnet fork:
// the wallet's own `announce` calldata is sent from the connected account (what `exitAndCall` sends before the spend), the escrow is funded with DAI
// as the exit would fund it, every browser record is wiped, `recoverIntents` rebuilds the intent from the router's `Announced` event, and the
// refund after the deadline pays the DAI to the refund address. A backup file exported before the wipe restores it too. No exit is proved here.
//   FORK_RPC=https://tacit-node-gw.onrender.com/eth node tests/starfish-intent-recover-fork.mjs
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const FORK = process.env.FORK_RPC || 'https://tacit-node-gw.onrender.com/eth', PORT = Number(process.env.PORT || 18651), RPC_URL = `http://127.0.0.1:${PORT}`;
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent'], { stdio: 'ignore' });
const done = (code) => { anvil.kill(); process.exit(code); };
process.on('SIGINT', () => done(1));
const rpc = async (method, params = []) => { const r = await (await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw new Error(r.error.message); return r.result; };
for (let i = 0; i < 60; i++) { try { await rpc('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

// a browser's storage, wiped by replacing it
let store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };

const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const T = wm.__test;
const ROUTER = '0x000000000001d6c63b3b5a3013ab50215c407afb', DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F';
const me = '0x' + '5a'.repeat(20), other = '0x' + '6b'.repeat(20);
await rpc('anvil_setBalance', [me, '0x56bc75e2d63100000']);
await rpc('anvil_impersonateAccount', [me]);
const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const receipt = async (hash) => { for (let k = 0; k < 80; k++) { const rc = await rpc('eth_getTransactionReceipt', [hash]); if (rc) return rc; await new Promise((r) => setTimeout(r, 250)); } return null; };
wm.configureV2Wallet({
  chainId: 1, exitAndCall: true, owner: me, read, readEach: async (to, data) => { const w = await read(to, data); return [w, w]; },
  sendTx: async (tx) => rpc('eth_sendTransaction', [{ from: me, to: tx.to, data: tx.data, value: '0x' + BigInt(tx.value || 0).toString(16), gas: '0x1e8480' }]),
  txStatus: async (hash) => { const rc = await rpc('eth_getTransactionReceipt', [hash]); return !rc ? null : rc.status === '0x1' ? 'mined' : 'reverted'; },
  // (asked in spans, as the page's own reader does: a node answers no more than 50,000 blocks at once, and the router is older than that now)
  getLogs: async (f) => {
    const to = f.toBlock === 'latest' ? BigInt(await rpc('eth_blockNumber')) : BigInt(f.toBlock), out = [];
    for (let a = BigInt(f.fromBlock); a <= to; a += 40_000n) { const b = a + 39_999n < to ? a + 39_999n : to; out.push(...await rpc('eth_getLogs', [{ ...f, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16) }])); }
    return out;
  },
});
const wallet = { shortAddress: () => 'feedbeef' };
const bal = async (token, who) => BigInt(await read(token, '0x70a08231' + who.slice(2).toLowerCase().padStart(64, '0')));
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
let failed = 0;
const step = async (name, f) => { try { await f(); console.log(`ok ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); } };

const askedWei = 250n * 10n ** 18n;
const plan = await wm.stableExitPlan('usdc', me, askedWei);
const now = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
const intent = { asset: '0x' + '00'.repeat(31) + '03', amount: askedWei, bounty: 0n, calls: plan.calls, outTokens: plan.outTokens, minOuts: plan.minOuts, to: me, refund: me, deadline: BigInt(now + 6 * 3600), nonce: 0xabcdef0123456789n, canceller: '0x' + '00'.repeat(20) };
const escrow = await T.escrowFor(intent);
let backup = '';

await step('the announce the wallet sends lands and emits Announced', async () => {
  const hash = await rpc('eth_sendTransaction', [{ from: me, to: ROUTER, data: T.intentCall('announce', intent), gas: '0x1e8480' }]);
  const rc = await receipt(hash);
  assert.equal(rc?.status, '0x1');
  assert.ok(rc.logs.some((l) => l.topics[0] === '0x29802826b60e7aa4419bb439d68eacfa5e2f74bb202d97fd6760f43706669481' && l.topics[1].slice(26) === escrow.slice(2)), 'Announced for this escrow');
  console.log(`  announce gas ${BigInt(rc.gasUsed)}`);
});
await step('a stranger\'s announce is not taken as ours', async () => {
  const theirs = { ...intent, to: other, refund: other, nonce: 77n };
  await receipt(await rpc('eth_sendTransaction', [{ from: me, to: ROUTER, data: T.intentCall('announce', theirs), gas: '0x1e8480' }]));
});
// the exit funds the escrow (DAI keeps balances in slot 2), plus 2 DAI above what the intent asks, as an exit paying more would
await rpc('anvil_setStorageAt', [DAI, cast('index', 'address', escrow, '2'), '0x' + (askedWei + 2n * 10n ** 18n).toString(16).padStart(64, '0')]);

store.set('tacit-v2-intents:feedbeef', JSON.stringify([{ escrow, intent: JSON.parse(JSON.stringify(intent, (k, v) => typeof v === 'bigint' ? v.toString() : v)), status: 'saved' }]));
await step('a backup file is exported while the browser still holds the swap', async () => {
  backup = await T.exportIntents(wallet);
  assert.equal(JSON.parse(backup).intents.length, 1);
});

store = new Map();   // every browser record gone: only the wallet signature (here: the connected account) is left
await step('recoverIntents rebuilds exactly that intent from Ethereum', async () => {
  assert.equal(T.intentsRead('feedbeef').length, 0, 'nothing kept');
  const found = await T.recoverIntents(wallet);
  assert.equal(found.length, 1, `found ${found.length}`);
  assert.equal(found[0].escrow, escrow);
  assert.equal(T.encodeIntent(found[0].intent), T.encodeIntent(intent), 'byte-identical intent');
  assert.equal(T.intentsRead('feedbeef').length, 1, 'kept in the browser again');
  assert.equal((await T.recoverIntents(wallet)).length, 1, 'a second run finds it');
  assert.equal(T.intentsRead('feedbeef').length, 1, 'and does not keep it twice');
});
await step('the recovered intent refunds after its deadline, paying the DAI to the refund address', async () => {
  const row = T.intentsRead('feedbeef')[0];
  await rpc('evm_increaseTime', [6 * 3600 + 60]); await rpc('evm_mine');
  const before = await bal(DAI, me);
  const hash = await rpc('eth_sendTransaction', [{ from: me, to: ROUTER, data: T.refundCall(row.intent, DAI), gas: '0x1e8480' }]);
  const rc = await receipt(hash);
  assert.equal(rc?.status, '0x1', 'refund succeeded');
  assert.equal(await bal(DAI, escrow), 0n, 'escrow emptied');
  assert.equal((await bal(DAI, me)) - before, askedWei + 2n * 10n ** 18n, 'all the DAI came back');
});
store = new Map();
await step('the backup file restores the intent into an empty browser, checked against its escrow', async () => {
  assert.equal(await T.importIntents(wallet, backup), 1);
  assert.equal(T.intentsRead('feedbeef')[0].escrow, escrow);
  assert.equal(await T.importIntents(wallet, backup), 0, 'a second import adds nothing');
  const forged = JSON.parse(backup); forged.intents[0].intent.minOuts = ['1'];
  store = new Map();
  assert.equal(await T.importIntents(wallet, JSON.stringify(forged)), 0, 'an edited intent no longer matches the escrow it names');
  await assert.rejects(T.importIntents(wallet, 'not json'), /not a swap backup/);
});
// The same through a sealed copy, which is what the page saves now: a swap that pays another address, of which nothing is in the open. The live router takes the
// record (it checks nothing), and the wallet's key alone finds the swap again; without the key, and with another wallet's, it is not found.
await step('a sealed copy lands on the live router, shows nothing of its swap, and is found again with the wallet\'s key alone', async () => {
  const { readFileSync } = await import('node:fs');
  const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
  glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
  const ROOT = Uint8Array.from({ length: 32 }, (_, k) => 200 - k), STRANGER = Uint8Array.from({ length: 32 }, () => 9), LANDER = '0x000000000000001a8f86d612db457d7c0252a282';
  const sealed = { ...intent, to: other, refund: other, nonce: 0x5ea1edn }, sealedEscrow = await T.escrowFor(sealed);
  const seal = await T.swapSeal(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, sealed), data = T.intentCall('announce', T.sealCarrier(seal)).toLowerCase();
  for (const [what, x] of [['who it pays', other], ['its escrow', sealedEscrow], ['its first call\'s target', sealed.calls[0].target], ['its first call', sealed.calls[0].data], ['its token out', sealed.outTokens[0]]]) assert.ok(!data.includes(String(x).toLowerCase().replace(/^0x/, '')), `${what} is not in what is sent`);
  const rc = await receipt(await rpc('eth_sendTransaction', [{ from: me, to: ROUTER, data, gas: '0x1e8480' }]));
  assert.equal(rc?.status, '0x1');
  console.log(`  sealed copy: ${(seal.data.length - 2) / 2} bytes for an intent of ${T.encodeIntent(sealed).length / 2}, announce gas ${BigInt(rc.gasUsed)}`);
  const withKey = (root) => (record) => (String(record.to).toLowerCase() === seal.tag && record.calls?.length === 1 ? T.swapUnseal(root, 1, LANDER, T.OUT_SEAL_SLOT, record.calls[0].data) : null);
  store = new Map();
  assert.ok(!(await T.recoverIntents(wallet)).some((f) => f.escrow === sealedEscrow), 'not found without the key: it pays an address that is not the account\'s');
  store = new Map();
  assert.ok(!(await T.recoverIntents(wallet, { unseal: withKey(STRANGER) })).some((f) => f.escrow === sealedEscrow), 'not found with another wallet\'s key');
  store = new Map();
  const got = (await T.recoverIntents(wallet, { unseal: withKey(ROOT) })).find((f) => f.escrow === sealedEscrow);
  assert.ok(got, 'found with the wallet\'s key');
  assert.equal(T.encodeIntent(got.intent), T.encodeIntent(sealed), 'byte-identical intent');
  assert.ok(T.intentsRead('feedbeef').some((r) => r.escrow === sealedEscrow), 'kept in the browser again');
});
console.log(failed ? `${failed} failed` : 'all passed');
done(failed ? 1 : 0);
