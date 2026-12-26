// Pool v2's v2 root is Starfish V2's, byte for byte (dapp/pool-v2/root.js): the same sign-in gives the same root on this branch's code path
// and on starfish-spec's, so one sign-in serves V2 and pool v2. Checked:
//   - the v2 message is starfish-spec's text exactly, and an Ethereum wallet's root is HMAC-SHA256(its signature of it, "tacit-v2-identity-root")
//     from this branch's deriveV2Root and from starfish-spec's own evm-wallet.js (read from git when the ref is here), and a pinned vector;
//   - the signature checks: another account's signature, and a high-s one, give no root;
//   - a passkey's root (its second PRF output) is the root a Tacit v1 key sign-in on the same device reads back, sealed under the v1 key
//     (tacit-chain-root.js), so passkey, local and pasted-key sign-ins all give one root; an Ethereum sign-in gives one only once it signs the
//     v2 message; a Bitcoin wallet's sign-in gives none.
//   node tests/pool-v2-signin.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { secp, sha256, keccak_256, hmac, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REF = process.env.STARFISH_REF || 'origin/starfish-spec';
secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
globalThis.window = new EventTarget();
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { prfBytesToScalar } = await import('../dapp/prf-wallet.js');
const { makeEvmWallet } = await import('../dapp/evm-wallet.js');
const { v2IdentityMessage } = await import('../dapp/identity-message.js');
const { keepRoot, keptRoot } = await import('../dapp/tacit-chain-root.js');
const { v2RootOf } = await import('../dapp/pool-v2/root.js');
const { poolKeys, seedFromRoot } = await import('../dapp/pool-v2/keys.js');

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const enc = (s) => new TextEncoder().encode(s);

// starfish-spec's own modules, read from git into a folder of their own (skipped, with the pinned vectors still checked, when the ref is absent)
let SF = null;
try {
  const dir = mkdtempSync(join(tmpdir(), 'starfish-signin-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const f of ['evm-wallet.js', 'identity-message.js', 'wallet-prompts.js', 'deposit-pause.js']) {
    writeFileSync(join(dir, f), execFileSync('git', ['show', `${REF}:dapp/${f}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }));
  }
  SF = { dir, wallet: await import(pathToFileURL(join(dir, 'evm-wallet.js')).href), message: await import(pathToFileURL(join(dir, 'identity-message.js')).href),
    prf: execFileSync('git', ['show', `${REF}:dapp/prf-wallet.js`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) };
} catch (e) { console.log(`note: ${REF} not readable here (${String(e?.message || e).split('\n')[0].slice(0, 80)}); the pinned vectors stand in for it`); }

// A browser wallet holding one key (as tests/evm-wallet.test.mjs): it announces itself and signs what it is asked; `highS` makes it return the
// other, equally valid signature (s -> n - s, the recovery bit flipped), which the v2 root must refuse.
const N = secp.CURVE.n;
function wallet(privHex, { highS = false, signer = null } = {}) {
  const priv = hexToBytes(privHex), addr = '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
  const signWith = signer ? hexToBytes(signer) : priv;
  const provider = {
    async request({ method, params }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr];
      if (method === 'eth_chainId') return '0x1';
      if (method === 'personal_sign') {
        const m = hexToBytes(params[0].slice(2));
        const s = secp.sign(keccak_256(new Uint8Array([...enc(`\x19Ethereum Signed Message:\n${m.length}`), ...m])), signWith);
        const [S, rec] = highS ? [N - s.s, s.recovery ^ 1] : [s.s, s.recovery];
        return '0x' + s.r.toString(16).padStart(64, '0') + S.toString(16).padStart(64, '0') + (27 + rec).toString(16);
      }
      throw new Error('unexpected ' + method);
    },
    on() {},
  };
  const detail = { info: { uuid: 'uuid-' + privHex.slice(0, 4), name: 'W' + privHex.slice(0, 4), icon: '', rdns: 'test.w' + privHex.slice(0, 4) }, provider };
  window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })));
  return { addr, provider };
}
const deps = { secp, sha256, hmac, keccak256: keccak_256, bytesToHex, hexToBytes, prfBytesToScalar, netName: 'mainnet' };
const KEY = '11'.repeat(32);
const A = wallet(KEY);
const pick = async (list) => list.find((w) => w.uuid === 'uuid-1111')?.uuid;
const expectedRoot = async () => {
  const sig = await A.provider.request({ method: 'personal_sign', params: ['0x' + bytesToHex(enc(v2IdentityMessage({ netName: 'mainnet' }))), A.addr] });
  return hmac(sha256, hexToBytes(sig.slice(2)), enc('tacit-v2-identity-root'));
};
// pinned from starfish-spec 168535d91's evm-wallet.js with the wallet above (key 0x11…11, mainnet)
const PINNED_MESSAGE_SHA256 = 'bf812024f1f4b2e3952e3b2a7cdd404b3d6e7d197bb0ca338f6a5411c1010b68';
const PINNED_ROOT = '78a5105714771f34f2dae924c933837cdb940fc6a1b903022753ba426d5b6217';

await t('the v2 message is starfish-spec\'s, to the byte', async () => {
  const ours = v2IdentityMessage({ netName: 'mainnet' });
  if (SF) for (const net of ['mainnet', 'sepolia', 'testnet4', 'signet', 'regtest']) {
    let a, b;
    try { a = v2IdentityMessage({ netName: net }); } catch (e) { a = `throws ${e.message}`; }
    try { b = SF.message.v2IdentityMessage({ netName: net }); } catch (e) { b = `throws ${e.message}`; }
    assert.equal(a, b, net);
  }
  assert.equal(bytesToHex(sha256(enc(ours))), PINNED_MESSAGE_SHA256);
});

await t('an Ethereum wallet: the same root from this branch\'s deriveV2Root, starfish-spec\'s, and HMAC(signature, label)', async () => {
  const ours = await makeEvmWallet(deps).deriveV2Root({ pick, expect: A.addr });
  assert.equal(ours.length, 32);
  assert.equal(bytesToHex(ours), bytesToHex(await expectedRoot()));
  if (SF) assert.equal(bytesToHex(await SF.wallet.makeEvmWallet(deps).deriveV2Root({ pick, expect: A.addr })), bytesToHex(ours));
  assert.equal(bytesToHex(ours), PINNED_ROOT);
  // pool v2's keys from it: the same address whichever code path gave the root
  assert.equal(poolKeys(seedFromRoot(ours)).address, poolKeys(seedFromRoot(await expectedRoot())).address);
});

await t('no root from another account\'s signature or a high-s one', async () => {
  const other = wallet('22'.repeat(32), { signer: '33'.repeat(32) });
  const pickOther = async (list) => list.find((w) => w.uuid === 'uuid-2222')?.uuid;
  await assert.rejects(makeEvmWallet(deps).deriveV2Root({ pick: pickOther, expect: other.addr }), /Your wallet signed as 0x[0-9a-f]{4}…[0-9a-f]{4}, not 0x[0-9a-f]{4}…[0-9a-f]{4}\. Switch it to /);
  const high = wallet('44'.repeat(32), { highS: true });
  const pickHigh = async (list) => list.find((w) => w.uuid === 'uuid-4444')?.uuid;
  await assert.rejects(makeEvmWallet(deps).deriveV2Root({ pick: pickHigh, expect: high.addr }), /high-s/);
  if (SF) await assert.rejects(SF.wallet.makeEvmWallet(deps).deriveV2Root({ pick: pickHigh, expect: high.addr }), /high-s/);
});

await t('a passkey\'s root is the one a v1-key sign-in reads back sealed under the v1 key; Ethereum only after it signs; Bitcoin none', async () => {
  // what prf-wallet.js keyOf does with the passkey's second PRF output: returns it as v2Root (as starfish-spec) and seals it under the key
  const prfSrc = (await import('node:fs')).readFileSync(join(ROOT, 'dapp/prf-wallet.js'), 'utf8');
  const RET = 'return { credentialId, priv, pub, pubHex: bytesToHex(pub), v2Root: second ? new Uint8Array(second) : null };';
  assert.ok(prfSrc.includes(RET));
  if (SF) assert.ok(SF.prf.includes(RET));
  assert.ok(/if \(second\) \{ try \{ if \(!keptRoot\(priv\)\) keepRoot\(priv, new Uint8Array\(second\), credentialId\); \} catch \{ \} \}/.test(prfSrc));
  const priv = bytesToHex(secp.utils.randomPrivateKey()), second = secp.utils.randomPrivateKey();
  keepRoot(priv, new Uint8Array(second), 'cred-1');
  const kept = (p) => keptRoot(p);
  const passkey = v2RootOf({ mode: 'passkey', priv, v2Root: new Uint8Array(second) }, kept);
  assert.equal(bytesToHex(passkey), bytesToHex(second));
  for (const mode of ['passkey', 'local', 'key']) assert.equal(bytesToHex(v2RootOf({ mode, priv }, kept)), bytesToHex(second), mode); // after a reload, or with the key alone
  assert.equal(v2RootOf({ mode: 'eth', priv }, kept), null);
  const ethRoot = await expectedRoot();
  assert.equal(bytesToHex(v2RootOf({ mode: 'eth', priv, v2Root: ethRoot }, kept)), bytesToHex(ethRoot)); // after v2Resign
  for (const mode of ['btc', 'ext']) assert.equal(v2RootOf({ mode, priv }, kept), null, mode);
  assert.equal(v2RootOf({ mode: 'local', priv: bytesToHex(secp.utils.randomPrivateKey()) }, kept), null); // a key with nothing sealed
  assert.equal(v2RootOf(null, kept), null);
  // a passkey that gives no root at its touch (none kept yet) still gives its own
  const fresh = bytesToHex(secp.utils.randomPrivateKey());
  assert.equal(bytesToHex(v2RootOf({ mode: 'passkey', priv: fresh, v2Root: new Uint8Array(second) }, kept)), bytesToHex(second));
});

await t('one device opens one pool v2 wallet for one v1 key: a root kept from another passkey stands, touched or not', async () => {
  // a PQ ID made with passkey B for passkey A's key (tacit-chain-client.js harden) seals B's root under A's key; A later gives its own second
  // output at a touch, which keyOf leaves unkept. The touch and the reload open the same wallet
  const priv = bytesToHex(secp.utils.randomPrivateKey()), rootB = secp.utils.randomPrivateKey(), secondA = secp.utils.randomPrivateKey();
  keepRoot(priv, new Uint8Array(rootB), 'cred-B');
  const kept = (p) => keptRoot(p);
  const touched = v2RootOf({ mode: 'passkey', priv, credentialId: 'cred-A', v2Root: new Uint8Array(secondA) }, kept);
  const reloaded = v2RootOf({ mode: 'passkey', priv, credentialId: 'cred-A' }, kept);
  assert.equal(bytesToHex(touched), bytesToHex(rootB));
  assert.equal(bytesToHex(reloaded), bytesToHex(rootB));
  assert.equal(poolKeys(touched).address, poolKeys(reloaded).address);
  // an Ethereum sign-in's root is its signature's, whatever is kept under the key
  const ethRoot = await expectedRoot();
  assert.equal(bytesToHex(v2RootOf({ mode: 'eth', priv, v2Root: ethRoot }, kept)), bytesToHex(ethRoot));
});

if (SF) { rmSync(SF.dir, { recursive: true, force: true }); console.log(`checked against ${REF} as well as the pinned vectors`); }
console.log(`pool-v2 sign-in: ${n} checks passed`);
