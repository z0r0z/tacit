// Stealth withdrawals (ERC-5564 scheme 1, ERC-6538): the one-time address and announcement the wallet derives (dapp/stealth-withdraw.js), the same
// bytes the leader sends (tacit-leader/announce.mjs), its announce-then-withdraw order and retries, and the receive side (scan, one-time key, permit).
// Vectors cross-checked against ScopeLift stealth-address-sdk 1.0.0-beta.5 generateStealthAddress (an independent implementation). Offline.
//   node tests/tacit-stealth-withdraw.test.mjs
import assert from 'node:assert/strict';
import { secp, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import * as SW from '../dapp/stealth-withdraw.js';
import { cleanAnnounce, metadataOf, announceCalldata, makeAnnounceBook, withAnnounce, TAC_TOKEN } from '../tacit-leader/announce.mjs';
import { hexOf } from '../tacit-leader/abi.mjs';
import { makeExitLedger, payExits } from '../tacit-leader/exits.mjs';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const keys = () => {
  const s = secp.utils.randomPrivateKey(), v = secp.utils.randomPrivateKey();
  return { pSpend: '0x' + hex(s), pView: '0x' + hex(v), meta: '0x' + hex(secp.getPublicKey(s, true)) + hex(secp.getPublicKey(v, true)) };
};
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const logOf = (to, a, md, caller = '0x' + 'c0'.repeat(20)) => {
  const tail = (h) => { const b = h.replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  return { topics: [SW.T_ANNOUNCE, SW.SCHEME_TOPIC, '0x' + word(BigInt(to)), '0x' + word(BigInt(caller))], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(md), transactionHash: '0x' + 'ab'.repeat(32), blockNumber: '0x5' };
};

// a worked example meta-address, with a fixed ephemeral key: ScopeLift stealth-address-sdk 1.0.0-beta.5 generateStealthAddress gives these
const META = '0x023be430d8668638a68ff14b443d0751feb962baac1ef8b19f7689b98ab7372672021e1d22fe68906d331fbf56d8d377da2c5ee96af9ff18773cdd62ba0e997282a3';
const E = '0x' + '11'.repeat(32);
const SDK = {
  stealth: '0x0DC574fE3EC9E44A962416cE6494277B7dc94f44', eph: '0x034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa', tag: '0x02',
  announce5TAC: '0x4d1f958300000000000000000000000000000000000000000000000000000000000000010000000000000000000000000dc574fe3ec9e44a962416ce6494277b7dc94f44000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000e00000000000000000000000000000000000000000000000000000000000000021034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003902a9059cbba1313eb9f3a445606d9583bcac3ebeb56a8582790000000000000000000000000000000000000000000000004563918244f4000000000000000000',
};

await t('derive matches the SDK vector', () => {
  const d = SW.deriveStealth(META, E);
  assert.equal(d.stealthAddress, SDK.stealth);
  assert.equal(d.ephemeralPublicKey, SDK.eph);
  assert.equal(d.viewTag, SDK.tag);
  assert.equal(SW.deriveStealth('st:eth:' + META, E).stealthAddress, SDK.stealth);
});

await t('announce calldata: wallet module and leader send the same bytes as the SDK', () => {
  const amount = 5n * 10n ** 18n;
  const md = SW.erc20Metadata(SDK.tag, SW.TAC_TOKEN, amount);
  assert.equal(md, metadataOf(SDK.tag, amount));
  assert.equal(SW.announceCalldata(SDK.stealth, SDK.eph, md), SDK.announce5TAC);
  assert.equal(hexOf(announceCalldata(SDK.stealth, { ephemeralPublicKey: SDK.eph, viewTag: SDK.tag }, amount)), SDK.announce5TAC);
});

await t('meta-address and announcement inputs that do not read are refused', () => {
  assert.throws(() => SW.parseMeta('0x1234'));
  assert.throws(() => SW.parseMeta('0x04' + META.slice(4)));
  assert.equal(SW.isMeta('st:eth:' + META), true);
  assert.equal(SW.isMeta('0x' + '12'.repeat(20)), false);
  assert.equal(cleanAnnounce({ ephemeralPublicKey: SDK.eph, viewTag: '0x02' }).viewTag, '0x02');
  assert.equal(cleanAnnounce({ ephemeralPublicKey: '0x04' + SDK.eph.slice(4), viewTag: '0x02' }), null);
  assert.equal(cleanAnnounce({ ephemeralPublicKey: SDK.eph, viewTag: '0x0203' }), null);
  assert.equal(cleanAnnounce(null), null);
});

await t('ERC-6538 lookup: registered, not registered, a meta-address as given', async () => {
  const who = '0x' + '42'.repeat(20);
  const ret = '0x' + word(32) + word(66) + META.slice(2) + '0'.repeat(60);
  const rpc = async (m, [tx]) => { assert.equal(m, 'eth_call'); assert.equal(tx.to, SW.REGISTRY); return tx.data.includes('42'.repeat(20)) ? ret : '0x' + word(32) + word(0); };
  assert.deepEqual(await SW.resolveTarget(who, rpc), { meta: META, from: 'registry', address: SW.checksum(who), scheme: 1 });
  assert.equal((await SW.resolveTarget('0x' + '43'.repeat(20), rpc)).meta, null);
  assert.equal((await SW.resolveTarget('st:eth:' + META, rpc)).meta, META);
  await assert.rejects(() => SW.resolveTarget('tacit1xyz', rpc));
});

await t('stealthExit: what the spend carries is exactly what the leader takes', () => {
  const x = SW.stealthExit(META, E);
  assert.equal(x.to, SDK.stealth);
  assert.deepEqual(cleanAnnounce(x.announce), x.announce);
  const book = makeAnnounceBook();
  assert.equal(book.take([{ id: 'a', exitTo: x.to.toLowerCase(), announce: x.announce }, { id: 'b', exitTo: '0x' + '0'.repeat(40) }, { id: 'c', announce: x.announce }]), 1);
  assert.equal(book.take([{ exitTo: x.to, announce: x.announce }]), 0);
  assert.equal(book.get(x.to).ephemeralPublicKey, SDK.eph);
});

await t('receive: the recipient finds it, recovers the one-time key; another key and another token do not', () => {
  const k = keys(), x = SW.stealthExit(k.meta), amount = 123n * SW.TAC_UNIT;
  const log = logOf(x.to, x.announce, metadataOf(x.announce.viewTag, amount));
  const noise = logOf('0x' + '99'.repeat(20), SW.stealthExit(keys().meta).announce, metadataOf('0x00', 1n));
  const hits = SW.scanStealth([noise, log], k, { token: TAC_TOKEN });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].amount, amount);
  assert.equal(hits[0].token, SW.checksum(TAC_TOKEN));
  const pub = secp.getPublicKey(hits[0].stealthPrivateKey.slice(2), false);
  assert.equal(SW.checksum(hex(keccak_256(pub.slice(1)).slice(12))), x.to);
  assert.equal(SW.scanStealth([log], keys()).length, 0);
  assert.equal(SW.scanStealth([log], k, { token: '0x' + '11'.repeat(20) }).length, 0);
});

await t('permit: signed by the one-time key, it recovers to the stealth address', async () => {
  const k = keys(), x = SW.stealthExit(k.meta);
  const log = logOf(x.to, x.announce, metadataOf(x.announce.viewTag, 7n));
  const [hit] = SW.scanStealth([log], k);
  const f = { domain: { name: 'Tacit Token', version: '1', chainId: 1, verifyingContract: TAC_TOKEN }, owner: x.to, spender: '0x' + '77'.repeat(20), value: 7n, nonce: 0n, deadline: 2n ** 40n };
  const sig = await SW.signPermit(hit.stealthPrivateKey, f);
  const S = new secp.Signature(BigInt(sig.r), BigInt(sig.s)).addRecoveryBit(sig.v - 27);
  const pub = S.recoverPublicKey(SW.permitDigest(f)).toRawBytes(false);
  assert.equal(SW.checksum(hex(keccak_256(pub.slice(1)).slice(12))), x.to);
});

await t('leader: announce goes first with the owed amount, then withdraw; the book empties', async () => {
  const x = SW.stealthExit(META, E), book = makeAnnounceBook(), calls = [];
  book.take([{ exitTo: x.to, announce: x.announce }]);
  const pay = withAnnounce({ book, owed: async () => 5n * 10n ** 18n, announce: async (d) => { calls.push(['announce', hexOf(d)]); return '0xa1'; }, pay: async (to) => { calls.push(['withdraw', to]); return '0xb2'; } });
  assert.equal(await pay(x.to), '0xb2');
  assert.deepEqual(calls, [['announce', SDK.announce5TAC], ['withdraw', x.to]]);
  assert.equal(book.size(), 0);
  // an ordinary exit: withdraw only
  calls.length = 0; await pay('0x' + '55'.repeat(20));
  assert.deepEqual(calls.map((c) => c[0]), ['withdraw']);
});

await t('leader: a failed announcement fails the payout (retried); a failed payout does not announce twice', async () => {
  const x = SW.stealthExit(META, E), book = makeAnnounceBook(), seen = [];
  book.take([{ exitTo: x.to, announce: x.announce }]);
  let annFail = 1, payFail = 1;
  const pay = withAnnounce({ book, owed: async () => 10n, announce: async () => { seen.push('a'); if (annFail-- > 0) throw new Error('rpc down'); return '0xa'; }, pay: async () => { seen.push('w'); if (payFail-- > 0) throw new Error('nonce'); return '0xw'; } });
  const ledger = makeExitLedger({ rest: 0 });
  ledger.owe([x.to], { now: 0 });
  const clock = { t: 0 };
  const pass = () => payExits({ ledger, owed: async () => 10n, pay, now: () => clock.t });
  await pass(); assert.deepEqual(seen, ['a']);                 // announcement failed: nothing paid
  clock.t += 31_000; await pass(); assert.deepEqual(seen, ['a', 'a', 'w']);   // announced, payout failed
  clock.t += 120_000; await pass(); assert.deepEqual(seen, ['a', 'a', 'w', 'w']);  // paid, not announced again
  assert.equal(ledger.size(), 0);
});

console.log(`${n} passed`);
