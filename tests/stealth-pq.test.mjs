// ERC-8441 scheme 3 stealth exits (dapp/stealth-pq.js, dapp/sha3.js) and the ETH pool stealth exit's call intent (dapp/evm-pool-wallet.js
// stealthCallIntent), offline. The scheme 3 vector comes from the erc8441-ts reference (tests/vectors/erc8441-scheme3-exit.json).
//   node tests/stealth-pq.test.mjs
import assert from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sha3_256, sponge256 } from '../dapp/sha3.js';
import * as PQ from '../dapp/stealth-pq.js';
import * as SW from '../dapp/stealth-withdraw.js';
import { stealthCallIntent } from '../dapp/evm-pool-wallet.js';
import { cleanAnnounce, makeAnnounceBook, announceCalldata } from '../tacit-leader/announce.mjs';
import { hexOf } from '../tacit-leader/abi.mjs';
import { keccak_256, secp } from '../dapp/vendor/tacit-deps.min.js';

const V = JSON.parse(readFileSync(new URL('./vectors/erc8441-scheme3-exit.json', import.meta.url), 'utf8'));
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const hex = (b) => Buffer.from(b).toString('hex');

await t('SHA3-256 matches Node\'s, and with Keccak padding the bundle\'s keccak_256', () => {
  for (const len of [0, 1, 135, 136, 137, 271, 272, 2420, 4096]) {
    const m = randomBytes(len);
    assert.equal(hex(sha3_256(m)), createHash('sha3-256').update(m).digest('hex'), `sha3 ${len}`);
    assert.equal(hex(sponge256(m, 0x01)), hex(keccak_256(m)), `keccak ${len}`);
  }
});

await t('the erc8441-ts reference vector: same one-time address, ephemeralPubKey, view tag, and the recipient\'s key', () => {
  const d = PQ.deriveStealthPq(V.metaAddress, { esk: V.esk, m: V.m });
  assert.equal(d.stealthAddress, V.stealthAddress);
  assert.equal(d.ephemeralPublicKey, V.ephemeralPubKey);
  assert.equal(parseInt(d.viewTag, 16), V.viewTag);
  const sc = PQ.pqScanner(V.trackingKey, V.metaAddress.slice(0, 68));
  const m = PQ.openPq(sc, { stealthAddress: d.stealthAddress, ephemeralPublicKey: d.ephemeralPublicKey, metadata: d.viewTag });
  assert.ok(m);
  assert.equal(PQ.pqStealthKey(V.spendingKey, m.ss), V.stealthPrivateKey);
});

await t('meta-addresses: 1,250 bytes, both points checked; isPqMeta and isMeta do not overlap', () => {
  assert.ok(PQ.isPqMeta('st:eth:' + V.metaAddress) && !SW.isMeta('st:eth:' + V.metaAddress));
  assert.throws(() => PQ.parsePqMeta(V.metaAddress.slice(0, -2)), /1250 bytes/);
  assert.throws(() => PQ.parsePqMeta('0x05' + V.metaAddress.slice(4)), /not a compressed point/);
  const notOnCurve = '0x02' + 'ff'.repeat(32) + V.metaAddress.slice(68);
  assert.throws(() => PQ.parsePqMeta(notOnCurve));
});

await t('the receive side skips what is not its own: a wrong view tag, a lie about the address, a malformed key, another recipient', () => {
  const d = PQ.deriveStealthPq(V.metaAddress, { esk: V.esk, m: V.m });
  const sc = PQ.pqScanner(V.trackingKey, V.metaAddress.slice(0, 68));
  const tag = parseInt(d.viewTag, 16);
  assert.equal(PQ.openPq(sc, { ...d, metadata: '0x' + ((tag + 1) & 0xff).toString(16).padStart(2, '0') }), null);
  assert.equal(PQ.openPq(sc, { ...d, metadata: d.viewTag, stealthAddress: '0x' + '12'.repeat(20) }), null);
  assert.equal(PQ.openPq(sc, { ...d, metadata: d.viewTag, ephemeralPublicKey: d.ephemeralPublicKey.slice(0, -2) }), null);
  assert.equal(PQ.openPq(sc, { ...d, metadata: d.viewTag, ephemeralPublicKey: '0x05' + d.ephemeralPublicKey.slice(4) }), null);
  const other = PQ.pqScanner('0x' + hex(randomBytes(96)), V.metaAddress.slice(0, 68));
  assert.equal(PQ.openPq(other, { ...d, metadata: d.viewTag }), null);
  assert.deepEqual(PQ.scanStealthPq([{ topics: [SW.T_ANNOUNCE, PQ.PQ_SCHEME_TOPIC], data: '0x1234' }], sc), []);
});

await t('fresh randomness: two exits to one meta-address share nothing a watcher sees', () => {
  const a = PQ.stealthExitPq(V.metaAddress), b = PQ.stealthExitPq(V.metaAddress);
  assert.notEqual(a.to, b.to);
  assert.notEqual(a.announce.ephemeralPublicKey, b.announce.ephemeralPublicKey);
  assert.equal(a.announce.scheme, 3);
});

await t('the leader takes scheme 3 only with pq, and its calldata equals the wallet\'s announce(3, …)', () => {
  const x = PQ.stealthExitPq(V.metaAddress, { esk: V.esk, m: V.m });
  assert.equal(cleanAnnounce(x.announce), null);
  assert.deepEqual(cleanAnnounce(x.announce, { pq: true }), { scheme: 3, ephemeralPublicKey: x.announce.ephemeralPublicKey, viewTag: x.announce.viewTag });
  assert.equal(cleanAnnounce({ ...x.announce, scheme: 1 }, { pq: true }), null, 'a 1,121-byte key under scheme 1');
  assert.equal(cleanAnnounce({ ...x.announce, ephemeralPublicKey: x.announce.ephemeralPublicKey.slice(0, 68) }, { pq: true }), null, 'a 33-byte key under scheme 3');
  const book = makeAnnounceBook({ pq: true });
  assert.equal(book.take([{ exitTo: x.to.toLowerCase(), announce: x.announce }]), 1);
  assert.equal(book.dump()[0].announce.scheme, 3);
  const amount = 7n * 10n ** 18n;
  assert.equal(hexOf(announceCalldata(x.to, book.get(x.to), amount)), SW.announceCalldata(x.to, x.announce.ephemeralPublicKey, SW.erc20Metadata(x.announce.viewTag, SW.TAC_TOKEN, amount), 3).toLowerCase());
});

await t('the book holds a bounded number of scheme 3 entries (each is about 2.4 kB in the file the leader rewrites whole), and scheme 1 ones still fit', () => {
  const x = PQ.stealthExitPq(V.metaAddress, { esk: V.esk, m: V.m });
  const to = (i) => '0x' + i.toString(16).padStart(40, '0');
  const book = makeAnnounceBook({ pq: true, maxPq: 2 });
  assert.equal(book.take([{ exitTo: to(1), announce: x.announce }, { exitTo: to(2), announce: x.announce }, { exitTo: to(3), announce: x.announce }]), 2, 'the third scheme 3 entry is refused');
  assert.equal(book.take([{ exitTo: to(4), announce: { ephemeralPublicKey: '0x02' + '11'.repeat(32), viewTag: '0xab' } }]), 1, 'a scheme 1 entry still fits');
  assert.equal(book.size(), 3);
});

await t('ETH metadata is view tag ‖ eeeeeeee ‖ ee×20 ‖ amount, and the receive side reads it as ETH', () => {
  const md = SW.ethMetadata('0xab', 123n);
  assert.equal(md, '0xab' + 'eeeeeeee' + 'ee'.repeat(20) + (123n).toString(16).padStart(64, '0'));
  assert.equal((md.length - 2) / 2, 57);
});

await t('the ETH pool exit: one call intent pays the one-time address, then announces it from the escrow (scheme 1 and 3)', async () => {
  const pSpend = secp.utils.randomPrivateKey(), pView = secp.utils.randomPrivateKey();
  const META = '0x' + hex(secp.getPublicKey(pSpend, true)) + hex(secp.getPublicKey(pView, true));
  for (const meta of [META, V.metaAddress]) {
    const ex = await SW.stealthExitFor(meta), amount = 5n * 10n ** 17n, scheme = ex.announce.scheme ?? 1;
    const i = stealthCallIntent(ex, amount, { refund: '0x' + '7e'.repeat(20), deadline: 1n << 40n, nonce: 9n });
    assert.equal(i.calls.length, 2);
    assert.equal(i.calls[0].target, ex.to); assert.equal(i.calls[0].value, amount); assert.equal(i.calls[0].data, '0x');
    assert.equal(i.calls[1].target, SW.ANNOUNCER); assert.equal(i.calls[1].value, 0n);
    assert.equal(i.calls[1].data.toLowerCase(), SW.announceCalldata(ex.to, ex.announce.ephemeralPublicKey, SW.ethMetadata(ex.announce.viewTag, amount), scheme).toLowerCase());
    assert.equal(BigInt('0x' + i.calls[1].data.slice(10, 74)), BigInt(scheme));
    assert.deepEqual(i.outTokens, []);
  }
});

console.log(`${n} passed`);
