// A payment from the Bitcoin pool that nobody answers for goes out once (dapp/sats/secret.js: payPrivately, combineNotes, exitToWallet, shieldNote, buyAndShield, exitToSaleKey).
//
// The relay can take a payment, or Bitcoin a transaction, and the answer be lost on the way back. So each try is kept until the payment is known to be out, and the same payment asked for again is
// that one: found, waited for, sent again, or made anew from the same notes, of which the pool counts one spend only.
//
// The relay, Bitcoin and the pool are small ones, and can lose what they say. What is checked is what the payee holds once everything that was sent, by whoever, has been mined and counted. Their
// notes are stand-ins made by the pool's rule (which note of a payment is found again hangs on it); the test before the last holds that rule against the pool's own notes.
//
// Run: `node tests/pool-send-once.test.mjs`

import './_no-route.mjs';   // these stand in for the public explorers: a page that names no API gateway (see _no-route.mjs)
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const realTimer = globalThis.setTimeout;                               // the waits, a thousand times as fast
globalThis.setTimeout = (f, ms = 0, ...a) => realTimer(f, ms / 1000, ...a);
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { if (W?.full) throw new Error('QuotaExceededError'); mem.set(k, String(v)); }, removeItem: (k) => mem.delete(k) };

const secret = await import(process.env.POOL_MODULE || '../dapp/sats/secret.js');
const { pool, TAC_ASSET_MAINNET: ASSET } = secret, client = secret.poolClientFor('mainnet'), A = '0x' + ASSET;
const who = (n) => secret.poolWalletFor(new Uint8Array(32).fill(n), 'mainnet');
const me = who(7), ann = who(8), bob = who(9), relay = who(10);
const sha = (s) => createHash('sha256').update(s).digest('hex'), strip = (x) => String(x).replace(/^0x/, '').toLowerCase(), hexOf = (b) => Buffer.from(b).toString('hex');
const FEE = 1000n, COMMIT_COIN = 'cd';

// ---- the pool: a list of notes and the nullifiers it has counted ----
let W;
const world = (...values) => {
  mem.clear();
  W = { n: 0, height: 900, fee: FEE, feed: [], nfs: new Set(), built: new Map(), quotes: new Map(), held: new Map(), loads: new Map(), carriers: new Map(), txs: new Map(), spentBy: new Map(), mempool: [], lots: new Set(),
    lose: { submit: [], tx: [], look: false, status: false }, asks: [], answer: false, submits: 0, proofs: 0, opened: new Map(), returned: new Set(), full: false,
    coins: Array.from({ length: 12 }, (_, i) => ({ txid: sha(`${COMMIT_COIN}${i}`), vout: 0, value: 100000 })) };
  for (const v of values) enter([note(me.addressString, v, ++W.n)], sha(`in${W.n}`));
};
// A note's leaf is its address, its value and a key that comes from the first note spent and the place among the outputs; its nullifier is its leaf and its index.
const note = (address, value, key) => ({ leaf: '0x' + sha(`${address}|${value}|${key}`), asset: A, pkEph: '0x02', ctNote: '0x00', address, value: BigInt(value) });
const shuffled = (xs) => { for (let i = xs.length - 1; i > 0; i--) { const j = W.order ? 0 : Math.floor(Math.random() * (i + 1)); [xs[i], xs[j]] = [xs[j], xs[i]]; } return xs; };
const theirs = { buildSpendBody: pool.buildSpendBody, createNote: pool.createNote, scan: pool.scan, decodeAddress: pool.decodeAddress }, known = new Map();
pool.decodeAddress = (a, network) => { const k = `${network}|${a}`; if (!known.has(k)) known.set(k, theirs.decodeAddress(a, network)); return known.get(k); };   // (the few addresses here are checked once each)
pool.buildSpendBody = ({ inputs, outputs, exit, wallet }) => {
  const outs = outputs.map((o) => ({ ...o })), total = inputs.reduce((t, n) => t + BigInt(n.value), 0n), nullifiers = inputs.map((n) => n.nf);
  const sum = () => outs.reduce((t, o) => t + BigInt(o.value), 0n);
  if (!exit) { if (sum() < total) outs.push({ address: wallet.internalAddress, value: total - sum() }); while (outs.length < 3) outs.push({ address: wallet.internalAddress, value: 0n }); shuffled(outs); }
  assert.equal(sum() + (exit ? BigInt(exit.value) : 0n), total, 'what goes in comes out');
  return { nullifiers, outputs: outs.map((o, j) => note(o.address, o.value, `${nullifiers[0]}|${j}`)), exit: exit ? { ...exit, blinding: '0x' + sha(`${nullifiers[0]}|exit`), cx: '0x01', cy: '0x02' } : null };
};
pool.buildShieldEnvelope = ({ inputs, recipientAddress }) => { const total = inputs.reduce((t, i) => t + BigInt(i.value), 0n); return { total, outputs: [], note: note(recipientAddress, total, ++W.n) }; };
const enter = (notes, txid) => notes.forEach((n) => W.feed.push({ leafIndex: W.feed.length, txid, height: W.height, ...n }));
const notesOf = (w) => W.feed.filter((f) => [w.addressString, w.internalAddress].includes(f.address)).map((f) => {
  const nf = '0x' + sha(`${f.leaf}|${f.leafIndex}`);
  return { ...f, value: f.value.toString(), nf, skNote: 1n, nkNote: 1n, internal: f.address === w.internalAddress, spent: W.nfs.has(strip(nf)) };
});
const holds = (w) => notesOf(w).filter((n) => !n.spent).reduce((t, n) => t + BigInt(n.value), 0n);
// Everything that was posted is mined and read by the pool, in the order it was posted or the other way round: a spend of a note it has counted is not taken.
const settle = (backwards = false) => {
  W.height += 3;
  for (const { txid, built } of backwards ? [...W.mempool].reverse() : W.mempool) {
    const nfs = (built.nullifiers || []).map(strip);
    if (nfs.some((nf) => W.nfs.has(nf))) continue;
    nfs.forEach((nf) => W.nfs.add(nf));
    enter(built.outputs, txid);
  }
  W.mempool = [];
};
client.walletNotes = async (_, w) => notesOf(w);
client.allNotes = async () => W.feed.map(({ leafIndex, txid, height, leaf, asset, pkEph, ctNote }) => ({ leafIndex, txid, height, leaf, asset, pkEph, ctNote }));
client.anchorAndPaths = async (inputs) => ({ hAnchor: W.height, root: null, tip: W.height, notes: inputs });
secret.poolClient.artifactBytes = async () => 0;
secret.poolClient.system = async () => ({});
pool.prove = async (built) => {
  W.proofs++;
  const payload = new TextEncoder().encode(`spend ${++W.n}`), payloadHex = hexOf(payload);
  W.built.set(payloadHex, built);
  return { payload, payloadHex };
};

// ---- the relay ----
const gone = () => new TypeError('Failed to fetch'), says = (status, error) => Object.assign(new Error(error), { status, body: { error } });
client.relayInfo = async () => ({ address: relay.addressString, fees: { [A]: W.fee.toString() } });
client.quote = async () => { const quoteId = `q${++W.n}`; W.quotes.set(quoteId, { used: false }); return { quoteId, fee: W.fee.toString(), address: relay.addressString, bind: { txid: sha(quoteId), vout: 0 }, exitVout: 0 }; };
client.submit = async ({ payload, quoteId }) => {
  W.submits++;
  const how = W.lose.submit.shift();
  if (how === 'never') throw gone();                                  // it does not reach the relay
  if (how === 'busy') throw says(503, 'relayer busy');
  if (how === 'restarted') { W.quotes.clear(); throw gone(); }
  const q = W.quotes.get(quoteId), built = W.built.get(payload), nfs = built.nullifiers.map(strip);
  if (!q) throw says(400, 'unknown quote');
  if (q.used) throw says(400, 'quote already used');
  if (nfs.some((nf) => W.nfs.has(nf))) throw says(400, 'nullifier already spent');
  if (nfs.some((nf) => W.held.has(nf))) throw says(400, 'nullifier held by another pending payload');
  q.used = true;
  const id = `p${++W.n}`;
  nfs.forEach((nf) => W.held.set(nf, id));
  W.loads.set(id, { built, state: 'held' });
  if (how === 'lost') throw gone();                                   // the relay has it, and its answer never arrives
  return { id };
};
client.relayStatus = async (id) => {
  if (W.lose.status) throw gone();
  const p = W.loads.get(id);
  if (!p) throw says(404, 'unknown payload');
  return { id, state: p.state, reason: p.reason || null, carrier: p.txid || null };
};
const relayPosts = () => { for (const [id, p] of W.loads) if (p.state === 'held') { Object.assign(p, { state: 'broadcast', txid: sha(id) }); W.mempool.push({ txid: p.txid, built: p.built }); W.carriers.set(p.txid, [{ value: 546, scriptpubkey: strip(p.built.exit?.scriptPubKey || '') }]); } };
const relayDrops = () => { for (const [id, p] of W.loads) if (p.state === 'held') { p.state = 'dropped'; for (const [nf, x] of W.held) if (x === id) W.held.delete(nf); } };

// ---- Bitcoin, and the wallet's own address on it ----
const flat = (tx, all) => JSON.stringify(tx, (k, v) => (k === 'witness' && !all ? undefined : v instanceof Uint8Array ? hexOf(v) : v));
const txidOf = (tx) => sha(flat(tx, false));
const missing = () => new Error('API 400: sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}');
function post(hex) {
  const how = W.lose.tx.shift();
  if (how === 'never') throw gone();
  if (how === 'refuse') throw new Error('API 400: sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}');
  const tx = JSON.parse(Buffer.from(hex, 'hex').toString()), id = txidOf(tx), ins = tx.inputs.map((i) => `${i.txid}:${i.vout}`);
  if (!W.txs.has(id)) {
    if (ins.some((at) => W.spentBy.has(at) || !(W.txs.has(at.slice(0, 64)) || W.lots.has(at) || W.coins.some((c) => `${c.txid}:${c.vout}` === at)))) throw missing();
    W.txs.set(id, tx);
    ins.forEach((at) => W.spentBy.set(at, id));
    W.coins = W.coins.filter((c) => !W.spentBy.has(`${c.txid}:${c.vout}`));
    const built = W.built.get(tx.inputs[0].witness[0]);
    if (built) W.mempool.push({ txid: id, built });
  }
  if (how === 'lost') throw gone();
  return id;
}
globalThis.fetch = async (url) => {
  if (W.lose.look) throw gone();
  const [, id, vout] = /\/tx\/([0-9a-f]{64})(?:\/outspend\/(\d+))?$/.exec(String(url)) || [];
  const answer = (o, status = 200) => ({ ok: status === 200, status, json: async () => o });
  if (vout != null) return answer({ spent: W.spentBy.has(`${id}:${vout}`), ...(W.spentBy.has(`${id}:${vout}`) ? { txid: W.spentBy.get(`${id}:${vout}`) } : {}) });
  if (W.txs.has(id) || W.carriers.has(id)) return answer({ txid: id, vout: W.carriers.get(id) || [] });
  return W.lots.has(`${id}:0`) ? answer({ txid: id, vout: [{ value: 546, scriptpubkey: '0014' + '11'.repeat(20) }] }) : answer(null, 404);
};
const lotNote = { amount: 7000n, blinding: 987654321n }, lotC = pool.commitXY(lotNote.amount, '0x' + lotNote.blinding.toString(16).padStart(64, '0'));
const { secp } = await import('../dapp/vendor/tacit-deps.min.js');
const lotCommitment = secp.ProjectivePoint.fromAffine({ x: BigInt(lotC.cx), y: BigInt(lotC.cy) }).toRawBytes(true);
const tacit = {
  NET: { name: 'mainnet', api: 'https://esplora.test', api2: 'https://esplora2.test' }, DUST: 546, TAP_NUMS: new Uint8Array(32),
  wallet: { pub: new Uint8Array(33).fill(2), xonly: () => new Uint8Array(32), address: () => 'bc1qmine' },
  encodeEnvelopeScript: (_, payload) => payload, tweakedOutputKey: () => ({ Q_xonly: new Uint8Array(32), parity: 0 }), tapLeafHash: () => new Uint8Array(32), p2trScript: () => new Uint8Array(34),
  controlBlock: () => new Uint8Array(33), p2wpkhScript: () => new Uint8Array(22), getFeeRate: async () => 2, feeFor: (vb, rate) => Math.ceil(vb * rate), estCommitVb: () => 150,
  getUtxos: async () => W.coins, selectSatsUtxosSafe: (all) => all, scanHoldings: async () => new Map(), signP2wpkhInput: () => [new Uint8Array(1)], signTaprootScriptPathInput: (tx, prevouts, script) => [script],
  txid: txidOf, serializeTx: (tx) => new TextEncoder().encode(flat(tx, true)), broadcast: async (hex) => post(hex), broadcastWithRetry: async (hex) => post(hex),
  recordOpening: (txid, vout, asset, value, blinding) => W.opened.set(txid, { vout, value, blinding }), recordPreauthTakePending: (commit) => { const k = 'tacit-preauth-take-pending-v1:mainnet'; mem.set(k, JSON.stringify({ ...JSON.parse(mem.get(k) || '{}'), [commit]: {} })); },
  txOutputEnvelope: () => ({ opcode: 1 }), getParentEnvelopeData: async () => ({ assetIdHex: ASSET, commitment: lotCommitment }), requireValidatedLot: async () => {}, requireShieldInput: async () => {},
};
const recoverable = () => Object.keys(JSON.parse(mem.get('tacit-preauth-take-pending-v1:mainnet') || '{}'));

// ---- the person ----
const askSelf = async (why, { timedOut, signal } = {}) => { W.asks.push([why, timedOut ?? null]); return typeof W.answer === 'function' ? W.answer(signal) : W.answer; };
const pay = (o = {}) => secret.payPrivately(tacit, { poolWallet: me, to: ann.addressString, amount: 5000n, asset: ASSET, maxFee: 2000n, askSelf, ...o });
const isOpen = (o = {}) => secret.isKept(me, 'pay', ASSET, o.to || ann.addressString, o.amount ?? 5000n);
const mayStill = (p) => assert.rejects(p, (e) => e.relayDeclined && e.said && /may still/.test(e.message) && /can only go out once/.test(e.message));
const nobodySays = (p) => assert.rejects(p, (e) => e.unsure && e.said && /^[0-9a-f]{64}$/.test(e.txid) && /may or may not have gone out/.test(e.message));
const later = () => { const p = JSON.parse(mem.get('tacit-pool-pending-v1') || 'null'); if (p) for (const x of Object.values(p.spent)) if (x.until) x.until = 0; if (p) mem.set('tacit-pool-pending-v1', JSON.stringify(p)); };   // half an hour on

test('the relay has it and its answer is lost: pressed again, before and after it is posted, the payee is paid once', async () => {
  world(20000n, 20000n, 20000n, 20000n);
  W.lose.submit = ['lost'];
  await mayStill(pay());
  assert.deepEqual(W.asks, [['relay-slow', false]], 'asked at once: there is no id to wait for');
  assert.equal(isOpen(), true); assert.equal(W.submits, 2, 'asked for again with the same spend, and the relay says it has that quote');
  await mayStill(pay());                                                // the relay holds the notes for the first
  relayPosts(); settle();
  const r = await pay();
  assert.equal(r.resent, true); assert.equal(r.relayed, true); assert.equal(r.amount, 5000n); assert.equal(r.fee, FEE); assert.equal(r.revealTxid, W.feed.at(-1).txid);
  assert.equal(holds(ann), 5000n); assert.equal(holds(me), 80000n - 5000n - FEE); assert.equal(isOpen(), false);
  // and asked for once more it is another payment
  const again = pay(); await new Promise((ok) => realTimer(ok, 3)); relayPosts();
  assert.equal((await again).resent, undefined); settle();
  assert.equal(holds(ann), 10000n);
});

test('it never reached the relay: pressed again it goes out, once', async () => {
  world(20000n, 20000n, 20000n);
  W.lose.submit = ['never', 'never', 'never'];
  await mayStill(pay());
  assert.equal(W.submits, 3);
  const p = pay(); await new Promise((ok) => realTimer(ok, 3)); relayPosts();
  await p; settle();
  assert.equal(holds(ann), 5000n); assert.equal(isOpen(), false);
});

test('a relay that started again between two tries says nothing of the first', async () => {
  world(20000n, 20000n);
  W.lose.submit = ['lost', 'restarted'];
  await mayStill(pay());                                                // ('unknown quote' is not a refusal here)
  assert.equal(isOpen(), true);
  relayPosts(); settle();
  assert.equal((await pay()).resent, true); assert.equal(holds(ann), 5000n);
});

test('not posted in five minutes: pressed again it is waited for, not handed over a second time', async () => {
  world(20000n, 20000n, 20000n, 20000n);
  await mayStill(pay());
  assert.deepEqual(W.asks, [['relay-slow', true]]); assert.equal(W.submits, 1);
  const p = pay(); await new Promise((ok) => realTimer(ok, 20)); relayPosts();
  const r = await p;
  assert.equal(r.resent, true); assert.equal(W.submits, 1); assert.equal(W.proofs, 1);
  settle(); assert.equal(holds(ann), 5000n);
});

test('posted from the Bitcoin address while the relay has it too: one of them counts, whichever is first', async () => {
  for (const backwards of [false, true]) {
    world(20000n, 20000n, 20000n);
    W.answer = true;
    const r = await pay();
    assert.equal(r.relayed, false); assert.equal(isOpen(), false);
    relayPosts(); assert.equal(W.mempool.length, 2); settle(backwards);
    assert.equal(holds(ann), 5000n);
  }
});

test('the relay lets it go: pressed again it is made anew from the same notes', async () => {
  world(20000n, 20000n, 20000n, 20000n);
  await mayStill(pay());
  const first = W.built.values().next().value.nullifiers.map(strip).sort();
  relayDrops();
  const p = pay(); await new Promise((ok) => realTimer(ok, 3)); relayPosts();
  await p;
  assert.deepEqual([...W.built.values()][1].nullifiers.map(strip).sort(), first);
  settle(); assert.equal(holds(ann), 5000n);
});

test('a relay that refuses it took nothing: nothing is kept or set aside', async () => {
  world(20000n, 20000n);
  W.lose.submit = ['busy'];
  await assert.rejects(pay(), (e) => e.relayDeclined && /Nothing was sent\.$/.test(e.message) && !/may still/.test(e.message));
  assert.equal(isOpen(), false); assert.equal(W.submits, 1);
  assert.equal(secret.pendingView(notesOf(me), ASSET, me).live.length, 2);
});

test('its notes gone into another payment since: it is made anew, and both payees are paid once', async () => {
  world(20000n, 20000n);
  W.lose.submit = ['never', 'never', 'never'];
  await mayStill(pay());
  later();                                                              // the notes are no longer set aside
  const p = pay({ to: bob.addressString, amount: 3000n }); await new Promise((ok) => realTimer(ok, 3)); relayPosts();
  await p;
  await assert.rejects(pay(), (e) => e.said && /Another payment has taken the notes/.test(e.message));   // that one is on its way: this one does not take its notes back
  assert.equal(W.submits, 4);
  settle();
  const q = pay(); await new Promise((ok) => realTimer(ok, 3)); relayPosts();
  assert.equal((await q).resent, undefined, 'not taken for the other one');
  settle();
  assert.equal(holds(ann), 5000n); assert.equal(holds(bob), 3000n); assert.equal(holds(me), 40000n - 8000n - 2n * FEE);
});

test('a note of nothing that two payments share is not taken for the payment', async () => {
  world(20000n); W.order = 'the same each time';
  W.lose.tx = ['never']; W.lose.look = true;
  await nobodySays(pay({ noRelay: true }));
  W.lose.look = false; later();
  await pay({ noRelay: true, to: bob.addressString, amount: 3000n });
  const [a, b] = [...W.built.values()].map((x) => x.outputs.map((o) => o.leaf));
  assert.equal(a.filter((l) => b.includes(l)).length, 1, 'the two have one leaf in common');
  settle();
  const r = await pay({ noRelay: true });
  assert.equal(r.resent, undefined); settle();
  assert.equal(holds(ann), 5000n); assert.equal(holds(bob), 3000n);
});

test('a fee that has gone up takes one more note beside the first, and still counts once', async () => {
  world(6000n, 6000n);
  client.walletNotes = async (_, w) => notesOf(w).slice(0, w === me && W.single ? 1 : undefined);
  try {
    W.single = true; W.lose.submit = ['lost'];
    await mayStill(pay());
    W.single = false; W.fee = 1500n;
    relayDrops();
    const p = pay({ amount: 5000n, maxFee: 2000n }); await new Promise((ok) => realTimer(ok, 3)); relayPosts();
    await p; settle();
    assert.equal(holds(ann), 5000n); assert.equal(holds(me), 12000n - 5000n - 1500n);
  } finally { client.walletNotes = async (_, w) => notesOf(w); }
});

for (const [what, tx] of [['the first transaction', ['lost']], ['the second transaction', [undefined, 'lost']]]) {
  test(`posted from the Bitcoin address, ${what} unanswered: pressed again it is found or finished, once`, async () => {
    for (const reached of [true, false]) {
      world(20000n, 20000n, 20000n, 20000n);
      W.lose.tx = reached ? [...tx] : tx.map((x) => x && 'never'); W.lose.look = true;
      await nobodySays(pay({ noRelay: true }));
      assert.equal(isOpen(), true); assert.equal(recoverable().length, 1, 'its sats can be had back meanwhile');
      W.lose.tx = ['never'];
      await nobodySays(pay({ noRelay: true }));                         // still nobody: the same transactions, and no others
      W.lose.look = false;
      const r = await pay({ noRelay: true });
      assert.equal(r.resent, true); assert.equal(r.relayed, false); assert.ok(W.txs.has(r.revealTxid) && W.txs.has(r.commitTxid));
      assert.equal(W.proofs, 1); assert.equal(W.txs.size, 2); assert.equal(recoverable().length, 0); assert.equal(isOpen(), false);
      settle(); assert.equal(holds(ann), 5000n);
    }
  });
}

test('only the answer was lost: it is looked up, and said as sent', async () => {
  world(20000n, 20000n);
  W.lose.tx = ['lost', 'lost'];
  const r = await pay({ noRelay: true });
  assert.equal(r.resent, undefined); assert.equal(isOpen(), false); assert.equal(recoverable().length, 0);
  settle(); assert.equal(holds(ann), 5000n);
});

test('a refusal by Bitcoin is said as one, and the sats of its first transaction can be had back', async () => {
  world(20000n, 20000n);
  W.lose.tx = ['refuse'];
  await assert.rejects(pay({ noRelay: true }), /min relay fee not met/);
  assert.equal(isOpen(), false); assert.equal(recoverable().length, 0);
  W.lose.tx = [undefined, 'refuse'];
  await assert.rejects(pay({ noRelay: true }), (e) => /^Bitcoin refused/.test(e.message) && W.txs.has(e.commitTxid) && e.stranded > 0);
  assert.equal(isOpen(), false); assert.deepEqual(recoverable().length, 1);
  await pay({ noRelay: true }); settle();
  assert.equal(holds(ann), 5000n);
});

test('kept transactions that can no longer go out make way for a new try with the same notes', async () => {
  world(20000n, 20000n, 20000n, 20000n);
  W.lose.tx = ['never']; W.lose.look = true;
  await nobodySays(pay({ noRelay: true }));
  W.lose.look = false; W.lose.tx = ['refuse'];                          // its fee is too low by now
  const r = await pay({ noRelay: true });
  assert.equal(r.resent, undefined); assert.equal(W.proofs, 2);
  const [a, b] = [...W.built.values()].map((x) => x.nullifiers.map(strip).sort());
  assert.deepEqual(a, b);
  settle(); assert.equal(holds(ann), 5000n);
});

test('a browser that keeps nothing still has it while the page is open', async () => {
  world(20000n, 20000n, 20000n, 20000n);
  W.full = true; W.lose.submit = ['lost'];
  await mayStill(pay());
  relayPosts(); settle();
  assert.equal((await pay()).resent, true); assert.equal(holds(ann), 5000n);
});

test('a withdrawal goes out once, and the note it makes can be opened', async () => {
  world(20000n, 20000n, 20000n, 20000n);
  const exit = (amount = 5000n) => secret.exitToWallet(tacit, { poolWallet: me, amount, asset: ASSET });
  W.lose.tx = [undefined, 'lost']; W.lose.look = true;
  let txid;
  await assert.rejects(exit(), (e) => { txid = e.txid; return e.unsure && /this withdrawal may or may not/.test(e.message); });
  assert.equal(W.opened.get(txid).value, 5000n, 'kept from the start: it may be out');
  assert.equal(secret.isKept(me, 'exit', ASSET, 5000n), true);
  W.lose.look = false; W.opened.clear();
  const r = await exit();
  assert.equal(r.resent, true); assert.equal(r.revealTxid, txid); assert.equal(r.exit.value, '5000'); assert.equal(W.opened.get(txid).blinding, BigInt(r.exit.blinding));
  settle(); assert.equal(holds(me), 75000n);
  await exit(); settle(); assert.equal(holds(me), 70000n, 'the next one is another');
});

test('notes are combined once: the next press is the same two', async () => {
  world(9000n, 8000n, 7000n, 6000n);
  const combine = () => secret.combineNotes(tacit, { poolWallet: me, asset: ASSET, maxFee: FEE, askSelf });
  W.lose.submit = ['lost'];
  await mayStill(combine());
  relayPosts(); settle();
  const r = await combine();
  assert.equal(r.resent, true); assert.equal(r.value, 16000n); assert.equal(holds(me), 29000n, 'one fee');
});

test('a claim link is emptied once, and shows what it holds until it is', async () => {
  world();
  const link = who(11);
  enter([note(link.addressString, 9000n, 'link')], sha('link'));
  const sweep = () => secret.payPrivately(tacit, { poolWallet: link, to: me.addressString, amount: 9000n, deductFee: true, asset: ASSET, askSelf });
  W.lose.submit = ['lost'];
  await assert.rejects(sweep(), (e) => /may still/.test(e.message) && !/set aside/.test(e.message));
  assert.equal(secret.pendingView(notesOf(link), ASSET, link).live.length, 1);
  relayPosts(); settle();
  const r = await sweep();
  assert.equal(r.resent, true); assert.equal(r.amount, 8000n); assert.equal(holds(me), 8000n);
});

const lot = (n, over = {}) => {
  const txid = sha(`lot${n}`);
  W.lots.add(`${txid}:0`);
  return { sale_id: `s${n}`, asset_outpoint: { txid, vout: 0, value: 546 }, asset_opening: { amount: '7000', blinding: lotNote.blinding.toString(16).padStart(64, '0') }, seller_pubkey: '02' + '11'.repeat(32), seller_asset_spend_sig: '00', seller_payout_script: '0014' + '22'.repeat(20), min_price_sats: 1000, ...over };
};
test('one purchase at a time: the press after an unanswered one buys nothing else', async () => {
  world();
  const buy = (sale) => secret.buyAndShield(tacit, { status: { asset_id: ASSET }, sale, poolWallet: me });
  const a = lot(1), b = lot(2, { min_price_sats: 2000 });
  W.lose.tx = [undefined, 'lost'];
  const bw = tacit.broadcastWithRetry;                                  // (the lot is read before anything is sent, so the line goes down after that)
  tacit.broadcastWithRetry = async (h) => { W.lose.look = true; return bw(h); };
  try { await nobodySays(buy(a)); } finally { tacit.broadcastWithRetry = bw; }
  assert.equal(secret.isKept(me, 'buy', ASSET), true);
  W.lose.look = false;
  const r = await buy(b);
  assert.equal(r.resent, true); assert.equal(r.sats, 1000, 'the first lot, and what it cost'); assert.equal(r.poolNote.value, '7000');
  assert.equal(W.txs.size, 2); assert.equal(W.spentBy.has(`${b.asset_outpoint.txid}:0`), false);
  assert.equal(await secret.keptBuy(tacit, { poolWallet: me, asset: ASSET }), null);
});

test('a lot another buyer took first does not hold up the next', async () => {
  world();
  const buy = (sale) => secret.buyAndShield(tacit, { status: { asset_id: ASSET }, sale, poolWallet: me });
  const a = lot(1), b = lot(2), cast = tacit.broadcast;
  tacit.broadcast = async (h) => { W.spentBy.set(`${a.asset_outpoint.txid}:0`, 'ff'.repeat(32)); return cast(h); };   // taken between the last look and the payment
  try { await assert.rejects(buy(a), (e) => /^Bitcoin refused/.test(e.message) && W.txs.has(e.commitTxid)); } finally { tacit.broadcast = cast; }
  assert.equal(secret.isKept(me, 'buy', ASSET), false);
  assert.equal((await buy(b)).resent, undefined);
});

test('one shield at a time, and a first transaction an explorer does not list yet is not lost', async () => {
  world();
  const a = lot(1), b = lot(2), note = (s) => ({ assetId: ASSET, txid: s.asset_outpoint.txid, vout: 0, amount: '7000', blinding: s.asset_opening.blinding });
  const shield = (s) => secret.shieldNote(tacit, { note: note(s), poolWallet: me }), bw = tacit.broadcastWithRetry;
  tacit.broadcastWithRetry = async () => { throw missing(); };
  try { await assert.rejects(shield(a), /^Error: Bitcoin refused/); } finally { tacit.broadcastWithRetry = bw; }
  assert.equal(secret.isKept(me, 'shield', ASSET), true, 'the same bytes may pass in a minute');
  const r = await shield(b);
  assert.equal(r.resent, true); assert.equal(r.at, `${a.asset_outpoint.txid}:0`); assert.equal(secret.pendingView([], ASSET, me).settling, 7000n);
  assert.equal((await shield(b)).resent, undefined);
});

test('TAC taken out to a sale key: a lost answer is asked for again, and the relay’s id is told', async () => {
  world(20000n, 20000n);
  const key = secret.saleKey(me, 0), told = [], out = () => secret.exitToSaleKey(tacit, { poolWallet: me, amount: 5000n, asset: ASSET, key, told: (x) => told.push(x) });
  W.lose.submit = ['never'];
  const p = out(); await new Promise((ok) => realTimer(ok, 12)); relayPosts();
  const r = await p;
  assert.equal(W.submits, 2); assert.equal(told.length, 1); assert.equal(told[0].vout, 0);
  assert.deepEqual(await secret.relayWordOn(told[0].id), { txid: r.revealTxid });
  assert.equal(await secret.relayWordOn('p?').then((w) => w.ended), 'dropped');
  W.lose.status = true; assert.equal(await secret.relayWordOn(told[0].id), null, 'no answer is not a word');
});

test('taken out to the same key again it is the same take-out, and comes out once', async () => {
  const key = secret.saleKey(me, 0), out = (amount = 5000n, k = key) => secret.exitToSaleKey(tacit, { poolWallet: me, amount, asset: ASSET, key: k, told: (x) => W.told = x });
  const after = async (p, ms = 3) => { await new Promise((ok) => realTimer(ok, ms)); relayPosts(); return p; };
  const taken = () => 80000n - holds(me) - holds(relay);
  for (const lose of [['lost'], ['never', 'never', 'never'], []]) {     // its answer is lost; it never arrives; it is slow
    world(20000n, 20000n, 20000n, 20000n);
    W.lose.submit = [...lose];
    await assert.rejects(out(), (e) => e.relayDeclined && /may still/.test(e.message));
    assert.equal(secret.isKept(me, 'salekey', ASSET, 0, 5000n), true);
    if (lose[0] === 'lost') { await assert.rejects(out(), /may still/); relayPosts(); settle(); }   // (the relay holds its notes, and has posted it by the third press)
    const r = await after(out());
    assert.equal(r.resent, lose[0] === 'never' ? undefined : true); assert.equal(r.amount, 5000n); assert.equal(r.fee, FEE); assert.equal(r.exitVout, 0);
    assert.equal(W.opened.get(r.revealTxid).value, 5000n); settle();
    assert.equal(taken(), 5000n); assert.equal(secret.isKept(me, 'salekey', ASSET, 0, 5000n), false);
  }
  // the relay lets it go: the key is free again, and what is asked for next is another take-out
  world(20000n, 20000n);
  await assert.rejects(out(), /may still/); relayDrops();
  assert.equal((await after(out())).resent, undefined);
  // one of the same amount to another key, from the same notes, is not taken for it
  world(20000n);
  W.lose.submit = ['never', 'never', 'never'];
  await assert.rejects(out(), /may still/); later();
  const other = await after(out(5000n, secret.saleKey(me, 1))); settle();
  const [a, b] = [...W.built.values()].map((x) => x.outputs.map((o) => o.leaf));
  assert.deepEqual(a, b, 'the two have every leaf in common');
  W.lose.look = true; await assert.rejects(out(), /Could not check on this payment from before, so nothing was sent/); W.lose.look = false;
  const r = await after(out()); settle();
  assert.equal(r.resent, undefined); assert.notEqual(r.revealTxid, other.revealTxid); assert.equal(20000n - holds(me) - holds(relay), 10000n);
});

test('the pool’s own notes follow that rule', () => {
  const roll = globalThis.crypto.getRandomValues, f = (n, leafIndex) => ({ leafIndex, leaf: n.leaf, asset: n.asset, pkEph: n.pkEph, ctNote: n.ctNote });
  const [mine] = theirs.scan(me, [f(theirs.createNote(me.addressString, A, 20000n, { network: 'mainnet' }), 0)]);
  const spend = (to, value) => theirs.buildSpendBody({ asset: A, hAnchor: 900, root: null, inputs: [mine], outputs: [{ address: to.addressString, value }], wallet: me, bind: null }).outputs;
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { value: (a) => a.fill(0), configurable: true });   // (the order of the outputs: the same each time)
  let a, b;
  try { a = spend(ann, 5000n); b = spend(bob, 3000n); } finally { Object.defineProperty(globalThis.crypto, 'getRandomValues', { value: roll, configurable: true }); }
  assert.deepEqual(a.map((o) => b.some((x) => x.leaf === o.leaf)), a.map((o) => o.value === 0n), 'another payment from the same note shares its note of nothing with it, and no other');
  const got = a.map((o, i) => theirs.scan(ann, [f(o, i + 1)])[0]).filter(Boolean);
  assert.deepEqual(got.map((n) => [BigInt(n.value), strip(n.leaf)]), [[5000n, strip(a.find((o) => o.value === 5000n).leaf)]], 'and the payee opens the one leaf that is theirs');
});

test('the pages ask for each send once', () => {
  const read = (f) => readFileSync(new URL(`../dapp/${f}`, import.meta.url), 'utf8');
  for (const f of ['pay/index.html', 'sats/app.js', 'front/main.js', 'front/sheets.js']) {
    for (const [call] of read(f).matchAll(/\b(?:buildAndBroadcastCXfer|sendBridged)\(\{[\s\S]{0,260}/g)) assert.match(call, /\bonce: true\b/, `${f}: ${call.slice(0, 90)}`);
  }
  // what counts as a refusal is the same for a payment from the pool and one from the Bitcoin address
  const rule = (src) => /refusedOutright = \(e\) => (\/.*?\/i)\.test/.exec(src)[1];
  assert.equal(rule(read('sats/secret.js')), rule(read('tacit.js')));
});
