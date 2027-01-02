// The Bitcoin wallet sign-in (dapp/btc-login.js) against wallets that really sign: UniSat, Xverse and Leather as their providers answer, with BIP-137 and BIP-322
// signatures from real keys. What is checked: the key is the hash of the signature, how many prompts a person sees, that a refusal is one, that a signature from
// another account or another key opens nothing, and that the records other pages keep still open the wallet they name.
//
// Run: node tests/btc-login.test.mjs
import assert from 'node:assert/strict';
import { secp, sha256, ripemd160, hmac, bech32, base58, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { prfBytesToScalar } from '../dapp/prf-wallet.js';
import { identityMessage } from '../dapp/identity-message.js';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.window = globalThis;
const { btcWallets, openWithBtc, btcSender } = await import('../dapp/btc-login.js');
const { btcRecords } = await import('../dapp/tacit-wallet-known.js');

const TEXT = identityMessage({ netName: 'mainnet' });
const XVERSE = 'XverseProviders.BitcoinProvider', LAST = 'sats-connect_defaultProvider', CLASSIC = 'tacit-btc-identity:mainnet';
const b64 = (u) => Buffer.from(u).toString('base64');
const h160 = (u) => ripemd160(sha256(u));
const b58 = (v, h) => { const p = Uint8Array.of(v, ...h); return base58.encode(Uint8Array.of(...p, ...sha256(sha256(p)).slice(0, 4))); };
const person = (seed) => {
  const priv = sha256(new TextEncoder().encode(seed)), pub = secp.getPublicKey(priv, true), h = h160(pub);
  return { priv, pub, pubHex: bytesToHex(pub), segwit: bech32.encode('bc', [0, ...bech32.toWords(h)]), test: bech32.encode('tb', [0, ...bech32.toWords(h)]), nested: b58(5, h160(Uint8Array.of(0, 20, ...h))), legacy: b58(0, h) };
};
const A = person('a'), B = person('b');
const magic = (t) => { const m = new TextEncoder().encode(t); return sha256(sha256(Uint8Array.of(...new TextEncoder().encode('\x18Bitcoin Signed Message:\n'), ...(m.length < 253 ? [m.length] : [253, m.length & 255, m.length >> 8]), ...m))); };
const ecdsa = (who, t, base = 39) => { const s = secp.sign(magic(t), who.priv, { lowS: true }); return Uint8Array.of(base + s.recovery, ...s.toCompactRawBytes()); };
const int = (b) => { let i = 0; while (i < 31 && !b[i]) i++; const v = b.slice(i); return v[0] & 0x80 ? [2, v.length + 1, 0, ...v] : [2, v.length, ...v]; };
const der = (c) => { const b = [...int(c.slice(0, 32)), ...int(c.slice(32))]; return [0x30, b.length, ...b]; };
const bip322 = (who, t) => { const d = der(secp.sign(sha256(new TextEncoder().encode('322' + t)), who.priv, { lowS: true }).toCompactRawBytes()); return Uint8Array.of(2, d.length + 1, ...d, 1, 33, ...who.pub); };
const keyFrom = (sig) => { const k = prfBytesToScalar(sha256(sig)); return { priv: bytesToHex(k), pub: bytesToHex(secp.getPublicKey(k, true)) }; };

// ── wallets ── `log` holds what a person is shown, in order
let log = [];
const reject = () => Object.assign(new Error('User rejected the request.'), { code: 4001 });
function unisat(who, { connected = false, sign = null, addr = who.segwit, signAs = who } = {}) {
  const on = {}, w = {
    acct: addr, connected,
    getAccounts: async () => (w.connected ? [w.acct] : []),
    requestAccounts: async () => { log.push('connect'); w.connected = true; return [w.acct]; },
    getPublicKey: async () => who.pubHex,
    signMessage: async (t, type) => { log.push('sign:' + type); if (sign) { const r = await sign(t, type, log.filter((x) => x.startsWith('sign')).length); if (r !== undefined) return r; } return b64(type === 'ecdsa' ? ecdsa(signAs, t) : bip322(signAs, t)); },
    on: (e, f) => { on[e] = f; }, removeListener: (e, f) => { if (on[e] === f) delete on[e]; },
    move: (a) => { w.acct = a; on.accountsChanged?.([a]); }, listening: () => !!on.accountsChanged,
  };
  return w;
}
const rpc = (result) => ({ jsonrpc: '2.0', id: '1', result }), bad = (code, message) => ({ jsonrpc: '2.0', id: '1', error: { code, message } });
function xverse(who, { connected = false, sign = null, addr = who.nested, old = false } = {}) {
  const w = { connected, methods: [] };
  const accounts = [{ address: 'bc1pordinals', publicKey: who.pubHex.slice(2), purpose: 'ordinals', addressType: 'p2tr' }, { address: addr, publicKey: who.pubHex, purpose: 'payment', addressType: 'p2sh' }];
  w.request = async (method, params) => {
    w.methods.push(method);
    if (method === 'wallet_getAccount') return old ? bad(-32601, 'Method not found') : w.connected ? rpc({ id: 'x', walletType: 'software', addresses: accounts }) : bad(-32002, 'Access denied.');
    if (method === 'getAccounts') { if (!w.connected) log.push('connect'); w.connected = true; return rpc(accounts); }
    if (method === 'signMessage') {
      if (!w.connected) return bad(-32002, 'Access denied.');
      log.push('sign:' + params.protocol); assert.equal(params.address, addr);
      if (sign) { const r = await sign(params); if (r !== undefined) return r; }
      return rpc({ address: addr, messageHash: '', protocol: params.protocol, signature: b64(params.protocol === 'ECDSA' ? ecdsa(who, params.message, 35) : bip322(who, params.message)) });
    }
    return bad(-32601, 'Method not found');
  };
  return w;
}
function leather(who, { connected = false, vault = false } = {}) {
  const w = { connected, who };
  w.request = async (method, params) => {
    const no = (code, message) => { throw bad(code, message); };
    if (method === 'getAddresses') { log.push('connect'); w.connected = true; return rpc({ addresses: vault ? [{ symbol: 'BTC', type: 'p2wsh', address: 'bc1qvault' }] : [{ symbol: 'BTC', type: 'p2tr', address: 'bc1ptap', publicKey: w.who.pubHex }, { symbol: 'BTC', type: 'p2wpkh', address: w.who.segwit, publicKey: w.who.pubHex }, { symbol: 'STX', address: 'SP1' }] }); }
    if (method === 'signMessage') {
      if (!w.connected) no(16, 'Wallet no longer available. Reconnect the app to an available wallet.');
      assert.equal(params.paymentType, 'p2wpkh'); log.push('sign:bip322');
      return rpc({ address: w.who.segwit, message: params.message, signature: b64(bip322(w.who, params.message)) });
    }
    return no(-32601, '"' + method + '" is not supported');
  };
  return w;
}
function wear({ uni, xv, lea, more } = {}) {
  log = []; store.clear();
  for (const k of ['unisat', 'unisat_wallet', 'XverseProviders', 'BitcoinProvider', 'LeatherProvider', 'btc_providers', 'Odd']) delete globalThis[k];
  if (uni) globalThis.unisat = uni;
  if (xv) globalThis.XverseProviders = { BitcoinProvider: xv };
  if (lea) globalThis.LeatherProvider = lea;
  Object.assign(globalThis, more || {});
}
const record = (o) => ({ mode: 'btc', pubHex: o.pubHex, address: o.address, btc: o.btc });
const pressed = (more) => openWithBtc({ wallet: 'unisat', records: btcRecords, ...more });       // a wallet pressed by its own name
const steps = () => { const s = []; return { s, onStep: (x, i) => s.push(i?.of ? `${x}/${i.of}` : x) }; };
let n = 0;
async function check(name, run) { await run(); n++; console.log('  ok  ' + name); }
const refused = (e) => e.code === 4001 && e.unlockCancelled === true;

await check('UniSat, new here: connect, two signatures, the key is the hash of the signature', async () => {
  wear({ uni: unisat(A) });
  const st = steps(), o = await openWithBtc({ onStep: st.onStep }), k = keyFrom(ecdsa(A, TEXT));
  assert.deepEqual(log, ['connect', 'sign:ecdsa', 'sign:ecdsa']);
  assert.equal(o.priv, k.priv); assert.equal(o.pubHex, k.pub); assert.equal(o.address, A.segwit);
  assert.deepEqual(o.btc, { address: A.segwit, provider: 'unisat', btcPubkey: A.pubHex, tacitPubkey: k.pub, kind: 'ecdsa' });
  assert.deepEqual(st.s, ['account', 'connect', 'sign/2', 'confirm/2']);
  assert.equal(store.has(LAST), false);
});
await check('UniSat, opened before: one signature, the same key, no connect prompt', async () => {
  wear({ uni: unisat(A) }); const o = await openWithBtc();
  wear({ uni: unisat(A, { connected: true }) }); const again = await openWithBtc({ known: record(o) });
  assert.deepEqual(log, ['sign:ecdsa']); assert.deepEqual(again, o);
});
await check('a refusal is a refusal: no second prompt of another kind', async () => {
  for (const uni of [unisat(A, { connected: true, sign: () => { throw reject(); } })]) { wear({ uni }); await assert.rejects(openWithBtc(), refused); assert.deepEqual(log, ['sign:ecdsa']); }
  wear({ xv: xverse(A, { connected: true, sign: () => bad(-32000, 'User rejected request to sign a message') }) });
  await assert.rejects(openWithBtc(), refused); assert.deepEqual(log, ['sign:ECDSA']);
});
await check('refusing the second signature opens nothing', async () => {
  wear({ uni: unisat(A, { connected: true, sign: (t, k, i) => { if (i === 2) throw reject(); } }) });
  await assert.rejects(openWithBtc(), refused);
});
await check('a wallet that signs differently each time is refused, and says what to use', async () => {
  wear({ uni: unisat(A, { connected: true, sign: (t, k, i) => b64(ecdsa(A, t + (i > 1 ? '' : ' '))) }) });
  // (the first signature is of another text, so it does not even show this account)
  await assert.rejects(openWithBtc(), /another account/);
  wear({ uni: unisat(A, { connected: true, sign: (t, k, i) => { const s = ecdsa(A, t); if (i > 1) s[40] ^= 1; return b64(s); } }) });
  await assert.rejects(openWithBtc(), (e) => e._btcNonDeterministic === true && /passkey/.test(e.message));
});
await check('a wallet without ECDSA signs by BIP-322, and the record says so', async () => {
  wear({ xv: xverse(A, { connected: true, sign: (p) => (p.protocol === 'ECDSA' ? bad(-32602, 'Invalid parameters') : undefined) }) });
  const o = await openWithBtc();
  assert.deepEqual(log, ['sign:ECDSA', 'sign:BIP322', 'sign:BIP322']); assert.equal(o.btc.kind, 'bip322'); assert.equal(o.priv, keyFrom(bip322(A, TEXT)).priv);
  log = []; const again = await openWithBtc({ known: record(o) });
  assert.deepEqual(log, ['sign:BIP322']); assert.equal(again.priv, o.priv);
});
await check('any other error stops, in the wallet’s words, with no second prompt', async () => {
  wear({ xv: xverse(A, { connected: true, sign: () => bad(-32603, 'Wallet is locked') }) });
  await assert.rejects(openWithBtc(), (e) => e.message === 'Xverse: Wallet is locked'); assert.deepEqual(log, ['sign:ECDSA']);
  wear({ uni: unisat(A, { connected: true, sign: () => { throw new Error('there is a pending request, please request after it resolved'); } }) });
  await assert.rejects(openWithBtc(), /already has a request open/);
  wear({ xv: xverse(A, { connected: true, sign: () => ({ odd: { deep: 1 } }) }) });
  await assert.rejects(openWithBtc(), (e) => !/[{}]/.test(e.message));
});
await check('UniSat moved to another account between the two prompts: the second is never asked', async () => {
  const uni = unisat(A, { connected: true, sign: () => { uni.acct = B.segwit; } });
  wear({ uni }); await assert.rejects(openWithBtc(), /Nothing was signed/); assert.deepEqual(log, ['sign:ecdsa']);
});
await check('a signature from another account opens nothing', async () => {
  wear({ uni: unisat(A, { connected: true, signAs: B }) });
  await assert.rejects(openWithBtc(), /another account/); assert.deepEqual(log, ['sign:ecdsa']);
  const lea = leather(A, { connected: true }); wear({ lea });
  const o = await openWithBtc(); lea.who = B; log = [];
  await assert.rejects(openWithBtc({ known: record(o) }), /another account/);
});
await check('every address kind a payment account can have is recognised', async () => {
  for (const addr of [A.segwit, A.nested, A.legacy]) { const uni = unisat(A, { connected: true, addr }); uni.getPublicKey = async () => null; wear({ uni }); assert.equal((await openWithBtc()).address, addr); }
});
await check('Xverse, new here: one connect and two signatures; opened before: one signature', async () => {
  const xv = xverse(A); wear({ xv });
  const o = await openWithBtc(), k = keyFrom(ecdsa(A, TEXT, 35));
  assert.deepEqual(log, ['connect', 'sign:ECDSA', 'sign:ECDSA']); assert.equal(o.priv, k.priv); assert.equal(o.address, A.nested);
  assert.deepEqual(o.btc, { address: A.nested, provider: 'sats-connect', providerId: XVERSE, btcPubkey: A.pubHex, tacitPubkey: k.pub, kind: 'ecdsa' });
  assert.equal(store.get(LAST), XVERSE);
  log = []; assert.equal((await openWithBtc({ known: record(o) })).priv, o.priv); assert.deepEqual(log, ['sign:ECDSA']);
});
await check('an Xverse without the quiet account read connects the older way', async () => {
  wear({ xv: xverse(A, { old: true }) }); await openWithBtc(); assert.deepEqual(log, ['connect', 'sign:ECDSA', 'sign:ECDSA']);
});
await check('Xverse on another account is told apart before anything is signed', async () => {
  wear({ xv: xverse(A, { connected: true }) }); const o = await openWithBtc();
  wear({ xv: xverse(B, { connected: true }) }); await assert.rejects(openWithBtc({ known: record(o) }), /Switch Xverse to/); assert.deepEqual(log, []);
});
await check('Leather, new here: one connect, two signatures; opened before: one signature and no connect', async () => {
  const lea = leather(A); wear({ lea });
  const o = await openWithBtc(); assert.deepEqual(log, ['connect', 'sign:bip322', 'sign:bip322']);
  assert.equal(o.address, A.segwit); assert.equal(o.priv, keyFrom(bip322(A, TEXT)).priv); assert.equal(o.btc.providerId, 'LeatherProvider'); assert.equal(store.has(LAST), false);
  log = []; assert.equal((await openWithBtc({ known: record(o) })).priv, o.priv); assert.deepEqual(log, ['sign:bip322']);
  lea.connected = false; log = []; assert.equal((await openWithBtc({ known: record(o) })).priv, o.priv); assert.deepEqual(log, ['connect', 'sign:bip322']);
});
await check('a Leather vault is turned away in words', async () => {
  wear({ lea: leather(A, { vault: true }) }); await assert.rejects(openWithBtc(), /Choose another account in Leather/);
});
await check('a record that kept only the key and the address still opens with one signature', async () => {
  wear({ uni: unisat(A, { connected: true }) }); const o = await openWithBtc(); log = [];
  assert.equal((await openWithBtc({ known: { mode: 'btc', pubHex: o.pubHex, address: o.address } })).priv, o.priv); assert.deepEqual(log, ['sign:ecdsa']);
});
await check('a wallet that gives another key than before opens nothing', async () => {
  wear({ uni: unisat(A, { connected: true }) }); const o = await openWithBtc();
  const known = { ...record(o), pubHex: B.pubHex, btc: { ...o.btc, tacitPubkey: B.pubHex } }; log = [];
  await assert.rejects(openWithBtc({ known }), (e) => e.recover === true && /funds are safe/.test(e.message)); assert.deepEqual(log, ['sign:ecdsa']);
});
await check('tacit.js’s own record of the account counts as opened before', async () => {
  wear({ uni: unisat(A, { connected: true }) }); const o = await openWithBtc();
  wear({ uni: unisat(A, { connected: true }) }); store.set(CLASSIC, JSON.stringify(o.btc));
  assert.equal((await pressed()).priv, o.priv); assert.deepEqual(log, ['sign:ecdsa']);
  store.set(CLASSIC, JSON.stringify({ ...o.btc, tacitPubkey: B.pubHex })); await assert.rejects(pressed(), (e) => e.recover === true);
});
await check('UniSat opened through sats-connect keeps the BIP-322 signature that made its key', async () => {
  const sig = bip322(A, TEXT), k = keyFrom(sig), known = { mode: 'btc', pubHex: k.pub, address: A.segwit, btc: { address: A.segwit, provider: 'sats-connect', btcPubkey: A.pubHex, tacitPubkey: k.pub, kind: 'ecdsa' } };
  wear({ uni: unisat(A, { connected: true }), xv: xverse(A, { connected: true }) }); store.set(LAST, 'unisat');
  const o = await openWithBtc({ known }); assert.equal(o.priv, k.priv); assert.deepEqual(log, ['sign:bip322-simple']);
  assert.equal(o.btc.providerId, 'unisat'); store.clear(); log = [];
  assert.equal((await openWithBtc({ known: record(o) })).priv, k.priv); assert.deepEqual(log, ['sign:bip322-simple']);
});
const viaConnect = () => { const k = keyFrom(bip322(A, TEXT)); return { ...k, known: { mode: 'btc', pubHex: k.pub, address: A.segwit, btc: { address: A.segwit, provider: 'sats-connect', btcPubkey: A.pubHex, tacitPubkey: k.pub, kind: 'ecdsa' } } }; };
await check('UniSat pressed by name opens the Tacit wallet a page has on record for its account, in the form that made it', async () => {
  const was = viaConnect();
  wear({ uni: unisat(A, { connected: true }) }); store.set('tacit-trade-id-v1', JSON.stringify(was.known));
  const o = await pressed(); assert.equal(o.priv, was.priv); assert.deepEqual(log, ['sign:bip322-simple']); assert.equal(o.btc.provider, 'sats-connect');
  wear({ uni: unisat(A, { connected: true }) }); store.set(CLASSIC, JSON.stringify(was.known.btc));
  assert.equal((await pressed()).priv, was.priv); assert.deepEqual(log, ['sign:bip322-simple']);
});
await check('two Tacit wallets on record for one account: what the wallet signs opens the one it made', async () => {
  const was = viaConnect(), own = keyFrom(ecdsa(A, TEXT));
  const direct = { mode: 'btc', pubHex: own.pub, address: A.segwit, btc: { address: A.segwit, provider: 'unisat', btcPubkey: A.pubHex, tacitPubkey: own.pub, kind: 'ecdsa' } };
  for (const [first, second, priv, asked] of [[direct, was.known, own.priv, 'sign:ecdsa'], [was.known, direct, was.priv, 'sign:bip322-simple']]) {
    wear({ uni: unisat(A, { connected: true }) }); store.set('tacit-lite-id-v1', JSON.stringify(first)); store.set('tacit-trade-id-v1', JSON.stringify(second));
    assert.equal((await pressed()).priv, priv); assert.deepEqual(log, [asked]);
  }
  // the first on record is not one this wallet can make: the other form is asked for before it is turned away
  wear({ uni: unisat(A, { connected: true }) }); store.set('tacit-lite-id-v1', JSON.stringify({ ...was.known, pubHex: B.pubHex, btc: { ...was.known.btc, tacitPubkey: B.pubHex } })); store.set('tacit-trade-id-v1', JSON.stringify(direct));
  assert.equal((await pressed()).priv, own.priv); assert.deepEqual(log, ['sign:bip322-simple', 'sign:ecdsa']);
});
await check('a wallet pressed by name never makes a second Tacit wallet for an account that has one on record', async () => {
  const was = viaConnect(), other = { ...was.known, pubHex: B.pubHex, btc: { ...was.known.btc, tacitPubkey: B.pubHex } };
  wear({ uni: unisat(A, { connected: true }) }); store.set('tacit-pay-id-v1', JSON.stringify(other));
  await assert.rejects(pressed(), (e) => e.recover === true && /funds are safe/.test(e.message)); assert.deepEqual(log, ['sign:bip322-simple']);
  // the record of another account holds nobody back
  wear({ uni: unisat(A, { connected: true }) }); store.set('tacit-pay-id-v1', JSON.stringify({ ...other, address: B.segwit, btc: { ...other.btc, address: B.segwit } }));
  assert.equal((await pressed()).priv, keyFrom(ecdsa(A, TEXT)).priv); assert.deepEqual(log, ['sign:ecdsa', 'sign:ecdsa']);
});
await check('a record that does not name its wallet goes to the one that has its account', async () => {
  const was = viaConnect();
  for (const last of [XVERSE, null, 'LeatherProvider']) {
    wear({ uni: unisat(A, { connected: true }), xv: xverse(A, { connected: true }), lea: leather(A, { connected: true }) }); if (last) store.set(LAST, last);
    const o = await openWithBtc({ known: was.known }); assert.equal(o.priv, was.priv); assert.equal(o.btc.providerId, 'unisat'); assert.deepEqual(log, ['sign:bip322-simple']);
  }
});
await check('an account with a key saved for it here is asked to sign nothing, unless it was opened by its signature before', async () => {
  const asked = [], kept = (a) => { asked.push(a); return true; };
  wear({ uni: unisat(A, { connected: true }) });
  await assert.rejects(pressed({ kept }), (e) => e._btcKept === true && e.said === true && e.sender.address === A.segwit && e.sender.provider === 'unisat'); assert.deepEqual(log, []); assert.deepEqual(asked, [A.segwit]);
  const o = await openWithBtc({ wallet: 'unisat' }); store.set('tacit-trade-id-v1', JSON.stringify(record(o))); log = [];
  assert.equal((await pressed({ kept })).priv, o.priv); assert.equal((await openWithBtc({ known: record(o), kept })).priv, o.priv); assert.deepEqual(log, ['sign:ecdsa', 'sign:ecdsa']);
});
await check('a test network account is turned away before anything is signed', async () => {
  wear({ uni: unisat(A, { connected: true, addr: A.test }) }); await assert.rejects(openWithBtc(), /test network/); assert.deepEqual(log, []);
});
await check('cancelled on the page: no prompt comes after it', async () => {
  const ac = new AbortController(), uni = unisat(A, { connected: true, sign: () => { ac.abort(); } });
  wear({ uni }); await assert.rejects(openWithBtc({ signal: ac.signal }), refused); assert.deepEqual(log, ['sign:ecdsa']);
});
await check('UniSat on another account is waited for, and the sign-in goes on by itself', async () => {
  const uni = unisat(A, { connected: true }); wear({ uni }); const o = await openWithBtc();
  uni.acct = B.segwit; log = []; const ac = new AbortController(), st = steps();
  const run = openWithBtc({ known: record(o), signal: ac.signal, onStep: st.onStep });
  await new Promise((r) => setTimeout(r, 20)); assert.deepEqual(log, []); assert.deepEqual(st.s, ['account', 'switch']);
  uni.move(A.segwit); assert.equal((await run).priv, o.priv); assert.deepEqual(log, ['sign:ecdsa']); assert.equal(uni.listening(), false);
  uni.acct = B.segwit; const ac2 = new AbortController(), run2 = openWithBtc({ known: record(o), signal: ac2.signal }); await new Promise((r) => setTimeout(r, 10)); ac2.abort();
  await assert.rejects(run2, refused); assert.equal(uni.listening(), false);
});
await check('several wallets: each by name once, and the person chooses', async () => {
  const xv = xverse(A, { connected: true }), lea = leather(A), uni = unisat(A, { connected: true });
  wear({ uni, xv, lea, more: { btc_providers: [{ id: XVERSE, name: 'Xverse Wallet', icon: '' }, { id: 'LeatherProvider', name: 'Leather' }, { id: 'Nowhere', name: 'Gone' }] } });
  assert.deepEqual(btcWallets().map((w) => w.name), ['UniSat', 'Xverse', 'Leather']);
  let asked = null; const o = await openWithBtc({ pick: async (l) => { asked = l.map((w) => w.id); return XVERSE; } });
  assert.deepEqual(asked, ['unisat', XVERSE, 'LeatherProvider']); assert.equal(o.btc.providerId, XVERSE);
  await assert.rejects(openWithBtc({ pick: async () => null }), refused);
  log = []; assert.equal((await openWithBtc({ wallet: 'unisat' })).btc.provider, 'unisat');
  wear({ xv }); await assert.rejects(openWithBtc({ wallet: 'unisat' }), /UniSat isn’t in this browser/);
  wear(); await assert.rejects(openWithBtc(), /No Bitcoin wallet found/);
});
await check('another wallet of the same standard has to show which account signed', async () => {
  const odd = xverse(A, { connected: true }); wear({ more: { Odd: odd, btc_providers: [{ id: 'Odd', name: 'Odd', icon: 'data:image/svg+xml,x' }] } });
  assert.deepEqual(btcWallets(), [{ id: 'Odd', name: 'Odd', icon: 'data:image/svg+xml,x' }]); assert.equal((await openWithBtc()).btc.providerId, 'Odd');
  wear({ more: { Odd: xverse(A, { connected: true, sign: () => rpc({ address: A.nested, signature: b64(new Uint8Array(70).fill(9)) }) }), btc_providers: [{ id: 'Odd', name: 'Odd' }] } });
  await assert.rejects(openWithBtc(), /does not show which account signed/);
});
await check('the sending account for tacit.js', () => {
  assert.deepEqual(btcSender({ address: 'a', provider: 'sats-connect', providerId: 'LeatherProvider', btcPubkey: 'p', tacitPubkey: 't', kind: 'bip322' }), { provider: 'sats-connect', providerId: 'LeatherProvider', address: 'a', pubkey: 'p', network: 'mainnet' });
  assert.equal(btcSender(null), null);
});
console.log(`btc-login: ${n} checks passed`);
