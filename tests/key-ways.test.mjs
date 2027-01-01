// The ways into a Tacit wallet (dapp/key-ways.js) and the key saved under a passphrase (dapp/saved-key.js): what each way gives a page, that a wallet opened before
// opens only the key it opened then, that nothing is opened after a Cancel, and that a saved key survives being kept again under more rounds.
//
// Run: node --import ./tests/register-site-loader.mjs tests/key-ways.test.mjs
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.window = globalThis;
globalThis.isSecureContext = true;
globalThis.PublicKeyCredential = class {};
Object.defineProperty(globalThis, 'location', { value: { hostname: 'localhost' }, configurable: true });

const { secp, sha256, hmac, bytesToHex, hexToBytes } = await import('/vendor/tacit-deps.min.js');
secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const { makeKeyWays, publicPart } = await import('/key-ways.js?cb=t');
const { savedKey, openSaved } = await import('/saved-key.js?cb=t');
const { encryptPrivkey, decryptPrivkey } = await import('/recover/core.js?cb=t');
const { loadPrfMap } = await import('/prf-wallet.js');

let n = 0;
const check = async (name, run) => { store.clear(); await run(); n++; console.log(`ok ${n} ${name}`); };
const key = (seed) => { const p = sha256(new TextEncoder().encode(seed)); return { bytes: p, priv: bytesToHex(p), pub: bytesToHex(secp.getPublicKey(p, true)) }; };
const A = key('a'), B = key('b');
const ETH = 'aa'.repeat(20);
const evmWith = (more = {}) => { const asked = []; return { asked, deriveIdentity: async (o) => { asked.push(o); return { priv: A.priv, pubHex: A.pub, address: ETH, provider: {}, ...more }; } }; };
const rejects = async (p, re, more = {}) => { let e; await assert.rejects(p, (x) => { e = x; return re.test(x.message); }); for (const k in more) assert.deepEqual(e[k], more[k]); return e; };

await check('an Ethereum wallet gives the key and how it was opened', async () => {
  const evm = evmWith(), ways = makeKeyWays({ evm }), ac = new AbortController(), pick = () => 'x';
  const k = await ways.eth(undefined, { pick, uuid: 'u', signal: ac.signal });
  assert.deepEqual(k, { mode: 'eth', priv: A.priv, pubHex: A.pub, address: '0x' + ETH });
  assert.deepEqual(publicPart(k), { mode: 'eth', pubHex: A.pub, address: '0x' + ETH });
  assert.equal(evm.asked[0].follow, true); assert.equal(evm.asked[0].uuid, 'u'); assert.equal(evm.asked[0].pick, pick); assert.equal(evm.asked[0].expect, undefined);
  await ways.eth({ address: '0x' + ETH, pubHex: '0x' + A.pub });
  assert.equal(evm.asked[1].expect, '0x' + ETH); assert.equal(evm.asked[1].follow, false);
});
await check('a wallet opened before opens only the key it opened then', async () => {
  await rejects(makeKeyWays({ evm: evmWith() }).eth({ address: '0x' + ETH, pubHex: B.pub }), /different Tacit wallet/, { said: true });
});
await check('a signature that comes after a Cancel opens nothing', async () => {
  const ac = new AbortController(), evm = { deriveIdentity: async () => { ac.abort(); return { priv: A.priv, pubHex: A.pub, address: ETH }; } };
  await rejects(makeKeyWays({ evm }).eth(undefined, { signal: ac.signal }), /Cancelled/, { code: 4001, unlockCancelled: true });
});
await check('a typed key is checked, and is never part of the record', async () => {
  const ways = makeKeyWays({ evm: evmWith() });
  const k = await ways.key(`  0x${A.priv.toUpperCase()} `);
  assert.deepEqual(k, { mode: 'key', priv: A.priv, pubHex: A.pub }); assert.deepEqual(publicPart(k), { mode: 'key', pubHex: A.pub });
  await rejects(ways.key('12'), /64 characters/); await rejects(ways.key('g'.repeat(64)), /64 characters/);
  await rejects(ways.key('0'.repeat(64)), /not a valid/); await rejects(ways.key('f'.repeat(64)), /not a valid/); await rejects(ways.key(), /64 characters/);
});

// ── passkeys: an authenticator whose PRF output is its own secret over the salt ──
function authenticator({ secret = 'phone', synced = true, second = true } = {}) {
  const made = [], asked = [], out = (salt) => sha256(Uint8Array.of(...new TextEncoder().encode(secret), ...new Uint8Array(salt.buffer ?? salt))).buffer;
  const data = () => { const d = new Uint8Array(37); d[32] = synced ? 0x18 : 0; return d.buffer; };
  const results = (x) => ({ first: out(x.first), ...(x.second && second ? { second: out(x.second) } : {}) });
  const a = { made, asked, after: null, credentials: {
    create: async ({ publicKey }) => { asked.push('create'); made.push(publicKey.user.name); const r = { rawId: new Uint8Array([7, made.length]).buffer, response: { getAuthenticatorData: data }, getClientExtensionResults: () => ({ prf: { enabled: true, results: results(publicKey.extensions.prf.eval) } }) }; a.after?.(); return r; },
    get: async ({ publicKey }) => { asked.push('get'); const id = publicKey.allowCredentials[0]?.id || new Uint8Array([7, 1]); const r = { rawId: new Uint8Array(id).buffer, response: { authenticatorData: data() }, getClientExtensionResults: () => ({ prf: { results: results(publicKey.extensions.prf.eval) } }) }; a.after?.(); return r; },
  } };
  Object.defineProperty(globalThis, 'navigator', { value: { credentials: a.credentials }, configurable: true });
  return a;
}
await check('a new passkey makes a wallet with one prompt, and the same passkey opens it again', async () => {
  const a = authenticator(), ways = makeKeyWays({ evm: evmWith() });
  const k = await ways.newPasskey();
  assert.equal(k.mode, 'passkey'); assert.equal(k.label, 'Tacit'); assert.equal(k.backedUp, true); assert.equal(k.v2Root, undefined); assert.deepEqual(a.asked, ['create']);
  assert.equal(bytesToHex(secp.getPublicKey(hexToBytes(k.priv), true)), k.pubHex); assert.equal(loadPrfMap().Tacit.pubkey, k.pubHex);
  const again = await ways.passkey(publicPart(k)); assert.equal(again.priv, k.priv); assert.equal(again.label, 'Tacit');
  const found = await ways.passkey(); assert.equal(found.priv, k.priv); assert.equal(found.label, 'Tacit');
  assert.equal((await ways.newPasskey()).label, 'Tacit 2');
});
await check('a passkey kept on one device only says so, and the v2 root is given only to a page that asks', async () => {
  authenticator({ synced: false });
  assert.equal((await makeKeyWays({ evm: evmWith() }).newPasskey({}, { root: true })).backedUp, false);
  store.clear(); authenticator();
  const ways = makeKeyWays({ evm: evmWith() }), k = await ways.newPasskey({}, { root: true });
  assert.equal(k.v2Root.length, 32); assert.ok(k.v2Root.some((x) => x)); assert.equal(publicPart(k).v2Root, undefined);
  assert.equal((await ways.passkey(publicPart(k))).v2Root, undefined);
});
await check('a passkey touched after a Cancel opens nothing and is not remembered; another passkey is refused', async () => {
  const a = authenticator(), ways = makeKeyWays({ evm: evmWith() }), ac = new AbortController();
  a.after = () => ac.abort();
  await rejects(ways.newPasskey({}, { signal: ac.signal }), /Cancelled/, { code: 4001 }); assert.deepEqual(loadPrfMap(), {});
  a.after = null;
  await rejects(ways.passkey({ credentialId: 'BwE', label: 'Tacit', pubHex: B.pub }), /different Tacit wallet/); assert.deepEqual(loadPrfMap(), {});
  delete globalThis.PublicKeyCredential;
  await rejects(ways.passkey(), /supports them/); await rejects(ways.newPasskey(), /supports them/);
  globalThis.PublicKeyCredential = class {};
});

// ── the key saved in this browser ──
const SLOT = 'tacit-wallet-v1:mainnet', PASS = 'correct horse battery';
const kept = await encryptPrivkey(hexToBytes(A.priv), PASS);
await check('a key kept by the classic app or the recovery page opens with its passphrase', async () => {
  assert.equal(savedKey(), null);
  store.set(SLOT, kept);
  assert.deepEqual(savedKey(), { pubHex: A.pub, address: null });
  assert.deepEqual(await openSaved(null, PASS), { priv: A.priv, pubHex: A.pub });
  await rejects(openSaved(null, PASS + ' '), /did not open/, { wrong: true, said: true });
  await rejects(openSaved('bc1qother', PASS), /No Tacit key is saved/);
  assert.equal(store.get(SLOT), kept);
});
await check('a slot in another form is not offered', async () => {
  for (const raw of [A.priv, '{}', 'null', '{"v":2,"kdf":"pbkdf2","ct":"00","pub":"' + A.pub + '"}', '{"v":1,"kdf":"pbkdf2","ct":"00","pub":"zz"}', '[1]']) { store.set(SLOT, raw); assert.equal(savedKey(), null, raw); }
});
await check('the passphrase is asked again until it opens, and stopping opens nothing', async () => {
  store.set(SLOT, kept);
  const ways = makeKeyWays({ evm: evmWith() }), errors = [], words = ['wrong', PASS];
  const k = await ways.local({ pubHex: A.pub }, { askPass: async ({ error }) => { errors.push(error); return words.shift(); } });
  assert.deepEqual(k, { mode: 'local', priv: A.priv, pubHex: A.pub }); assert.equal(errors[0], ''); assert.match(errors[1], /did not open/);
  await rejects(ways.local({ pubHex: A.pub }, { askPass: async () => null }), /Cancelled/, { code: 4001 });
  const ac = new AbortController();
  await rejects(ways.local(undefined, { signal: ac.signal, askPass: async () => { ac.abort(); return PASS; } }), /Cancelled/);
  await rejects(ways.local({ pubHex: B.pub }, { askPass: async () => PASS }), /different Tacit wallet/);
  store.clear(); await rejects(ways.local({ pubHex: A.pub }, { askPass: async () => PASS }), /no longer saved/);
});
await check('a key made for a Bitcoin account opens from its own slot, with the account that funds it', async () => {
  const ext = { provider: 'unisat', address: 'bc1qFund', network: 'mainnet' };
  store.set('tacit-wallet-v1:mainnet:by:bc1qfund', kept);
  const k = await makeKeyWays({ evm: evmWith() }).ext({ mode: 'ext', address: 'bc1qFund', pubHex: A.pub, ext }, { askPass: async () => PASS });
  assert.deepEqual(k, { mode: 'ext', priv: A.priv, pubHex: A.pub, address: 'bc1qFund', ext });
});
async function weakly(rounds) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(PASS), 'PBKDF2', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: rounds, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, hexToBytes(A.priv)));
  return JSON.stringify({ v: 1, kdf: 'pbkdf2', iter: rounds, salt: bytesToHex(salt), iv: bytesToHex(iv), ct: bytesToHex(ct), pub: A.pub });
}
const until = async (f) => { for (let i = 0; i < 1500 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };
await check('a key kept under fewer rounds is kept again under more, and opens in the recovery page too', async () => {
  const weak = await weakly(100_000); store.set(SLOT, weak);
  assert.equal((await openSaved(null, PASS)).priv, A.priv);
  await until(() => store.get(SLOT) !== weak);
  const now = JSON.parse(store.get(SLOT)); assert.equal(now.iter, 600_000); assert.equal(now.pub, A.pub);
  assert.equal(bytesToHex(await decryptPrivkey(store.get(SLOT), PASS)), A.priv); assert.equal((await openSaved(null, PASS)).priv, A.priv);
});
await check('a slot another tab wrote meanwhile is left as it is', async () => {
  const weak = await weakly(100_000); store.set(SLOT, weak);
  await openSaved(null, PASS);
  store.set(SLOT, kept);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(store.get(SLOT), kept);
});

// ── a Bitcoin wallet that never signs the same way twice ──
await check('such a wallet is refused, unless a key was saved for its account, which then opens', async () => {
  const pub = B.pub, addr = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
  let i = 0;
  const { ripemd160, bech32 } = await import('/vendor/tacit-deps.min.js');
  const own = bech32.encode('bc', [0, ...bech32.toWords(ripemd160(sha256(hexToBytes(pub))))]);
  assert.notEqual(own, addr);
  globalThis.unisat = { getAccounts: async () => [own], requestAccounts: async () => [own], getPublicKey: async () => pub,
    signMessage: async () => { const d = new Uint8Array(70).fill(++i); return Buffer.from(Uint8Array.of(2, 70, ...d, 33, ...hexToBytes(pub))).toString('base64'); } };
  const ways = makeKeyWays({ evm: evmWith() });
  const e = await rejects(ways.btc(undefined, { askPass: async () => PASS }), /signs differently each time/);
  assert.equal(e.sender.address, own); assert.equal(e.sender.provider, 'unisat'); assert.equal(e.sender.network, 'mainnet');
  store.set(`tacit-wallet-v1:mainnet:by:${own}`, kept);
  const k = await ways.btc(undefined, { askPass: async () => PASS });
  assert.equal(k.mode, 'ext'); assert.equal(k.priv, A.priv); assert.equal(k.address, own); assert.equal(k.ext.provider, 'unisat');
  await rejects(ways.btc(undefined, {}), /signs differently each time/);
  delete globalThis.unisat;
});
await check('a Bitcoin wallet pressed by name opens the key saved here for its account, and the one on record when there is one', async () => {
  const priv = sha256(new TextEncoder().encode('payer')), pub = bytesToHex(secp.getPublicKey(priv, true)); let signed = 0;
  const { ripemd160, bech32 } = await import('/vendor/tacit-deps.min.js');
  const own = bech32.encode('bc', [0, ...bech32.toWords(ripemd160(sha256(hexToBytes(pub))))]);
  globalThis.unisat = { getAccounts: async () => [own], requestAccounts: async () => [own], getPublicKey: async () => pub,
    signMessage: async () => { signed++; return Buffer.from(Uint8Array.of(2, 70, ...new Uint8Array(70).fill(5), 33, ...hexToBytes(pub))).toString('base64'); } };
  const ways = makeKeyWays({ evm: evmWith() }), askPass = async () => PASS;
  store.set(`tacit-wallet-v1:mainnet:by:${own}`, kept);
  const k = await ways.btc(undefined, { wallet: 'unisat', askPass });
  assert.deepEqual([k.mode, k.priv, k.address, k.ext.provider, signed], ['ext', A.priv, own, 'unisat', 0]);
  await rejects(ways.btc(undefined, { wallet: 'unisat', askPass: async () => null }), /Cancelled/, { code: 4001 }); assert.equal(signed, 0);
  store.clear(); const made = await ways.btc(undefined, { wallet: 'unisat', askPass }); assert.equal(made.mode, 'btc'); assert.equal(signed, 2);
  store.set('tacit-trade-id-v1', JSON.stringify(publicPart(made))); store.set(`tacit-wallet-v1:mainnet:by:${own}`, kept);
  assert.equal((await ways.btc(undefined, { wallet: 'unisat', askPass })).priv, made.priv); assert.equal(signed, 3);
  delete globalThis.unisat;
});
console.log(`\n${n} checks passed`);
