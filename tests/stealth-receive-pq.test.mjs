// Post-quantum receive (dapp/stealth-receive-pq.js, ERC-8441 scheme 3) and its part of Private receive (dapp/stealth-inbox.js): the keys a Tacit
// key gives, their registration calldata, the scan of scheme 3 announcements (ranged, hex block numbers), the one-time key from what is kept, and in
// jsdom the sheet showing the scheme 3 meta-address, registering it, listing a scheme 3 payment and re-shielding it with a permit its key signs.
//   node tests/stealth-receive-pq.test.mjs
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { secp, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import * as SW from '../dapp/stealth-withdraw.js';
import * as SR from '../dapp/stealth-receive.js';
import * as PQ from '../dapp/stealth-pq.js';
import * as SQ from '../dapp/stealth-receive-pq.js';
import { makeInbox } from '../dapp/stealth-inbox.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const addrOfKey = (k) => SW.checksum(hex(keccak_256(secp.getPublicKey(k.replace(/^0x/, ''), false).slice(1)).slice(12)));
const logOf = (to, a, md, block, tx, scheme) => {
  const tail = (h) => { const b = h.replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  return { topics: [SW.T_ANNOUNCE, '0x' + word(scheme), '0x' + word(BigInt(to)), '0x' + word(1)], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(md), transactionHash: tx, blockNumber: '0x' + block.toString(16) };
};
const E18 = 10n ** 18n;
const PRIV = new Uint8Array(32).fill(0x42), keys = SQ.stealthKeysPq(PRIV), keys1 = SR.stealthKeys(PRIV);
const pay3 = PQ.stealthExitPq(keys.meta), other3 = PQ.stealthExitPq(SQ.stealthKeysPq(new Uint8Array(32).fill(7)).meta), pay1 = SW.stealthExit(keys1.st);
const LOGS = [
  logOf(pay1.to, pay1.announce, SW.erc20Metadata(pay1.announce.viewTag, SW.TAC_TOKEN, 5n * E18), 110, '0x' + 'b1'.repeat(32), 1),
  logOf(pay3.to, pay3.announce, SW.erc20Metadata(pay3.announce.viewTag, SW.TAC_TOKEN, 40n * E18), 130, '0x' + 'b3'.repeat(32), 3),
  logOf(other3.to, other3.announce, SW.erc20Metadata(other3.announce.viewTag, SW.TAC_TOKEN, 9n * E18), 140, '0x' + 'b4'.repeat(32), 3),
];
const getLogs = (p) => { const lo = Number(BigInt(p[0].fromBlock)), hi = Number(BigInt(p[0].toBlock)), want = p[0].topics?.[1]; return LOGS.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= lo && b <= hi && (!want || l.topics[1] === want); }); };

await t('a Tacit key gives the same scheme 3 keys every time, a 1,250-byte meta-address that parses, unrelated to its scheme 1 keys or another key', async () => {
  const again = SQ.stealthKeysPq('0x' + '42'.repeat(32));
  assert.equal(again.meta, keys.meta);
  assert.equal((keys.meta.length - 2) / 2, PQ.PQ_META_LEN);
  assert.equal(PQ.parsePqMeta(keys.st).meta, keys.meta);
  assert.equal(keys.spendingPk, '0x' + hex(secp.getPublicKey(keys.spendingSk.slice(2), true)));
  assert.equal(keys.st.startsWith('st:eth:0x'), true);
  assert.ok(!keys.meta.includes(keys1.meta.slice(2, 68)), 'the scheme 3 spending key is not the scheme 1 one');
  assert.notEqual(SQ.stealthKeysPq(new Uint8Array(32).fill(7)).meta, keys.meta);
  assert.equal((keys.trackingKey.length - 2) / 2, 96);
  assert.throws(() => SQ.stealthKeysPq(new Uint8Array(31)), /32 bytes/);
});

await t('registerKeys(3, meta) calldata: selector, scheme 3, the offset, 1,250 bytes, padded to a word', async () => {
  const d = SQ.registerCalldataPq(keys.st).slice(2);
  assert.equal(d.slice(0, 8), hex(keccak_256(new TextEncoder().encode('registerKeys(uint256,bytes)')).slice(0, 4)));
  assert.equal(BigInt('0x' + d.slice(8, 72)), 3n);
  assert.equal(BigInt('0x' + d.slice(72, 136)), 64n);
  assert.equal(BigInt('0x' + d.slice(136, 200)), 1250n);
  assert.equal(d.slice(200, 200 + 2500), keys.meta.slice(2));
  assert.equal((d.length - 200) % 64, 0);
  assert.throws(() => SQ.registerCalldataPq('0x1234'));
});

await t('registration under scheme 3 reads same, other or none from the registry', async () => {
  const answer = (m) => async (method, p) => { assert.equal(p[0].to, SW.REGISTRY); if (!m) return '0x'; const b = m.slice(2); return '0x' + word(32) + word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  assert.equal(await SQ.registrationPq('0x' + '11'.repeat(20), keys.meta, answer(keys.meta)), 'same');
  assert.equal(await SQ.registrationPq('0x' + '11'.repeat(20), keys.meta, answer(SQ.stealthKeysPq(new Uint8Array(32).fill(9)).meta)), 'other');
  assert.equal(await SQ.registrationPq('0x' + '11'.repeat(20), keys.meta, answer(null)), 'none');
});

await t('the scan finds the scheme 3 payment to these keys (not another key\u2019s, not the scheme 1 one), asks for topic 3 with hex block numbers, and in ranges', async () => {
  const asked = [];
  const rpc = async (m, p) => { if (m === 'eth_blockNumber') return '0xc8'; asked.push(p[0]); return getLogs(p); };
  const r = await SQ.scanAnnouncementsPq({ rpcCall: rpc, keys, from: 100, step: 500, minStep: 500 });
  assert.equal(r.hits.length, 1);
  const h = r.hits[0];
  assert.equal(h.stealthAddress, SW.checksum(pay3.to));
  assert.equal(h.scheme, 3); assert.equal(h.amount, 40n * E18); assert.equal(h.token, SW.checksum(SW.TAC_TOKEN));
  assert.equal(h.tx, '0x' + 'b3'.repeat(32)); assert.equal(h.block, 130);
  assert.equal(h.stealthPrivateKey, undefined, 'the scan hands back no private key');
  assert.equal(r.next, 201);
  for (const f of asked) { assert.equal(f.topics[1], PQ.PQ_SCHEME_TOPIC); assert.match(f.fromBlock, /^0x[0-9a-f]+$/); assert.match(f.toBlock, /^0x[0-9a-f]+$/); }
  assert.equal(SR.keptOf(h).scheme, 3, 'what is kept says scheme 3');
  assert.equal(SR.keptOf(SW.scanStealth(LOGS, keys1)[0]).scheme, undefined);
});

await t('the one-time key comes back from what is kept, controls the address, and another key\u2019s keys cannot open it', async () => {
  const kept = SR.keptOf(SQ.scanLogsPq(LOGS, keys)[0]);
  const k = SQ.oneTimeKeyPq(keys, kept);
  assert.equal(addrOfKey(k), SW.checksum(pay3.to));
  assert.equal(k, SQ.scanLogsPq(LOGS, keys, { withKeys: true })[0].stealthPrivateKey);
  assert.throws(() => SQ.oneTimeKeyPq(SQ.stealthKeysPq(new Uint8Array(32).fill(7)), kept), /do not open/);
});

// ---- the sheet ----
function world({ pq = true } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>');
  const doc = dom.window.document, mem = new Map(), calls = [];
  const bal = { [pay3.to.toLowerCase()]: { tac: 40n * E18, eth: 0n }, [pay1.to.toLowerCase()]: { tac: 5n * E18, eth: 0n } };
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0xc8';
    if (m === 'eth_getLogs') return getLogs(p);
    if (m === 'eth_getBalance') return '0x' + (bal[p[0].toLowerCase()]?.eth ?? 0n).toString(16);
    if (m === 'eth_getTransactionCount') return '0x0';
    if (m === 'eth_call') {
      const { to, data } = p[0];
      if (to === SW.REGISTRY) return '0x' + word(32) + word(0);
      if (data.startsWith('0x70a08231')) return '0x' + word(bal['0x' + data.slice(-40)]?.tac ?? 0n);
      if (data === '0x3644e515') return '0x' + 'd5'.repeat(32);
      return '0x' + word(0);
    }
    throw new Error('unexpected ' + m);
  };
  const client = {
    quote: async () => ({ sweepFee: 2n * E18 }),
    shield: async (u) => ({ deposit: '0xdd', sweepFee: 2n * E18, permitValue: (f) => u * SW.TAC_UNIT + BigInt(f), inbox: async () => '0x' + '1b'.repeat(20), submit: (o) => { calls.push(['submit', u, o.permit]); return Promise.resolve({ id: 'x' }); } }),
  };
  const ctx = {
    doc, walletPriv: () => PRIV, pubHex: '02' + '42'.repeat(32), rpc, chainClient: async () => client,
    shieldBack: async (u) => ({ back: '0x' + 'bc'.repeat(32), release: () => {} }),
    payingAccount: async () => '0x' + '99'.repeat(20),
    sendTx: async (o) => { calls.push(['sendTx', o.to, o.data]); return '0x' + 'ee'.repeat(32); },
    sendRaw: async (raw) => { calls.push(['sendRaw', raw]); return '0x' + 'ff'.repeat(32); },
    blocks: null, scanFrom: 100,
    storage: { get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v) }, txUrl: (h) => `https://sepolia.etherscan.io/tx/${h}`, toast: () => {},
    pq: () => pq, loadPq: async () => { calls.push(['loadPq']); return SQ; },
  };
  return { dom, doc, mem, calls, ctx };
}

await t('with scheme 3 on, the sheet shows the post-quantum meta-address and registers it under scheme 3 from the paying address', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); await ui.ready; await ui.registration();
  assert.equal(root.querySelector('#st-meta-pq').title, keys.st);
  assert.equal(ui.state.regPq, 'none');
  root.querySelector('[data-register-pq]').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(w.calls.find((c) => c[0] === 'sendTx'), ['sendTx', SW.REGISTRY, SQ.registerCalldataPq(keys.meta)]);
  assert.match(root.querySelector('#st-note').textContent, /Registered under scheme 3/);
});

await t('with scheme 3 off, nothing post-quantum is loaded or shown, and the scan finds the scheme 1 payment only', async () => {
  const w = world({ pq: false }), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); await ui.ready;
  assert.ok(!root.querySelector('#st-meta-pq'));
  await ui.scan();
  assert.ok(!w.calls.some((c) => c[0] === 'loadPq'));
  assert.deepEqual(ui.state.hits.map((h) => h.stealthAddress), [SW.checksum(pay1.to)]);
});

await t('one scan lists both schemes; the scheme 3 TAC moves into the Tacit chain balance by a permit its own one-time key signs, and no key is stored', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); await ui.ready;
  await ui.scan();
  assert.deepEqual(ui.state.hits.map((h) => [h.stealthAddress, h.scheme ?? 1]).sort(), [[SW.checksum(pay1.to), 1], [SW.checksum(pay3.to), 3]].sort());
  assert.match(root.textContent, /post-quantum/);
  await ui.reshield(SW.checksum(pay3.to));
  const sub = w.calls.find((c) => c[0] === 'submit'), p = sub[2];
  assert.equal(p.owner, pay3.to.toLowerCase());
  const digest = SR.permitDigestWith('0x' + 'd5'.repeat(32), { owner: p.owner, spender: '0x' + '1b'.repeat(20), value: sub[1] * SW.TAC_UNIT + BigInt(p.fee), nonce: 0n, deadline: BigInt(p.deadline) });
  const sig = new secp.Signature(BigInt(p.r), BigInt(p.s)).addRecoveryBit(p.v - 27);
  const signer = SW.checksum(hex(keccak_256(sig.recoverPublicKey(digest).toRawBytes(false).slice(1)).slice(12)));
  assert.equal(signer, SW.checksum(pay3.to), 'the permit is signed by the scheme 3 one-time key');
  const stored = [...w.mem.values()].join('\n');
  assert.ok(!stored.includes(keys.spendingSk.slice(2)) && !stored.includes(keys.trackingKey.slice(2, 66)), 'a scheme 3 key was stored');
  assert.ok(!stored.includes(SQ.oneTimeKeyPq(keys, SR.keptOf(SQ.scanLogsPq(LOGS, keys)[0])).slice(2)), 'a one-time key was stored');
  assert.match(stored, /"scheme":3/);
});

console.log(`${n} passed`);
