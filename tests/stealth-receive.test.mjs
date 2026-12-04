// The receive side of stealth withdrawals (dapp/stealth-receive.js): the keys a Tacit wallet receives with, its ERC-6538 registration, the scan of
// the Announcer in ranges a public node accepts, and moving what a one-time address holds with nothing linking it to the recipient: TAC re-shielded
// by an ERC-2612 permit the one-time key signs (the leader sends TacitBlocks.sweepWithPermit), ETH by a transaction it signs, gas paid from what it holds.
// Offline; the ETH sweep runs against a bare anvil when one is installed (CI has Foundry) and is skipped, saying so, when not.
//   node tests/stealth-receive.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { secp, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import * as SW from '../dapp/stealth-withdraw.js';
import * as SR from '../dapp/stealth-receive.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const sel = (s) => hex(keccak_256(new TextEncoder().encode(s)).slice(0, 4));
const addrOfPub = (pub) => SW.checksum(hex(keccak_256(pub.slice(1)).slice(12)));
const recover = (digest, { v, r, s }) => addrOfPub(new secp.Signature(BigInt(r), BigInt(s)).addRecoveryBit(Number(v) - 27).recoverPublicKey(digest).toRawBytes(false));
const logOf = (to, a, md, block = 1, tx = '0x' + 'ab'.repeat(32)) => {
  const tail = (h) => { const b = h.replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  return { topics: [SW.T_ANNOUNCE, SW.SCHEME_TOPIC, '0x' + word(BigInt(to)), '0x' + word(1)], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(md), transactionHash: tx, blockNumber: '0x' + block.toString(16) };
};
const W1 = '0x' + '11'.repeat(32), W2 = '0x' + '22'.repeat(32);

await t('keys: one Tacit key gives the same keys every time, another gives unrelated ones; the meta-address reads and opens its own payments', () => {
  const a = SR.stealthKeys(W1), b = SR.stealthKeys(Uint8Array.from(Buffer.from(W1.slice(2), 'hex'))), c = SR.stealthKeys(W2);
  assert.deepEqual(a, b);
  assert.notEqual(a.pSpend, c.pSpend); assert.notEqual(a.pView, c.pView); assert.notEqual(a.pSpend, a.pView);
  assert.equal(SW.parseMeta(a.st).meta, a.meta);
  assert.ok(a.st.startsWith('st:eth:0x') && a.meta.length === 134);
  const x = SW.stealthExit(a.st);
  const log = logOf(x.to, x.announce, SW.erc20Metadata(x.announce.viewTag, SW.TAC_TOKEN, 5n));
  assert.equal(SW.scanStealth([log], a).length, 1);
  assert.equal(SW.scanStealth([log], c).length, 0);
  assert.throws(() => SR.stealthKeys('0x12'), /32 bytes/);
});

await t('register: ERC-6538 registerKeys(1, meta) calldata, and what an address has registered', async () => {
  const k = SR.stealthKeys(W1), d = SR.registerCalldata(k.st);
  assert.equal(d.slice(0, 10), '0x' + sel('registerKeys(uint256,bytes)'));
  assert.equal(BigInt('0x' + d.slice(10, 74)), 1n);
  assert.equal(BigInt('0x' + d.slice(74, 138)), 64n);
  assert.equal(BigInt('0x' + d.slice(138, 202)), 66n);
  assert.equal('0x' + d.slice(202, 202 + 132), k.meta);
  assert.equal((d.length - 2) / 2, 4 + 32 * 3 + 96);
  const reg = (meta) => async () => (meta ? '0x' + word(32) + word(66) + meta.slice(2) + '0'.repeat(60) : '0x' + word(32) + word(0));
  assert.equal(await SR.registration('0x' + '12'.repeat(20), k.meta, reg(k.meta)), 'same');
  assert.equal(await SR.registration('0x' + '12'.repeat(20), k.meta, reg(SR.stealthKeys(W2).meta)), 'other');
  assert.equal(await SR.registration('0x' + '12'.repeat(20), k.meta, reg(null)), 'none');
});

await t('scan: ranges a node refuses are halved; every payment to these keys is found once, others are not; progress and the next cursor', async () => {
  const me = SR.stealthKeys(W1), other = SR.stealthKeys(W2), logs = [];
  const mine = [];
  for (let b = 100; b <= 9_000; b += 450) {
    const ours = b % 900 === 100, x = SW.stealthExit((ours ? me : other).st);
    logs.push(logOf(x.to, x.announce, SW.erc20Metadata(x.announce.viewTag, SW.TAC_TOKEN, BigInt(b)), b, '0x' + word(b)));
    if (ours) mine.push(x.to);
  }
  const asked = [], progress = [];
  const rpcCall = async (m, [f]) => {
    if (m === 'eth_blockNumber') return '0x' + (9_999).toString(16);
    assert.ok(/^0x[0-9a-f]+$/.test(f.fromBlock) && /^0x[0-9a-f]+$/.test(f.toBlock), `block numbers go out as hex quantities: ${JSON.stringify(f)}`);
    const lo = Number(BigInt(f.fromBlock)), hi = Number(BigInt(f.toBlock));
    asked.push([lo, hi]);
    if (hi - lo + 1 > 2_000) throw new Error('eth_getLogs block range is too wide (max 2000)');
    return logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= lo && b <= hi; }).concat(lo === 0 ? [logs[0]] : []);   // the first one twice
  };
  const r = await SR.scanAnnouncements({ rpcCall, keys: me, from: 0, step: 8_000, onProgress: (p) => progress.push(p) });
  assert.deepEqual(r.hits.map((h) => h.stealthAddress).sort(), mine.map(SW.checksum).sort());
  assert.equal(r.next, 10_000);
  assert.ok(asked.some(([lo, hi]) => hi - lo + 1 === 8_000) && asked.every(([lo, hi]) => hi - lo + 1 <= 8_000));
  assert.equal(progress.at(-1).at, 9_999);
  assert.ok(r.hits.every((h) => /^0x[0-9a-f]{64}$/.test(h.stealthPrivateKey)));
});

await t('scan: a failure that is not about the range throws with what was read and where to start again', async () => {
  const me = SR.stealthKeys(W1), x = SW.stealthExit(me.st);
  const rpcCall = async (m, [f]) => {
    if (Number(BigInt(f.fromBlock)) >= 1000) throw new Error('503 Service Unavailable');
    return [logOf(x.to, x.announce, SW.erc20Metadata(x.announce.viewTag, SW.TAC_TOKEN, 1n), 10)];
  };
  await assert.rejects(SR.scanAnnouncements({ rpcCall, keys: me, from: 0, to: 5_000, step: 1_000 }), (e) => e.next === 1000 && e.hits.length === 1);
  const ac = new AbortController(); ac.abort();
  await assert.rejects(SR.scanAnnouncements({ rpcCall, keys: me, from: 0, to: 10, signal: ac.signal }), (e) => e.next === 0);
});

await t('permit: the digest under the token\'s DOMAIN_SEPARATOR() is the EIP-712 one, and the one-time key signs it', async () => {
  const me = SR.stealthKeys(W1), x = SW.stealthExit(me.st);
  const log = logOf(x.to, x.announce, SW.erc20Metadata(x.announce.viewTag, SW.TAC_TOKEN, 5n));
  const [hit] = SW.scanStealth([log], me);
  const domain = { name: 'Tacit Token', version: '1', chainId: 1n, verifyingContract: SW.TAC_TOKEN };
  const k = (s) => hex(keccak_256(new TextEncoder().encode(s)));
  const ds = '0x' + hex(keccak_256(Buffer.from(k('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)') + k(domain.name) + k(domain.version) + word(1) + word(BigInt(SW.TAC_TOKEN)), 'hex')));
  const f = { owner: hit.stealthAddress, spender: '0x' + '44'.repeat(20), value: 123n, nonce: 0n, deadline: 99n };
  assert.equal(hex(SR.permitDigestWith(ds, f)), hex(SW.permitDigest({ domain, ...f })));
  const sig = await SR.signPermitWith(hit.stealthPrivateKey, ds, f);
  assert.equal(recover(SR.permitDigestWith(ds, f), sig), SW.checksum(hit.stealthAddress));
  const rpcCall = async (m, [{ data }]) => (data === '0x3644e515' ? ds : data.startsWith('0x7ecebe00') ? '0x' + word(7) : '0x');
  assert.deepEqual(await SR.permitFields(rpcCall, hit.stealthAddress), { domainSeparator: ds, nonce: 7n });
  await assert.rejects(SR.permitFields(async () => '0x', hit.stealthAddress), /DOMAIN_SEPARATOR/);
});

await t('re-shield amount: whole chain units after the fee and a fifth of it held back; too little is null', () => {
  const U = SW.TAC_UNIT;
  assert.deepEqual(SR.reshieldAmount(10n * U + 5n, 0n), { units: 10n, value: 10n * U, left: 5n });
  const r = SR.reshieldAmount(1000n * U, 100n * U);
  assert.equal(r.units, 1000n - 120n);
  assert.equal(r.value, (1000n - 120n) * U + 100n * U);
  assert.equal(r.left, 20n * U);
  assert.equal(SR.reshieldAmount(120n * U, 100n * U), null);
  assert.equal(SR.reshieldAmount(0n, 0n), null);
});

await t('re-shield: the one-time key permits the shield\'s inbox exactly units + fee, and the permit (with back) goes to the leader with the shield', async () => {
  const me = SR.stealthKeys(W1), x = SW.stealthExit(me.st), U = SW.TAC_UNIT;
  const [hit] = SW.scanStealth([logOf(x.to, x.announce, SW.erc20Metadata(x.announce.viewTag, SW.TAC_TOKEN, 500n * U))], me);
  const ds = '0x' + 'd5'.repeat(32), inbox = '0x' + '1b'.repeat(20), back = '0x' + 'bc'.repeat(32), sweepFee = 3n * U;
  let submitted = null, shieldUnits = null;
  const client = {
    quote: async (k) => { assert.equal(k, 'shield'); return { sweepFee }; },
    shield: async (u) => { shieldUnits = u; return { deposit: '0xdd', sweepFee, permitValue: (f) => u * U + BigInt(f), inbox: async (b) => { assert.equal(b, back); return inbox; }, submit: (o) => { submitted = o; return Promise.resolve('landed'); } }; },
  };
  const rpcCall = async (m, [{ to, data }]) => {
    if (data.startsWith('0x70a08231')) { assert.equal(to, SW.TAC_TOKEN); assert.ok(data.endsWith(hit.stealthAddress.slice(2).toLowerCase())); return '0x' + word(500n * U); }
    if (data === '0x3644e515') return ds;
    if (data.startsWith('0x7ecebe00')) return '0x' + word(2);
    throw new Error('unexpected ' + data);
  };
  const r = await SR.reshieldStealth({ client, rpcCall, hit, back, now: () => 1_000 });
  assert.equal(shieldUnits, 500n - 3n - 1n);          // the fee, and a fifth of it (0.6 TAC) held back, rounded down to whole units
  assert.equal(r.value, shieldUnits * U + sweepFee);
  assert.equal(await r.submitted, 'landed');
  assert.deepEqual(Object.keys(submitted.permit).sort(), ['back', 'deadline', 'fee', 'owner', 'r', 's', 'v']);
  assert.equal(submitted.back, back); assert.equal(submitted.permit.back, back);
  assert.equal(submitted.permit.owner, hit.stealthAddress.toLowerCase());
  assert.equal(submitted.permit.fee, String(sweepFee)); assert.equal(submitted.permit.deadline, '4600');
  const digest = SR.permitDigestWith(ds, { owner: hit.stealthAddress, spender: inbox, value: r.value, nonce: 2n, deadline: 4600n });
  assert.equal(recover(digest, submitted.permit), SW.checksum(hit.stealthAddress));
  await assert.rejects(SR.reshieldStealth({ client, rpcCall, hit, back, units: 498n }), (e) => e.most === 496n);
  await assert.rejects(SR.reshieldStealth({ client, rpcCall, hit, back: '0x12' }), /32-byte/);
  const poor = async (m, [{ data }]) => (data.startsWith('0x70a08231') ? '0x' + word(3n * U) : rpcCall(m, [{ data }]));
  await assert.rejects(SR.reshieldStealth({ client, rpcCall: poor, hit, back }), /too little TAC/);
});

const anvilBin = spawnSync('anvil', ['--version']).status === 0;
await t(anvilBin ? 'ETH: the one-time key sends all it holds less its own gas, on a bare anvil' : 'ETH: skipped (no anvil on this machine)', async () => {
  if (!anvilBin) return;
  const PORT = 18600 + Math.floor(Math.random() * 300), URL = `http://127.0.0.1:${PORT}`;
  const anvil = spawn('anvil', ['--port', String(PORT), '--chain-id', '11155111', '--silent'], { stdio: 'ignore' });
  try {
    let id = 0;
    const rpcCall = async (method, params) => {
      const r = await (await fetch(URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json();
      if (r.error) throw new Error(r.error.message); return r.result;
    };
    for (let i = 0; i < 100; i++) { try { await rpcCall('eth_chainId', []); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const me = SR.stealthKeys(W1), x = SW.stealthExit(me.st);
    const [hit] = SW.scanStealth([logOf(x.to, x.announce, SW.ethMetadata(x.announce.viewTag, 10n ** 16n))], me);
    await rpcCall('anvil_setBalance', [hit.stealthAddress, '0x' + (10n ** 16n).toString(16)]);
    const dest = '0x' + '5e'.repeat(20);
    const tx = await SR.sweepEthTx({ rpcCall, hit, to: dest });
    assert.equal(await rpcCall('eth_sendRawTransaction', [tx.raw]), tx.txHash);
    const rc = await rpcCall('eth_getTransactionReceipt', [tx.txHash]);
    assert.equal(rc.status, '0x1');
    assert.equal(SW.checksum(rc.from), SW.checksum(hit.stealthAddress));
    assert.equal(BigInt(await rpcCall('eth_getBalance', [dest, 'latest'])), tx.value);
    const left = BigInt(await rpcCall('eth_getBalance', [hit.stealthAddress, 'latest']));
    assert.ok(left >= 0n && left <= tx.gas * tx.maxFeePerGas, 'only unspent gas money is left');
    const [h2] = (await SR.holdings([hit], { rpcCall, token: dest }));
    assert.equal(h2.nonce, 1);
    await assert.rejects(SR.sweepEthTx({ rpcCall, hit: { ...hit, stealthPrivateKey: '0x' + '01'.repeat(32), stealthAddress: '0x' + '77'.repeat(20) }, to: dest }), /too little ETH/);
    await assert.rejects(SR.sweepEthTx({ rpcCall, hit, to: hit.stealthAddress }), /another address/);
  } finally { anvil.kill(); }
});

console.log(`${n} passed`);
