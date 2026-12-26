// Stealth withdrawals through the leader's real node (tacit-block-node serve), with real Halo2 proofs: a withdrawal whose exit is a one-time
// ERC-5564 address carries `announce` on POST /spend; the node hands it back on /pending with the exit address; the block's exit list pays that
// address; an announcement that does not read, or one on a spend with no exit to an address, is refused; the leader's book takes /pending as is;
// and the recipient re-shields what the one-time address holds with a permit its one-time key signs (stealth-receive.js), which the node takes.
//   cargo build --release (contracts/sp1/confidential/tacit-block/node), then node tests/tacit-stealth-withdraw-node.test.mjs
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
import * as SR from '../dapp/stealth-receive.js';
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
const server = spawn(BIN, ['serve', '1', `${BLOCKS}@127.0.0.1:${PORT}`], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TACIT_NODE_LOOPBACK_ADMIN: '1', TACIT_NODE_ASSET: assetHex } });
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

// the recipient's scheme 1 keys, and its public address that registered them (ERC-6538)
const pSpend = secp.utils.randomPrivateKey(), pView = secp.utils.randomPrivateKey();
const META = '0x' + Buffer.from(secp.getPublicKey(pSpend, true)).toString('hex') + Buffer.from(secp.getPublicKey(pView, true)).toString('hex');
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
let ok = 0;
const pass = (s) => { ok++; console.log('ok', s); };

try {
  for (let i = 0; i < 60; i++) { try { await fetch(LEADER + '/state'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const { chain } = await api('GET', '/state');
  const rpcCall = async (m, [{ to, data }]) => {
    if (to?.toLowerCase() === SW.REGISTRY.toLowerCase()) {
      return data.includes(RECIPIENT.slice(2).toLowerCase()) ? '0x' + word(32) + word(66) + META.slice(2) + '0'.repeat(60) : '0x' + word(32) + word(0);
    }
    if (data.startsWith('0x' + sel('CHAIN()'))) return chain;
    if (data.startsWith('0x' + sel('TAC_ASSET()'))) return assetHex;
    if (data.startsWith('0x' + sel('pool()'))) return '0x' + word((await api('GET', '/state')).pool);
    if (data.startsWith('0x' + sel('shares()'))) return '0x' + word((await api('GET', '/state')).shares);
    throw new Error('unexpected call');
  };
  const cfg = { blocks: BLOCKS, leader: LEADER };
  const alice = makeChainClient({ cfg, rpcCall, priv: new Uint8Array(32).fill(0x11), system, storage: store() });
  const sh = await alice.shield(1000n * T);
  await Promise.all([sh.submit(), landBlock()]);
  assert.ok(await alice.scan() > 0n);

  // 0. a leader that does not say it announces one-time exits gets none: the exit, the quote for it and the registry form all refuse before any note is
  // combined or proof made, and nothing waits; a plain withdrawal is not touched. Then the leader quotes that it announces, and the rest goes through.
  await assert.rejects(alice.prepareWithdraw('0x0000000000000000000000000000000000000000', 10n * T, { stealth: META }), (er) => er.noAnnounce === true && /announcing/.test(er.message));
  await assert.rejects(alice.withdrawStealth(RECIPIENT, 10n * T), (er) => er.noAnnounce === true);
  await assert.rejects(alice.quote('withdraw-stealth', 10n * T), (er) => er.noAnnounce === true);
  assert.ok((await alice.quote('withdraw', 10n * T)).most > 0n, 'a plain withdrawal quotes with no announcing leader');
  assert.equal((await api('GET', '/mempool')).spends.length, 0);
  assert.ok((await api('POST', '/fee', { fee: '0', stealthExits: true })).ok);
  assert.ok((await alice.quote('withdraw-stealth', 10n * T)).move, 'a stealth exit quote names what the recipient will need to move it');
  pass('a leader that does not announce stealth exits is refused before any note is combined; one that does is not');

  // 1. refused: an announcement that does not read, and one on a payment (no exit to an address); nothing waits after either
  const p = await alice.prepareWithdraw('0x0000000000000000000000000000000000000000', 10n * T, { stealth: META });
  const bad = await api('POST', '/spend', { ...p.spent.submission, announce: { ephemeralPublicKey: '0x04' + '11'.repeat(32), viewTag: '0x01' } });
  assert.ok(!bad.ok && /announcement does not read/.test(bad.error), bad.error);
  const bad2 = await api('POST', '/spend', { ...p.spent.submission, announce: { ephemeralPublicKey: p.extra.announce.ephemeralPublicKey, viewTag: '0x0102' } });
  assert.ok(!bad2.ok && /announcement does not read/.test(bad2.error), bad2.error);
  // a compressed key whose x is not on the curve (x >= p): well formed, but no recipient could ever scan it
  const bad4 = await api('POST', '/spend', { ...p.spent.submission, announce: { ephemeralPublicKey: '0x02' + 'ff'.repeat(32), viewTag: '0x01' } });
  assert.ok(!bad4.ok && /announcement does not read/.test(bad4.error), bad4.error);
  const pay = await alice.preparePay(await alice.address(), 1n * T);
  const bad3 = await api('POST', '/spend', { ...pay.spent.submission, announce: p.extra.announce });
  assert.ok(!bad3.ok && /only with an exit to an address/.test(bad3.error), bad3.error);
  assert.equal((await api('GET', '/mempool')).spends.length, 0);
  pass('the node refuses an announcement that does not read (wrong length, prefix, or a key off the curve), and one with no exit to an address');

  // 2. the stealth withdrawal: the form's 0x address, looked up in the registry, through withdrawStealth → POST /spend with announce
  let pending = null;
  const b = (await Promise.all([alice.withdrawStealth(RECIPIENT, 25n * T), landBlock((pd) => { pending = pd; })]))[1];
  const sp = pending.spends.find((s) => s.announce);
  assert.ok(sp, '/pending hands the announcement back');
  const to = exitTos(b.lists.exits);
  assert.equal(to.length, 1);
  assert.equal(SW.checksum(sp.exitTo), to[0], '/pending names the exit address the block pays');
  assert.notEqual(to[0], SW.checksum(RECIPIENT), 'the exit is not the public address');
  assert.equal(BigInt('0x' + b.lists.exits.slice(2 + 64, 2 + 128)), 25n * T, 'the exit pays exactly 25 TAC');
  pass(`a stealth withdrawal lands: exit to one-time ${to[0]}, /pending carried { ephemeralPublicKey, viewTag } and exitTo`);

  // 3. the leader's book takes /pending as is, and its announcement is one the recipient (and only the recipient) opens
  const book = makeAnnounceBook();
  assert.equal(book.take(pending.spends), 1);
  assert.equal(book.landed(b.lists.exits), 1, 'the landed block names the book\'s entry');
  const a = book.get(to[0]), amount = 25n * T * SW.TAC_UNIT;
  assert.equal(a.amount, String(amount), 'the book keeps the exit\'s own amount, in TAC wei');
  const data = hexOf(announceCalldata(to[0], a, amount));
  const tail = (h) => { const x = h.replace(/^0x/, ''); return word(x.length / 2) + x.padEnd(Math.ceil(x.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  const log = { topics: [SW.T_ANNOUNCE, SW.SCHEME_TOPIC, '0x' + word(BigInt(to[0])), '0x' + word(1)], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(SW.erc20Metadata(a.viewTag, TAC, amount)) };
  assert.ok(data.includes(to[0].slice(2).toLowerCase()));
  const hits = SW.scanStealth([log], { pView: hx(pView), pSpend: hx(pSpend) }, { token: TAC });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].stealthAddress, to[0]);
  assert.equal(hits[0].amount, amount);
  assert.equal(SW.scanStealth([log], { pView: hx(secp.utils.randomPrivateKey()), pSpend: hx(secp.utils.randomPrivateKey()) }).length, 0);
  pass('the leader book takes the node\'s /pending; the recipient opens the announcement, another key does not');

  // 4. the recipient re-shields the one-time address's TAC with no ETH there: its one-time key permits the shield's inbox, and the node takes the
  // permit with the shield and hands it to the leader on /pending (the leader then sends sweepWithPermit, as for any permit shield)
  const DS = '0x' + 'd5'.repeat(32), INBOX = '0x' + '1b'.repeat(20);
  const bobRpc = async (m, [{ to: at, data: d }]) => {
    if (at?.toLowerCase() === TAC.toLowerCase() && d.startsWith('0x70a08231')) return d.endsWith(to[0].slice(2).toLowerCase()) ? '0x' + word(amount) : '0x' + word(0);
    if (at?.toLowerCase() === TAC.toLowerCase() && d === '0x3644e515') return DS;
    if (at?.toLowerCase() === TAC.toLowerCase() && d.startsWith('0x7ecebe00')) return '0x' + word(0);
    if (d.startsWith('0x' + sel('inbox(uint256,uint256,bytes32,bytes32,bytes32,bytes32)'))) return '0x' + word(BigInt(INBOX));
    return rpcCall(m, [{ to: at, data: d }]);
  };
  const bob = makeChainClient({ cfg, rpcCall: bobRpc, priv: new Uint8Array(32).fill(0x22), system, storage: store() });
  const back = '0x' + 'bc'.repeat(32);
  const re = await SR.reshieldStealth({ client: bob, rpcCall: bobRpc, hit: hits[0], back, submitOpts: { timeoutMs: 20_000 } });
  re.submitted.catch(() => {});
  let held = null;
  for (let i = 0; i < 100 && !held; i++) { held = (await api('POST', '/pending', {})).spends.find((x) => x.permit); if (!held) await new Promise((r) => setTimeout(r, 300)); }
  assert.ok(held, 'the node holds the permit shield');
  assert.equal(held.permit.owner, to[0].toLowerCase(), 'the permit is the one-time address\'s');
  assert.equal(held.permit.back, back);
  assert.equal(BigInt(held.permit.fee), re.fee);
  assert.equal(re.value, re.units * SW.TAC_UNIT + re.fee);
  assert.ok(re.value <= amount, 'never more than the one-time address holds');
  const digest = SR.permitDigestWith(DS, { owner: to[0], spender: INBOX, value: re.value, nonce: 0n, deadline: BigInt(held.permit.deadline) });
  const signer = new secp.Signature(BigInt(held.permit.r), BigInt(held.permit.s)).addRecoveryBit(held.permit.v - 27).recoverPublicKey(digest).toRawBytes(false);
  assert.equal(SW.checksum(Buffer.from(keccak_256(signer.slice(1)).slice(12)).toString('hex')), to[0], 'signed by the one-time key');
  pass(`the recipient re-shields ${re.units} units from the one-time address by permit; the node holds it for the leader's sweepWithPermit`);

  // 5. an address with no meta-address registered: refused before anything is proved
  await assert.rejects(alice.withdrawStealth('0x' + '43'.repeat(20), 1n * T), (er) => er.noMeta === true);
  pass('an address with no registered meta-address is refused with noMeta');
  console.log(`${ok} passed`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  server.kill();
  // the re-shield's submit waits for a landing no test block makes: do not let it hold the process
  setTimeout(() => process.exit(), 200).unref();
}
