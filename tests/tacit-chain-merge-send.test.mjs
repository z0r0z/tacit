// A balance on the Tacit chain spends whole, whatever notes it is in: a spend proves two notes at most, so a payment the two largest notes cannot carry
// first merges notes (the two largest into one, each a landed spend of its own) and then pays. Real Halo2 proofs against the leader's node: five
// shields leave five notes of 200 TAC; a payment of 700 takes two merges before it goes, and the quote said so beforehand.
//   cargo build --release (contracts/sp1/confidential/tacit-block/node), then node tests/tacit-chain-merge-send.test.mjs
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { assetField } from '../dapp/tacit-chain-wallet.js';
import { makeChainClient } from '../dapp/tacit-chain-client.js';

const T = 100_000_000n;
const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = process.env.CHAIN_NODE_BIN || join(HERE, '../contracts/sp1/confidential/tacit-block/node/target/release/tacit-block-node');
const D = join(HERE, '../dapp/btc-pool/');
const PORT = 19800 + Math.floor(Math.random() * 90);
const LEADER = `http://127.0.0.1:${PORT}`;
const BLOCKS = '0x00000000000000000000000000000000000b10c5';
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const hx = (b) => '0x' + Buffer.from(b).toString('hex');
const bytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const sel = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s)).slice(0, 4)).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pin = JSON.parse(readFileSync(D + 'pin.json', 'utf8'));
const system = () => makeHalo2System({ wasm: readFileSync(D + pin.wasm), params: readFileSync(D + pin.params), vk: readFileSync(D + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const asset = assetField(Uint8Array.from([...new Array(12).fill(0), ...bytes(TAC)]));
const assetHex = '0x' + asset.toString(16).padStart(64, '0');
const server = spawn(BIN, ['serve', '1', `${BLOCKS}@127.0.0.1:${PORT}`], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, TACIT_NODE_LOOPBACK_ADMIN: '1', TACIT_NODE_ASSET: assetHex } });
const api = async (method, path, body) => { const r = await fetch(LEADER + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { ok: r.ok, ...(await r.json()) }; };
// what the leader does between building a block and seeing it land; `waitMs` is how long it waits for a spend to be posted (a proof takes a while)
async function landBlock(waitMs = 30_000, failed = () => null) {
  const t0 = Date.now();
  while (!(await api('GET', '/mempool')).spends.length) {
    if (failed()) throw failed();
    if (Date.now() - t0 > waitMs) break;
    await sleep(300);
  }
  const b = await api('POST', '/build', { time: Math.floor(Date.now() / 1000), queue: [] });
  assert.ok(b.ok, b.error);
  const pv = bytes(b.publicValues);
  const words = Array.from({ length: pv.length / 32 }, (_, i) => hx(pv.subarray(32 * i, 32 * i + 32)));
  const leaves = b.lists.leaves.length > 2 ? b.lists.leaves.slice(2).match(/.{64}/g).map((x) => '0x' + x) : [];
  const memos = b.lists.memos.length > 2 ? b.lists.memos.slice(2).match(/.{2304}/g).map((x) => '0x' + x) : [];
  assert.ok((await api('POST', '/landed', { words, leaves, memos, nullifiers: b.lists.nullifiers })).ok);
  return b;
}
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };

try {
  for (let i = 0; i < 60; i++) { try { await fetch(LEADER + '/state'); break; } catch { await sleep(500); } }
  const { chain } = await api('GET', '/state');
  const word = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
  const rpcCall = async (m, [{ data }]) => {
    if (data.startsWith('0x' + sel('CHAIN()'))) return chain;
    if (data.startsWith('0x' + sel('TAC_ASSET()'))) return assetHex;
    if (data.startsWith('0x' + sel('pool()'))) return word((await api('GET', '/state')).pool);
    if (data.startsWith('0x' + sel('shares()'))) return word((await api('GET', '/state')).shares);
    throw new Error('unexpected call');
  };
  const cfg = { blocks: BLOCKS, leader: LEADER };
  const alice = makeChainClient({ cfg, rpcCall, priv: new Uint8Array(32).fill(0x11), system, storage: store() });
  const bob = makeChainClient({ cfg, rpcCall, priv: new Uint8Array(32).fill(0x22), system, storage: store() });

  // five shields of 200 TAC: five notes
  for (let i = 0; i < 5; i++) {
    const sh = await alice.shield(200n * T);
    await Promise.all([sh.submit(), landBlock()]);
    await alice.scan();
  }
  await bob.publish();
  const to = await alice.resolve(await bob.lane());
  const held = await alice.worth(), want = 700n * T, shares = await alice.scan();
  assert.ok(held > 990n * T && held <= 1000n * T, `Alice holds about 1,000 TAC in five notes (${held})`);

  // the quote counts the merging: the most is what she holds less the fees of merging all but two notes, and 700 takes two merges
  const q = await alice.quote('pay', want), two = (await alice.quote('pay', 1n)).most;
  assert.ok(q.most <= held && q.most > held - T / 10n, `the most is nearly everything she holds (${q.most} of ${held})`);
  assert.equal(q.merge?.steps, 2, '700 TAC takes two merges: 200+200, then that and 200');
  assert.ok(q.merge.fee > 0n && q.merge.fee < T / 10n, `the merging costs cents (${q.merge.fee})`);
  assert.equal((await alice.quote('pay', 100n * T)).merge, null, 'what two notes carry goes at once');
  assert.equal(two, q.most, 'the most does not depend on the amount asked');
  assert.equal((await alice.quote('pay', q.most + 1n)).merge, null, 'over the most there is nothing to merge toward');
  // a payment proved ahead cannot be made from two notes: the page then makes it when it is sent
  await assert.rejects(alice.preparePay(to, want), /more than your notes carry|merged/);
  await assert.rejects(alice.pay(to, q.most + T), /more than you hold|carry/, 'more than the notes hold after the merging is refused, with nothing merged');
  assert.equal(await alice.scan(), shares, 'and nothing was spent');

  // the payment: two merges land, then it goes
  let err = null;
  const events = [], statuses = [];
  const sent = alice.pay(to, want, { onCombine: (x) => events.push(x), onStatus: (x) => statuses.push(x.status) });
  sent.catch((e) => { err = e; });
  // both merges are with the leader before a block is built: one block takes the two, a second takes the payment
  const t0 = Date.now();
  while ((await api('GET', '/mempool')).spends.length < 2) { if (err) throw err; assert.ok(Date.now() - t0 < 15 * 60e3, 'both merges reach the leader together'); await sleep(500); }
  for (let i = 0; i < 2; i++) await landBlock(15 * 60e3, () => err);
  await sent;
  assert.deepEqual(events, [{ step: 1, steps: 2 }, { done: 2 }], 'the two merges go as one round');
  assert.ok(statuses.includes('queued') && statuses.at(-1) === 'landed', 'the caller hears of the payment, not of the merges');

  await bob.scan(); await alice.scan();
  const got = await bob.worth(), left = await alice.worth();
  // the pool's shares of the merges and the payment stay with the holders, Bob among them, so his shares are worth a little more than were bought
  assert.ok(got >= want && got <= want + T / 100n, `Bob received what was sent (${got})`);
  assert.ok(left < held - want && left > held - want - T / 10n, `Alice kept the rest less cents of fees (${left})`);
  assert.ok(!alice.settling(), 'nothing of hers settles');

  // she can spend all but the fees: a send of what the quote called the most, in notes she now holds fewer of
  const q2 = await alice.quote('pay', 1n);
  assert.ok(q2.most <= left && q2.most > left - T / 100n, `the most still counts what is left (${q2.most} of ${left})`);
  console.log(JSON.stringify({ ok: true, held: String(held), sent: String(got), left: String(left), steps: events.length - 1 }));
} finally {
  server.kill();
}
