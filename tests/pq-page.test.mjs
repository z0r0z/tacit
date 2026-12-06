// The /pq/ page's core (dapp/pq/core.js) with the bundle it ships with (dapp/vendor/tacit-mldsa.min.js): BIP-39 vectors, NIST
// ML-DSA-44 key generation, the derivation recipe the page shows, calldata and decoding. Offline. The page end to end on a
// mainnet fork, in a browser: tests/pq-page.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { ml_dsa44, keccak_256, sha256 } from '../dapp/vendor/tacit-mldsa.min.js';
import { WORDS } from '../dapp/vendor/bip39-english.js';
import { makePqCore, REGISTRY, ALG_MLDSA44, ROTATION_DELAY } from '../dapp/pq/core.js';
import { rootToPhrase, phraseToRoot } from '../dapp/tacit-chain-phrase.js';

const C = makePqCore({ ml_dsa44, keccak_256, sha256, words: WORDS });
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

ok('word list is the BIP-39 English list', () => {
  assert.equal(C.hex(sha256(new TextEncoder().encode(WORDS.join('\n') + '\n'))), '0x2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
});

// Trezor's published BIP-39 vectors (256-bit entropy).
const BIP39 = [
  ['00'.repeat(32), 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art'],
  ['7f'.repeat(32), 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title'],
  ['80'.repeat(32), 'letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless'],
  ['ff'.repeat(32), 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote'],
  ['68a79eaca2324873eacc50cb9c6eca8cc68ea5d936f98787c60c7ebc74e6ce7c', 'hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length'],
];
ok('BIP-39 vectors both ways', () => {
  for (const [e, p] of BIP39) {
    assert.equal(C.entropyToPhrase(C.unhex(e)).join(' '), p);
    assert.equal(C.hex(C.phraseToEntropy(p)), '0x' + e);
    assert.equal(C.hex(C.phraseToEntropy('  ' + p.toUpperCase().replace(/ /g, '\n ') + ' ')), '0x' + e);
  }
});
ok('phrase checks: count, unknown word, checksum', () => {
  const p = BIP39[4][1].split(' ');
  assert.equal(C.phraseToEntropy(p.slice(0, 23).join(' ')), null);
  assert.equal(C.phraseToEntropy([...p.slice(0, 23), 'qqqq'].join(' ')), null);
  assert.deepEqual(C.unknownWords([...p.slice(0, 23), 'qqqq'].join(' ')), ['qqqq']);
  const swapped = [...p]; [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  assert.equal(C.phraseToEntropy(swapped.join(' ')), null);
  assert.equal(C.phraseToEntropy([...p.slice(0, 23), 'abandon'].join(' ')), null);
});
ok('four letters stand for a word, as the PQ ID phrase reads them', () => {
  const p = BIP39[4][1].split(' ');
  assert.equal(C.hex(C.phraseToEntropy(p.map((w) => w.slice(0, 4)).join(' '))), '0x' + BIP39[4][0]);
  assert.equal(C.hex(C.phraseToEntropy(p.map((w) => w.slice(0, 4).toUpperCase()).join(', '))), '0x' + BIP39[4][0]);
  assert.equal(C.fullWord('hams'), 'hamster'); assert.equal(C.fullWord(' Zoo '), 'zoo'); assert.equal(C.fullWord('ham'), null); assert.equal(C.fullWord('qqqq'), null);
  const first4 = new Set(WORDS.map((w) => w.slice(0, 4)));
  assert.equal(first4.size, 2048);
});
ok('a Tacit PQ ID phrase is this page\'s phrase for the same 32 bytes', () => {
  for (let i = 0; i < 64; i++) {
    const root = C.freshEntropy();
    const p = C.entropyToPhrase(root).join(' ');
    assert.equal(rootToPhrase(root), p);
    assert.deepEqual(phraseToRoot(p), root);
    assert.deepEqual(C.phraseToEntropy(rootToPhrase(root)), root);
  }
});
ok('fresh entropy is 32 random bytes', () => {
  const a = C.freshEntropy(), b = C.freshEntropy();
  assert.equal(a.length, 32); assert.notDeepEqual(a, b);
  assert.throws(() => C.freshEntropy({ getRandomValues: () => {} }), /random source/);
});

// NIST ACVP ML-DSA-keyGen-FIPS204 (internalProjection), ML-DSA-44, tcId 1-3: seed xi -> SHA-256 of the 1312-byte pk.
const ACVP = [
  ['0B12FA1C4D28BC2EE27D7973AE400991B26C7D97497B4F4EEF66D2D945BDD22B', 'a7c7d2055af14cf83f371b775bdc826a1f4c06ff753a141a9e99d15ddf27086b'],
  ['21AF7298D287596664E79A241A173EC07D57985A32378DF23E3A345C79FFE3FE', 'e3188778938f475abfef7ba8e2e8b7e5d140ae9d7bf6e95d2182894c1c5d02e3'],
  ['FF38D4029F9AA035D85A61D7F5A85104A3638FFD3AA8784B7154E4E57667B677', '67b797e5e2a61fa0f19f5b4afc1cb40859281d2a43f005a49a82c572c18f15ed'],
];
ok('ML-DSA-44 key generation matches NIST ACVP', () => {
  for (const [seed, pkSha] of ACVP) {
    const pk = ml_dsa44.keygen(C.unhex(seed)).publicKey;
    assert.equal(pk.length, 1312);
    assert.equal(C.hex(sha256(pk)), '0x' + pkSha);
  }
});

const E = C.unhex(BIP39[4][0]);
const A = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
ok('derivation follows the recipe in the header', () => {
  const d = C.derive({ entropy: E, account: A });
  const enc = (s) => new TextEncoder().encode(s);
  const w = (h) => C.unhex(h.replace(/^0x/, '').padStart(64, '0'));
  const cat = (...a) => Uint8Array.from(a.flatMap((x) => [...x]));
  const xi = keccak_256(cat(keccak_256(enc('PQRecoveryRegistry/ml-dsa-44/v1')), E, w(A)));
  const pk = ml_dsa44.keygen(xi).publicKey;
  assert.equal(C.hex(d.publicKey), C.hex(pk));
  assert.equal(d.commitment, C.hex(keccak_256(cat([0xd1], pk))));
  assert.equal(d.pqAddress.toLowerCase(), '0x' + d.commitment.slice(-40));
  const secret = keccak_256(cat(keccak_256(enc('PQRecoveryRegistry/secret/v1')), E, w('01'), w(A), w('00')));
  assert.equal(d.secret, C.hex(secret));
  const rh = keccak_256(cat(keccak_256(enc('PQRecoveryRegistry/rotation/v1')), w('01'), w(REGISTRY), w(A), secret));
  assert.equal(d.rotationHash, C.hex(rh));
  assert.equal(d.alg, ALG_MLDSA44);
});
ok('the ERC-8810 seed vector', () => {
  const d = C.derive({ entropy: E, account: A });
  assert.equal(C.hex(sha256(d.publicKey)), '0x684431a8574eedb0808095a1783caa1c44a6b4db41aa466a55a3ac43302995a8');
  assert.equal(d.commitment, '0xc251c642014d96a4e928a3df1daa6fe84bb3809946e8356133303f16876a270e');
  assert.equal(d.secret, '0x65dc925a47735651a83ecad741612d4dee4988489c8588047191bc695fcd4558');
  assert.equal(d.rotationHash, '0x2806ebe5525632616a296ea98737df76ed1e1a0bdcef0b3fa71fb6b7d49a3c4e');
});
ok('rotation hash and seal: the ERC-8810 vectors', () => {
  const a = '0x0000000000000000000000000000000000000001', secret = '0x' + '11'.repeat(32);
  assert.equal(C.rotationHashOf({ account: a, secret }), '0xbba4c63cd84a5354ae49b8b8d6e18ba1e41da24df60005bbb1bfa88eeb6f9c79');
  assert.equal(C.sealOf({ account: a, alg: 2, commitment: '0xb22c9c1b6aa397011057df77b9353dcf86a8f3ea68a1c71e5070ed941a08fdcf', nextRotationHash: '0x' + '22'.repeat(32), secret }),
    '0x4ec1740b4c43a1b041681baafd88e84a7f5fefb324570951eca4e212e2241395');
});
ok('a key change: the current secret at n, the new key, and its rotation hash at n + 1', () => {
  const next = C.freshEntropy();
  for (const n of [0, 3]) {
    const r = C.rotation({ entropy: E, next, account: A, nonce: n });
    const now = C.derive({ entropy: E, account: A, nonce: n }), to = C.derive({ entropy: next, account: A, nonce: n + 1 });
    assert.equal(r.secret, now.secret);
    assert.equal(r.current.rotationHash, now.rotationHash);
    assert.equal(r.commitment, to.commitment);
    assert.equal(r.nextRotationHash, to.rotationHash);
    assert.equal(r.alg, ALG_MLDSA44);
    assert.equal(r.seal, C.sealOf({ account: A, alg: 0xd1, commitment: to.commitment, nextRotationHash: to.rotationHash, secret: now.secret }));
    // after the change, the new phrase opens the entry at its new count
    const after = { alg: 0xd1, commitment: to.commitment, rotationHash: to.rotationHash, nonce: n + 1, permanent: false };
    assert.deepEqual([C.matches({ entropy: next, account: A, entry: after }).key, C.matches({ entropy: next, account: A, entry: after }).rotation], [true, true]);
    assert.equal(C.matches({ entropy: E, account: A, entry: after }).key, false);
  }
  // as the live registry computes it (sealOf on mainnet, for the seed vector's phrase and a fixed new key)
  assert.equal(C.sealOf({ account: A, alg: 0xd1, commitment: '0x625292189304bb50d4cb234994483ea6b9e6c409e1c571d8792cd55a7ce968b9', nextRotationHash: '0x91fe978f5e821c34cfefcaf3464ee9e27e6ffd627dabae02be2da22376b65c12', secret: C.derive({ entropy: E, account: A }).secret }),
    '0xb6a1f7edc32aced62377a3564ed5a8a111349a859e428bdaf2d4d9600e5d529f');
});
ok('keys and secrets differ by account, chain and nonce, not by address case', () => {
  const d0 = C.derive({ entropy: E, account: A });
  const d1 = C.derive({ entropy: E, account: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' });
  assert.notEqual(d0.commitment, d1.commitment); assert.notEqual(d0.secret, d1.secret);
  assert.notEqual(d0.secret, C.derive({ entropy: E, account: A, chainId: 11155111 }).secret);
  assert.notEqual(d0.secret, C.derive({ entropy: E, account: A, nonce: 1 }).secret);
  assert.equal(d0.commitment, C.derive({ entropy: E, account: A.toLowerCase() }).commitment);
  assert.equal(d0.commitment, C.derive({ entropy: E, account: A }).commitment);
});
ok('EIP-55 checksum', () => {
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb'])
    assert.equal(C.checksum(a.toLowerCase()), a);
});
ok('selectors', () => {
  assert.equal(C.SEL.entryOf, C.hex(keccak_256(new TextEncoder().encode('entryOf(address)')).slice(0, 4)));
  assert.deepEqual([C.SEL.register, C.SEL.registerFor, C.SEL.seal, C.SEL.sealedAt, C.SEL.rotate], ['0x4e98ce08', '0xd1a77d96', '0xb07eeda8', '0x282c51eb', '0xb78f8f03']);
  assert.equal(C.encSeal('0x' + 'ab'.repeat(32)), '0xb07eeda8' + 'ab'.repeat(32));
  assert.equal(C.encRotate({ account: A, alg: 0xd1, commitment: '0x' + '01'.repeat(32), nextRotationHash: '0x' + '02'.repeat(32), secret: '0x' + '03'.repeat(32) }),
    '0xb78f8f03' + A.slice(2).toLowerCase().padStart(64, '0') + 'd1'.padStart(64, '0') + '01'.repeat(32) + '02'.repeat(32) + '03'.repeat(32));
});
ok('entry decoding', () => {
  const words = ['11'.repeat(32), '00'.repeat(32), (5).toString(16), (6).toString(16), '2', 'd1', '1', '0'].map((x) => x.padStart(64, '0'));
  const e = C.decodeEntry('0x' + words.join(''));
  assert.deepEqual(e, { commitment: '0x' + '11'.repeat(32), rotationHash: '0x' + '00'.repeat(32), registeredAt: 5, updatedAt: 6, nonce: 2, alg: 0xd1, keyAuthorized: true, contestedAt: 0, registered: true, permanent: true });
  assert.equal(C.decodeEntry('0x' + '00'.repeat(256)).registered, false);
  assert.throws(() => C.decodeEntry('0x00'));
});
ok('code kinds', () => {
  assert.equal(C.codeKind('0x'), 'eoa');
  assert.equal(C.codeKind('0xef0100' + '11'.repeat(20)), '7702');
  assert.equal(C.codeKind('0x6080'), 'contract');
});
ok('the page shows the recipe core.js follows, and checks the word list it loads', () => {
  const page = readFileSync(new URL('../dapp/pq/index.html', import.meta.url), 'utf8');
  for (const t of ['PQRecoveryRegistry/ml-dsa-44/v1', 'PQRecoveryRegistry/secret/v1', 'keccak256(0xD1 || pk)', 'ML-DSA-44.KeyGen_internal(xi).pk']) assert.ok(page.includes(t), t);
  const app = readFileSync(new URL('../dapp/pq/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("'2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda'"));
  // It copies nothing, and keeps one thing: a sent registration's transaction and commitment, under its own key.
  assert.ok(!/sessionStorage|clipboard|indexedDB/.test(app), 'the page copies nothing');
  assert.deepEqual(app.match(/localStorage\.\w+\(\w+\(a\)/g), ['localStorage.getItem(SENT(a)', 'localStorage.setItem(SENT(a)', 'localStorage.removeItem(SENT(a)']);
  assert.equal((app.match(/localStorage/g) || []).length, 3);
  assert.ok(app.includes('localStorage.setItem(SENT(a), JSON.stringify(v))'));
  assert.ok(app.includes("const SENT = (a) => `tacit-pq-sent-v1:${lc(a)}`;"));
  assert.ok(app.includes('sentSet(account, { tx: hash, commitment: d.commitment, at: Date.now() })'));
  assert.equal((app.match(/sentSet\(\w+, \{/g) || []).length, 1, 'one place writes the record');
});
ok('the offline tool prints what the page registers, and a key change the registry accepts', () => {
  const tool = new URL('../tools/pq-offline.mjs', import.meta.url).pathname;
  const run = (args, input) => execFileSync(process.execPath, [tool, ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const phrase = BIP39[4][1];
  const words = run(['words', A.toLowerCase()], phrase + '\n');
  const d = C.derive({ entropy: E, account: A });
  assert.ok(words.includes(`commitment    ${d.commitment}`) && words.includes(`rotationHash  ${d.rotationHash}`));
  assert.ok(words.includes(C.encRegister(d)));
  // a new phrase: the printed words open what it prints
  const made = run(['new', A]);
  const w = [...made.matchAll(/\d+\. ([a-z]+)/g)].map((m) => m[1]);
  assert.equal(w.length, 24);
  const d2 = C.derive({ entropy: C.phraseToEntropy(w.join(' ')), account: A });
  assert.ok(made.includes(d2.commitment) && made.includes(d2.rotationHash));
  // a key change from the seed vector's phrase to the new one, at rotation count 2, and on another chain
  const ch = run(['change', A, '2', '--chain', '8453'], `${phrase}\n${w.join(' ')}\n`);
  const r = C.rotation({ entropy: E, next: C.phraseToEntropy(w.join(' ')), account: A, nonce: 2, chainId: 8453 });
  assert.ok(ch.includes(C.encSeal(r.seal)) && ch.includes(C.encRotate(r)));
  assert.throws(() => run(['words', A], 'zzz '.repeat(24)), /not in the word list/);
  assert.throws(() => run(['change', A, '0'], `${phrase}\n${phrase}\n`), /the new phrase is the one the backup has now/);
});
ok('the questions on the page are all answered, and the week they name is the registry\'s', () => {
  const html = readFileSync(new URL('../dapp/pq/index.html', import.meta.url), 'utf8');
  const faq = html.slice(html.indexOf('id="p-faq"'), html.indexOf('class="after"'));
  const qa = [...faq.matchAll(/<summary>([^<]+)<\/summary>\s*<p>([^<]+)<\/p>/g)];
  assert.ok(qa.length >= 8, 'at least eight questions');
  assert.equal(qa.length, (faq.match(/<details>/g) || []).length, 'every question has an answer in one paragraph');
  assert.ok(qa.every(([, q]) => q.trim().endsWith('?')));
  assert.equal(ROTATION_DELAY, 7 * 24 * 3600);
  assert.ok(qa.some(([, , a]) => /at least 7 days later/.test(a)), 'the change question names the registry\'s week');
  assert.ok(!/audit|guarantee|insured/i.test(faq), 'no promise the page cannot keep');
});

ok('the game touches no storage but its best score, inside try, and never the phrase', () => {
  const game = readFileSync(new URL('../dapp/pq/invaders.js', import.meta.url), 'utf8');
  for (const line of game.split('\n')) if (/localStorage/.test(line)) assert.ok(/try \{/.test(line), `a storage call outside try: ${line.trim()}`);
  assert.ok(!/sessionStorage|indexedDB|clipboard|document\.cookie/.test(game));
  assert.ok(!/\bS\.words\b|entropy|mnemonic|\.E\b/.test(game), 'the game never reaches the phrase');
  const text = game.split('\n').find((l) => /const text = /.test(l));
  assert.ok(text && !/zorg|zombi|👾/i.test(text) && /Back up your keys, play qday, and chill/.test(text), 'the shared text says what was scored, then the line');
});
console.log(`${n} checks passed`);
