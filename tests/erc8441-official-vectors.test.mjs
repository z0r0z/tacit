// dapp/stealth-pq.js (ERC-8441 scheme 3) against the official vectors in ethereum/ERCs, assets/erc-8441/vectors (section-1.json, section-2.json, CC0),
// copied unchanged to tests/vectors/erc8441-official/. 29 rows: 25 are run here, 4 do not apply (V3-01, V3-02, V3-02a, V3-10 are the ERC's 128-byte
// seed keygen; Tacit's wallet derives its own scheme 3 keys, see dapp/stealth-receive-pq.js). V3-14 and V3-17 name two NIST ACVP decapsulation keys
// that the vectors do not carry; acvp-decap-subset.json has them. V1-03, V1-04 and V1-05 hand the range check a `base` directly, which the module has
// no entry for, so they check the bound in the source. The module's internal helpers are reached through a copy with one export line added,
// written to the temp dir with absolute imports; dapp/stealth-pq.js itself is imported as it is for everything it exports.
//   node tests/erc8441-official-vectors.test.mjs
import assert from 'node:assert';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as PQ from '../dapp/stealth-pq.js';
import { secp } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';

const DIR = new URL('./vectors/erc8441-official/', import.meta.url);
const load = (f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8'));
const S1 = load('section-1.json').vectors, S2 = load('section-2.json').vectors, ACVP = load('acvp-decap-subset.json').decapsulation;
const SRC_URL = new URL('../dapp/stealth-pq.js', import.meta.url);
const SRC = readFileSync(SRC_URL, 'utf8');

const tmp = mkdtempSync(join(tmpdir(), 'erc8441-'));
let H;
try {
  const abs = SRC.replace(/from '(\.\/[^']+)'/g, (_, p) => `from '${new URL('../dapp/' + p.slice(2), import.meta.url).href}'`) + '\nexport { offsetOf, tagOf, combine, ecdhX, addressOfPoint };\n';
  const f = join(tmp, 'stealth-pq-internals.mjs'); writeFileSync(f, abs); H = await import(pathToFileURL(f).href);
} finally { rmSync(tmp, { recursive: true, force: true }); }

const u = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
const x = (b) => Buffer.from(b).toString('hex');
const w = (n) => n.toString(16).padStart(64, '0');
const throws = (f) => { try { f(); } catch { return true; } return false; };
const ZERO = '0x' + '00'.repeat(20);
let n = 0;
const t = (id, name, fn) => { fn(); n++; console.log('ok', id, name); };
const na = (id, why) => console.log('n/a', id, why);

// ---- section 1
t('V1-01', 'offset = SHA256("pq-stealth/offset/v1" || ss), range checked', () => assert.equal(w(H.offsetOf(u(S1['V1-01'].given.ss))), S1['V1-01'].expect.base));
t('V1-02', 'the offset is big endian', () => assert.equal(w(H.offsetOf(u(S1['V1-02'].given.ss))), S1['V1-02'].expect.offset_big_endian));
const offsetLine = SRC.split('\n').find((l) => l.startsWith('const offsetOf'));
t('V1-03', 'base = 0 is rejected (bound read from the source: h > 0n)', () => assert.ok(/h > 0n/.test(offsetLine)));
t('V1-04', 'base = n is rejected and not reduced mod n (bound read from the source)', () => assert.ok(/h < N \? h : null/.test(offsetLine) && !/% N/.test(offsetLine)));
t('V1-05', 'base = n - 1 is valid (bound read from the source: h < N)', () => assert.ok(/h < N/.test(offsetLine) && !/h <= N/.test(offsetLine)));
t('V1-07', 'view_tag = SHA256("pq-stealth/view-tag/v1" || ss)[0]', () => assert.equal(H.tagOf(u(S1['V1-07'].given.ss)).toString(16).padStart(2, '0'), S1['V1-07'].expect.view_tag));

// ---- section 2: the sender side
const v09 = S2['V3-09'].expect, meta = v09.meta_address, spk = v09.spending_pk;
const p06 = S2['V3-06'].given.parts, esk = S2['V3-06'].given.esk, m06 = S2['V3-06'].given.m;
const meta06 = spk + p06.viewing_pk_ec + p06.ek;   // V3-06's ek is NIST encapsulation tcId 26's, V3-09's is keygen tcId 26's
const comb = (o = {}) => H.combine(u(o.ss_ec ?? p06.ss_ec), u(o.ss_pq ?? p06.ss_pq), u(o.epk ?? p06.epk), u(o.ct ?? p06.ct), u(o.viewing_pk_ec ?? p06.viewing_pk_ec), u(o.ek ?? p06.ek));

t('V3-04', 'ss_ec is the x-coordinate alone', () => { const g = S2['V3-04'].given, e = H.ecdhX(u(g.esk), u(g.viewing_pk_ec)); assert.equal(e.length, 32); assert.equal(x(e), S2['V3-04'].expect.ss_ec); });
t('V3-05', 'the domain separator is the first input of the combiner', () => { const g = S2['V3-05'].given, k = u(g.ikm); assert.equal(g.domain_separator, 'pq-stealth/hybrid-payment/v1');
  assert.equal(x(H.combine(k.slice(0, 32), k.slice(32, 64), k.slice(64, 97), k.slice(97, 97 + 1088), k.slice(97 + 1088, 97 + 1088 + 33), k.slice(97 + 1088 + 33))), S2['V3-05'].expect.ss); });
t('V3-06', 'the input order is ss_ec || ss_pq || epk || ct || viewing_pk_ec || ek', () => assert.equal(x(comb()), S2['V3-06'].expect.ss));
t('V3-06', 'ML-KEM-768 encapsulation with m (NIST ACVP tcId 26) gives ss_pq and ct', () => { const r = ml_kem768.encapsulate(u(p06.ek), u(m06)); assert.equal(x(r.sharedSecret), p06.ss_pq); assert.equal(x(r.cipherText), p06.ct); });
t('V3-06a', 'ct is bound in', () => { const g = S2['V3-06a'].given, e = S2['V3-06a'].expect; assert.equal(x(comb({ ct: g.ct_a })), e.ss_a); assert.equal(x(comb({ ct: g.ct_b })), e.ss_b); assert.notEqual(e.ss_a, e.ss_b); });
t('V3-06b', 'viewing_pk_ec is bound in', () => { const g = S2['V3-06b'].given, e = S2['V3-06b'].expect; assert.equal(x(comb({ viewing_pk_ec: g.viewing_pk_ec_a })), e.ss_a); assert.equal(x(comb({ viewing_pk_ec: g.viewing_pk_ec_b })), e.ss_b); });
t('V3-07', 'epk is bound in', () => { const g = S2['V3-07'].given, e = S2['V3-07'].expect; assert.equal(x(comb({ epk: g.epk })), e.ss_a); assert.equal(x(comb({ epk: g.epk_parity_flipped })), e.ss_b); });
t('V3-08', 'wire shape: ephemeralPubKey = epk || ct (1121 B), metadata = the view tag', () => { const d = PQ.deriveStealthPq(meta06, { esk, m: m06 }), e = S2['V3-08'].expect;
  assert.equal(d.ephemeralPublicKey.slice(2), e.ephemeralPubKey); assert.equal(u(d.ephemeralPublicKey).length, e.ephemeralPubKey_bytes); assert.equal(d.viewTag.slice(2), e.metadata); });
t('V3-13', 'address = keccak256(uncompressed key without 0x04)[12..], EIP-55', () => { const g = S2['V3-13'].given, e = S2['V3-13'].expect, a = H.addressOfPoint(secp.ProjectivePoint.fromHex(g.stealth_pk_compressed));
  assert.equal(a.toLowerCase().slice(2), e.address); assert.equal(a, e.eip55); });
t('V3-16', 'stealth_pk = spending_pk + H(ss)G, stealth_sk = (spending_sk + H(ss)) mod n, one key pair', () => { const g = S2['V3-16'].given, e = S2['V3-16'].expect;
  assert.equal(PQ.deriveStealthPq(meta06, { esk, m: m06 }).stealthAddress.toLowerCase().slice(2), e.address);
  assert.equal(w(H.offsetOf(u(g.ss))), e.H_ss);
  assert.equal(PQ.pqStealthKey(g.spending_sk, g.ss).slice(2), e.stealth_sk);
  assert.equal(x(secp.getPublicKey(u(e.stealth_sk), true)), e.stealth_pk);
  assert.equal(PQ.pqStealthKey(g.spending_sk_near_n, g.ss).slice(2), e.near_n.stealth_sk);
  assert.equal(x(secp.getPublicKey(u(e.near_n.stealth_sk), true)), e.near_n.stealth_pk); });

// ---- section 2: meta-addresses
t('V3-09', 'the tracking key (viewing_ec || d || z) opens the same ek and viewing key as the meta-address', () => { const sc = PQ.pqScanner(v09.tracking, spk);
  assert.equal(u(meta).length, 1250); assert.equal(PQ.parsePqMeta(meta).meta.slice(2), meta); assert.equal(x(sc.viewingPk), v09.viewing_pk_ec); assert.equal(x(sc.ek), meta.slice(132)); });
t('V3-03', 'a viewing key that is not a point is refused at decode (0x05 compact tag)', () => assert.ok(throws(() => PQ.parsePqMeta(S2['V3-03'].given.meta_address))));
t('V3-12', 'both points are validated: x = 5 is not a point, the valid one decodes', () => { const g = S2['V3-12'].given; assert.ok(throws(() => PQ.parsePqMeta(g.meta_address_nonpoint))); PQ.parsePqMeta(g.meta_address_valid); });
t('V3-11', 'a meta-address of 1249 or 1251 bytes is refused, 1250 decodes', () => { const g = S2['V3-11'].given.meta_addresses; assert.ok(throws(() => PQ.parsePqMeta(g['1249']))); PQ.parsePqMeta(g['1250']); assert.ok(throws(() => PQ.parsePqMeta(g['1251']))); });
t('V3-19', 'an ek that fails the FIPS 203 check is an error and nothing is announced to it', () => { const g = S2['V3-19'].given;
  assert.ok(throws(() => PQ.deriveStealthPq(g.meta_address_invalid_ek, { esk, m: m06 }))); PQ.deriveStealthPq(g.meta_address_valid_ek, { esk, m: m06 }); });

// ---- section 2: the scanner
const scannerFor = (tcId) => { const c = ACVP.find((y) => y.tcId === tcId), dk = u(c.dk), g = S2['V3-14'].given;
  return { v: u(g.viewing_ec), viewingPk: u(g.viewing_pk_ec), ek: dk.slice(1152, 2336), dk, spendingPk: u(spk) }; };   // ek = dk[1152:2336], FIPS 203's expanded key layout
t('V3-14', 'a modified ciphertext decapsulates without failing; a view tag mismatch is a skip', () => { const g = S2['V3-14'].given, e = S2['V3-14'].expect, sc = scannerFor(88), a = g.announcement;
  assert.equal(x(sc.ek), g.ek);
  assert.equal(PQ.openPq(sc, { stealthAddress: '0x' + a.stealthAddress, ephemeralPublicKey: a.ephemeralPubKey, metadata: a.metadata }), null);
  assert.equal(x(ml_kem768.decapsulate(u(a.ephemeralPubKey).slice(33), sc.dk)), e.ss_pq);
  const o = PQ.openPq(sc, { stealthAddress: '0x' + a.stealthAddress, ephemeralPublicKey: a.ephemeralPubKey, metadata: e.derived_view_tag }); assert.ok(o); assert.equal(o.ss.slice(2), e.ss); });
t('V3-17', 'the announced stealthAddress decides: honest matches, a lie with the same view tag is a skip', () => { const g = S2['V3-17'].given, e = S2['V3-17'].expect, sc = scannerFor(86), a = { ephemeralPublicKey: g.announcement.ephemeralPubKey, metadata: g.announcement.metadata };
  assert.equal(x(sc.ek), g.ek);
  const o = PQ.openPq(sc, { ...a, stealthAddress: '0x' + g.stealthAddress_honest }); assert.ok(o); assert.equal(o.ss.slice(2), e.ss); assert.equal(o.stealthAddress.toLowerCase().slice(2), e.address);
  assert.equal(PQ.openPq(sc, { ...a, stealthAddress: '0x' + g.stealthAddress_lie }), null); });
const sc09 = PQ.pqScanner(v09.tracking, spk);
t('V3-15', 'a malformed announcement is a skip, never an error (4 ephemeralPubKey lengths x 3 metadata lengths)', () => { const g = S2['V3-15'].given; let c = 0;
  for (const e of Object.values(g.ephemeralPubKeys)) for (const md of Object.values(g.metadatas)) { assert.equal(PQ.openPq(sc09, { stealthAddress: ZERO, ephemeralPublicKey: e, metadata: md }), null); c++; }
  assert.equal(c, 12); });
t('V3-18', 'an epk that is not a valid compressed point is a skip (tag 05, 04, 00, off curve, x = p + 1)', () => { const g = S2['V3-18'].given;
  for (const [k, e] of Object.entries(g.ephemeralPubKeys)) assert.equal(PQ.openPq(sc09, { stealthAddress: ZERO, ephemeralPublicKey: e, metadata: g.metadata }), null, k);
  assert.doesNotThrow(() => PQ.openPq(sc09, { stealthAddress: ZERO, ephemeralPublicKey: g.honest_ephemeralPubKey, metadata: g.metadata })); });
t('V3-08a', 'the view tag is metadata[0]; bytes after it change nothing', () => { const g = S2['V3-08a'].given, sc = scannerFor(86), v17 = S2['V3-17'].given;
  const a = { stealthAddress: '0x' + v17.stealthAddress_honest, ephemeralPublicKey: v17.announcement.ephemeralPubKey };
  const tag = v17.announcement.metadata, only = PQ.openPq(sc, { ...a, metadata: tag }), more = PQ.openPq(sc, { ...a, metadata: tag + 'ee'.repeat(56) });
  assert.ok(only); assert.deepEqual(more, only); assert.equal(g.metadata_with_token_block.slice(0, 2), g.metadata_view_tag_only); });
na('V3-01', 'keygen seed length: the ERC seed keygen is not used here, the wallet derives its keys (stealthKeysPq)');
na('V3-02', 'keygen equal-component check: same');
na('V3-02a', 'keygen positive control: same');
na('V3-10', 'keygen scalar validity: same');

console.log(`${n} passed, 4 not applicable`);
