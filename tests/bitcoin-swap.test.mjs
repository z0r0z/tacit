// The functions the swap page's Bitcoin lane calls in tacit.js (bitcoinSwapQuote, bitcoinSwapFundsNeeded, bitcoinSwap, bitcoinSwapOutcome), against a chain
// and a worker that are answered here: the quote is the pool's constant-product formula over the reserves with the swaps in flight counted, the swap
// refuses what it should before it sends anything, and a swap that goes out is a commit and a reveal, broadcast in that order, that spends the exact amount.
//   node tests/bitcoin-swap.test.mjs

const store = new Map();
const el = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true });
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {}, body: el(), head: el(), documentElement: el() };
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear(), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost', hash: '', search: '', pathname: '/', protocol: 'http:', host: 'localhost', hostname: 'localhost' };
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', onLine: true, language: 'en' }, configurable: true }); } catch {}
globalThis.addEventListener = () => {};
globalThis.prompt = () => null; globalThis.alert = () => {}; globalThis.confirm = () => true;
globalThis.__TACIT_NO_INIT__ = true;
store.set('tacit-network-v1', 'signet');

import { createHash } from 'node:crypto';
import * as secp from '@noble/secp256k1';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils';
import { ripemd160 } from '@noble/hashes/ripemd160';

const dapp = await import('../dapp/tacit.js');

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { console.log(`  PASS  ${label}`); pass++; } else { console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); fail++; } };
const refuses = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(String(e?.message)); } };

const SK = hexToBytes('0c'.repeat(32));
dapp.wallet.priv = SK; dapp.wallet.pub = secp.getPublicKey(SK, true); dapp.wallet.mode = 'passkey';
const ADDR = dapp.wallet.address();
const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const POOL_ID = 'aa'.repeat(32), RA = 20000n, RB = 182704255n;
const BLINDING = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn;
let NOTE_TXID = 'ab'.repeat(32);

// The chain as a node keeps it. A transaction that spends what one already sent spends is a replacement, and it is refused when it pays less than
// what it would replace (the answer a node gives, whose "conflicting" fees count the first transaction and everything built on it). An address's UTXOs
// are the ones nothing sent spends. Two funding UTXOs, so that a swap built after a cut has another to pick.
const inputsOf = (hex) => {
  const b = Buffer.from(hex, 'hex'); let o = 4;
  if (b[o] === 0 && b[o + 1] === 1) o += 2;
  const vi = () => { const f = b[o++]; if (f < 0xfd) return f; const n = f === 0xfd ? 2 : 4; const v = b.readUIntLE(o, n); o += n; return v; };
  const ins = [];
  for (let n = vi(), k = 0; k < n; k++) { ins.push(`${Buffer.from(b.subarray(o, o + 32)).reverse().toString('hex')}:${b.readUInt32LE(o + 32)}`); o += 36; const sl = vi(); o += sl + 4; }
  return ins;
};
let FUNDING = [];
// A spent outpoint is never offered again, so each section that sends gets coins of its own, and an empty mempool.
let coinsN = 0, apiLags = false, posts = 0, rejectAt = 0;
const newCoins = () => {
  const id = (c) => c.toString(16).padStart(2, '0').repeat(32);
  coinsN++; NOTE_TXID = id(0xa0 + coinsN); broadcasts = []; posts = 0; rejectAt = 0; apiLags = false;
  FUNDING = [{ txid: id(0xe0 + coinsN), vout: 0, value: 5_000_000, status: { confirmed: true } }, { txid: id(0xd0 + coinsN), vout: 0, value: 3_000_000, status: { confirmed: true } }];
};
const spentBy = () => new Set(broadcasts.flatMap(inputsOf));
// A transaction as the explorer shows it (inputs with their witness, outputs with their scripts), read from the hex that was sent, and the TACIT envelope its
// first input's tapscript carries.
const esploraOf = (hex, txid) => {
  const b = Buffer.from(hex, 'hex'); let o = 4; const seg = b[o] === 0 && b[o + 1] === 1; if (seg) o += 2;
  const vi = () => { const f = b[o++]; if (f < 0xfd) return f; const n = f === 0xfd ? 2 : 4; const v = b.readUIntLE(o, n); o += n; return v; };
  const vin = [], vout = [];
  for (let n = vi(), k = 0; k < n; k++) { const id = Buffer.from(b.subarray(o, o + 32)).reverse().toString('hex'), vo = b.readUInt32LE(o + 32); o += 36; const sl = vi(); o += sl + 4; vin.push({ txid: id, vout: vo, witness: [] }); }
  for (let n = vi(), k = 0; k < n; k++) { const v = Number(b.readBigUInt64LE(o)); o += 8; const sl = vi(); vout.push({ value: v, scriptpubkey: b.subarray(o, o + sl).toString('hex') }); o += sl; }
  if (seg) for (const i of vin) for (let n = vi(), k = 0; k < n; k++) { const l = vi(); i.witness.push(b.subarray(o, o + l).toString('hex')); o += l; }
  return { txid, status: { confirmed: true, block_height: 800001 }, vin, vout };
};
const envelopeOf = (tx) => {
  const sc = Buffer.from(tx.vin[0].witness[1], 'hex'), pushes = []; let i = 0;
  while (i < sc.length) { const op = sc[i]; if (op > 0 && op <= 0x4b) { pushes.push(sc.subarray(i + 1, i + 1 + op)); i += 1 + op; } else if (op === 0x4c) { pushes.push(sc.subarray(i + 2, i + 2 + sc[i + 1])); i += 2 + sc[i + 1]; } else if (op === 0x4d) { const n = sc.readUInt16LE(i + 1); pushes.push(sc.subarray(i + 3, i + 3 + n)); i += 3 + n; } else i++; }
  return Buffer.concat(pushes.slice(3));
};
let chainTxs = new Map(), receiptUtxos = [];
// a segwit transaction's id: the double SHA-256 of it without the marker, flag and witnesses
const dsha = (hex) => {
  const b = Buffer.from(hex, 'hex'); let o = 6;
  const vi = () => { const f = b[o++]; if (f < 0xfd) return f; const n = f === 0xfd ? 2 : 4; const v = b.readUIntLE(o, n); o += n; return v; };
  const start = o; let ni = vi(); const nin = ni; for (let k = 0; k < ni; k++) { o += 36; const sl = vi(); o += sl + 4; }
  const no = vi(); for (let k = 0; k < no; k++) { o += 8; const sl = vi(); o += sl; }
  const body = b.subarray(start, o);
  for (let k = 0; k < nin; k++) for (let n = vi(), j = 0; j < n; j++) { const l = vi(); o += l; }
  const plain = Buffer.concat([b.subarray(0, 4), body, b.subarray(o)]);
  const h = (x) => createHash('sha256').update(x).digest();
  return Buffer.from(h(h(plain))).reverse().toString('hex');
};
let hints = [], hintRefusals = 0;
const outspends = new Map();
let swapReveal = null;
const ownScript = () => `0014${bytesToHex(ripemd160(createHash('sha256').update(dapp.wallet.pub).digest()))}`;

let head = { projected: { reserve_a: String(RA), reserve_b: String(RB) }, pending_count: 0 }, broadcasts = [], pools = [{ pool_id: POOL_ID, asset_a: TETH, asset_b: TAC, reserve_a: String(RA), reserve_b: String(RB), fee_bps: 30, validation: 'xcurve-verified' }];
newCoins();
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url), method = (opts.method || 'GET').toUpperCase();
  if (method === 'POST' && typeof opts.body === 'string' && opts.body.includes('"jsonrpc"')) return json({ jsonrpc: '2.0', id: JSON.parse(opts.body).id, result: '0x' + '00'.repeat(32) });
  if (u.includes('/amm/pools?')) return json({ pools });
  if (/\/amm\/pool\/[0-9a-f]{64}\/head/.test(u)) return json(head);
  if (u.endsWith('/v1/fees/recommended')) return json({ fastestFee: 10, halfHourFee: 5, hourFee: 2, economyFee: 1, minimumFee: 1 });
  if (u.includes('/scripthash/')) return json([]);
  if (/\/address\/(tb1p|bc1p)[0-9a-z]+\/utxo/.test(u)) return json(receiptUtxos);
  if (method === 'GET' && chainTxs.has(u.slice(-64)) && /\/tx\/[0-9a-f]{64}$/.test(u)) return json(chainTxs.get(u.slice(-64)));
  if (u.includes(`/address/${ADDR}/utxo`)) { const gone = apiLags ? new Set() : spentBy(); return json(FUNDING.filter((x) => !gone.has(`${x.txid}:${x.vout}`))); }
  if (method === 'POST' && u.endsWith('/tx')) {
    if (broadcasts.includes(opts.body)) return new Response('0'.repeat(64), { status: 200 });
    posts++;
    const gone = spentBy();
    if (posts === rejectAt || inputsOf(opts.body).some((k) => gone.has(k))) return new Response('sendrawtransaction RPC error: {"code":-26,"message":"insufficient fee, rejecting replacement ' + '0'.repeat(64) + ', less fees than conflicting txs; 0.000005 < 0.00001"}', { status: 400 });
    broadcasts.push(opts.body); return new Response('0'.repeat(64), { status: 200 });
  }
  if (/\/tx\/[0-9a-f]{64}\/outspend\/\d+$/.test(u)) { const m = u.match(/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/); return json(outspends.get(`${m[1]}:${m[2]}`) || { spent: false }); }
  if (method === 'GET' && /\/tx\/[0-9a-f]{64}$/.test(u)) return broadcasts.length ? json({ txid: u.slice(-64), status: { confirmed: false }, vout: [], vin: [] }) : json({ error: 'Not found' }, 404);
  if (u.includes('/blocks/tip/height')) return new Response('800000', { status: 200 });
  if (u.includes('/amm/swap-accepted')) return json(swapAccepted);
  if (u.includes('/amm/swap-hint')) { hints.push(JSON.parse(opts.body).txid); return hintRefusals-- > 0 ? json({ error: 'tx not found on mainnet' }, 404) : json({ ok: true }); }
  return json({ error: 'mock: no handler for ' + u }, 404);
};
let swapAccepted = { accepted: false };
dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 2000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 2000n, blinding: BLINDING }] }]]));

const curve = (din) => { const g = 9970n; return (RB * g * din) / (RA * 10000n + g * din); };

console.log('The quote:');
{
  const q = await dapp.bitcoinSwapQuote({ fromAid: TETH, toAid: TAC, amountIn: 2000n, slipBps: 100 });
  ok('0.00002 tETH quotes the pool formula\'s output', q?.kind === 'direct' && q.deltaOut === curve(2000n) && q.deltaOut === 16564166n, String(q?.deltaOut));
  ok('the least it takes is 1% under that', q.minOut === (q.deltaOut * 9900n) / 10000n && q.minOut === 16398524n);
  ok('the pool, its fee and the direction are named', q.poolId === POOL_ID && q.feeBps === 30 && q.direction === 0 && q.reserveA === RA && q.reserveB === RB);
  const back = await dapp.bitcoinSwapQuote({ fromAid: TAC, toAid: TETH, amountIn: 100000000n, slipBps: 50 });
  ok('the other way round it prices TAC into tETH', back.direction === 1 && back.deltaOut === (RA * 9970n * 100000000n) / (RB * 10000n + 9970n * 100000000n));
  ok('a pair with no pool is null', (await dapp.bitcoinSwapQuote({ fromAid: TETH, toAid: 'dd'.repeat(32), amountIn: 1000n })) === null);
  head = { projected: { reserve_a: '30000', reserve_b: '121802836' }, pending_count: 2 };
  const moved = await dapp.bitcoinSwapQuote({ fromAid: TETH, toAid: TAC, amountIn: 2000n, fresh: true });
  ok('swaps still in flight are counted: it quotes against the projected reserves', moved.pending === 2 && moved.reserveA === 30000n && moved.deltaOut < q.deltaOut, String(moved.deltaOut));
  head = { projected: { reserve_a: String(RA), reserve_b: String(RB) }, pending_count: 0 };
}

console.log('\nThe fees:');
{
  const need = await dapp.bitcoinSwapFundsNeeded();
  ok('it asks for sats in whole 500s, with room beyond the fees', need % 500 === 0 && need >= 3900, String(need));
}

// Pool swaps and adds use only notes reflection tracks: every note in this file is tracked unless a case says otherwise.
const ALL_TRACKED = { get: () => ({ tracked: true }), size: 1 };
dapp._testSetTrackedNotes(ALL_TRACKED);

console.log('\nThe swap refuses before it sends anything:');
{
  broadcasts = [];
  const ARGS = { fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n };
  ok('a floor of nothing', await refuses(() => dapp.bitcoinSwap({ ...ARGS, minOut: 0n }), /rounds to zero/));
  ok('a floor above what the pool gives', await refuses(() => dapp.bitcoinSwap({ ...ARGS, minOut: 16564167n }), /moved past your floor/));
  ok('a pair with no pool', await refuses(() => dapp.bitcoinSwap({ ...ARGS, toAid: 'dd'.repeat(32) }), /no pool/));
  ok('more than the key holds', await refuses(() => dapp.bitcoinSwap({ ...ARGS, amountIn: 5000n }), /exceeds free balance/));
  ok('and nothing was broadcast by any of them', broadcasts.length === 0, `${broadcasts.length} broadcasts`);
}

console.log('\nA pool swap whose notes reflection does not track:');
{
  newCoins();
  dapp._testSetTrackedNotes({ get: () => null, size: 0 });
  ok('is refused before anything is sent, in plain words', await refuses(() => dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }), /can't be used in the pool right now/));
  ok('and nothing was broadcast', broadcasts.length === 0, `${broadcasts.length}`);
  dapp._testSetTrackedNotes(ALL_TRACKED);
}

console.log('\nThe replay check reads the chain height:');
{
  const c = await dapp.bitcoinPoolCheck(POOL_ID);
  ok('the pool replay gets a block height and goes on (it gave up here, silently, until 2026-12-02)', !/tip height/i.test(String(c.reason || '')), JSON.stringify(c, (k, v) => typeof v === 'bigint' ? String(v) : v).slice(0, 200));
}

console.log('\nA swap that goes out:');
{
  newCoins(); const stages = []; hints = []; hintRefusals = 1;
  const r = await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n, onProgress: (s) => stages.push(s) });
  ok('it reports the check, the preparation and the send', ['check', 'prepare', 'send'].every((s) => stages.includes(s)), stages.join());
  ok('a note of exactly that amount needs no cutting: no prep transaction', r.prepTxid === null);
  ok('a commit and then a reveal are broadcast', broadcasts.length === 2, `${broadcasts.length} broadcasts`);
  ok('it returns the reveal\'s id and the floor it sent', typeof r.revealTxid === 'string' && r.revealTxid.length === 64 && r.floor === 16398524n, `${r.revealTxid} ${r.floor}`);
  // the fee follows the next-block rate (10 sat/vB in this market, where the within-an-hour rate is 2)
  {
    const commit = esploraOf(broadcasts[0], '0'.repeat(64)), reveal = esploraOf(broadcasts[1], r.revealTxid);
    swapReveal = reveal;
    // the sats change of the first transaction comes back to the key's own address, never to its Taproot address (where nothing counts it)
    ok('the swap\'s sats change goes to the key\'s own address', commit.vout.length === 2 && commit.vout[1].scriptpubkey === ownScript(), commit.vout[1]?.scriptpubkey);
    const paid = commit.vout[0].value + 546 - reveal.vout.reduce((t, o) => t + o.value, 0), need = await dapp.bitcoinSwapFundsNeeded();
    ok('a swap is built at the next-block rate, and asks for sats at it', paid >= 3000 && need >= 16000, `reveal fee ${paid}, asks ${need}`);
  }
  // the API often has not seen the transaction yet when the notice arrives: it is told again until it takes it
  await new Promise((res) => setTimeout(res, 3000));
  ok('a pending-swap notice the API cannot take yet (404) is sent again, and stops once taken', hints.length === 2 && hints.every((h) => h === r.revealTxid), `${hints.length} sends`);
}

console.log('\nA swap from a bigger note:');
{
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 5000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 5000n, blinding: BLINDING }] }]]));
  newCoins(); const stages = [];
  const r = await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n, onProgress: (s) => stages.push(s) });
  ok('the exact amount is cut first (a transaction pair), then the swap goes out (another)', broadcasts.length === 4 && /^[0-9a-f]{64}$/.test(r.prepTxid || ''), `${broadcasts.length} broadcasts, prep ${r.prepTxid}`);
  ok('the swap is the one that spends the cut note, and its id is returned', r.revealTxid.length === 64 && r.revealTxid !== r.prepTxid);
}

console.log('\nWhat a swap paid to the Taproot address:');
{
  newCoins();
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 2000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 2000n, blinding: BLINDING }] }]]));
  const r = await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n });
  const tx = esploraOf(broadcasts[1], r.revealTxid); chainTxs.set(r.revealTxid, tx);
  const env = envelopeOf(tx), commitment = env.subarray(202, 235).toString('hex');
  const at = (vout, value = 546) => ({ txid: r.revealTxid, vout, value, status: { confirmed: true } });
  const asJson = (n) => JSON.stringify(n, (k, v) => (typeof v === 'bigint' ? String(v) : v));
  receiptUtxos = [at(1), at(2)];
  swapAccepted = { accepted: false };
  dapp.clearValidatorCaches();
  ok('a swap the pool has not decided is not listed', (await dapp.swapReceiptNotes()).length === 0);
  swapAccepted = { accepted: true, outcome: 'execute', delta_out_actual: String(r.quoted), receipt: { asset_id: TAC, commitment } };
  dapp.clearValidatorCaches();
  const notes = await dapp.swapReceiptNotes();
  ok('the receipt of an executed swap is listed, with its amount, its token and its output', notes.length === 1 && notes[0].vout === 1 && notes[0].amount === r.quoted && notes[0].assetIdHex === TAC && notes[0].confirmed === true && notes[0].sats === 546 && notes[0].source === 'swap', asJson(notes));
  ok('the swap\'s second output (nothing to hold) is not', !notes.some((n) => n.vout === 2));
  swapAccepted = { accepted: true, outcome: 'execute', delta_out_actual: String(r.quoted + 1n), receipt: { asset_id: TAC, commitment } };
  dapp.clearValidatorCaches();
  ok('an amount that is not the one the output commits to is not listed', (await dapp.swapReceiptNotes()).length === 0);
  swapAccepted = { accepted: true, outcome: 'pass_through', delta_out_actual: null, receipt: null, pass_reason: 'floor miss', refund_amount: '2000' };
  dapp.clearValidatorCaches();
  ok('a swap that was refunded has no receipt to list', (await dapp.swapReceiptNotes()).length === 0);
  {
    // a refund as the pool records it: what was paid in, back in the same output, committed under the swap's own blinding
    const rw = await import('../dapp/bulletproofs.js'), dec = (await import('../worker/src/index.js')).decodeTSwapVarPayload(new Uint8Array(env));
    const back = Buffer.from(rw.pedersenCommit(2000n, BigInt('0x' + dec.r_receipt)).toRawBytes(true)).toString('hex');
    swapAccepted = { accepted: true, outcome: 'passthrough', delta_out_actual: null, refund_amount: '2000', pass_reason: 'slippage', receipt: { asset_id: TETH, commitment: back } };
    dapp.clearValidatorCaches();
    const got = await dapp.swapReceiptNotes();
    ok('a refunded swap\'s tokens are listed where they landed, with the token paid in', got.length === 1 && got[0].vout === 1 && got[0].amount === 2000n && got[0].assetIdHex === TETH, got.map((n) => `${n.amount} ${n.assetIdHex.slice(0, 6)}`).join());
    swapAccepted = { ...swapAccepted, refund_amount: '2001' };
    dapp.clearValidatorCaches();
    ok('and not at an amount the output does not commit to', (await dapp.swapReceiptNotes()).length === 0);
  }
  receiptUtxos = [{ txid: 'ab'.repeat(32), vout: 1, value: 546, status: { confirmed: true } }];
  ok('an output of some other transaction is not a swap\'s receipt', (await dapp.swapReceiptNotes()).length === 0);
  receiptUtxos = [];
}

console.log('\nThe chain API is a moment behind (it still lists what the cut spent):');
{
  newCoins(); apiLags = true;
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 5000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 5000n, blinding: BLINDING }] }]]));
  let err = null, r = null;
  try { r = await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }); } catch (e) { err = e; }
  ok('the swap is not built on the coins the cut spent (the node would refuse it as a cheaper replacement)', !err && broadcasts.length === 4, err ? String(err.message) : `${broadcasts.length} broadcasts`);
  const used = broadcasts.slice(0, 3).map((h) => inputsOf(h)[0]);
  ok('the swap\'s commit pays from the other funding coin', !err && used[0] !== used[2], used.join(' / '));
  let again = null;
  try { await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }); } catch (e) { again = e; }
  ok('the same note, still listed, is not cut again while its spend settles', /still settling/.test(String(again?.message)), String(again?.message));
  ok('and nothing more was sent', broadcasts.length === 4, `${broadcasts.length} broadcasts`);
}

// mainnet 2026-12-02: a key whose plain sats are ONE coin. The cut spends it, and the explorer does not list the cut's change for a while.
console.log('\nOne coin of sats, and the explorer has not listed the cut\'s change yet:');
for (const lag of [false, true]) {
  dapp._testClearRecentSpends(); newCoins(); apiLags = lag; FUNDING = [FUNDING[0]];
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 5000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 5000n, blinding: BLINDING }] }]]));
  let err = null;
  try { await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }); } catch (e) { err = e; }
  const cutCommit = broadcasts[0] ? dsha(broadcasts[0]) : '';
  ok(`one press cuts and swaps${lag ? ' (the spent coin still listed too)' : ''}`, !err && broadcasts.length === 4, err ? String(err.message) : `${broadcasts.length} broadcasts`);
  ok('the swap\'s commit pays from the cut\'s own change', !err && inputsOf(broadcasts[2])[0] === `${cutCommit}:1`, !err ? `${inputsOf(broadcasts[2])[0]} vs ${cutCommit}:1` : '');
}
{
  dapp._testClearRecentSpends(); newCoins(); FUNDING = [];
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 2000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 2000n, blinding: BLINDING }] }]]));
  let err = null;
  try { await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }); } catch (e) { err = e; }
  ok('with no sats at all it says so in words, and sends nothing', /Not enough free sats/.test(String(err?.message)) && /try again in a minute/i.test(String(err?.message)) && broadcasts.length === 0, String(err?.message));
}

dapp._testClearRecentSpends();
console.log('\nA conflict that gets through is said in words:');
{
  newCoins(); rejectAt = 3;
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 5000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 5000n, blinding: BLINDING }] }]]));
  let err = null;
  try { await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }); } catch (e) { err = e; }
  const m = String(err?.message);
  ok('the swap commit refused as a replacement: no node text, what to do, and the cut stays', /has not confirmed yet/.test(m) && /amount you cut stays in your wallet/.test(m) && !/API 400|sendrawtransaction|\{/.test(m), m);
  newCoins(); rejectAt = 1;
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 2000n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 2000n, blinding: BLINDING }] }]]));
  err = null;
  try { await dapp.bitcoinSwap({ fromAid: TETH, toAid: TAC, amountIn: 2000n, minOut: 16398524n }); } catch (e) { err = e; }
  ok('with no cut made, it does not say one stays', /has not confirmed yet/.test(String(err?.message)) && !/you cut/.test(String(err?.message)), String(err?.message));
}

console.log('\nWhat became of a sent swap:');
{
  swapAccepted = { accepted: false };
  ok('not yet seen: waiting', (await dapp.bitcoinSwapOutcome('cc'.repeat(32))).state === 'waiting');
  swapAccepted = { accepted: true, outcome: 'execute', delta_out_actual: '16500000' };
  const f = await dapp.bitcoinSwapOutcome('cc'.repeat(32));
  ok('filled, with what it got', f.state === 'filled' && f.got === 16500000n);
  swapAccepted = { accepted: true, outcome: 'pass_through', pass_reason: 'floor miss', refund_amount: '2000' };
  const p = await dapp.bitcoinSwapOutcome('cc'.repeat(32));
  ok('refunded, with why and how much', p.state === 'refunded' && p.reason === 'floor miss' && p.refund === 2000n);
}


// ── liquidity: the pool page (bitcoinPoolRead), the key's position, and the add (bitcoinPoolAdd), checked against what the pool's indexer runs on it ──
console.log('\nThe pool, as the Pool view reads it:');
const worker = await import('../worker/src/index.js');
worker.AMM_HELD_POOLS?.clear();   // the scan sections below replay this pool's own transactions with no pool held
if (worker.AMM_MAINNET_FOLLOW) worker.AMM_MAINNET_FOLLOW.all = false;
const REAL_ID = 'aa3eab26215844c32ba27ed51413c48f881b4c605a233a5ccd169517bf33eb79';
const bp = await import('../dapp/bulletproofs.js');
const RA2 = 178275n, RB2 = 20668520n, SH = 1911566n, LP_AID = '1f11752812aad46b9e5a58b0510b98493c71da53ce675284bc3e59e46d8dd8c3';
pools = [{ pool_id: REAL_ID, capability_flags: 0, protocol_fee_address: '00'.repeat(33), protocol_fee_bps: 0, asset_a: TETH, asset_b: TAC, lp_asset_id: LP_AID, reserve_a: String(RA2), reserve_b: String(RB2), lp_total_shares: String(SH), fee_bps: 30, validation: 'verified', last_swap_height: 978339, last_swap_txid: 'cd'.repeat(32) }];
head = { projected: { reserve_a: String(RA2), reserve_b: String(RB2) }, pending_count: 0 };
dapp.clearValidatorCaches?.();
{
  const p = await dapp.bitcoinPoolRead({ assetA: TAC, assetB: TETH, fresh: true });
  ok('the pair is found whichever way it is asked, with its reserves, shares and fee', p?.poolId === REAL_ID && p.assetA === TETH && p.assetB === TAC && p.reserveA === RA2 && p.reserveB === RB2 && p.supply === SH && p.feeBps === 30, JSON.stringify(p, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  ok('the last swap and the share asset are named', p.lastSwapHeight === 978339 && p.lpAssetId === LP_AID && p.pending === 0);
  ok('a pair with no pool is null', (await dapp.bitcoinPoolRead({ assetA: TETH, assetB: 'dd'.repeat(32) })) === null);
  head = { projected: { reserve_a: String(RA2), reserve_b: String(RB2) }, pending_count: 2 };
  ok('swaps in flight are counted', (await dapp.bitcoinPoolRead({ assetA: TETH, assetB: TAC, fresh: true })).pending === 2);
  head = { projected: { reserve_a: String(RA2), reserve_b: String(RB2) }, pending_count: 0 };
  const need = await dapp.bitcoinPoolFundsNeeded();
  ok('an add asks for sats in whole 500s, more than a swap does', need % 500 === 0 && need > (await dapp.bitcoinSwapFundsNeeded()), String(need));
}

console.log('\nThe key\'s liquidity:');
{
  dapp._testSetScanHoldingsOverride(() => new Map([[LP_AID, { balance: 19115n, utxos: [{ utxo: { txid: 'ee'.repeat(32), vout: 0, value: 546, status: { confirmed: true } }, amount: 19115n, blinding: BLINDING }] }]]));
  const pos = await dapp.bitcoinPoolPositions();
  ok('the share notes are listed against their pool, with what they are worth', pos.length === 1 && pos[0].poolId === REAL_ID && pos[0].shares === 19115n && pos[0].total === SH && pos[0].worth.deltaA === (RA2 * 19115n) / SH && pos[0].worth.deltaB === (RB2 * 19115n) / SH, JSON.stringify(pos, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  dapp._testSetScanHoldingsOverride(() => new Map());
  ok('a key with none has no position', (await dapp.bitcoinPoolPositions()).length === 0);
}

console.log('\nAn add refuses before it sends anything:');
const addFor = (x) => { const da = x, db = (x * RB2 + RA2 - 1n) / RA2; return { da, db, shares: (da * SH) / RA2 }; };
{
  broadcasts = []; const P = addFor(17828n);
  const A = { poolId: REAL_ID, deltaA: P.da, deltaB: P.db };
  ok('an amount of nothing', await refuses(() => dapp.bitcoinPoolAdd({ ...A, deltaB: 0n }), /more than zero/));
  ok('a pool that does not exist', await refuses(() => dapp.bitcoinPoolAdd({ ...A, poolId: 'ab'.repeat(32) }), /no pool/));
  ok('an amount too small to mint a share', await refuses(() => dapp.bitcoinPoolAdd({ poolId: REAL_ID, deltaA: 1n, deltaB: 1n }), /too small/));
  head = { projected: { reserve_a: String(RA2), reserve_b: String(RB2) }, pending_count: 1 };
  ok('a swap still settling (it would move the price under the add)', await refuses(() => dapp.bitcoinPoolAdd(A), /still settling/));
  head = { projected: { reserve_a: String(RA2), reserve_b: String(RB2) }, pending_count: 0 };
  dapp._testSetScanHoldingsOverride(() => new Map([[TETH, { balance: 100n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: 100n, blinding: BLINDING }] }]]));
  ok('more than the key holds', await refuses(() => dapp.bitcoinPoolAdd(A), /exceeds free balance|not enough|failed to carve/i));
  ok('and nothing was broadcast by any of them', broadcasts.length === 0, `${broadcasts.length} broadcasts`);
}

console.log('\nAn add that cuts both tokens, from one coin of sats:');
{
  dapp._testClearRecentSpends(); newCoins(); FUNDING = [FUNDING[0]]; const P = addFor(17828n), TAC_NOTE = 'f2'.repeat(32);
  dapp._testSetScanHoldingsOverride(() => new Map([
    [TETH, { balance: P.da + 500n, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: P.da + 500n, blinding: BLINDING }] }],
    [TAC, { balance: P.db + 700n, utxos: [{ utxo: { txid: TAC_NOTE, vout: 1, value: 546 }, amount: P.db + 700n, blinding: BLINDING }] }],
  ]));
  let err = null;
  try { await dapp.bitcoinPoolAdd({ poolId: REAL_ID, deltaA: P.da, deltaB: P.db }); } catch (e) { err = e; }
  ok('one press cuts twice and adds (three transaction pairs)', !err && broadcasts.length === 6, err ? String(err.message) : `${broadcasts.length} broadcasts`);
}

dapp._testClearRecentSpends();
console.log('\nAn add that goes out, read as the pool\'s indexer reads it:');
{
  newCoins(); const P = addFor(17828n), TAC_NOTE = 'f1'.repeat(32), TAC_BLINDING = 0x0fedcba9876543210fedcba9876543210fedcba9876543210fedcba987654321n;
  dapp._testSetScanHoldingsOverride(() => new Map([
    [TETH, { balance: P.da, utxos: [{ utxo: { txid: NOTE_TXID, vout: 1, value: 546 }, amount: P.da, blinding: BLINDING }] }],
    [TAC, { balance: P.db, utxos: [{ utxo: { txid: TAC_NOTE, vout: 1, value: 546 }, amount: P.db, blinding: TAC_BLINDING }] }],
  ]));
  const stages = [];
  const r = await dapp.bitcoinPoolAdd({ poolId: REAL_ID, deltaA: P.da, deltaB: P.db, onProgress: (x) => stages.push(x) });
  ok('exact notes need no cutting: a commit and a reveal, in that order', broadcasts.length === 2 && r.revealTxid.length === 64 && r.commitTxid.length === 64, `${broadcasts.length} broadcasts`);
  ok('it reports its steps', ['check', 'carve:assetA', 'carve:assetB'].every((x) => stages.includes(x)), stages.join());
  ok('the shares it declares are what the pool mints for that pair', r.shares === P.shares && r.shares === worker.ammLpAddShares(P.da, P.db, RA2, RB2, SH), String(r.shares));
  const tx = esploraOf(broadcasts[1], r.revealTxid), env = envelopeOf(tx);
  const d = worker.decodeTLpAddPayload(new Uint8Array(env));
  ok('the indexer decodes it as a variant-0 add of the pair, in the pool\'s order', !!d && d.kind === 'lp_add' && d.variant === 0 && d.asset_a === TETH && d.asset_b === TAC, d ? `${d.kind} ${d.variant}` : 'null');
  ok('its deltas and its share amount are the ones asked', !!d && BigInt(d.delta_a) === P.da && BigInt(d.delta_b) === P.db && BigInt(d.share_amount) === P.shares);
  ok('the share opens to the commitment it carries', !!d && bp.pedersenCommit(BigInt(d.share_amount), BigInt('0x' + d.share_r)).toRawBytes(true).every((b, i) => b === Buffer.from(d.share_c_secp, 'hex')[i]));
  const xonly = (v) => { const spk = tx.vout[v].scriptpubkey; return /^5120[0-9a-f]{64}$/.test(spk) ? Buffer.from(spk.slice(4), 'hex') : Buffer.alloc(32); };
  ok('the reveal spends the two exact notes and pays the share to the key and the refunds to its Taproot address', tx.vin.length === 3 && tx.vin[1].txid === NOTE_TXID && tx.vin[2].txid === TAC_NOTE && /^0014[0-9a-f]{40}$/.test(tx.vout[0].scriptpubkey) && /^5120/.test(tx.vout[1].scriptpubkey) && /^5120/.test(tx.vout[2].scriptpubkey));
  const sideA = worker.ammLpAddKernelVerify({ variant: 0, poolId: hexToBytes(REAL_ID), assetX: hexToBytes(TETH), deltaX: P.da, shareAmount: P.shares, shareCSecpBytes: hexToBytes(d.share_c_secp), inputsX: [{ txid: NOTE_TXID, vout: 1 }], inputCommitments: [bp.pedersenCommit(P.da, BLINDING).toRawBytes(true)], sig64: hexToBytes(d.kernel_sig_a), expiryHeight: d.expiry_height >>> 0, refundDestXonly: xonly(1), refundBlinding: hexToBytes(d.refund_a_blinding) });
  const sideB = worker.ammLpAddKernelVerify({ variant: 0, poolId: hexToBytes(REAL_ID), assetX: hexToBytes(TAC), deltaX: P.db, shareAmount: P.shares, shareCSecpBytes: hexToBytes(d.share_c_secp), inputsX: [{ txid: TAC_NOTE, vout: 1 }], inputCommitments: [bp.pedersenCommit(P.db, TAC_BLINDING).toRawBytes(true)], sig64: hexToBytes(d.kernel_sig_b), expiryHeight: d.expiry_height >>> 0, refundDestXonly: xonly(2), refundBlinding: hexToBytes(d.refund_b_blinding) });
  ok('both kernel signatures verify under the pool\'s own id (the indexer\'s check)', sideA && sideB, `A ${sideA} B ${sideB}`);
  // the fee follows the next-block rate (10 sat/vB in this market, where the within-an-hour rate is 2)
  const commit = esploraOf(broadcasts[0], r.commitTxid), paid = commit.vout[0].value + 546 * 2 - tx.vout.reduce((t, o) => t + o.value, 0);
  ok('a pool op is built at the next-block rate, not the within-an-hour one', (await dapp.bitcoinPoolFeeRate()) === 10 && paid >= 4000, `reveal fee ${paid}`);
}

// A page that has not read the pool list yet (a fresh visit) scans a key holding the share the add above minted: the real holdings scan, no stand-in.
console.log('\nThe share an add minted, found by a fresh page:');
{
  const reveal = broadcasts[1], revealId = (await import('@noble/hashes/sha256')).sha256;
  const b = Buffer.from(reveal, 'hex'); let o = 6;
  const vi = () => { const f = b[o++]; if (f < 0xfd) return f; const n = f === 0xfd ? 2 : 4; const v = b.readUIntLE(o, n); o += n; return v; };
  for (let n = vi(), k = 0; k < n; k++) { o += 36; const sl = vi(); o += sl + 4; }
  for (let n = vi(), k = 0; k < n; k++) { o += 8; const sl = vi(); o += sl; }
  const noWitness = Buffer.concat([b.subarray(0, 4), b.subarray(6, o), b.subarray(b.length - 4)]);
  const txid = Buffer.from(revealId(revealId(noWitness))).reverse().toString('hex');
  chainTxs.set(txid, { ...esploraOf(reveal, txid) });
  FUNDING = [{ txid, vout: 0, value: 546, status: { confirmed: true, block_height: 800001 } }];
  const net = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (String(url).includes('/amm/op-accepted') ? json({ accepted: true, op: 'lp_add', height: 800001, since_height: 1, scanned_height: 800010 }) : String(url).includes(`/address/${ADDR}/utxo`) ? json(FUNDING) : net(url, opts));
  broadcasts = [];
  dapp._testSetScanHoldingsOverride(null);
  dapp.clearValidatorCaches?.();
  // on mainnet a note a pool paid out is the one reflection's checked set holds: not yet, then held at the share's commitment
  const shareC = worker.decodeTLpAddPayload(new Uint8Array(envelopeOf(chainTxs.get(txid)))).share_c_secp;
  const { keccak_256 } = await import('@noble/hashes/sha3');
  const sa = (await import('@noble/secp256k1')).ProjectivePoint.fromHex(shareC).toAffine(), be = (n) => n.toString(16).padStart(64, '0');
  const shareTracked = { asset: LP_AID, commitmentHash: Buffer.from(keccak_256(Buffer.from(be(sa.x) + be(sa.y), 'hex'))).toString('hex'), authKey: '00'.repeat(32), bound: false };
  dapp._testSetTrackedNotes({ height: 800000, size: 0, get: () => null });
  dapp._testForgetAmmPools();
  const early = (await dapp.scanHoldings(true)).get(LP_AID);
  ok('before reflection reaches the add, the share is not counted yet', !early?.balance, early ? `${early.balance}` : '');
  dapp._testSetTrackedNotes({ height: 800010, size: 1, get: (t, v) => (t === txid && Number(v) === 0 ? shareTracked : null) });
  dapp.clearValidatorCaches?.();
  dapp._testForgetAmmPools();
  const held = await dapp.scanHoldings(true);
  const share = held.get(LP_AID);
  ok('once it holds it, the read shows it, with the amount the add declared', share?.balance === addFor(17828n).shares && share.utxos.length === 1, share ? `${share.balance} in ${share.utxos.length}, unverified ${share.unverified?.length}` : 'no share entry');
  dapp._testForgetAmmPools();
  const pos = await dapp.bitcoinPoolPositions();
  ok('and so does the first read of the position', pos.length === 1 && pos[0].shares === addFor(17828n).shares, JSON.stringify(pos.map((x) => String(x.shares))));

  globalThis.fetch = net;
}

// ── taking liquidity out: the real builder with its real proof, read as the pool's indexer reads it and checked against the pool's own verification key.
// Needs the ceremony's lp_remove proving key and the AMM verification key (6.4 MB, not in the repo):
//   AMM_REMOVE_ZKEY=<bafybeid6j7prcptds2yidi2ksyceldo2zkq4lscp77swfkgsixh7igbdpy> AMM_VK_JSON=<bafkreibjpe4xfqtq2ziki4uupydnkeiakqi76m674xtdhmxnfbrn4iomp4> node tests/bitcoin-swap.test.mjs
if (!process.env.AMM_REMOVE_ZKEY || !process.env.AMM_VK_JSON) console.log('\nA remove that goes out: SKIPPED (set AMM_REMOVE_ZKEY and AMM_VK_JSON)');
else {
  console.log('\nA remove that goes out, read as the pool\'s indexer reads it:');
  const fs = await import('node:fs');
  const zkey = fs.readFileSync(process.env.AMM_REMOVE_ZKEY), vk = JSON.parse(fs.readFileSync(process.env.AMM_VK_JSON)).lp_remove;
  const sigma = await import('../dapp/amm-sigma.js'), bjj = await import('../dapp/amm-bjj.js');
  const { sha256 } = await import('@noble/hashes/sha256');
  const net = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (/\/ceremony\/005a38bf/.test(u)) return json({ state: { head_cid: 'bafybeid6j7prcptds2yidi2ksyceldo2zkq4lscp77swfkgsixh7igbdpy' } });
    if (u.includes('/ipfs/bafybeid6j7')) return new Response(new Uint8Array(zkey), { status: 200 });
    if (u.startsWith('file:')) return new Response(new Uint8Array(fs.readFileSync(new URL(u))), { status: 200 });
    return net(url, opts);
  };
  newCoins();
  const SHARES = 536128n, RA3 = 278275n, RB3 = 32262138n, S3 = 2983822n, LP_NOTE = 'a7'.repeat(32), LP_BLIND = 0x0abc4567890abcdef0123456789abcdef0123456789abcdef0123456789abcdn;
  pools = [{ ...pools[0], reserve_a: String(RA3), reserve_b: String(RB3), lp_total_shares: String(S3) }];
  head = { projected: { reserve_a: String(RA3), reserve_b: String(RB3) }, pending_count: 0 };
  dapp._testSetScanHoldingsOverride(() => new Map([[LP_AID, { balance: SHARES, utxos: [{ utxo: { txid: LP_NOTE, vout: 0, value: 546, status: { confirmed: true } }, amount: SHARES, blinding: LP_BLIND }] }]]));
  broadcasts = [];
  ok('a share this key does not hold is refused', await refuses(() => dapp.bitcoinPoolRemove({ poolId: REAL_ID, notes: [{ txid: 'ff'.repeat(32), vout: 0 }] }), /not in this wallet/));
  head = { projected: { reserve_a: String(RA3), reserve_b: String(RB3) }, pending_count: 1 };
  ok('a swap still settling is waited for', await refuses(() => dapp.bitcoinPoolRemove({ poolId: REAL_ID, notes: [{ txid: LP_NOTE, vout: 0 }] }), /still settling/));
  head = { projected: { reserve_a: String(RA3), reserve_b: String(RB3) }, pending_count: 0 };
  ok('and nothing was broadcast', broadcasts.length === 0);
  const stages = [];
  const r = await dapp.bitcoinPoolRemove({ poolId: REAL_ID, notes: [{ txid: LP_NOTE, vout: 0 }], onProgress: (x) => stages.push(x) });
  ok('it downloads the key, proves and sends a commit and a reveal', broadcasts.length === 2 && ['proof:key', 'proof:prove'].every((x) => stages.includes(x)), stages.join());
  const want = worker.ammLpRemoveOutputs(SHARES, RA3, RB3, S3);
  ok('what comes back is the pool\'s own proportional figure', r.deltaA === want.deltaA && r.deltaB === want.deltaB && r.shares === SHARES, `${r.deltaA} ${r.deltaB}`);
  const tx = esploraOf(broadcasts[1], r.revealTxid), d = worker.decodeTLpRemovePayload(new Uint8Array(envelopeOf(tx)));
  ok('the indexer decodes a remove of the pair with those figures', !!d && d.asset_a === TETH && d.asset_b === TAC && BigInt(d.delta_a) === want.deltaA && BigInt(d.delta_b) === want.deltaB && BigInt(d.share_amount) === SHARES);
  ok('it spends the share note and pays both tokens to the key\'s Bitcoin address, the refund to its Taproot address', tx.vin.length === 2 && tx.vin[1].txid === LP_NOTE && /^0014/.test(tx.vout[0].scriptpubkey) && /^0014/.test(tx.vout[1].scriptpubkey) && /^5120/.test(tx.vout[2].scriptpubkey));
  const refundX = Buffer.from(tx.vout[2].scriptpubkey.slice(4), 'hex');
  ok('the indexer\'s kernel check passes', worker.ammLpRemoveKernelVerify({ poolId: hexToBytes(REAL_ID), shareAmount: SHARES, deltaA: want.deltaA, deltaB: want.deltaB, recvACSecpBytes: hexToBytes(d.recv_a_c_secp), recvBCSecpBytes: hexToBytes(d.recv_b_c_secp), lpInputs: [{ txid: LP_NOTE, vout: 0 }], lpInputCommitments: [bp.pedersenCommit(SHARES, LP_BLIND).toRawBytes(true)], refundDestXonly: new Uint8Array(refundX), sig64: hexToBytes(d.kernel_sig_lp) }));
  ok('both payout commitments carry a valid cross-curve proof', sigma.verifyXCurve(hexToBytes(d.recv_a_xcurve_sigma), hexToBytes(d.recv_a_c_secp), hexToBytes(d.recv_a_c_bjj)) && sigma.verifyXCurve(hexToBytes(d.recv_b_xcurve_sigma), hexToBytes(d.recv_b_c_secp), hexToBytes(d.recv_b_c_bjj)));
  const decoded = (await import('../dapp/amm-envelope.js')).decodeLpRemove(new Uint8Array(envelopeOf(tx)));
  const frOf = (b) => BigInt('0x' + Buffer.from(sha256(b)).toString('hex')) % bjj.P_FR;
  const pa = bjj.unpackPoint(decoded.recvACBJJ), pb = bjj.unpackPoint(decoded.recvBCBJJ);
  const pub = [frOf(hexToBytes(REAL_ID)), SHARES, want.deltaA, want.deltaB, pa[0], pa[1], pb[0], pb[1]].map(String);
  const P = decoded.proof, big = (o) => BigInt('0x' + Buffer.from(P.slice(o, o + 32)).toString('hex')).toString();
  const { snarkjs } = await import('../dapp/vendor/tacit-mixer.min.js');
  const proof = { pi_a: [big(0), big(32), '1'], pi_b: [[big(64), big(96)], [big(128), big(160)], ['1', '0']], pi_c: [big(192), big(224), '1'], protocol: 'groth16', curve: 'bn128' };
  let good = await snarkjs.groth16.verify(vk, pub, proof);
  if (!good) { proof.pi_b = [[big(96), big(64)], [big(160), big(128)], ['1', '0']]; good = await snarkjs.groth16.verify(vk, pub, proof); }
  ok('the proof verifies against the pool\'s own verification key', good === true);
  ok('and does not verify for any other payout', (await snarkjs.groth16.verify(vk, pub.map((x, i) => (i === 2 ? String(want.deltaA + 1n) : x)), proof)) === false);

  // A swap gets in before the remove: the indexer pays from the pool as it finds it (as reflection does), keeps what it paid, and the wallet reads that.
  {
    const FIX = JSON.parse(fs.readFileSync(new URL('./fixtures/amm-reread-mainnet.json', import.meta.url), 'utf8')).add;
    const parentTx = fs.readFileSync(new URL('./fixtures/amm-add-tx-79f7.json', import.meta.url), 'utf8');
    const reveal = broadcasts[1], H = 978500, blockHash = 'cd'.repeat(32), funding = FUNDING;
    const mini = FIX.miniBlock.slice(0, 160) + '01' + reveal;
    const movedA = RA3 * 11n / 10n, movedB = RB3 * 95n / 100n;
    const m = new Map(), kv = {
      async get(k, t) { if (!m.has(k)) return null; const v = m.get(k); return (t === 'json' || t?.type === 'json') ? JSON.parse(v) : v; },
      async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); },
      async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
    };
    const env = { REGISTRY_KV: kv, MAINNET_API: 'https://esplora.test/api' };
    const poolRec = { ...FIX.pool, reserve_a: String(movedA), reserve_b: String(movedB), lp_total_shares: String(S3), applied: [], applied_floor: 0, last_lp_add_txid: null, last_swap_txid: null, last_lp_add_height: 0, last_swap_height: 0 };
    await worker.ammPoolPut(env, 'mainnet', REAL_ID, poolRec);
    await worker.ammPairAppend(env, 'mainnet', TETH, TAC, REAL_ID);
    const shareC = Buffer.from(bp.pedersenCommit(SHARES, LP_BLIND).toRawBytes(true)).toString('hex');
    await worker.ammOpAcceptedPut(env, 'mainnet', LP_NOTE, { h: H - 10, op: 'lp_add', pool_id: REAL_ID, outputs: [{ vout: 0, asset_id: LP_AID, amount: String(SHARES), commitment: shareC }] });
    await kv.put('meta:last_scanned:mainnet', String(H - 1));
    const saved = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const path = String(input?.url ?? input).replace('https://esplora.test/api', '');
      if (path === '/blocks/tip/height') return new Response(String(H));
      if (path === `/block-height/${H}`) return new Response(blockHash);
      if (path === `/block/${blockHash}/raw`) return new Response(Buffer.from(mini, 'hex'));
      if (path === `/tx/${LP_NOTE}`) return new Response(parentTx, { headers: { 'content-type': 'application/json' } });
      return new Response('not found', { status: 404 });
    };
    await worker.scanForEtches(env, 'mainnet');
    globalThis.fetch = saved;
    const after = await worker.ammPoolGet(env, 'mainnet', REAL_ID), rec = await worker.ammOpAcceptedGet(env, 'mainnet', r.revealTxid);
    const payA = movedA * SHARES / S3, payB = movedB * SHARES / S3;
    ok('a remove that confirms after the pool moved is still paid', payA !== want.deltaA && BigInt(after.reserve_a) === movedA - payA && BigInt(after.reserve_b) === movedB - payB && BigInt(after.lp_total_shares) === S3 - SHARES, `${after.reserve_a} ${after.reserve_b} ${after.lp_total_shares}`);
    ok('and the record says what it paid, committed under the blindings the remove published', !!rec && rec.outputs.length === 2 && rec.outputs[0].amount === String(payA) && rec.outputs[1].amount === String(payB)
      && rec.outputs[0].commitment === Buffer.from(bp.pedersenCommit(payA, BigInt('0x' + d.r_recv_a)).toRawBytes(true)).toString('hex'), JSON.stringify(rec));

    // the wallet, reading its own address afterwards
    const tx2 = esploraOf(reveal, r.revealTxid);
    chainTxs.set(r.revealTxid, tx2);
    FUNDING = [0, 1].map((vout) => ({ txid: r.revealTxid, vout, value: 546, status: { confirmed: true, block_height: H } }));
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('/amm/op-accepted')) return json(u.includes(r.revealTxid) ? { accepted: true, op: 'lp_remove', height: H, outputs: rec.outputs, since_height: 1, scanned_height: H + 5 } : { accepted: false, since_height: 1, scanned_height: H + 5 });
      return net(url, opts);
    };
    dapp._testSetScanHoldingsOverride(null);
    dapp.clearValidatorCaches?.();
    dapp._testForgetAmmPools();
    const held = await dapp.scanHoldings(true);
    ok('the wallet holds exactly what was paid, not what the remove declared', held.get(TETH)?.balance === payA && held.get(TAC)?.balance === payB, `${held.get(TETH)?.balance} ${held.get(TAC)?.balance} want ${payA} ${payB}`);
    globalThis.fetch = saved;
    FUNDING = funding; dapp.clearValidatorCaches?.(); dapp.invalidateHoldingsCache?.();
  }

  // the dapp's own replay of a pool's transactions takes the remove: found the pool, add, then take the same share out
  const replay = await import('../dapp/amm-replay.js');
  const deps = { curveDeltaOut: () => { throw new Error('no swap here'); }, lpAddShares: (a, b, ra, rb, s) => worker.ammLpAddShares(a, b, ra, rb, s), removeOutputs: (n, ra, rb, s) => worker.ammLpRemoveOutputs(n, ra, rb, s), MINIMUM_LIQUIDITY: 1000n, computeProtocolShares: replay.computeProtocolShares, protocolFeeBps: 0, protocolFeeEnabled: false };
  const init = { kind: 'pool_init', deltaA: 20000n, deltaB: 182704255n, shareAmount: 1910566n, feeBps: 30 };
  const addShares = worker.ammLpAddShares(2000n, 18270426n, 20000n, 182704255n, 1911566n);
  const added = replay.replayAmmPoolState([init, { kind: 'lp_add', deltaA: 2000n, deltaB: 18270426n, shareAmount: addShares }], deps);
  pools = [{ ...pools[0], reserve_a: String(added.reserveA), reserve_b: String(added.reserveB), lp_total_shares: String(added.totalShares) }];
  head = { projected: { reserve_a: String(added.reserveA), reserve_b: String(added.reserveB) }, pending_count: 0 };
  newCoins();
  dapp._testSetScanHoldingsOverride(() => new Map([[LP_AID, { balance: addShares, utxos: [{ utxo: { txid: 'a8'.repeat(32), vout: 0, value: 546, status: { confirmed: true } }, amount: addShares, blinding: LP_BLIND }] }]]));
  const r2 = await dapp.bitcoinPoolRemove({ poolId: REAL_ID, notes: [{ txid: 'a8'.repeat(32), vout: 0 }] });
  const dec2 = (await import('../dapp/amm-envelope.js')).decodeLpRemove(new Uint8Array(envelopeOf(esploraOf(broadcasts[1], r2.revealTxid))));
  const op = replay.replayOpFromDecoded(0x2E, dec2, { T_LP_ADD: 0x2D, T_LP_REMOVE: 0x2E }, REAL_ID);
  const after = replay.replayAmmPoolState([init, { kind: 'lp_add', deltaA: 2000n, deltaB: 18270426n, shareAmount: addShares }, op], deps);
  ok('the replay takes the remove, and the pool is back to its founding shares with at most a unit of rounding left in it', after.totalShares === 1911566n && after.reserveA - 20000n >= 0n && after.reserveA - 20000n <= 2n && after.reserveB - 182704255n >= 0n && after.reserveB - 182704255n <= 20000n, `${after.reserveA} ${after.reserveB} ${after.totalShares}`);
  globalThis.fetch = net;
}

console.log('\nSats an earlier swap left at the Taproot address:');
{
  const net = globalThis.fetch;
  const own = ownScript(), tap = `5120${bytesToHex(dapp.wallet.pub.slice(1))}`;
  const id = (c) => c.toString(16).padStart(2, '0').repeat(32);
  const mineIn = { txid: id(0x11), vout: 0, witness: ['30'.repeat(36), '02'.repeat(33)], prevout: { scriptpubkey: own, value: 40000 } };
  const commit = (txid, over = {}) => ({ txid, status: { confirmed: true }, vin: [mineIn], vout: [{ value: 1242, scriptpubkey: '5120' + 'cc'.repeat(32) }, { value: 27094, scriptpubkey: tap }], ...over });
  const reveal = (txid, of) => ({ txid, status: { confirmed: true }, vin: [{ ...swapReveal.vin[0], txid: of, vout: 0 }], vout: swapReveal.vout });
  const note = (txid, vout, value, confirmed = true) => ({ txid, vout, value, status: { confirmed } });
  // two real strandings, and everything that must be left alone
  const A = id(0x21), B = id(0x22), SWAPPED = id(0x23), NOT_SWAP = id(0x24), FOREIGN = id(0x25), THREE = id(0x26), PENDING = id(0x27), ENVELOPE = id(0x28);
  const R = (n) => id(0x40 + n);
  chainTxs = new Map([
    [A, commit(A)], [B, commit(B, { vout: [{ value: 1242, scriptpubkey: '5120' + 'cd'.repeat(32) }, { value: 7343, scriptpubkey: tap }] })],
    [NOT_SWAP, commit(NOT_SWAP)], [FOREIGN, commit(FOREIGN, { vin: [{ ...mineIn, prevout: { scriptpubkey: '0014' + 'ee'.repeat(20), value: 40000 } }] })],
    [THREE, commit(THREE, { vout: [{ value: 546, scriptpubkey: own }, { value: 27094, scriptpubkey: tap }, { value: 546, scriptpubkey: tap }] })],
    [PENDING, commit(PENDING)], [ENVELOPE, commit(ENVELOPE, { vin: [{ ...swapReveal.vin[0], prevout: { scriptpubkey: own, value: 40000 } }] })],
    [SWAPPED, { txid: SWAPPED, status: { confirmed: true }, vin: swapReveal.vin, vout: swapReveal.vout }],
    [R(1), reveal(R(1), A)], [R(2), reveal(R(2), B)], [R(3), reveal(R(3), FOREIGN)], [R(4), reveal(R(4), THREE)], [R(5), reveal(R(5), PENDING)], [R(6), reveal(R(6), ENVELOPE)],
    [R(7), { txid: R(7), status: { confirmed: true }, vin: [{ txid: NOT_SWAP, vout: 0, witness: ['aa', 'bb'] }], vout: [] }],
  ]);
  outspends.clear();
  for (const [c, r] of [[A, R(1)], [B, R(2)], [FOREIGN, R(3)], [THREE, R(4)], [PENDING, R(5)], [ENVELOPE, R(6)], [NOT_SWAP, R(7)]]) outspends.set(`${c}:0`, { spent: true, txid: r });
  receiptUtxos = [note(A, 1, 27094), note(B, 1, 7343), note(SWAPPED, 1, 546), note(SWAPPED, 2, 546), note(SWAPPED, 1, 27000), note(NOT_SWAP, 1, 27094),
    note(FOREIGN, 1, 27094), note(THREE, 1, 27094), note(PENDING, 1, 27094, false), note(ENVELOPE, 1, 27094)];
  broadcasts = []; posts = 0; rejectAt = 0;
  const found = await dapp.strandedSwapSats();
  ok('only a swap\'s own sats change is found: never a token note, whatever its size', found.outputs.map((o) => `${o.txid.slice(0, 2)}:${o.vout}:${o.value}`).join(' ') === '21:1:27094 22:1:7343' && found.total === 34437 && found.fee > 0,
    JSON.stringify(found));
  const done = await dapp.recoverStrandedSwapSats();
  const sent = esploraOf(broadcasts[0], done.txid);
  ok('one transaction moves exactly those two to the key\'s own address, less the fee', broadcasts.length === 1 && sent.vin.map((v) => `${v.txid.slice(0, 2)}:${v.vout}`).join(' ') === '21:1 22:1'
    && sent.vout.length === 1 && sent.vout[0].scriptpubkey === own && sent.vout[0].value === 34437 - done.fee && done.value === sent.vout[0].value, JSON.stringify(sent.vout));
  ok('each input carries a key-path signature', sent.vin.every((v) => v.witness.length === 1 && v.witness[0].length === 128));
  receiptUtxos = [];
  ok('with nothing stranded it says so and sends nothing', await refuses(() => dapp.recoverStrandedSwapSats(), /no sats from earlier swaps/) && broadcasts.length === 1);
  globalThis.fetch = net;
}

console.log('\nNotes of two kinds are never spent together:');
{
  const TE = TETH, n = (txid, amount) => ({ utxo: { txid: txid.padEnd(64, '0'), vout: 1 }, amount: BigInt(amount) });
  const inSet = n('d7ca56da', 180000), outSet = n('177a1f3e', 49999), inSet2 = n('079dc4fd', 48000);
  const set = { get: (txid) => (txid.startsWith('d7ca56da') || txid.startsWith('079dc4fd') ? { asset: TE } : null) };
  const refuses = async (f) => { try { await f(); return false; } catch (e) { return !!e.noteMix; } };
  // the 2026-12-02 case: a 50,000 cut from 180,000 (in the set) and 49,999 (not): the picker took the small one first and joined them
  const p1 = await dapp._pickUnmixed(TE, [outSet, inSet], 50000n, { tracked: set });
  ok('the cut is taken from the note in the set alone, never joined with the other', p1.length === 1 && p1[0] === inSet, p1.map((x) => String(x.amount)).join());
  ok('an amount that needs both kinds is refused', await refuses(() => dapp._pickUnmixed(TE, [inSet, outSet], 200000n, { tracked: set })));
  const p2 = await dapp._pickUnmixed(TE, [inSet, inSet2], 200000n, { tracked: set });
  ok('notes all in the set still go together', p2.length === 2);
  const p3 = await dapp._pickUnmixed(TE, [outSet, n('aaaa', 10)], 50000n, { tracked: set });
  ok('notes all outside the set still go together', p3.length === 2);
  ok('one note is never refused, even with no set', (await dapp._pickUnmixed(TE, [inSet], 1000n, { tracked: null })).length === 1);
  ok('with no readable set, joining notes is refused, not done blind', await refuses(() => dapp._pickUnmixed(TE, [inSet, outSet], 200000n, { tracked: null })));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
