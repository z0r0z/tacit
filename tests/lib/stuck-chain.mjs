// Bitcoin, the order-book service and the bridge's service, simulated for the stuck TAC tests: every transaction is parsed from its bytes, and each of its
// signatures is checked before it is taken. Importing it replaces `fetch` and the clock.
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { secp, keccak_256, hmac, sha256 as nobleSha } from '../../dapp/vendor/tacit-deps.min.js';
import { makeBtcWallet } from '../../dapp/bitcoin-taproot-wallet.js';
import { verifySchnorr } from '../../dapp/bulletproofs.js';
import { makeConfidentialPool } from '../../dapp/confidential-pool.js';
import { classifyConfidentialTx } from '../../dapp/burn-deposit-bitcoin.js';
import { makeCrossLaneGuard } from '../../dapp/confidential-crosslane-guard.js';
import { makeSealedGateway } from '../../worker-relay/src/lib/evm-pool-keeper-sealed.js';

const TRACE = !!process.env.TRACE, ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const sha256 = (b) => new Uint8Array(createHash('sha256').update(b).digest()), dsha = (b) => sha256(sha256(b));
const hex = (b) => Buffer.from(b).toString('hex'), bytes = (h) => new Uint8Array(Buffer.from(String(h).replace(/^0x/, ''), 'hex')), rev = (h) => hex(bytes(h).reverse());
const cat = (...a) => new Uint8Array(Buffer.concat(a.map((x) => Buffer.from(x)))), te = (s) => new TextEncoder().encode(s);
const le = (n, w) => { const b = new Uint8Array(w); let v = BigInt(n); for (let i = 0; i < w; i++) { b[i] = Number(v & 255n); v >>= 8n; } return b; };
const varint = (n) => (n < 0xfd ? le(n, 1) : cat([0xfd], le(n, 2)));
secp.etc.hmacSha256Sync = (k, ...m) => hmac(nobleSha, k, secp.etc.concatBytes(...m));

// ── time: one clock for the loop and every cache in the wallet
const sim = { skew: 0, refuseSend: null, changed: null, cancels: 0, api: [], noPool: false, routeDown: false, fee: 2, carried: new Set() }, realNow = Date.now; Date.now = () => realNow() + sim.skew;

// ── Bitcoin, from the bytes of each transaction
function parse(h) {
  const b = Buffer.from(h, 'hex'); let p = 4;
  const vi = () => { const v = b[p++]; if (v < 0xfd) return v; const w = v === 0xfd ? 2 : 4, r = b.readUIntLE(p, w); p += w; return r; };
  const segwit = b[4] === 0 && b[5] === 1; if (segwit) p = 6;
  const start = p, inputs = [], outputs = [];
  for (let n = vi(); n > 0; n--) { const txid = rev(hex(b.subarray(p, p + 32))), vout = b.readUInt32LE(p + 32); p += 36; const l = vi(); p += l; inputs.push({ txid, vout, sequence: b.readUInt32LE(p), witness: [] }); p += 4; }
  for (let n = vi(); n > 0; n--) { const value = Number(b.readBigUInt64LE(p)); p += 8; const l = vi(); outputs.push({ value, script: new Uint8Array(b.subarray(p, p + l)) }); p += l; }
  const body = b.subarray(start, p);
  if (segwit) for (const i of inputs) for (let n = vi(); n > 0; n--) { const l = vi(); i.witness.push(new Uint8Array(b.subarray(p, p + l))); p += l; }
  assert.equal(p + 4, b.length, 'a transaction with bytes left over');
  return { version: b.readUInt32LE(0), locktime: b.readUInt32LE(p), inputs, outputs, txid: rev(hex(dsha(cat(b.subarray(0, 4), body, b.subarray(p))))) };
}
// BIP-143, written here and not taken from the wallet that signs
function wpkhHash(tx, i, value, pkh, type) {
  const op = (x) => cat(bytes(rev(x.txid)), le(x.vout, 4)), out = (o) => cat(le(o.value, 8), varint(o.script.length), o.script), zero = new Uint8Array(32);
  const acp = !!(type & 0x80), base = type & 0x1f, me = tx.inputs[i];
  return dsha(cat(le(tx.version, 4), acp ? zero : dsha(cat(...tx.inputs.map(op))), acp || base !== 1 ? zero : dsha(cat(...tx.inputs.map((x) => le(x.sequence, 4)))), op(me), [0x19, 0x76, 0xa9, 0x14], pkh, [0x88, 0xac], le(value, 8), le(me.sequence, 4),
    base === 1 ? dsha(cat(...tx.outputs.map(out))) : base === 3 && i < tx.outputs.length ? dsha(out(tx.outputs[i])) : zero, le(tx.locktime, 4), le(type, 4)));
}
const derRS = (d) => { const a = d.subarray(4, 4 + d[3]), b = d.subarray(6 + d[3], 6 + d[3] + d[5 + d[3]]), pad = (x) => { const y = x[0] === 0 ? x.subarray(1) : x, o = new Uint8Array(32); o.set(y, 32 - y.length); return o; }; return cat(pad(a), pad(b)); };
const addressOf = new Map();
const chain = { tip: 900_000, txs: new Map(), spends: new Map(), sent: [] };
const spkType = (s) => (s.startsWith('0014') ? 'v0_p2wpkh' : s.startsWith('5120') ? 'v1_p2tr' : 'op_return');
const view = (t) => ({ txid: t.txid, version: 2, locktime: 0, vin: t.vin, vout: t.vout, fee: t.fee ?? 500, status: t.height == null ? { confirmed: false } : { confirmed: true, block_height: t.height, block_time: Math.floor(Date.now() / 1000) } });
const voutOf = (o) => ({ scriptpubkey: hex(o.script), scriptpubkey_address: addressOf.get(hex(o.script)), scriptpubkey_type: spkType(hex(o.script)), value: o.value });
function send(h) {
  const tx = parse(h);
  if (chain.txs.has(tx.txid)) return tx.txid;
  const prev = tx.inputs.map((i) => { const o = chain.txs.get(i.txid)?.vout[i.vout], by = chain.spends.get(`${i.txid}:${i.vout}`); if (!o || by) throw new Error(`bad-txns-inputs-missingorspent ${i.txid}:${i.vout}`); return { value: o.value, script: bytes(o.scriptpubkey) }; });
  tx.inputs.forEach((i, n) => {
    const s = prev[n].script, w = i.witness;
    if (s[0] === 0) {
      const type = w[0].at(-1);
      assert.equal(hex(P.p2wpkhScript(w[1])), hex(s), 'the key is not the one the coin pays');
      assert.ok(secp.verify(derRS(w[0].subarray(0, -1)), wpkhHash(tx, n, prev[n].value, s.subarray(2), type), w[1], { lowS: true }), `input ${n}: a signature that does not hold`);
    } else {
      const sig = w[0], script = w.at(-2), control = w.at(-1), leaf = P.tapLeafHash(script), { Q_xonly } = P.tweakedOutputKey(control.subarray(1, 33), leaf);
      assert.equal(hex(Q_xonly), hex(s.subarray(2)), 'the script is not the one the coin pays');
      assert.ok(verifySchnorr(sig.subarray(0, 64), P.tapSighash(tx, n, prev, leaf, 0), script.subarray(script.indexOf(32) + 1, script.indexOf(32) + 33)), `input ${n}: a signature that does not hold`);
    }
  });
  const fee = prev.reduce((a, o) => a + o.value, 0) - tx.outputs.reduce((a, o) => a + o.value, 0);
  if (fee < 0) throw new Error('bad-txns-in-belowout');
  chain.txs.set(tx.txid, { txid: tx.txid, height: null, fee, vin: tx.inputs.map((i, n) => ({ txid: i.txid, vout: i.vout, sequence: i.sequence, witness: i.witness.map(hex), prevout: voutOf(prev[n]) })), vout: tx.outputs.map(voutOf), hex: h });
  for (const i of tx.inputs) chain.spends.set(`${i.txid}:${i.vout}`, tx.txid);
  chain.sent.push(tx.txid);
  return tx.txid;
}
const { prims: P } = makeBtcWallet({ priv: new Uint8Array(32).fill(9), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => {}, fetchFeeRate: async () => 1 });

// ── the bridge's service: what it follows, what it traced, what it recorded and minted
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 }), guard = makeCrossLaneGuard({ keccak256: keccak_256 }), Z = '0x' + '00'.repeat(32), A0 = '0x' + ASSET;
const bridge = { followed: new Map(), verdict: new Map(), burns: [], dests: new Map(), minted: new Set(), traces: 0, registered: new Set() };
const follow = (n) => { const { cx, cy } = pool.commitXY(n.amount, n.blinding); bridge.followed.set(`${n.txid}:${n.vout}`, { leaf: pool.btcNoteLeaf(A0, cx, cy, Z), triple: [String(pool.outpointKey('0x' + rev(n.txid), n.vout)).toLowerCase(), pool.commitmentHash(cx, cy), A0, Z, 0] }); };
function mine(blocks = 1) {
  for (; blocks > 0; blocks--) {
    chain.tip++; sim.skew += 600_000;
    for (const t of chain.txs.values()) if (t.height == null) {
      t.height = chain.tip;
      const d = t.hex && (() => { try { return classifyConfidentialTx('0x' + t.hex); } catch { return null; } })();
      if (d?.dest && d.nullifier) bridge.burns.push({ txid: t.txid, dest: String(d.dest).toLowerCase(), nullifier: d.nullifier, at: chain.tip });
    }
  }
  for (const b of bridge.burns) if (b.at < chain.tip) bridge.minted.add(String(guard.spentSlot(b.nullifier)).toLowerCase());
}

// ── the order book, with the service's own rules that matter here
const book = new Map();
function postSale(s, asset) {
  const o = s.asset_outpoint, k = `${o.txid}:${o.vout}`, t = chain.txs.get(o.txid), now = Math.floor(Date.now() / 1000);
  if (!t || chain.spends.has(k)) return [409, { error: 'asset outpoint is already spent' }];
  if (s.expiry <= now || s.expiry > now + 30 * 86400) return [400, { error: 'expiry' }];
  for (const x of book.values()) if (`${x.asset_outpoint.txid}:${x.asset_outpoint.vout}` === k && x.expiry > now) return [409, { error: 'a live preauth-sale already exists for this asset_outpoint; cancel it first' }];
  const pkh = bytes(t.vout[o.vout].scriptpubkey).subarray(2), tx = { version: 2, locktime: 0, inputs: [{ txid: '00'.repeat(32), vout: 0, sequence: 0xfffffffd }, { txid: o.txid, vout: o.vout, sequence: 0xfffffffd }], outputs: [{ value: 0, script: new Uint8Array() }, { value: s.min_price_sats, script: bytes(s.seller_payout_script) }] };
  assert.ok(secp.verify(derRS(bytes(s.seller_asset_spend_sig).subarray(0, -1)), wpkhHash(tx, 1, o.value, pkh, 0x83), bytes(s.seller_pubkey), { lowS: true }), 'a sale whose signature does not hold');
  book.set(s.sale_id, { ...s, asset_id: asset, created_at: now });
  return [200, { ok: true, sale: book.get(s.sale_id) }];
}

// ── the network
const unhandled = new Set();
const coinsOf = (script) => [...chain.txs.values()].flatMap((t) => t.vout.map((o, vout) => ({ txid: t.txid, vout, value: o.value, script: o.scriptpubkey, status: { confirmed: t.height != null, block_height: t.height ?? undefined } }))).filter((u) => u.script === script && !chain.spends.has(`${u.txid}:${u.vout}`));
const scripts = new Map(); // address -> script
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } }), T = (s, status = 200) => new Response(String(s), { status });
// The wallet's private route: its sealed requests come to a forwarder, are opened by the service's own gateway code under a key made here, and reach the network above
const FORWARDER = 'forwarder.test', gateway = makeSealedGateway({ secret: hex(new Uint8Array(32).fill(5)), prefix: '', carried: [['GET', /./], ['POST', /./]], handle: async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  sim.carried.add(req.url.replace(/[0-9a-f]{64}/g, '<h>').split('?')[0]);
  const r = await fetch('https://api.tacit.finance' + req.url, { method: req.method, ...(b ? { body: b } : {}) });
  res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/plain' }); res.end(await r.text());
} });
async function carry(path, sealed) {
  const req = Readable.from([Buffer.from(sealed)]); req.headers = {}; req.method = 'POST'; req.url = path;
  let status = 200; const out = [];
  await gateway.handle(req, { writeHead: (s) => { status = s; }, end: (d) => { out.push(Buffer.from(d)); } }, (s, o) => { status = s; out.push(Buffer.from(JSON.stringify(o))); });
  return new Response(Buffer.concat(out), { status });
}
const useRoute = (ROUTE) => { for (const k of ['api', 'rpc']) ROUTE[k].gateway = gateway.key.key; ROUTE.forwarders = [`https://${FORWARDER}`]; ROUTE.nostr = []; };
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(String(input?.url ?? input)), method = String(init.method || 'GET').toUpperCase(), body = () => JSON.parse(String(init.body));
  const path = u.pathname.replace(/^\/(signet\/)?api(?=\/)/, '').replace(/^\/chain(\/main)?(?=\/)/, '');
  let m;
  if (u.host === 'api.tacit.finance') sim.api.push(`${method} ${u.pathname}${u.search} ${typeof init.body === 'string' ? init.body : ''}`);   // what the service is told
  if (method === 'POST' && path === '/tx') { const h = String(init.body); try { if (sim.refuseSend?.(h)) throw new Error('refused by the test'); return T(send(h)); } catch (e) { if (TRACE) console.log('  refused', e.message); return T(e.message, 400); } }
  if (u.host === FORWARDER) return sim.routeDown ? T('down', 503) : carry(u.pathname, init.body);
  if (path === '/batch') return J(await Promise.all(body().paths.map(async (p) => { const r = await fetch('https://api.tacit.finance' + p), t = await r.text(); try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; } })));
  if (path === '/txs/batch') return J({ txs: Object.fromEntries((body().txids || []).map((t) => [t, chain.txs.has(t) ? view(chain.txs.get(t)) : null])) });
  if ((m = /^\/tx\/([0-9a-f]{64})(\/status|\/outspend\/(\d+))?$/.exec(path))) {
    const t = chain.txs.get(m[1]);
    if (!t) return T('Transaction not found', 404);
    if (!m[2]) return J(view(t));
    if (m[2] === '/status') return J(view(t).status);
    const by = chain.spends.get(`${m[1]}:${m[3]}`);
    return J(by ? { spent: true, txid: by, status: view(chain.txs.get(by)).status } : { spent: false });
  }
  if ((m = /^\/address\/([a-z0-9]+)\/utxo$/.exec(path))) return J(coinsOf(scripts.get(m[1])).map(({ script, ...x }) => x));
  if ((m = /^\/(address|scripthash)\/([^/]+)(\/txs(\/chain(\/[0-9a-f]{64})?)?)?$/.exec(path))) {
    const s = m[1] === 'address' ? scripts.get(m[2]) : [...scripts.values()].find((x) => hex(sha256(bytes(x))) === m[2]);
    const all = [...chain.txs.values()].filter((t) => t.vout.some((o) => o.scriptpubkey === s) || t.vin.some((i) => i.prevout?.scriptpubkey === s)).reverse();
    if (!m[3]) return J({ chain_stats: { tx_count: all.length }, mempool_stats: { tx_count: 0 } });
    return J(all.slice(m[5] ? all.findIndex((t) => t.txid === m[5].slice(1)) + 1 : 0).slice(0, 25).map(view));
  }
  if (path === '/outspends/batch') return J({ outspends: Object.fromEntries(body().outpoints.map((k) => { const by = chain.spends.get(k); return [k, by ? { spent: true, txid: by, status: view(chain.txs.get(by)).status } : { spent: false }]; })) });
  if (path === '/amm/pools') return J({ pools: [] });
  if (path === '/blocks/tip/height') return T(chain.tip);
  if (path === '/v1/fees/recommended') return J({ fastestFee: sim.fee, halfHourFee: sim.fee, hourFee: 1, economyFee: 1, minimumFee: 1 });
  if (path === '/fee-estimates') return J({ 1: sim.fee, 3: sim.fee, 6: 1, 144: 1 });
  if ((m = /^\/assets\/([0-9a-f]{64})\/preauth-sales$/.exec(path))) { if (method === 'POST') return J(...postSale(body(), m[1]).reverse()); const now = Date.now() / 1000; return J({ sales: [...book.values()].filter((s) => s.asset_id === m[1]).map((s) => ({ ...s, expired: s.expiry <= now })) }); }
  if ((m = /\/preauth-sales\/([0-9a-f]{32})$/.exec(path))) { const s = book.get(m[1]); if (!s) return J({ error: 'not found' }, 404); if (method === 'DELETE') { book.delete(m[1]); sim.cancels++; return J({ ok: true }); } return J({ sale: sim.changed ? sim.changed(s) : s }); }
  if (path === '/assets/hint') return J({ ok: true });
  if (sim.noPool && /^\/reflection\//.test(path)) return J({ error: 'no persisted state' }, 404);   // as signet answers
  if (path === '/reflection/dump') {
    const live = [...bridge.followed].filter(([k]) => !chain.spends.has(k)).map(([, v]) => v.triple).sort((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : 1));
    return J({ attestedHeight: chain.tip, snapshot: { height: chain.tip, noteLeaves: sim.noLeaves ? null : ['0x' + '01'.repeat(32), ...[...bridge.followed.values()].map((v) => v.leaf)], liveTriples: live, spentLinks: [], burnNodes: [[Z, Z, Z, true], ...bridge.burns.map((b) => ['0x' + '11'.repeat(32), Z, b.dest, true])], pendingDepositRecords: [] } });
  }
  if (path === '/reflection/burndep/trace') {
    bridge.traces++;
    const n = body().note; let v, hops = 0;
    for (let at = `${n.txid}:${n.vout}`; at && (v = bridge.verdict.get(at)) === undefined; hops++) { const i = chain.txs.get(at.split(':')[0])?.vin[1]; at = i && `${i.txid}:${i.vout}`; }
    if (typeof v === 'number') v += hops;
    return typeof v === 'number' ? J({ ok: true, hops: v, bundle: { cxfers: [] } }) : J({ ok: false, error: v || 'burndep-live-tracer: provenance exceeded maxDepth (255)' }, 502);
  }
  if (path === '/reflection/burndep/check') return J({ ok: true, admitted: true });
  if (path === '/reflection/burndep/status') { const t = chain.txs.get(u.searchParams.get('txid')); return J({ status: bridge.burns.some((b) => b.txid === t?.txid) ? 'folded' : 'pending', ...(t?.height != null ? { burnBlockHeight: t.height } : {}) }); }
  if (/burndep|burn-deposit/.test(path) && method === 'POST') { bridge.registered.add(path); return J({ ok: true }); }
  if (/slipstream|mara/i.test(u.href)) { if (method === 'GET') return J({ effective_rate: 2, submit_fee_rate: 2 }); const h = body().tx_hex || body().txHex || body().hex || body().tx; return J({ status: 'success', message: send(h) }); }
  if (method === 'POST' && /"jsonrpc"/.test(String(init.body))) { const one = (q) => ({ jsonrpc: '2.0', id: q.id, ...(q.method === 'eth_getStorageAt' ? { result: '0x' + (bridge.minted.has(String(q.params[1]).toLowerCase()) ? '1' : '0').padStart(64, '0') } : q.method === 'eth_call' ? { result: q.params[0].to.toLowerCase() === '0xca11bde05977b3631167028862be2a173976ca11' ? '0x' : Z } : { error: { code: -1, message: 'offline' } }) }); const b = body(); return J(Array.isArray(b) ? b.map(one) : one(b)); }
  unhandled.add(`${method} ${u.host}${path.replace(/[0-9a-f]{64}/g, '<h>')}`);
  return J({ error: 'offline' }, 404);
};

export { useRoute, sim, realNow, sha256, hex, bytes, rev, cat, te, le, addressOf, scripts, chain, view, voutOf, coinsOf, pool, bridge, follow, mine, book, unhandled };
