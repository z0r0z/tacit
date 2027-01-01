// A payment the scan found is not lost again (dapp/tacit.js, _foundPayments: silent payments and shielded ones).
//
// What the scan finds is kept in the browser's storage, and the scan goes on from where it was. Two tabs of one wallet write to the same place, and a full storage refuses the write: in both
// cases the next scan would start after the block the payment is in, so the payment would be gone from the wallet until someone scans from far back.
// So each change starts from what is stored at that moment, and the scan's position moves only once everything it found is written down.
//
// The real engine, twice over one storage, against an index that serves blocks.
//
// Run: `node tests/btc-found-payments.test.mjs`
import './_no-route.mjs';
import { JSDOM } from './_jsdom.mjs';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tacit.finance/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, location: dom.window.location, prompt: () => null, alert() {}, confirm: () => false });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
globalThis.__TACIT_NO_INIT__ = true;
localStorage.setItem('tacit-network-v1', 'mainnet');

const { secp, sha256, bytesToHex, concatBytes } = await import('../dapp/vendor/tacit-deps.min.js');
let bad = 0;
const ok = (c, what, got) => { console.log(`${c === true ? 'ok  ' : 'FAIL'} ${what}${c === true || got === undefined ? '' : ` (${JSON.stringify(got)})`}`); if (c !== true) bad++; };
const priv = new Uint8Array(32).fill(7), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = async (name) => { const T = await import('../dapp/tacit.js?tab=' + name); T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true); return T; };      // (a query gives a second instance of the module, as a second tab has)
const A = await tab('a'), B = await tab('b');

// ---- an index with payments to this wallet in two blocks ----
const G = secp.ProjectivePoint.BASE, N = secp.CURVE.n, big = (b) => BigInt('0x' + bytesToHex(b)), keys = A.deriveWalletSilentPaymentKeys(priv, 1), TAG = sha256(new TextEncoder().encode('BIP0352/SharedSecret'));
const pay = (n, id, value) => {
  const tw = G.multiply(n), t0 = big(sha256(concatBytes(TAG, TAG, tw.multiply(big(keys.scanPriv)).toRawBytes(true), new Uint8Array(4)))) % N;
  return { txid: id.repeat(32), tweak: tw.toHex(true), outputs: [{ vout: 0, value, xonly: bytesToHex(G.multiply(t0).add(secp.ProjectivePoint.fromHex(bytesToHex(keys.spendPub))).toRawBytes(true).subarray(1)) }] };
};
let tip = 982000, at = { 981990: [pay(777n, 'c1', 1000000)], 982003: [pay(778n, 'c2', 20000)] };
globalThis.fetch = async (u) => {
  u = String(u);
  if (u.endsWith('/sp/tip')) return new Response(JSON.stringify({ height: tip, startHeight: 900000, time: Math.floor(Date.now() / 1000) }));
  const q = new URL(u).searchParams, from = Number(q.get('from')), to = Number(q.get('to'));
  if (!from) throw new TypeError('Failed to fetch');
  return new Response(JSON.stringify({ blocks: Array.from({ length: to - from + 1 }, (_, k) => ({ height: from + k, hash: (from + k).toString(16).padStart(64, '0'), time: 1, tweaks: at[from + k] || [] })) }));
};
const known = (T) => Object.values(T.loadSpCredits()).map((c) => c.sats).sort((a, b) => b - a).join();

// ---- two tabs ----
ok(A.loadSpCredits !== B.loadSpCredits && known(B) === '', 'a second tab has read the list while it was empty');
await A.scanSilentPaymentsViaIndex({}); await wait(60);
tip = 982006;
const second = await B.scanSilentPaymentsViaIndex({}); await wait(60);
ok(known(A).startsWith('1000000') && second.found.map((x) => x.sats).join() === '20000', 'one tab finds the first payment, the other goes on from there and finds the second', [known(A), second.found.length]);
ok(known(await tab('c')) === '1000000,20000', 'after a reload the wallet knows both');

// ---- a full storage ----
localStorage.clear(); localStorage.setItem('tacit-network-v1', 'mainnet'); at = { 982003: [pay(777n, 'c3', 1000000)] }; tip = 982000;
const D = await tab('d'); await D.scanSilentPaymentsViaIndex({});
const before = D.spIndexLastScanned();
let held = '';
for (let pad = 2 ** 22; pad >= 1; pad = Math.floor(pad / 2)) { try { localStorage.setItem('other', held + 'x'.repeat(pad)); held += 'x'.repeat(pad); } catch {} }      // (jsdom keeps to a browser's quota)
tip = 982006;
const full = await D.scanSilentPaymentsViaIndex({}); await wait(60);
ok(full.found.length === 1 && full.unsaved === true && known(D) === '1000000', 'a payment that could not be written down is shown, and said to be unsaved', [full.found.length, full.unsaved, known(D)]);
ok(D.spIndexLastScanned() === before, 'and the scan stays where it was', [before, D.spIndexLastScanned()]);
const E = await tab('e');
ok((await E.scanSilentPaymentsViaIndex({})).found.length === 1, 'so the next one finds it again');
localStorage.removeItem('other');
const again = await E.scanSilentPaymentsViaIndex({}); await wait(60);
ok(!again.unsaved && E.spIndexLastScanned() === tip && known(await tab('f')) === '1000000', 'and once there is room, it is written down and the scan goes on', [again.unsaved, E.spIndexLastScanned()]);

console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
