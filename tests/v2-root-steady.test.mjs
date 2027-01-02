// The v2 root's guard (dapp/evm-wallet.js deriveV2Root, keptV2Root): a wallet that signs the v2 message differently each time would open a new, empty
// v2 wallet at every opening, so what was sent to the first could not be opened again. Checked:
//   - a wallet that signs the same way every time gets exactly the root it always had: the same bytes as HMAC-SHA256(its signature, "tacit-v2-identity-root"),
//     as the earlier deriveV2Root (read from git when that commit is here) and as the pinned vector; the first opening on a device asks twice and keeps an
//     anchor (a fingerprint, never the root), and a later one asks once;
//   - a wallet that signs differently each time is refused at its first opening, with nothing stored;
//   - an anchor and, later, a signature that does not match it: refused, after one signature;
//   - a smart-contract account is refused, with the PQ ID offered (a 7702-delegated account is not a contract);
//   - a root a page kept (starfish/wallet/remember.js) still opens for an account the guard now refuses, and is weighed without asking the wallet;
//   - every refusal is a sentence the pages show as it is (the Tide Pool's plainError and the V2 card's cancel test pass it through).
//   node tests/v2-root-steady.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setMaxListeners } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { secp, sha256, keccak_256, hmac, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REF = process.env.V2_ROOT_REF || 'd4e655d81';
secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
globalThis.window = new EventTarget();
setMaxListeners(64, globalThis.window);   // one announce listener per test wallet
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
// IndexedDB as remember.js uses it (one store, put/get/delete by key), in memory
const idb = new Map();
globalThis.indexedDB = {
  open(name) {
    const req = {};
    setTimeout(() => {
      let db = idb.get(name);
      const fresh = !db;
      if (fresh) { db = new Map(); idb.set(name, db); }
      req.result = {
        createObjectStore(s) { if (!db.has(s)) db.set(s, new Map()); },
        transaction(s) {
          const st = db.get(s), t = {}, r = (v) => ({ result: v });
          t.objectStore = () => ({ put: (v, k) => { st.set(k, v); return r(k); }, get: (k) => r(st.get(k)), delete: (k) => { st.delete(k); return r(undefined); } });
          setTimeout(() => t.oncomplete?.(), 0);
          return t;
        },
        close() {},
      };
      if (fresh) req.onupgradeneeded?.();
      req.onsuccess?.();
    }, 0);
    return req;
  },
};
const { prfBytesToScalar } = await import('../dapp/prf-wallet.js');
const { makeEvmWallet, V2_PQ_OFFER, V2_REFUSED } = await import('../dapp/evm-wallet.js');
const { v2IdentityMessage } = await import('../dapp/identity-message.js');
const { keep, recall, forget } = await import('../dapp/starfish/wallet/remember.js');

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const enc = (s) => new TextEncoder().encode(s);
const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
const deps = { secp, sha256, hmac, keccak256: keccak_256, bytesToHex, hexToBytes, prfBytesToScalar, netName: 'mainnet' };
const fresh = (net = 'mainnet') => makeEvmWallet({ ...deps, netName: net });
const snapshot = () => JSON.stringify([...store.entries()].sort());
const kept = () => JSON.stringify([...(idb.get('tacit-starfish-wallet')?.get('kept')?.entries() || [])].map(([k, v]) => [k, v.address, v.at]));
const ANCHOR = (addr, net = 'mainnet') => `tacit-v2-identity-anchor:${net}:${addr.slice(2)}`;

// the earlier evm-wallet.js, read from git into a folder of its own: the root before this change (skipped, with the pinned vector still checked, when the ref is absent)
let OLD = null;
try {
  const dir = mkdtempSync(join(tmpdir(), 'v2-root-before-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const f of ['evm-wallet.js', 'identity-message.js', 'wallet-prompts.js', 'deposit-pause.js']) {
    writeFileSync(join(dir, f), execFileSync('git', ['show', `${REF}:dapp/${f}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }));
  }
  OLD = { dir, wallet: await import(pathToFileURL(join(dir, 'evm-wallet.js')).href) };
} catch (e) { console.log(`note: ${REF} not readable here (${String(e?.message || e).split('\n')[0].slice(0, 80)}); the formula and the pinned vector stand in for it`); }

// A browser wallet holding one key. `random` signs with fresh randomness each time (as some hardware, MPC and smart wallets do: every signature is valid, none is the
// same); `vRaw` answers v as 0/1; `code` is what eth_getCode gives for the account, after `codeMs`. `calls` lists what it was asked.
function wallet(tag, privHex, { random = false, vRaw = false, code = '0x', codeMs = 0 } = {}) {
  const priv = hexToBytes(privHex), addr = '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
  const w = { tag, addr, random, vRaw, code, codeMs, calls: [], sigs: [], onSign: null };
  const provider = {
    async request({ method, params }) {
      w.calls.push(method);
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr];
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_getCode') { if (w.codeMs) await sleep(w.codeMs); return w.code; }
      if (method === 'personal_sign') {
        w.onSign?.();
        const m = hexToBytes(params[0].slice(2));
        const s = secp.sign(keccak_256(new Uint8Array([...enc(`\x19Ethereum Signed Message:\n${m.length}`), ...m])), priv, w.random ? { extraEntropy: true } : {});
        const sig = '0x' + s.r.toString(16).padStart(64, '0') + s.s.toString(16).padStart(64, '0') + ((w.vRaw ? 0 : 27) + s.recovery).toString(16).padStart(2, '0');
        w.sigs.push(sig);
        return sig;
      }
      throw new Error('unexpected ' + method);
    },
    on() {},
  };
  const detail = { info: { uuid: 'uuid-' + tag, name: 'W' + tag, icon: '', rdns: 'test.' + tag }, provider };
  window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })));
  w.provider = provider;
  w.pick = async (list) => list.find((x) => x.uuid === 'uuid-' + tag)?.uuid;
  w.asked = (m) => w.calls.filter((x) => x === m).length;
  return w;
}
// The root formula as it stood before this change (signV2Root as of d4e655d81): HMAC-SHA256(key = the 65-byte signature with v as 27/28, "tacit-v2-identity-root")
const formula = (sigHex) => { const b = hexToBytes(sigHex.slice(2)); if (b[64] === 0 || b[64] === 1) b[64] += 27; return hmac(sha256, b, enc('tacit-v2-identity-root')); };
// pinned from starfish-spec 168535d91's evm-wallet.js with key 0x11…11 on mainnet (tests/pool-v2-signin.test.mjs)
const PINNED_ROOT = '78a5105714771f34f2dae924c933837cdb940fc6a1b903022753ba426d5b6217';
const refused = (kind) => (e) => {
  assert.equal(e.code, 'TACIT_V2_REFUSED');
  assert.equal(e.kind, kind);
  assert.equal(e.pqId, true);
  assert.equal(e.refusal, V2_REFUSED[kind]);
  return true;
};

await t('a wallet that signs the same way every time: the same root as before, to the byte; asked twice the first time, once after', async () => {
  const A = wallet('A', '11'.repeat(32));
  const steps = [];
  const before = snapshot();
  const root = await fresh().deriveV2Root({ pick: A.pick, expect: A.addr, onStep: (s, i) => steps.push(`${s}${i?.of ? `:${i.of}` : ''}`) });
  assert.equal(root.length, 32);
  assert.equal(A.asked('personal_sign'), 2);
  assert.equal(A.sigs[0], A.sigs[1]);
  assert.equal(bytesToHex(root), bytesToHex(formula(A.sigs[0])));
  assert.equal(bytesToHex(root), PINNED_ROOT);
  if (OLD) assert.equal(bytesToHex(await OLD.wallet.makeEvmWallet(deps).deriveV2Root({ pick: A.pick, expect: A.addr })), bytesToHex(root));
  assert.deepEqual(steps, ['account', 'sign-v2:2', 'confirm:2']);
  assert.equal(A.asked('eth_getCode'), 1);
  // the anchor: one key for this account and network, holding a fingerprint, never the root
  const added = [...store.keys()].filter((k) => !JSON.parse(before).some(([b]) => b === k));
  assert.ok(added.includes(ANCHOR(A.addr)));
  const anchor = store.get(ANCHOR(A.addr));
  assert.match(anchor, /^[0-9a-f]{32}$/);
  assert.ok(!bytesToHex(root).includes(anchor) && ![...store.values()].some((v) => String(v).includes(bytesToHex(root))));
  // a later opening (another page): asked once, its code not read again, the same root
  const steps2 = [], calls = A.calls.length;
  const again = await fresh().deriveV2Root({ pick: A.pick, expect: A.addr, onStep: (s, i) => steps2.push(`${s}${i?.of ? `:${i.of}` : ''}`) });
  assert.equal(bytesToHex(again), PINNED_ROOT);
  assert.deepEqual(A.calls.slice(calls).filter((m) => m !== 'eth_accounts'), ['personal_sign']);
  assert.deepEqual(steps2, ['account', 'sign-v2:1']);
  assert.equal(store.get(ANCHOR(A.addr)), anchor);
});

await t('a wallet that answers v as 0/1 gets the root of the same signature with v as 27/28, as before', async () => {
  const V = wallet('V', '12'.repeat(32), { vRaw: true });
  const root = await fresh().deriveV2Root({ pick: V.pick, expect: V.addr });
  assert.match(V.sigs[0].slice(-2), /^0[01]$/);
  assert.equal(bytesToHex(root), bytesToHex(formula(V.sigs[0])));
  assert.equal(bytesToHex(root), bytesToHex(formula(V.sigs[0].slice(0, -2) + (27 + parseInt(V.sigs[0].slice(-2), 16)).toString(16))));
  if (OLD) assert.equal(bytesToHex(await OLD.wallet.makeEvmWallet(deps).deriveV2Root({ pick: V.pick, expect: V.addr })), bytesToHex(root));
});

await t('a wallet that signs differently each time is refused at its first opening, with the PQ ID offered and nothing stored', async () => {
  const R = wallet('R', '21'.repeat(32), { random: true });
  const before = snapshot(), keptBefore = kept();
  let err = null;
  await fresh().deriveV2Root({ pick: R.pick, expect: R.addr }).catch((e) => { err = e; });
  assert.ok(err && refused('unstable')(err));
  assert.equal(err.message, `${V2_REFUSED.unstable} ${V2_PQ_OFFER}`);
  assert.match(err.message, /different signature each time/);
  assert.match(err.message, /PQ ID instead: a passkey, or its 24-word backup phrase\.$/);
  assert.equal(R.asked('personal_sign'), 2);
  assert.notEqual(R.sigs[0], R.sigs[1]);
  assert.equal(snapshot(), before);   // no anchor, and no wallet remembered for the site
  assert.equal(kept(), keptBefore);
  assert.equal(store.get(ANCHOR(R.addr)), undefined);
  // and again: still refused, still nothing kept (it never gets as far as an anchor)
  await assert.rejects(fresh().deriveV2Root({ pick: R.pick, expect: R.addr }), refused('unstable'));
  assert.equal(snapshot(), before);
});

await t('a page that opens only with an Ethereum wallet gives its own offer in place of the PQ ID', async () => {
  const R2 = wallet('R2', '22'.repeat(32), { random: true });
  const ONE_WAY = 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.';
  let err = null;
  await fresh().deriveV2Root({ pick: R2.pick, expect: R2.addr, offer: ONE_WAY }).catch((e) => { err = e; });
  assert.ok(err && refused('unstable')(err));
  assert.equal(err.message, `${V2_REFUSED.unstable} ${ONE_WAY}`);
  assert.equal(err.offer, ONE_WAY);
  for (const f of ['dapp/starfish/card.js', 'dapp/starfish/wallet/page.js']) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(src.includes(`const ONE_WAY = '${ONE_WAY}';`), f);
    assert.match(src, /evm\.deriveV2Root\(\{[^}]*offer: ONE_WAY/, f);
    assert.match(src, /evm\.keptV2Root\?\.\(\{ address: got\.address, root: got\.root/, f);
  }
  const hop = readFileSync(join(ROOT, 'dapp/swap/hop.js'), 'utf8');   // (the swap page's "Swap privately", which opens the same wallet)
  assert.ok(hop.includes(`const ONE_WAY = '${ONE_WAY}';`)); assert.match(hop, /evm\.deriveV2Root\(\{[^}]*offer: ONE_WAY/);
});

await t('an anchor, then a signature that does not match it: refused after one signature, the anchor left as it was', async () => {
  const D = wallet('D', '31'.repeat(32));
  const root = await fresh().deriveV2Root({ pick: D.pick, expect: D.addr });
  const anchor = store.get(ANCHOR(D.addr));
  assert.ok(anchor);
  D.random = true;   // the same account's wallet now signs with fresh randomness
  const before = snapshot(), signed = D.asked('personal_sign');
  let err = null;
  await fresh().deriveV2Root({ pick: D.pick, expect: D.addr }).catch((e) => { err = e; });
  assert.ok(err && refused('changed')(err));
  assert.match(err.message, /does not match the Tacit v2 wallet this account opened on this device before/);
  assert.ok(err.message.endsWith(V2_PQ_OFFER));
  assert.equal(D.asked('personal_sign') - signed, 1);
  assert.equal(snapshot(), before);
  // the wallet signing the same way again opens the same root
  D.random = false;
  assert.equal(bytesToHex(await fresh().deriveV2Root({ pick: D.pick, expect: D.addr })), bytesToHex(root));
  // an anchor is for its network: the same account on signet opens (and is anchored) on its own
  const steps = [];
  await fresh('signet').deriveV2Root({ pick: D.pick, expect: D.addr, onStep: (s, i) => steps.push(`${s}${i?.of ? `:${i.of}` : ''}`) });
  assert.deepEqual(steps, ['account', 'sign-v2:2', 'confirm:2']);
  assert.ok(store.get(ANCHOR(D.addr, 'signet')) && store.get(ANCHOR(D.addr, 'signet')) !== anchor);
});

await t('a smart-contract account is refused with the PQ ID offered: before any prompt, or after one when its code is slow; a 7702 delegation is not a contract', async () => {
  const C = wallet('C', '41'.repeat(32), { code: '0x6080604052' });
  const before = snapshot();
  let err = null;
  await fresh().deriveV2Root({ pick: C.pick, expect: C.addr }).catch((e) => { err = e; });
  assert.ok(err && refused('contract')(err));
  assert.equal(err.message, `${V2_REFUSED.contract} ${V2_PQ_OFFER}`);
  assert.match(err.message, /smart-contract wallet/);
  assert.equal(C.asked('personal_sign'), 0);
  assert.equal(snapshot(), before);
  const S = wallet('S', '42'.repeat(32), { code: '0x6080604052', codeMs: 700 });
  await assert.rejects(fresh().deriveV2Root({ pick: S.pick, expect: S.addr }), refused('contract'));
  assert.equal(S.asked('personal_sign'), 1);   // refused before the second is asked
  assert.equal(snapshot(), before);
  const E = wallet('E', '43'.repeat(32), { code: '0xef0100' + 'ab'.repeat(20) });
  const root = await fresh().deriveV2Root({ pick: E.pick, expect: E.addr });
  assert.equal(bytesToHex(root), bytesToHex(formula(E.sigs[0])));
});

await t('a person who closes the second prompt\'s request gets a cancel, and nothing is stored', async () => {
  const Q = wallet('Q', '51'.repeat(32));
  const ac = new AbortController();
  Q.onSign = () => { if (Q.asked('personal_sign') === 2) ac.abort(); };
  const before = snapshot();
  await assert.rejects(fresh().deriveV2Root({ pick: Q.pick, expect: Q.addr, signal: ac.signal }), (e) => e.code === 4001);
  assert.equal(snapshot(), before);
});

await t('a root the page kept still opens for an account the guard now refuses, and is weighed without asking the wallet', async () => {
  // before this change: one signature, its root kept by the Starfish wallet page (remember.js keep), and funds under it
  const K = wallet('K', '61'.repeat(32), { random: true });
  const old = OLD ? await OLD.wallet.makeEvmWallet(deps).deriveV2Root({ pick: K.pick, expect: K.addr }) : formula(await K.provider.request({ method: 'personal_sign', params: ['0x' + bytesToHex(enc(v2IdentityMessage({ netName: 'mainnet' }))), K.addr] }));
  await keep(K.addr, old);
  store.set('tacit-trade-wallet', 'test.K');
  // a fresh opening is refused now, and leaves the kept root where it was
  const keptBefore = kept();
  await assert.rejects(fresh().deriveV2Root({ pick: K.pick, expect: K.addr }), refused('unstable'));
  assert.equal(kept(), keptBefore);
  // the next visit opens the kept wallet as ever: the same root, with nothing signed
  const signed = K.asked('personal_sign');
  const evm = fresh();
  const got = await recall(async () => evm);
  assert.ok(got);
  assert.equal(got.address, K.addr);
  assert.equal(bytesToHex(got.root), bytesToHex(old));
  // weighed: fine (an account with no code), and the kept root's fingerprint becomes the anchor
  assert.equal(store.get(ANCHOR(K.addr)), undefined);
  assert.deepEqual(await evm.keptV2Root({ address: got.address, root: got.root }), { ok: true });
  const anchor = store.get(ANCHOR(K.addr));
  assert.match(anchor, /^[0-9a-f]{32}$/);
  assert.equal(K.asked('personal_sign'), signed);
  // and a fresh opening after the kept root is gone signs once and is refused against the kept root's anchor, so no empty wallet takes its place
  await forget();
  await assert.rejects(fresh().deriveV2Root({ pick: K.pick, expect: K.addr }), refused('changed'));
  assert.equal(K.asked('personal_sign'), signed + 1);
  assert.equal(store.get(ANCHOR(K.addr)), anchor);
  // weighed again with the same root: still fine
  assert.deepEqual(await evm.keptV2Root({ address: got.address, root: got.root }), { ok: true });
  // a kept root other than the one this account anchored here, and a kept root of a contract account: still open, and said to be refused for a fresh opening
  const other = new Uint8Array(32).fill(7);
  assert.deepEqual(await evm.keptV2Root({ address: K.addr, root: other }), { ok: false, kind: 'changed', refusal: V2_REFUSED.changed });
  assert.equal(store.get(ANCHOR(K.addr)), anchor);
  const KC = wallet('KC', '62'.repeat(32), { code: '0x6080604052' });
  const evmC = fresh();
  await evmC.connect({ pick: KC.pick });
  assert.deepEqual(await evmC.keptV2Root({ address: KC.addr, root: other }), { ok: false, kind: 'contract', refusal: V2_REFUSED.contract });
  assert.equal(store.get(ANCHOR(KC.addr)), undefined);
  assert.equal(KC.asked('personal_sign'), 0);
});

await t('a page that asks twice itself (`guard: false`) is given one signature\'s root: one prompt, nothing read or stored, an anchor neither made nor weighed', async () => {
  const G = wallet('G', '77'.repeat(32));
  const before = snapshot(), steps = [];
  const root = await fresh().deriveV2Root({ pick: G.pick, expect: G.addr, guard: false, onStep: (s, i) => steps.push(`${s}${i?.of ? `:${i.of}` : ''}`) });
  assert.equal(G.asked('personal_sign'), 1);
  assert.equal(G.asked('eth_getCode'), 0);
  assert.equal(bytesToHex(root), bytesToHex(formula(G.sigs[0])));
  assert.deepEqual(steps, ['account', 'sign-v2:1']);
  assert.equal(store.has(ANCHOR(G.addr)), false, 'no anchor was made');
  assert.equal(JSON.parse(snapshot()).filter(([k]) => k !== 'tacit-trade-wallet').length, JSON.parse(before).filter(([k]) => k !== 'tacit-trade-wallet').length, 'nothing but the wallet picked was stored');
  // an anchor that does not match is not weighed either: the page that passed `guard: false` weighs its own mark
  store.set(ANCHOR(G.addr), '00'.repeat(16));
  const again = await fresh().deriveV2Root({ pick: G.pick, expect: G.addr, guard: false });
  assert.equal(bytesToHex(again), bytesToHex(root));
  assert.equal(store.get(ANCHOR(G.addr)), '00'.repeat(16));
  store.delete(ANCHOR(G.addr));
  // and a wallet that signs differently each time is this caller's to catch: each call gives that signature's root
  const R = wallet('GR', '88'.repeat(32), { random: true });
  const one = await fresh().deriveV2Root({ pick: R.pick, expect: R.addr, guard: false }), two = await fresh().deriveV2Root({ pick: R.pick, expect: R.addr, guard: false });
  assert.notEqual(bytesToHex(one), bytesToHex(two));
});

await t('every refusal is a sentence the pages show as it is', async () => {
  const tide = readFileSync(join(ROOT, 'dapp/spx/tide.js'), 'utf8');
  const RAW = new Function(`return ${tide.match(/^const RAW = (\/.*\/i);$/m)[1]}`)();
  const CANCELLED = new Function(`return ${tide.match(/^const CANCELLED = (\/.*\/i);$/m)[1]}`)();
  for (const [kind, text] of Object.entries(V2_REFUSED)) {
    for (const offer of [V2_PQ_OFFER, 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.']) {
      const m = `${text} ${offer}`;
      // the Tide Pool's plainError (the front app's v2 key), and the V2 card's "cancelled" test (the Starfish wallet page)
      assert.ok(m.length <= 320 && !RAW.test(m) && /^[A-Z0-9].*[.!?…]$/.test(m) && !CANCELLED.test(m) && !/cancel/i.test(m), `${kind}: ${m}`);
    }
  }
});

if (OLD) { rmSync(OLD.dir, { recursive: true, force: true }); console.log(`checked against ${REF}'s deriveV2Root as well as the formula and the pinned vector`); }
console.log(`v2 root steady: ${n} checks passed`);
