// The listing the stuck TAC seller signs (tools/fastbridge-lp-stuck-sell.mjs publishArgs into tacit.js publishPreauthSale, the order book's own): the price
// it planned is the price Bitcoin holds a taker to. The book's POST is caught here; the signature in it is checked against a BIP143 SIGHASH_SINGLE|ANYONECANPAY
// digest computed in this file, over the listed note as input 1 and the price to the key's own P2WPKH as output 1. A signature over any other price, or
// any other payee, does not verify.
//   node tests/fastbridge-lp-stuck-sell-sign.test.mjs        (Node 22)

const store = new Map();
const el = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true });
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {}, body: el(), head: el(), documentElement: el(), cookie: '' };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.location = { href: 'https://tacit.finance/', origin: 'https://tacit.finance', hash: '', search: '', pathname: '/', protocol: 'https:', host: 'tacit.finance', hostname: 'tacit.finance' };
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', onLine: true, language: 'en' }, configurable: true }); } catch {}
globalThis.addEventListener = () => {};
globalThis.prompt = () => null; globalThis.alert = () => {}; globalThis.confirm = () => false;
globalThis.__TACIT_NO_INIT__ = true;
store.set('tacit-network-v1', 'mainnet');

// nothing leaves: the book's POST is kept, every other read answers empty
const posted = [];
globalThis.fetch = async (url, init = {}) => {
  if (init.method === 'POST' && /\/preauth-sales\?/.test(String(url))) { posted.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true, sale: {} }), { status: 200 }); }
  return new Response('{}', { status: 200 });
};

const secp = await import('@noble/secp256k1');
const { sha256 } = await import('@noble/hashes/sha256');
const { ripemd160 } = await import('@noble/hashes/ripemd160');
const { hexToBytes, bytesToHex, concatBytes } = await import('@noble/hashes/utils');
const T = await import('../dapp/tacit.js');
const { publishArgs, TAC } = await import('../tools/fastbridge-lp-stuck-sell.mjs');
const { saleSats, tacUnits, stuckSellConfig, planSells, newState } = await import('../tools/fastbridge-lp-stuck-sell-rules.mjs');

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

const priv = new Uint8Array(32).fill(0x2b);
T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true);
const PAYOUT = concatBytes(new Uint8Array([0x00, 0x14]), ripemd160(sha256(T.wallet.pub)));

const le = (n, w) => { const b = new Uint8Array(w); let v = BigInt(n); for (let i = 0; i < w; i++) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const dsha = (b) => sha256(sha256(b));
// BIP143, SIGHASH_SINGLE|ANYONECANPAY (0x83), input `idx` spending a P2WPKH of `pub` worth `value`, paired with output `out` at the same index
function sighashSingleAcp({ outpoint, value, pub, out, sequence = 0xfffffffd }) {
  const h160 = ripemd160(sha256(pub));
  const scriptCode = concatBytes(new Uint8Array([0x19, 0x76, 0xa9, 0x14]), h160, new Uint8Array([0x88, 0xac]));
  const hashOutputs = dsha(concatBytes(le(out.value, 8), new Uint8Array([out.script.length]), out.script));
  return dsha(concatBytes(le(2, 4), new Uint8Array(32), new Uint8Array(32), hexToBytes(outpoint.txid).reverse(), le(outpoint.vout, 4), scriptCode, le(value, 8), le(sequence, 4), hashOutputs, le(0, 4), le(0x83, 4)));
}
// a DER signature (without its sighash byte) as r||s
function derToCompact(der) {
  let p = 2; const r = der.slice(p + 2, p + 2 + der[p + 1]); p += 2 + der[p + 1]; const s = der.slice(p + 2, p + 2 + der[p + 1]);
  const pad = (x) => { const y = x[0] === 0 ? x.slice(1) : x; const o = new Uint8Array(32); o.set(y, 32 - y.length); return o; };
  return concatBytes(pad(r), pad(s));
}
const verifies = (sigHex, digest) => { const sig = hexToBytes(sigHex); return secp.verify(derToCompact(sig.slice(0, -1)), digest, T.wallet.pub, { lowS: false }); };

// a note planned by the seller's rules, listed through the tool's own arguments
const cfg = stuckSellConfig({ floorSatsPerTac: 1000, startSatsPerTac: 1500 });
const note = { txid: '7e'.repeat(32), vout: 3, amount: tacUnits('123.45678901'), cls: 'shielded-pool exit' };
const [a] = planSells({ notes: [note], state: newState(), sales: [], ourPub: bytesToHex(T.wallet.pub), cfg, now: 1_800_000_000 }).actions;
ok(a && a.priceSats === saleSats(note.amount, 1500) && a.priceSats === 185186, 'the plan: 123.45678901 TAC at 1,500 sats a TAC is 185,186 sats (rounded up)', JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
const opened = { value: 546, amount: note.amount, blinding: 987654321n };
const r = await T.publishPreauthSale(publishArgs({ note, opened, priceSats: a.priceSats, expiry: Math.floor(Date.now() / 1000) + 3600 }));
const body = posted[0] && posted[0].body;
ok(!!body && posted[0].url.includes(`/assets/${TAC}/preauth-sales?network=mainnet`), 'the listing went to the book for TAC on mainnet');
ok(body.min_price_sats === a.priceSats && body.asset_opening.amount === String(note.amount) && body.asset_outpoint.txid === note.txid && body.asset_outpoint.vout === note.vout, 'it lists that note, whole, at that price');
ok(body.seller_payout_script === bytesToHex(PAYOUT) && body.seller_pubkey === bytesToHex(T.wallet.pub), 'paid to the key\'s own P2WPKH');
ok(body.seller_asset_spend_sig.endsWith('83'), 'signed SIGHASH_SINGLE|ANYONECANPAY');
ok(r.sale_id === body.sale_id && /^[0-9a-f]{32}$/.test(r.sale_id), 'the sale id comes back to the tool');

const at = (price, script = PAYOUT, value = 546) => sighashSingleAcp({ outpoint: note, value, pub: T.wallet.pub, out: { value: price, script } });
ok(verifies(body.seller_asset_spend_sig, at(a.priceSats)), 'the signature verifies over the planned price to the key\'s script');
ok(!verifies(body.seller_asset_spend_sig, at(a.priceSats - 1)), 'not over one sat less: a taker cannot pay under the price');
ok(!verifies(body.seller_asset_spend_sig, at(saleSats(note.amount, cfg.floorSatsPerTac))), 'not over the floor price either (only the price signed binds)');
ok(!verifies(body.seller_asset_spend_sig, at(a.priceSats, concatBytes(new Uint8Array([0x00, 0x14]), new Uint8Array(20)))), 'not to any other payee');
ok(!verifies(body.seller_asset_spend_sig, at(a.priceSats, PAYOUT, 600)), 'and over the note\'s own output value (BIP143 signs it)');

let threw = null;
try { publishArgs({ note, opened, priceSats: 500, expiry: 1 }); } catch (e) { threw = e; }
{ // a test asset of one's own (--network signet --asset): the listing names it, not TAC
  const other = 'ab'.repeat(32), pa = publishArgs({ note, opened, priceSats: 1000, expiry: 1, assetIdHex: other });
  if (pa.preResolvedAssetIdHex !== other || publishArgs({ note, opened, priceSats: 1000, expiry: 1 }).preResolvedAssetIdHex !== TAC) { console.log('FAIL the listing names the asset it was given, TAC by default'); process.exitCode = 1; }
  else console.log('ok   the listing names the asset it was given, TAC by default');
}
ok(!!threw, 'the tool will not hand the wallet a price under dust');

console.log(fails ? `\n${fails} stuck-sell signing check(s) FAILED` : '\nstuck-sell signing: all checks passed');
process.exit(fails ? 1 : 0);
