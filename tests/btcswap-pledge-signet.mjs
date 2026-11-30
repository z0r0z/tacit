// Opt-in Bitcoin Core integration. See btcswap-desk/quote-comparison.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { makeAdaptorBtcTx, tacitKit } from '../dapp/adaptor-btc-tx.js';
import { makeNoteResolver } from '../dapp/btc-pool-zap.js';
import { makeBtcSwapDesk } from '../dapp/btcswap-desk.js';
import { makeBtcSwapHolder } from '../dapp/btcswap-holder.js';
import { makeDeskSelection } from '../dapp/btcswap-quotes.js';
import { makeDeskPledge } from '../btcswap-desk/pledge.mjs';
import { makeMemoryStore } from '../fastbridge-lp/lib/store.mjs';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { bigintToBytes32, signSchnorr } from '../dapp/bulletproofs.js';
import { etchNote, scalar, tacit } from './lib/btc-sim.mjs';

const [dir, port, walletName] = process.argv.slice(2);
if (!dir || !/^\d+$/.test(port || '') || !walletName) throw Error('usage: node tests/btcswap-pledge-signet.mjs PRIVATE_DATADIR RPC_PORT TEST_WALLET');
function rpc(method, ...args) {
  const text = execFileSync(process.env.BITCOIN_CLI || 'bitcoin-cli', [
    '-signet', '-datadir=' + resolve(dir), '-rpcconnect=127.0.0.1', '-rpcport=' + port,
    '-rpcwallet=' + walletName, method, ...args.map(String),
  ], { encoding: 'utf8' }).trim();
  try { return JSON.parse(text); } catch { return text; }
}
const chain = rpc('getblockchaininfo');
assert.equal(chain.chain, 'signet');
assert.equal(chain.signet_challenge, '51', 'requires a private OP_TRUE signet');
assert.equal(rpc('getnetworkinfo').networkactive, false, 'requires disabled external networking');
assert.ok(rpc('getbalances').mine.trusted > 0.02, 'mine 105 blocks to the test wallet first');
const miningAddress = rpc('getnewaddress');
let height = chain.blocks;
function mine(n = 1) {
  assert.equal(rpc('generatetoaddress', n, miningAddress, 2000000000).length, n);
  height += n;
}
const sats = btc => Math.round(btc * 1e8);
const spent = new Map(), confirmed = new Map(), pending = new Set();
function fetchTx(id) {
  if (confirmed.has(id)) return confirmed.get(id);
  const tx = rpc('getrawtransaction', id, true);
  const status = tx.confirmations > 0 ? { confirmed: true, block_height: height - tx.confirmations + 1 } : { confirmed: false };
  const data = { txid: id, status, vin: tx.vin.map(i => ({ txid: i.txid, vout: i.vout, witness: i.txinwitness || [] })),
    vout: tx.vout.map(o => ({ value: sats(o.value), scriptpubkey: o.scriptPubKey.hex })) };
  if (status.confirmed) confirmed.set(id, data);
  return data;
}
const resolveNote = makeNoteResolver({ validateOutpoint: tacit.validateOutpoint, txOutputEnvelope: tacit.txOutputEnvelope, getParentEnvelopeData: tacit.getParentEnvelopeData, fetchTx });
function send(hex, id) {
  if (pending.has(id)) return;
  assert.equal(rpc('sendrawtransaction', hex), id);
  pending.add(id);
  for (const i of fetchTx(id).vin) spent.set(i.txid + ':' + i.vout, id);
}
function fund(address, bitcoins) {
  const txid = rpc('sendtoaddress', address, bitcoins);
  const v = rpc('getrawtransaction', txid, true).vout.find(o => o.scriptPubKey.address === address);
  return { txid, vout: v.n, value: sats(v.value) };
}
function side() {
  const { prims, wallet } = makeBtcWallet({ priv: randomBytes(32), hrp: 'tb', fetchUtxos: async () => [], fetchFeeRate: async () => 3 });
  const coins = Array.from({ length: 5 }, () => fund(wallet.address(), '0.001'));
  return { prims, wallet: { pub: wallet.pub, xonly: wallet.pub.slice(1), priv: wallet.priv }, tx: makeAdaptorBtcTx({ prims, kit: tacitKit(tacit) }),
    fetchTx, resolveNote, tip: () => height, feeRate: () => 3, crossLaneBlocked: () => null,
    satsUtxos: () => coins.filter(c => !spent.has(c.txid + ':' + c.vout)),
    outspend: (id, v) => spent.get(id + ':' + v),
    status: id => { const h = fetchTx(id).status.block_height; return { height: h, confirmations: h ? height - h + 1 : 0 }; },
    broadcast: p => { send(p.commitHex, p.commitTxid); send(p.revealHex, p.revealTxid); },
  };
}
const h = side(), d = side(), now = () => Math.floor(Date.now() / 1000);
const etcher = scalar('pledge-signet-etch');
const etched = etchNote({ ticker: 'TEST', value: 1000000n, r: 7n, script: d.prims.p2wpkhScript(d.wallet.pub), signerD: etcher });
const commitAddress = rpc('decodescript', bytesToHex(etched.commitSpk)).address;
const coin = fund(commitAddress, '0.00002000');
mine();
// Bind the existing test etch payload to the actual funded signet outpoint and re-sign.
etched.reveal.inputs[0].txid = coin.txid;
etched.reveal.inputs[0].vout = coin.vout;
const sighash = d.prims.tapSighash(etched.reveal, 0, etched.prevouts, etched.leaf, 0);
etched.reveal.inputs[0].witness[0] = signSchnorr(sighash, bigintToBytes32(etcher));
const birth = d.prims.txid(etched.reveal);
send(bytesToHex(d.prims.serializeTx(etched.reveal)), birth);
mine();
const asset = tacit.assetIdFor(birth, 0), assetHex = bytesToHex(asset);
const split = d.tx.lockTransfer({ asset, notes: [{ txid: birth, vout: 0, value: 546, amount: 1000000n, blinding: 7n }],
  lock: { spk: h.prims.p2wpkhScript(h.wallet.pub) }, lockAmount: 50000n, rLock: 9n, satsUtxos: d.satsUtxos(), feeRate: 3 });
d.broadcast(split);
mine();
const holderNote = { txid: split.revealTxid, vout: 0, value: 546, amount: 50000n, blinding: 9n };
// Open the change from the split with the desk's normal wallet helper.
const { makeOwnNotes } = await import('../dapp/btcswap-notes.js');
const inventory = makeOwnNotes({ tacit, asset: assetHex, btc: { ...d, history: () => [fetchTx(split.revealTxid)] } });
const [note] = await inventory.notes();
assert.equal(note.amount, 950000n);
const pledge = makeDeskPledge({ outpoints: [note.txid + ':' + note.vout], minDiscountBps: 500, maxLockFeeSats: 10000 });
const tracking = ns => new Map(ns.map(n => [n.txid + ':' + n.vout, pledge.includes(n) ? 'tracked' : 'new']));
const deskStore = makeMemoryStore(), holderStore = makeMemoryStore();
const desk = makeBtcSwapDesk({ seed: randomBytes(32), now, store: deskStore, quotes: makeMemoryStore(), btc: d, inventory, tracking,
  policy: { asset: assetHex, minAmount: 1n, maxAmount: 100000n, feeBps: 500, flatFee: 0n, validSecs: 3600, pledge } });
const url = 'https://desk.example';
const handle = async (method, path, body) => (await desk.handle({ method, path, body })).body;
const client = { offer: b => handle('POST', '/offer', b), status: id => handle('GET', '/swap/' + id),
  nonce: (id, b) => handle('POST', '/swap/' + id + '/nonce', b), sign: (id, b) => handle('POST', '/swap/' + id + '/sign', b) };
const route = makeDeskSelection({ desks: [{ url, deskPub: bytesToHex(d.wallet.pub) }], maxDiscountBps: 500, maxHolderBlocks: 288, minValiditySecs: 60, maxLockFeeSats: 10000 },
  { now, asset: assetHex, fetchImpl: async (u, o) => Response.json(await handle(o.method || 'GET', new URL(u).pathname, o.body && JSON.parse(o.body))) });
const quote = await route.quote(holderNote.amount);
assert.equal(quote?.out, '47500');
const holderSeed = randomBytes(32);
const openHolder = () => makeBtcSwapHolder({ seed: holderSeed, now, store: holderStore, btc: h, tracking,
  deskFor: rec => { assert.equal(rec.deskUrl, url); return client; } });
const record = await openHolder().start({ asset, amount: holderNote.amount, notes: [holderNote], quote, route });
const holder = openHolder(); // resume only from the durable quote and desk route
for (let i = 0; i < 35; ++i) {
  const cur = await holderStore.get(record.id);
  if (cur.phase === 'done' && (await deskStore.get(cur.id))?.phase === 'done') break;
  const advanced = await holder.step(cur);
  assert.ok(!advanced.lastError, advanced.lastError);
  await desk.tick();
  const deskRecord = await deskStore.get(record.id);
  assert.ok(!deskRecord?.lastError, deskRecord?.lastError);
  assert.ok(!['aborted', 'lost'].includes(deskRecord?.phase), deskRecord?.why);
  assert.notEqual(advanced.phase, 'refund-wait', advanced.why);
  if (rpc('getrawmempool').length || (i % 3 === 0)) mine();
}
const hr = await holderStore.get(record.id), dr = await deskStore.get(record.id);
assert.equal(hr.phase, 'done', hr.lastError || hr.why);
assert.equal(dr?.phase, 'done', dr?.lastError || dr?.why);
assert.equal(hr.note.amount, '47500');
assert.equal((await resolveNote(hr.note.txid, 0)).assetIdHex.replace(/^0x/, ''), assetHex);
assert.equal((await resolveNote(dr.take.txid, 0)).assetIdHex.replace(/^0x/, ''), assetHex);
assert.deepEqual(dr.noteInputs, [{ txid: note.txid, vout: note.vout }]);
console.log(JSON.stringify({ chain: 'private signet', amount: quote.value, out: hr.note.amount, holderClaim: hr.claim.txid, deskTake: dr.take.txid, height }));
process.exit(0);
