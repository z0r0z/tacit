// Post-quantum stealth withdrawals (ERC-8441 scheme 3) through the leader's real node with real Halo2 proofs: with the chain client's `pq` option
// the exit goes to a one-time address derived from the recipient's 1,250-byte meta-address, the spend carries a 1,121-byte announcement, the node
// run with TACIT_PQ_EXITS=1 hands it back on /pending, the leader's book with ANNOUNCE_PQ takes it, and only the recipient opens it. A node run
// without the flag refuses the same spend; without `pq` the client stays on scheme 1.
//   cargo build --release (contracts/sp1/confidential/tacit-block/node), then node tests/tacit-stealth-withdraw-pq-node.test.mjs
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { assetField } from '../dapp/tacit-chain-wallet.js';
import { makeChainClient } from '../dapp/tacit-chain-client.js';
import { secp } from '../dapp/vendor/tacit-deps.min.js';
import * as SW from '../dapp/stealth-withdraw.js';
import * as PQ from '../dapp/stealth-pq.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { makeAnnounceBook, announceCalldata } from '../tacit-leader/announce.mjs';
import { hexOf } from '../tacit-leader/abi.mjs';

const T = 100_000_000n;
const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '../contracts/sp1/confidential/tacit-block/node/target/release/tacit-block-node');
const D = join(HERE, '../dapp/btc-pool/');
const PORT = 19800 + Math.floor(Math.random() * 90);
const LEADER = `http://127.0.0.1:${PORT}`;
const BLOCKS = '0x00000000000000000000000000000000000b10c5';
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const hx = (b) => '0x' + Buffer.from(b).toString('hex');
const bytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const sel = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s)).slice(0, 4)).toString('hex');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');

const pin = JSON.parse(readFileSync(D + 'pin.json', 'utf8'));
const system = () => makeHalo2System({ wasm: readFileSync(D + pin.wasm), params: readFileSync(D + pin.params), vk: readFileSync(D + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const assetHex = '0x' + assetField(Uint8Array.from([...new Array(12).fill(0), ...bytes(TAC)])).toString(16).padStart(64, '0');
const server = spawn(BIN, ['serve', '1', `${BLOCKS}@127.0.0.1:${PORT}`], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TACIT_NODE_LOOPBACK_ADMIN: '1', TACIT_NODE_ASSET: assetHex, TACIT_PQ_EXITS: '1' } });
const OFF_PORT = PORT + 100, OFF = `http://127.0.0.1:${OFF_PORT}`;
const { TACIT_PQ_EXITS: _drop, ...envOff } = process.env;
const serverOff = spawn(BIN, ['serve', '1', `${BLOCKS}@127.0.0.1:${OFF_PORT}`], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...envOff, TACIT_NODE_LOOPBACK_ADMIN: '1', TACIT_NODE_ASSET: assetHex } });
const api = async (method, path, body) => { const r = await fetch(LEADER + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { ok: r.ok, ...(await r.json()) }; };
async function landBlock(seen = () => {}) {
  for (let i = 0; i < 100 && !(await api('GET', '/mempool')).spends.length; i++) await new Promise((r) => setTimeout(r, 300));
  await seen(await api('POST', '/pending', {}));
  const b = await api('POST', '/build', { time: Math.floor(Date.now() / 1000), queue: [] });
  assert.ok(b.ok, b.error);
  const pv = bytes(b.publicValues);
  const words = Array.from({ length: pv.length / 32 }, (_, i) => hx(pv.subarray(32 * i, 32 * i + 32)));
  const leaves = b.lists.leaves.length > 2 ? b.lists.leaves.slice(2).match(/.{64}/g).map((x) => '0x' + x) : [];
  const memos = b.lists.memos.length > 2 ? b.lists.memos.slice(2).match(/.{2304}/g).map((x) => '0x' + x) : [];
  assert.ok((await api('POST', '/landed', { words, leaves, memos, nullifiers: b.lists.nullifiers })).ok);
  return b;
}
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const exitTos = (list) => (String(list || '0x').slice(2).match(/.{192}/g) || []).map((e) => SW.checksum(e.slice(-40)));

// the recipient's keys: scheme 1 and scheme 3 (ERC-8441), both registered by its public address
const hexs = (b) => Buffer.from(b).toString('hex');
const pSpend = secp.utils.randomPrivateKey(), pView = secp.utils.randomPrivateKey();
const META = '0x' + hexs(secp.getPublicKey(pSpend, true)) + hexs(secp.getPublicKey(pView, true));
const qSpend = secp.utils.randomPrivateKey(), qView = secp.utils.randomPrivateKey(), dz = globalThis.crypto.getRandomValues(new Uint8Array(64));
const META3 = '0x' + hexs(secp.getPublicKey(qSpend, true)) + hexs(secp.getPublicKey(qView, true)) + hexs(ml_kem768.keygen(dz).publicKey);
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
let ok = 0;
const pass = (s) => { ok++; console.log('ok', s); };
const regAnswer = (m) => { const b = m.slice(2), n = b.length / 2; return '0x' + word(32) + word(n) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };

try {
  for (const u of [LEADER, OFF]) for (let i = 0; i < 60; i++) { try { await fetch(u + '/state'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  // scheme 3 is live only when the leader's quote says it announces them too (ANNOUNCE_PQ): before that, the flagged node does not advertise it
  assert.equal((await api('GET', '/state')).pqExits, false, 'no pqExits before the leader quotes it');
  assert.equal((await api('GET', '/state')).stealthExits, false, 'no stealthExits before the leader quotes it');
  await api('POST', '/fee', { fee: '0', pqExits: true, stealthExits: true });
  await fetch(OFF + '/fee', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fee: '0', pqExits: true }) }).catch(() => {});
  const on = await api('GET', '/state'), off = await (await fetch(OFF + '/state')).json();
  assert.equal(on.stealthExits, true, 'GET /state advertises stealthExits once the leader quotes it');
  assert.equal(on.pqExits, true, 'GET /state advertises pqExits when TACIT_PQ_EXITS=1 and the leader announces scheme 3');
  assert.equal(off.pqExits, false, 'GET /state does not advertise pqExits without the flag');
  const { chain } = on;
  const rpcCall = async (m, [{ to, data }]) => {
    if (to?.toLowerCase() === SW.REGISTRY.toLowerCase()) {
      if (!data.includes(RECIPIENT.slice(2).toLowerCase())) return '0x' + word(32) + word(0);
      return BigInt('0x' + data.slice(-64)) === 3n ? regAnswer(META3) : regAnswer(META);
    }
    if (data.startsWith('0x' + sel('CHAIN()'))) return chain;
    if (data.startsWith('0x' + sel('TAC_ASSET()'))) return assetHex;
    if (data.startsWith('0x' + sel('pool()'))) return '0x' + word((await api('GET', '/state')).pool);
    if (data.startsWith('0x' + sel('shares()'))) return '0x' + word((await api('GET', '/state')).shares);
    throw new Error('unexpected call');
  };
  const cfg = { blocks: BLOCKS, leader: LEADER };
  const alice = makeChainClient({ cfg, rpcCall, priv: new Uint8Array(32).fill(0x22), system, storage: store() });
  const sh = await alice.shield(1000n * T);
  await Promise.all([sh.submit(), landBlock()]);
  assert.ok(await alice.scan() > 0n);

  // 1. a node run without TACIT_PQ_EXITS refuses a scheme 3 announcement (checked before the proof, so a spend from another chain state shows it)
  const p = await alice.prepareWithdraw('0x0000000000000000000000000000000000000000', 10n * T, { stealth: META3 });
  assert.equal(p.extra.announce.scheme, 3);
  assert.equal((p.extra.announce.ephemeralPublicKey.length - 2) / 2, 1121);
  const offR = await fetch(OFF + '/spend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...p.spent.submission, announce: p.extra.announce }) }).then((r) => r.json());
  assert.ok(/post-quantum exits are off/.test(offR.error || ''), JSON.stringify(offR));
  const short = await api('POST', '/spend', { ...p.spent.submission, announce: { ...p.extra.announce, ephemeralPublicKey: p.extra.announce.ephemeralPublicKey.slice(0, 2 + 66) } });
  assert.ok(!short.ok && /announcement does not read/.test(short.error), short.error);
  assert.equal((await api('GET', '/mempool')).spends.length, 0);
  pass('a node without TACIT_PQ_EXITS refuses a scheme 3 announcement; one of the wrong size is refused with the flag on');

  // 2. without `pq` the client stays on scheme 1 even though the address registered both
  const t1 = await SW.resolveTarget(RECIPIENT, rpcCall);
  const t3 = await SW.resolveTarget(RECIPIENT, rpcCall, { pq: true });
  assert.equal(t1.scheme, 1); assert.equal(t1.meta, META);
  assert.equal(t3.scheme, 3); assert.equal(t3.meta, META3);
  await assert.rejects(SW.resolveTarget('st:eth:' + META3, rpcCall), /post-quantum exits are off/);
  pass('the registry lookup takes scheme 3 only with pq; a scheme 3 meta-address without pq is refused');

  // 3. the post-quantum stealth withdrawal lands
  let pending = null;
  const b = (await Promise.all([alice.withdrawStealth(RECIPIENT, 25n * T, { pq: true }), landBlock((pd) => { pending = pd; })]))[1];
  const sp = pending.spends.find((s) => s.announce);
  assert.ok(sp && sp.announce.scheme === 3, '/pending hands the scheme 3 announcement back');
  const to = exitTos(b.lists.exits);
  assert.equal(to.length, 1);
  assert.equal(SW.checksum(sp.exitTo), to[0]);
  assert.notEqual(to[0], SW.checksum(RECIPIENT));
  assert.equal(BigInt('0x' + b.lists.exits.slice(2 + 64, 2 + 128)), 25n * T);
  pass(`a post-quantum stealth withdrawal lands: exit to one-time ${to[0]}, /pending carried a ${(sp.announce.ephemeralPublicKey.length - 2) / 2}-byte scheme 3 announcement`);

  // 4. the leader: without ANNOUNCE_PQ it leaves it alone; with it the calldata is announce(3, …) and the recipient alone opens it
  assert.equal(makeAnnounceBook().take(pending.spends), 0);
  const book = makeAnnounceBook({ pq: true });
  assert.equal(book.take(pending.spends), 1);
  const a = book.get(to[0]), amount = 25n * T * SW.TAC_UNIT;
  const data = hexOf(announceCalldata(to[0], a, amount));
  assert.equal(data, SW.announceCalldata(to[0], a.ephemeralPublicKey, SW.erc20Metadata(a.viewTag, TAC, amount), 3).toLowerCase());
  const tail = (h) => { const x = h.replace(/^0x/, ''); return word(x.length / 2) + x.padEnd(Math.ceil(x.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  const log = { topics: [SW.T_ANNOUNCE, PQ.PQ_SCHEME_TOPIC, '0x' + word(BigInt(to[0])), '0x' + word(1)], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(SW.erc20Metadata(a.viewTag, TAC, amount)) };
  const sc = PQ.pqScanner('0x' + hexs(qView) + hexs(dz), '0x' + hexs(secp.getPublicKey(qSpend, true)));
  const hits = PQ.scanStealthPq([log], sc, '0x' + hexs(qSpend));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].stealthAddress, to[0]);
  assert.equal(hits[0].amount, amount);
  const other = PQ.pqScanner('0x' + hexs(globalThis.crypto.getRandomValues(new Uint8Array(96))), '0x' + hexs(secp.getPublicKey(secp.utils.randomPrivateKey(), true)));
  assert.equal(PQ.scanStealthPq([log], other).length, 0);
  assert.equal(SW.scanStealth([log], { pView: hx(pView), pSpend: hx(pSpend) }).length, 0);
  pass('the leader book takes it only with pq; announce(3, …) is what the wallet would send; only the recipient opens it');
  console.log(`${ok} passed`);
} finally {
  server.kill();
  serverOff.kill();
}
