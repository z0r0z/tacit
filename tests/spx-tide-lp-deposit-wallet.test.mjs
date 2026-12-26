// The Starfish wallet's deposit of liquidity tokens the holder already has (`zapDeposit` with `pay: { kind: 'lp' }` in dapp/starfish/wallet/starfish-v2-wallet.js), through the slot's
// LpDepositZap (contracts/starfish/src/LpDepositZap.sol): the calldata of each way to pay, byte for byte against `cast calldata`; the EIP-2612 permit's domain and digest against
// the live SPX/WETH pair and against `cast keccak`, worked a second way here; which way is chosen from what Ethereum says; and the whole flow against a fake chain and a fake
// leader, with a throwaway key that signs in memory (no real key, no network, no transaction): what is asked of the wallet, in what order, and what is refused before anything is proved.
//   node --test tests/spx-tide-lp-deposit-wallet.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { keccak_256, secp } = await import('../dapp/vendor/tacit-deps.min.js');
const tw = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
tw.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });   // the real pool arithmetic (AssetTerms)

const hx = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (x) => String(x).toLowerCase();
const ME_KEY = secp.utils.randomPrivateKey ? secp.utils.randomPrivateKey() : secp.utils.randomBytes(32);   // a throwaway key made for this run: never stored, never shown
const addressOf = (priv) => '0x' + hx(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
const ME = addressOf(ME_KEY);
const PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39';       // the live SPX/WETH pair (its permit domain is checked against Ethereum's own answer below)
const LIVE_DOMAIN = '0xef64d776fda41a0ca6ea84750c588881f24f95b9526af74ff7ccda76cff28804';   // its DOMAIN_SEPARATOR(), read from mainnet
const ZAP = '0x' + '2a'.repeat(20), LPZAP = '0x' + '3c'.repeat(20), CHAIN = '0x' + '4d'.repeat(20), PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const PER = 1_000_000n;   // LP_PER_UNIT of slot 1

// ---- a second EIP-712 (written here, not the wallet's): the digest a token or Permit2 verifies, over any typed data ------------------------------------
const kec = (b) => keccak_256(b);
const utf8 = (s) => new TextEncoder().encode(s);
const cat = (...xs) => { const o = new Uint8Array(xs.reduce((a, x) => a + x.length, 0)); let at = 0; for (const x of xs) { o.set(x, at); at += x.length; } return o; };
function typeString(types, name) {
  const deps = new Set();
  const walk = (t) => { for (const f of types[t]) { const base = f.type.replace(/\[\]$/, ''); if (types[base] && base !== name && !deps.has(base)) { deps.add(base); walk(base); } } };
  walk(name);
  return [name, ...[...deps].sort()].map((t) => `${t}(${types[t].map((f) => `${f.type} ${f.name}`).join(',')})`).join('');
}
function encodeValue(types, type, v) {
  if (types[type]) return hashStruct(types, type, v);
  if (type === 'string') return kec(utf8(v));
  if (type === 'address') return unhex(String(v).toLowerCase().replace(/^0x/, '').padStart(64, '0'));
  if (type === 'bytes32') return unhex(String(v).replace(/^0x/, ''));
  if (/^uint\d*$/.test(type)) return unhex(word(v));
  throw new Error('type ' + type);
}
function hashStruct(types, name, value) { return kec(cat(kec(utf8(typeString(types, name))), ...types[name].map((f) => encodeValue(types, f.type, value[f.name])))); }
const digestOf = (typed) => hx(kec(cat(Uint8Array.of(0x19, 0x01), hashStruct(typed.types, 'EIP712Domain', typed.domain), hashStruct(typed.types, typed.primaryType, typed.message))));
async function signDigest(digest) { const s = await secp.signAsync(unhex(digest), ME_KEY, { lowS: true }); return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16); }
function recoverOf(digest, sig) {
  const raw = unhex(sig), s = secp.Signature.fromCompact(hx(raw.slice(0, 64))).addRecoveryBit(raw[64] - 27);
  return '0x' + hx(kec(s.recoverPublicKey(unhex(digest)).toRawBytes(false).slice(1)).slice(12));
}

const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const spent = { depositShares: () => 1000n, depositAmount: () => 4985n, body: () => Uint8Array.from({ length: 32 }, () => 0x22) };
const DEP = '0000000000000000000000000000000000000000000000000000000000000001' + word(1000) + word(4985) + '22'.repeat(32) + '5a'.repeat(20).padStart(64, '0');
const AS1 = (refund) => T.lpDepositData(1, spent, refund, {});

test('the three calldatas are the deposit tuple behind the right selector, byte for byte against `cast calldata`', () => {
  T.configure({ keccak: keccak_256, chainId: 1 });
  const refund = '0x' + '5a'.repeat(20);
  assert.equal(T.lpDepositData(1, spent, refund, { via: 'held' }),
    '0xc3942fd8000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000137922222222222222222222222222222222222222222222222222222222222222220000000000000000000000005a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a');
  assert.equal(T.lpDepositData(1, spent, refund, { via: 'allowance' }), AS1(refund), 'an approved zap and a held allowance call the same function');
  const sig = '0x' + '11'.repeat(32) + '33'.repeat(32) + '1b';
  assert.equal(T.lpDepositData(1, spent, refund, { via: 'permit', deadline: 1_800_000_000n, signature: sig }),
    '0x569b2607000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000137922222222222222222222222222222222222222222222222222222222222222220000000000000000000000005a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a000000000000000000000000000000000000000000000000000000006b49d200000000000000000000000000000000000000000000000000000000000000001b11111111111111111111111111111111111111111111111111111111111111113333333333333333333333333333333333333333333333333333333333333333');
  assert.equal(T.lpDepositData(1, spent, refund, { via: 'permit2', nonce: 77n, deadline: 1_800_000_000n, signature: '0xaabbcc' }),
    '0xf6d9155c000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000137922222222222222222222222222222222222222222222222222222222222222220000000000000000000000005a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a000000000000000000000000000000000000000000000000000000000000004d000000000000000000000000000000000000000000000000000000006b49d20000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000003aabbcc0000000000000000000000000000000000000000000000000000000000');
});

test('the permit\'s domain is the one Uniswap V2 computes (the live pair\'s DOMAIN_SEPARATOR, and `cast keccak` of its parts), and its digest is the one `cast keccak` makes', () => {
  T.configure({ keccak: keccak_256, chainId: 1 });
  assert.equal('0x' + T.domainSeparatorOf({ name: 'Uniswap V2', chainId: 1, token: PAIR }), LIVE_DOMAIN, 'what Ethereum answers for the pair');
  assert.notEqual('0x' + T.domainSeparatorOf({ name: 'Uniswap V2', chainId: 5, token: PAIR }), LIVE_DOMAIN, 'another chain, another domain');
  assert.notEqual('0x' + T.domainSeparatorOf({ name: 'Uniswap V2', chainId: 1, token: '0x' + '9'.repeat(40) }), LIVE_DOMAIN, 'another token, another domain');
  const typed = T.permitTyped({ name: 'Uniswap V2', chainId: 1, token: PAIR, owner: '0x' + '5a'.repeat(20), spender: '0x' + '2a'.repeat(20), value: 4_985_000_000n, nonce: 7n, deadline: 1_800_000_000n });
  // the typed data names exactly: who gives, who may take, how much, the nonce and the deadline
  assert.deepEqual(typed.message, { owner: '0x' + '5a'.repeat(20), spender: '0x' + '2a'.repeat(20), value: '4985000000', nonce: '7', deadline: '1800000000' });
  assert.deepEqual(typed.domain, { name: 'Uniswap V2', version: '1', chainId: 1, verifyingContract: PAIR });
  assert.equal(typed.primaryType, 'Permit'); assert.equal(typeString(typed.types, 'Permit'), 'Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)');
  // computed here by a second EIP-712, and by `cast keccak 0x1901<domain><struct>` (struct = `cast keccak $(cast abi-encode ...)`)
  assert.equal('0x' + digestOf(typed), '0xe9c373f6da8a6f1c813cca0eb210365fce3aa661df96017e7233957590c999ed');
});

test('a permit signature over that digest recovers to the owner (a throwaway key), so the typed data is the one a token takes from that account', async () => {
  T.configure({ keccak: keccak_256, chainId: 1 });
  const typed = T.permitTyped({ name: 'Uniswap V2', chainId: 1, token: PAIR, owner: ME, spender: ZAP, value: 4_985_000_000n, nonce: 0n, deadline: 1_800_000_000n });
  const d = digestOf(typed), sig = await signDigest(d);
  assert.equal(recoverOf(d, sig), ME);
  assert.notEqual(recoverOf(digestOf({ ...typed, message: { ...typed.message, value: '4985000001' } }), sig), ME, 'a signature for one amount is not one for another');
  const p2 = T.permit2Typed({ token: PAIR, amount: 4_985_000_000n, spender: ZAP, nonce: 9n, deadline: 1_800_000_000n });
  assert.equal(typeString(p2.types, 'PermitTransferFrom'), 'PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)');
  assert.deepEqual(p2.domain, { name: 'Permit2', chainId: 1, verifyingContract: PERMIT2 });
  assert.equal(recoverOf(digestOf(p2), await signDigest(digestOf(p2))), ME);
});

// ---- a fake chain and a fake leader ------------------------------------------------------------------------------------------------------------------
const ev = [];              // what happened, in order
const chain = { balance: 10_000n * PER, allow: {}, nonce: 0n, typehash: '6e71edae12b1b97f4d1f60370fef10105fa2faae0126114a169c64845d6126c9', domain: LIVE_DOMAIN, name: 'Uniswap V2', per: PER, fail: null };
const abiString = (s) => '0x' + word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const read = async (to, data) => {
  const t = lc(to), d = String(data).replace(/^0x/, ''), s = d.slice(0, 8);
  if (chain.fail) throw chain.fail;
  if (s === 'b5217bb4') return '0x' + word(6_113_617_363n) + word(6_070_104_696n);                  // pools(asset)
  if (s === 'a7c7a872') throw new Error('no such getter');                                          // MAX_FORCED_LEN: the wallet's own limit stands
  if (t === LPZAP && s === '33586de9') return '0x' + word(chain.per);                                // LP_PER_UNIT()
  if (t === PAIR && s === '70a08231') return '0x' + word(chain.balance);                             // balanceOf
  if (s === 'dd62ed3e') return '0x' + word(chain.allow['0x' + d.slice(8 + 64 + 24, 8 + 128)] || 0n);   // allowance(owner, spender)
  if (t === PAIR && s === '7ecebe00') return '0x' + word(chain.nonce);                               // nonces(owner)
  if (t === PAIR && s === '30adf81f') { if (!chain.typehash) throw new Error('execution reverted'); return '0x' + chain.typehash; }   // PERMIT_TYPEHASH()
  if (t === PAIR && s === '06fdde03') return abiString(chain.name);                                  // name()
  if (t === PAIR && s === '3644e515') return chain.domain;                                           // DOMAIN_SEPARATOR()
  throw new Error('unexpected read ' + s + ' of ' + to);
};
const node = async (url, init = {}) => {
  const path = String(url).replace(/^https:\/\/node\.test\/tide/, '');
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  if (path === '/fee') return ok({ feeTo: '0x' + '9'.repeat(40), height: 0, estimateSeconds: 300, assets: [{ asset: 1, name: 'x', least: '1000', leastFee: '1000', tip: '7', fee: '1008', depositFee: '1000', floor: '2', pool: '6113617363', shares: '6070104696', cap: '18446744073709551615' }] });
  if (path === '/state') return ok({ height: 0, deposits: 1, pending: 0, pools: [] });
  if (path === '/spend' && init.method === 'POST') { ev.push(['post-spend']); return ok({ id: 'ab'.repeat(32), status: 'queued' }); }
  if (path.startsWith('/receipt/')) return ok({ id: path.slice(9), status: 'queued' });
  return { ok: false, status: 404, json: async () => ({}) };
};
(globalThis.__tacitV2 ||= {}).routeFetch = node;
globalThis.__tacitV2.nodeUrl = 'https://node.test/tide';
const sentTx = [], signed = [];
const wallet = { shortAddress: () => 'beef', counters: () => [0n, 0], deposit: (terms, shares, value, fee, refund) => { ev.push(['prove']); return { depositShares: () => shares, depositAmount: () => value, body: () => Uint8Array.from({ length: 32 }, () => 0x22), payload: () => Uint8Array.from({ length: 600 }, (_, i) => (i === 64 ? 1 : 7)) }; } };
function configure(extra = {}) {
  T.configure({
    keccak: keccak_256, chainId: 1, pollMs: 1, owner: () => ME, read, readEach: async (to, data) => [await read(to, data), await read(to, data)],
    contracts: { chain: CHAIN, noCaps: true, zaps: { 1: ZAP }, payTokens: {}, lpZaps: { 1: LPZAP }, lpTokens: { 1: PAIR }, deadEnds: [ZAP, LPZAP, PAIR, PERMIT2, '0x' + '0'.repeat(40)], ...extra },
    sendTx: async (tx) => {
      const sel = String(tx.data).slice(2, 10);
      if (sel === '095ea7b3') { chain.allow[tx.to === PAIR ? '0x' + String(tx.data).slice(10 + 24, 10 + 64) : 'x'] = BigInt('0x' + String(tx.data).slice(10 + 64, 10 + 128)); }
      ev.push(['tx', sel === '095ea7b3' ? 'approve' : 'deposit']); sentTx.push(tx);
      return '0x' + 'ab'.repeat(32);
    },
    txStatus: async () => 'mined',
    signTypedData: async (typed, who) => { ev.push(['sign', typed.primaryType]); signed.push({ typed, who }); return signDigest(digestOf(typed)); },
  });
}
const reset = () => { ev.length = 0; sentTx.length = 0; signed.length = 0; store.clear(); Object.assign(chain, { balance: 10_000n * PER, allow: {}, nonce: 0n, typehash: '6e71edae12b1b97f4d1f60370fef10105fa2faae0126114a169c64845d6126c9', domain: LIVE_DOMAIN, name: 'Uniswap V2', per: PER, fail: null }); configure(); };
const stages = [];
const run = (units = 4985n, o = {}) => T.zapDeposit(wallet, 1, units, { timeoutMs: 1, confirm: (x) => { ev.push(['confirm']); stages.push(['confirm', x]); return true; }, onStage: (s, i) => { stages.push([s, i]); }, ...o, pay: { kind: 'lp', amount: units * PER, ...(o.pay || {}) } });
const order = () => ev.map((x) => x.join(':')).join(' > ');

test('tokenPermits: only a token that names the standard Permit typehash and the domain computed here is paid by permit', async () => {
  reset();
  assert.deepEqual(await T.tokenPermits(PAIR), { name: 'Uniswap V2' });
  chain.typehash = null; assert.equal(await T.tokenPermits(PAIR), null, 'no PERMIT_TYPEHASH(): the Precision LP');
  reset(); chain.typehash = '11'.repeat(32); assert.equal(await T.tokenPermits(PAIR), null, 'another typehash');
  reset(); chain.domain = '0x' + '77'.repeat(32); assert.equal(await T.tokenPermits(PAIR), null, 'a domain this page does not compute: the permit would fail on Ethereum');
  reset(); chain.name = 'Something Else'; assert.equal(await T.tokenPermits(PAIR), null, 'a name whose domain is not the one the token holds');
  reset(); chain.fail = new Error('http 503'); assert.equal(await T.tokenPermits(PAIR), null, 'unreadable: not trusted');
});

test('the way in is chosen from what Ethereum says: the zap\'s allowance, else the permit, else Permit2 when it already has the allowance, else one exact approval', async () => {
  reset();
  const need = 4985n * PER, permit = { name: 'Uniswap V2' };
  assert.equal(await T.lpVia(PAIR, LPZAP, ME, need, permit), 'permit');
  assert.equal(await T.lpVia(PAIR, LPZAP, ME, need, null), 'allowance');
  chain.allow[PERMIT2] = need; assert.equal(await T.lpVia(PAIR, LPZAP, ME, need, null), 'permit2'); assert.equal(await T.lpVia(PAIR, LPZAP, ME, need, permit), 'permit', 'a permit beats Permit2');
  chain.allow[PERMIT2] = need - 1n; assert.equal(await T.lpVia(PAIR, LPZAP, ME, need, null), 'allowance', 'an allowance a unit short is not enough');
  chain.allow[LPZAP] = need; assert.equal(await T.lpVia(PAIR, LPZAP, ME, need, permit), 'held', 'an allowance already there needs no signature');
});

test('a deposit of liquidity tokens by permit: asked, proved, signed once for exactly units x LP_PER_UNIT, announced, then one transaction to the zap; no approval is sent', async () => {
  reset(); stages.length = 0;
  const r = await run(4985n);
  assert.equal(order(), 'confirm > prove > sign:Permit > post-spend > tx:deposit', 'confirmed before anything is proved, the leader has the spend before the transaction goes out');
  const [{ typed, who }] = signed;
  assert.equal(lc(who), lc(ME));
  assert.deepEqual(typed.message, { owner: ME, spender: LPZAP, value: String(4985n * PER), nonce: '0', deadline: typed.message.deadline });
  assert.equal(typed.domain.verifyingContract, PAIR); assert.equal(typed.domain.name, 'Uniswap V2'); assert.equal('0x' + T.domainSeparatorOf({ name: typed.domain.name, chainId: 1, token: PAIR }), LIVE_DOMAIN);
  const d = digestOf(typed), [tx] = sentTx;
  assert.equal(lc(tx.to), LPZAP); assert.equal(tx.value, 0n);
  assert.ok(tx.data.startsWith('0x569b2607'), 'depositLpPermit');
  const body = tx.data.slice(2 + 8), deadline = BigInt('0x' + body.slice(5 * 64, 6 * 64)), v = Number(BigInt('0x' + body.slice(6 * 64, 7 * 64)));
  assert.equal(deadline, BigInt(typed.message.deadline)); assert.ok(deadline > BigInt(Math.floor(Date.now() / 1000)) && deadline <= BigInt(Math.floor(Date.now() / 1000) + 1805));
  const sig = '0x' + body.slice(7 * 64, 8 * 64) + body.slice(8 * 64, 9 * 64) + (v).toString(16);
  assert.equal(recoverOf(d, sig), ME, 'the signature in the calldata is the owner\'s over the typed data the wallet was asked to sign');
  assert.equal(BigInt('0x' + body.slice(2 * 64, 3 * 64)), 4985n, 'the deposit\'s amount, in units');
  const sign = stages.find((s) => s[0] === 'sign'); assert.equal(sign[1].via, 'permit'); assert.equal(sign[1].amount, String(4985n * PER)); assert.equal(lc(sign[1].spender), LPZAP);
  const confirm = stages.find((s) => s[0] === 'confirm')[1]; assert.equal(confirm.via, 'permit'); assert.equal(confirm.payAmount, String(4985n * PER));
  assert.ok(r.txHash);
});

test('with no permit and no Permit2 allowance the zap is approved for exactly units x LP_PER_UNIT first, then the deposit is sent; the approval is said before it is asked', async () => {
  reset(); stages.length = 0; chain.typehash = null;
  await run(1200n);
  assert.equal(order(), 'confirm > prove > tx:approve > post-spend > tx:deposit');
  const [approve, dep] = sentTx;
  assert.equal(lc(approve.to), PAIR); assert.ok(approve.data.startsWith('0x095ea7b3'));
  assert.equal('0x' + approve.data.slice(10 + 24, 10 + 64), LPZAP, 'the spender is the zap, never Permit2 nor anyone else');
  assert.equal(BigInt('0x' + approve.data.slice(10 + 64)), 1200n * PER, 'exactly the deposit\'s cost, never more');
  assert.ok(dep.data.startsWith('0xc3942fd8'), 'depositLp');
  const a = stages.find((s) => s[0] === 'approve' && s[1].step === 'wallet')[1]; assert.equal(a.amount, String(1200n * PER)); assert.equal(lc(a.spender), LPZAP);
});

test('with Permit2 already holding the allowance and no permit, one Permit2 signature for exactly the deposit\'s cost names the zap as the spender; no approval is sent', async () => {
  reset(); stages.length = 0; chain.typehash = null; chain.allow[PERMIT2] = 10n ** 30n;
  await run(3000n);
  assert.equal(order(), 'confirm > prove > sign:PermitTransferFrom > post-spend > tx:deposit');
  const [{ typed }] = signed;
  assert.deepEqual(typed.message.permitted, { token: PAIR, amount: String(3000n * PER) }); assert.equal(typed.message.spender, LPZAP);
  assert.equal(recoverOf(digestOf(typed), await signDigest(digestOf(typed))), ME);
  assert.ok(sentTx[0].data.startsWith('0xf6d9155c'), 'depositLpPermit2');
  assert.equal(stages.find((s) => s[0] === 'sign')[1].via, 'permit2');
});

test('an allowance that already covers the deposit means nothing to sign: one transaction', async () => {
  reset(); stages.length = 0; chain.allow[LPZAP] = 10n ** 30n;
  await run(2500n);
  assert.equal(order(), 'confirm > prove > post-spend > tx:deposit'); assert.equal(signed.length, 0);
  assert.ok(sentTx[0].data.startsWith('0xc3942fd8')); assert.equal(stages.find((s) => s[0] === 'confirm')[1].via, 'held');
});

test('refused before anything is proved, sent or signed: a wrong amount, too little held, no zap or token, a dead-end account, an unknown way, an unreadable chain', async () => {
  reset(); await assert.rejects(run(2000n, { pay: { amount: 2000n * PER + 1n } }), /does not match what this slot takes/); assert.deepEqual(ev, []);
  reset(); chain.per = 2n * PER; await assert.rejects(run(2000n), /does not match what this slot takes/, 'the zap\'s own LP_PER_UNIT is what counts'); assert.deepEqual(ev, []);
  reset(); chain.balance = 2000n * PER - 1n; await assert.rejects(run(2000n), /holds less of that liquidity token/); assert.deepEqual(ev, []);
  reset(); configure({ lpZaps: {} }); await assert.rejects(run(2000n), /takes no liquidity tokens here/); assert.deepEqual(ev, []);
  reset(); configure({ lpTokens: {} }); await assert.rejects(run(2000n), /liquidity token is not set/); assert.deepEqual(ev, []);
  reset(); await assert.rejects(run(0n, { pay: { amount: 5n } }), /less than one unit/); await assert.rejects(run(2000n, { pay: { amount: 0n } }), /Enter an amount/);
  await assert.rejects(run(1n << 64n), /too large/); assert.deepEqual(ev, []);
  for (const bad of [ZAP, LPZAP, PAIR, CHAIN, PERMIT2, '0x' + '0'.repeat(40)]) { reset(); T.configure({ owner: () => bad }); await assert.rejects(run(2000n), /cannot receive a refund from the pool/, bad); assert.deepEqual(ev, []); }
  reset(); await assert.rejects(run(2000n, { pay: { via: 'carrier-pigeon' } }), /cannot be paid that way/);
  reset(); chain.typehash = null; await assert.rejects(run(2000n, { pay: { via: 'permit' } }), /cannot be paid that way/, 'a permit is never signed for a token that would not take it'); assert.deepEqual(ev, []);
  reset(); chain.fail = new Error('http 503'); await assert.rejects(run(2000n)); assert.equal(sentTx.length, 0); assert.equal(signed.length, 0);
});

test('a cancelled confirmation, or a wallet that refuses to sign, leaves nothing sent and no approval standing', async () => {
  reset(); await assert.rejects(run(2000n, { confirm: async () => false }), /Cancelled/); assert.deepEqual(ev, []);
  reset(); T.configure({ signTypedData: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  await assert.rejects(run(2000n)); assert.equal(sentTx.length, 0, 'no transaction after a refused signature'); assert.ok(!ev.some((x) => x[0] === 'post-spend'), 'and the leader was told nothing');
  reset(); chain.typehash = null; chain.allow = {};
  T.configure({ sendTx: async (tx) => { sentTx.push(tx); if (String(tx.data).startsWith('0x095ea7b3')) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); return '0x' + 'ab'.repeat(32); } });
  await assert.rejects(run(2000n), /cancelled the approval/); assert.equal(sentTx.length, 1, 'only the approval was asked; nothing was deposited'); assert.ok(!ev.some((x) => x[0] === 'post-spend'));
});

test('what the page\'s own wallet hooks say, in their own plain words, reaches the reader: a wrong network is never turned into "could not send"', async () => {
  const wrong = () => Object.assign(new Error('Switch your wallet to Ethereum Mainnet, then try again. Nothing was sent.'), { said: true });
  reset(); T.configure({ signTypedData: async () => { throw wrong(); } });
  await assert.rejects(run(2000n), (e) => e.message === 'Switch your wallet to Ethereum Mainnet, then try again. Nothing was sent.'); assert.equal(sentTx.length, 0);
  reset(); T.configure({ sendTx: async () => { throw wrong(); } });
  await assert.rejects(run(2000n), (e) => e.message === 'Switch your wallet to Ethereum Mainnet, then try again. Nothing was sent.' && e.dropped === true);
  assert.ok(!ev.some((x) => x[0] === 'tx'), 'nothing reached Ethereum');
  // a raw wallet error still never reaches the reader as it is
  reset(); T.configure({ sendTx: async () => { throw new Error('{"code":-32603,"message":"Internal JSON-RPC error."}'); } });
  await assert.rejects(run(2000n), (e) => !e.dropped && /cannot tell whether the deposit was sent/.test(e.message) && !/[{}]|JSON|nothing was sent/i.test(e.message));
});

test('LP cancellations without a wallet code clear the saved spend unless submission is uncertain', async () => {
  const kept = () => JSON.parse(store.get('tacit-v2-pending:beef') || '[]').length;
  for (const message of ['Request rejected', 'Request was rejected', 'Transaction cancelled', 'Transaction declined', 'Cancelled in your wallet.',
    'User declined transaction', 'Transaction cancelled by user', 'Transaction canceled by the user',
    'Request rejected by user', 'Rejected by the user', 'Denied by user', 'Transaction declined by the user']) {
    reset(); T.configure({ sendTx: async () => { throw new Error(message); } });
    await assert.rejects(run(2000n), (e) => e.dropped === true && /cancelled the deposit/.test(e.message), message);
    assert.equal(kept(), 0, message);
  }
  reset(); T.configure({ sendTx: async () => { throw new Error('Request cancelled after timeout'); } });
  await assert.rejects(run(2000n), (e) => !e.dropped && /cannot tell whether/.test(e.message));
  assert.equal(kept(), 1);
});

test('LP provider cancellations are not evidence that the user refused the deposit', async () => {
  const kept = () => JSON.parse(store.get('tacit-v2-pending:beef') || '[]').length;
  for (const [message, code] of [
    ['User declined transaction after timeout'], ['Request rejected by user: connection closed'],
    ['context canceled', -32603], ['The operation was canceled.'], ['Request rejected by upstream node'],
    ['RPC request rejected: rate limit exceeded', -32005], ['Transaction was replaced: cancelled', 'TRANSACTION_REPLACED'],
    ['Request rejected', -32603], ['Transaction cancelled', '-32000'], ['Transaction declined', 'TRANSACTION_REPLACED'],
  ]) {
    reset(); T.configure({ sendTx: async () => { throw Object.assign(new Error(message), { code }); } });
    await assert.rejects(run(2000n), (e) => !e.dropped && /cannot tell whether/.test(e.message) && !/no funds moved/i.test(e.message), message);
    assert.equal(kept(), 1, message);
  }
  reset(); T.configure({ sendTx: async () => { throw Object.assign(new Error('User rejected the request.'), { code: -32603 }); } });
  await assert.rejects(run(2000n), (e) => e.dropped && /cancelled the deposit/.test(e.message));
  assert.equal(kept(), 0);
});

test('a wallet that times out or drops the connection may still send: the saved spend is kept and the reader is told to check, never that nothing was sent', async () => {
  const kept = () => JSON.parse(store.get('tacit-v2-pending:beef') || '[]').length;
  for (const err of [new Error('Request expired. Please try again.'), new Error('WalletConnect: connection closed'), new TypeError('Failed to fetch'), new Error('Unexpected provider response'), Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603 }), Object.assign(new Error('rpc timeout'), { code: -32603 })]) {
    reset(); T.configure({ sendTx: async () => { throw err; } });
    await assert.rejects(run(2000n), (e) => e.said === true && !e.dropped && /cannot tell whether the deposit was sent/.test(e.message) && !/nothing was sent/i.test(e.message), err.message);
    assert.equal(kept(), 1, err.message);
  }
  for (const err of [Object.assign(new Error('User rejected the request.'), { code: 4001 }), new Error('execution reverted: deadline expired'), new Error('insufficient funds for gas * price + value')]) {
    reset(); T.configure({ sendTx: async () => { throw err; } });
    await assert.rejects(run(2000n), (e) => e.dropped === true, err.message);
    assert.equal(kept(), 0, err.message);
  }
});

test('another account connected between the signature and the send does not pay for the first one\'s deposit', async () => {
  let account = ME;
  reset(); T.configure({ owner: () => account, signTypedData: async (typed) => { const sig = await signDigest(digestOf(typed)); account = '0x' + '77'.repeat(20); return sig; } });
  await assert.rejects(run(2000n), (e) => e.dropped === true && e.message === 'The connected account changed, so nothing was sent. Press Deposit again.');
  assert.equal(sentTx.length, 0);
  assert.equal(JSON.parse(store.get('tacit-v2-pending:beef') || '[]').length, 0);
});

test('a permit and a Permit2 transfer are signed for exactly units x the zap\'s LP_PER_UNIT, as LpDepositZap checks it: never the maximum, never one more, for every slot\'s unit', async () => {
  // LpDepositZap takes `amount * LP_PER_UNIT`; a permit for another value is swallowed there (try/catch) and the pull then reverts, so the value is the cost to the base unit
  const MAX = (1n << 256n) - 1n;
  for (const per of [1_000_000n, 10_000_000_000n, 100_000_000_000n]) {
    for (const units of [2000n, 4985n, 30_000_000n]) {
      for (const way of ['permit', 'permit2']) {
        reset(); stages.length = 0; chain.per = per; chain.balance = 10n ** 40n;
        if (way === 'permit2') { chain.typehash = null; chain.allow[PERMIT2] = 10n ** 40n; }
        await run(units, { pay: { amount: units * per } });
        const [{ typed }] = signed, cost = units * per, said = BigInt(way === 'permit' ? typed.message.value : typed.message.permitted.amount);
        assert.equal(said, cost, `${way} ${units} x ${per}`);
        assert.ok(said !== cost + 1n && said !== MAX && said !== cost - 1n);
        assert.equal(lc(typed.message.spender), LPZAP, 'the spender is the zap that takes it');
        if (way === 'permit') assert.equal(lc(typed.domain.verifyingContract), PAIR, 'the token is the LP token'); else assert.equal(lc(typed.message.permitted.token), PAIR);
        assert.equal(stages.find((s) => s[0] === 'sign')[1].amount, String(cost), 'and what the reader is told they sign is that amount');
        assert.equal(sentTx.length, 1, 'one transaction to the zap and no approval of anything else');
      }
    }
  }
});

test('every address LpDepositZap refuses as a refund (WETH, the SPX and PEPE tokens, the pair, the zaps, the chain, Permit2, the wrapper, zero) stops the page before it proves, signs or sends', async () => {
  const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', SPX = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', PEPE = '0x6982508145454ce325ddbe47a25d4ec3d2311933', WRAPPER = '0x0000004e95b6bd00d318551d91a879d0c0cd06e5';
  const ends = [WETH, SPX, PEPE, PAIR, ZAP, LPZAP, CHAIN, PERMIT2, WRAPPER, '0x' + '0'.repeat(40)];
  for (const bad of ends) {
    reset(); configure({ deadEnds: ends }); T.configure({ owner: () => bad });
    await assert.rejects(run(2000n), /cannot receive a refund from the pool/, bad); assert.deepEqual(ev, [], bad); assert.equal(signed.length + sentTx.length, 0);
  }
  reset(); configure({ deadEnds: ends }); await run(2000n); assert.equal(sentTx.length, 1, 'an ordinary account goes through');
});

test('a refusal by LpDepositZap is told as what it means, never as a pool rate that moved: a permit, Permit2 transfer or approval that does not fit the cost is "could not take your liquidity tokens"', async () => {
  const sig = (s) => hx(kec(utf8(s)).slice(0, 4));
  const SEL = { TransferFromFailed: sig('TransferFromFailed()'), BadRefund: sig('BadRefund()'), ShortArrival: sig('ShortArrival()'), BadAmount: sig('BadAmount()'), BadWrap: sig('BadWrap()'), BadAsset: sig('BadAsset(bytes32)') };
  assert.deepEqual(SEL, { TransferFromFailed: '7939f424', BadRefund: 'f7242ea2', ShortArrival: 'ce846e1f', BadAmount: '749b5939', BadWrap: '1aef8a01', BadAsset: '1b5580b2' }, 'the selectors are `cast sig`\'s');
  const asset = '00'.repeat(31) + '01';
  // the shapes real wallets and libraries give an estimate that reverted: the data on the error, nested in a JSON-RPC error, in an ethers message, in a viem cause, or named
  const shapes = (name) => {
    const data = '0x' + SEL[name] + (name === 'BadAsset' ? asset : '');
    return [
      Object.assign(new Error('execution reverted'), { data }),
      { code: -32603, message: 'Internal JSON-RPC error.', data: { code: 3, message: 'execution reverted', data } },
      new Error(`execution reverted (unknown custom error) (action="estimateGas", data="${data}", reason=null, transaction={ "to": "${LPZAP}" }, invocation=null, revert=null, code=CALL_EXCEPTION, version=6.13.0)`),
      Object.assign(new Error('The contract function "depositLpPermit" reverted with the following signature: ' + data), { cause: { name: 'ContractFunctionRevertedError', data } }),
      new Error(`execution reverted: ${name}()`),
      Object.assign(new Error('Internal JSON-RPC error.'), { error: { code: -32000, message: 'execution reverted', data: { originalError: { data } } } }),
    ];
  };
  const want = {
    TransferFromFailed: /could not take your liquidity tokens.*does not match what this deposit costs.*Nothing was sent\./,
    BadRefund: /cannot receive a refund from the pool.*Nothing was sent\./,
    ShortArrival: /fewer liquidity tokens (arrived|reached).*Nothing was sent\./i,
    BadAmount: /deposit is empty.*Nothing was sent\./,
    BadWrap: /did not take the deposit as expected.*Nothing was sent\./,
    BadAsset: /does not take that slot.*Nothing was sent\./,
  };
  for (const name of Object.keys(want)) for (const e of shapes(name)) {
    const text = T.sendFailureText(e, 1, 'lp');
    assert.match(text, want[name], `${name}: ${String(e.message || e.data)}`); assert.doesNotMatch(text, /pool rate|the cap|0x[0-9a-f]{8}|\{|JSON|revert/i, text);
  }
  // an unnamed revert on this path never blames a rate or a cap (an LP deposit has neither), and a cancel or a wrong network keep their own words
  const bare = T.sendFailureText(new Error('execution reverted'), 1, 'lp');
  assert.match(bare, /^Ethereum refused this deposit when your wallet checked it, so nothing moved\. Your liquidity tokens are still in your wallet\./); assert.doesNotMatch(bare, /pool rate|cap/);
  assert.equal(T.sendFailureText(Object.assign(new Error('User rejected the request.'), { code: 4001 }), 1, 'lp'), 'You cancelled the deposit in your wallet. No funds moved.');
  // the other zaps keep what they said (the Starfish beta page shares this wallet)
  assert.match(T.sendFailureText(new Error('execution reverted'), 1, ''), /pool rate or the cap may have just changed/);
  assert.match(T.sendFailureText(Object.assign(new Error('execution reverted'), { data: '0x' + SEL.TransferFromFailed }), 1, ''), /pool rate or the cap may have just changed/);
  // end to end: the wallet's estimate reverts with TransferFromFailed after the signature, so the leader's spend is dropped and the reader gets the plain sentence
  reset(); T.configure({ sendTx: async () => { throw { code: -32603, message: 'Internal JSON-RPC error.', data: { code: 3, message: 'execution reverted', data: '0x' + SEL.TransferFromFailed } }; } });
  await assert.rejects(run(2000n), (e) => e.said === true && e.dropped === true && want.TransferFromFailed.test(e.message) && !/pool rate|0x[0-9a-f]{8}|\{/.test(e.message));
});

test('a deposit too small for the fee names the fee in the slot\'s own decimals: a wrapped LP unit is 1e-12 LP, not 1e-8', async () => {
  reset();
  await assert.rejects(run(500n), (e) => /too small for the 0\.00001\d* ETH node fee\. Nothing was sent\./.test(e.message), 'an 18-decimal asset reads as before');
  reset(); T.configure({ assets: [{ id: 1, key: 'spxlp', symbol: 'SPX/ETH LP', decimals: 22 }] });
  await assert.rejects(run(500n), (e) => /too small for the 0\.000000001\d* SPX\/ETH LP node fee\. Nothing was sent\./.test(e.message), 'the wrapped slot names its fee in LP');
  assert.equal(sentTx.length + signed.length, 0, 'nothing sent or signed');
  T.configure({ assets: undefined });
});

test('a host can leave more room for the rate than 25 bps: by asset and pool, up to 50 unless it raises the most', async () => {
  const real = wallet.deposit; let asked = null;
  wallet.deposit = (...a) => { asked = a; return real(...a); };
  try {
    const seen = [];
    for (const [most, bps] of [[1000, 300n], [undefined, 50n]]) {
      reset(); configure(); T.configure({ depositRoomBps: (asset, chain) => { seen.push([asset, chain.pool > 0n, chain.shares > 0n]); return 300; }, depositRoomMax: most });
      await run(4985n);
      const [terms, shares, value] = asked;
      assert.equal(shares, terms.bought(value, bps), `most ${most}`);
    }
    assert.deepEqual(seen[0], [1, true, true]);
  } finally { wallet.deposit = real; T.configure({ depositRoomBps: undefined, depositRoomMax: undefined }); }
});

test('the Tide config names the LP zaps and tokens by slot, and a deposit with no LpDepositZap in the deployment is refused', () => {
  const src = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8');
  assert.match(src, /lpZaps: Object\.fromEntries/); assert.match(src, /lpTokens: Object\.fromEntries/);
  assert.match(src, /for \(const a of \[s\.zap, s\.pair, s\.pool, s\.token, s\.wrapper, s\.exitBoxes, s\.lpZap\]\)/, 'an LP zap is a dead end for every payout');
});
