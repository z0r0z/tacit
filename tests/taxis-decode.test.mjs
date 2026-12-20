// The /taxis/ statement decoder (dapp/taxis/decode.js): the three worked examples read in words, their digests equal the proofs' second public input, and what a
// visitor might paste (0x hex, spaced hex, a statement file, a list of public inputs) is read or refused with a reason.
//   node --test tests/taxis-decode.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { TAGS, EXAMPLES, parseHex, parseInput, decodeStatement, statementDigest, scriptAddress, ethText } from '../dapp/taxis/decode.js';

const ex = (id) => EXAMPLES.find((e) => e.id === id);
const bytesOf = (id) => parseHex(ex(id).S).bytes;
const val = (d, key) => d.fields.find((f) => f.key === key).value;

test('the three examples decode and the fields tile the statement exactly', () => {
  for (const e of EXAMPLES) {
    const bytes = parseHex(e.S).bytes, d = decodeStatement(bytes);
    assert.ok(!d.error, `${e.id}: ${d.error}`);
    let at = 0;
    for (const f of d.fields) { assert.equal(f.start, at, `${e.id} ${f.key} starts where the last ended`); assert.ok(f.end > f.start); at = f.end; }
    assert.equal(at, bytes.length, `${e.id}: the fields end at the last byte`);
  }
});

test('the digest of each example is the proof\u2019s second public input', async () => {
  for (const e of EXAMPLES) {
    const g = await statementDigest(parseHex(e.S).bytes);
    assert.equal(g.decimal, e.input, e.id);
    assert.equal(g.hex.length, 66);
    assert.ok(parseInt(g.hex.slice(2, 4), 16) <= 0x1f, 'the top three bits are cleared');
  }
  assert.equal((await statementDigest(bytesOf('vending'))).hex, '0x0df13c9af39038221eec2895eb0d0307fa55cb763314edd2050b72fd639b2041');
  assert.equal((await statementDigest(bytesOf('canary'))).hex, '0x0eb16ec0a47517c571f1b3a47afe064c97d7db45e72ee9522dc2bf51a8d017eb');
  assert.equal((await statementDigest(bytesOf('tripwire'))).hex, '0x18ac316c2eaca5d1212c791367dbd529ef7cffd2360c04ec8e75898feabca8e8');
});

test('one flipped bit changes the digest', async () => {
  const b = bytesOf('vending'); b[100] ^= 1;
  assert.notEqual((await statementDigest(b)).decimal, ex('vending').input);
});

test('vending: the terms in words', () => {
  const d = decodeStatement(bytesOf('vending'));
  assert.equal(d.kind, 'vending');
  assert.equal(val(d, 'height'), '980802');
  assert.equal(val(d, 'hash'), '00000000000000000000f603a59b7f0396ccb7437748016ff28ae4f42ae5b1ed');
  assert.equal(val(d, 'bits'), '0x17021709');
  assert.equal(val(d, 'price'), '600 sats');
  assert.equal(val(d, 'confs'), '2');
  assert.match(d.fields.find((f) => f.key === 'script').note, /P2WPKH, the address bc1qw6llxtrzlp0y5uthc7529lsns5erv5jn34e2vk/);
});

test('balance: the account, the threshold and the redeemer', () => {
  const d = decodeStatement(bytesOf('canary'));
  assert.equal(d.kind, 'balance');
  assert.equal(val(d, 'chain'), '1');
  assert.equal(val(d, 'account'), '0x57b2632a0b312f584a4a00d7d404ef375afce8b2');
  assert.equal(val(d, 'threshold'), '1000000000000000 wei = 0.001 ETH');
  assert.equal(val(d, 'redeemer'), '7593f83ead59ba453d9536081566c4d79587aee13afc79aff25bc2ef22721b83');
});

test('tripwire: the coin is shown as an explorer prints it', () => {
  const d = decodeStatement(bytesOf('tripwire'));
  assert.equal(d.kind, 'tripwire');
  assert.equal(val(d, 'height'), '980815');
  assert.equal(val(d, 'coin'), '5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa');
  assert.equal(val(d, 'vout'), '2');
  assert.equal(val(d, 'confs'), '2');
  assert.equal(val(d, 'beneficiary'), 'aedecd32df20a6a36e418a5cd98e7833455f0f6add02aa891dd09ee993573187');
});

test('wrong lengths and unknown tags are refused with a reason', () => {
  const b = bytesOf('canary');
  assert.match(decodeStatement(b.subarray(0, 151)).error, /balance gate.*151 bytes, not 152/);
  assert.match(decodeStatement(bytesOf('tripwire').subarray(0, 100)).error, /tripwire gate.*100 bytes, not 167/);
  assert.match(decodeStatement(bytesOf('vending').subarray(0, 120)).error, /vending gate/);
  assert.match(decodeStatement(new Uint8Array(40).fill(65)).error, /does not start with a known tag/);
  assert.match(decodeStatement(new Uint8Array(0)).error, /known tag/);
  for (const t of Object.values(TAGS)) assert.ok(t.startsWith('tacit-praxis-demo-'));
});

test('parseHex: 0x, spaces, a statement file, and refusals', () => {
  const S = ex('canary').S;
  assert.equal(parseHex('0x' + S).bytes.length, 152);
  assert.equal(parseHex(S.replace(/(.{64})/g, '$1\n  ')).bytes.length, 152);
  assert.equal(parseHex(JSON.stringify({ S, digest: 'x' })).bytes.length, 152);
  assert.match(parseHex('').error, /Paste/);
  assert.match(parseHex('xyz').error, /Hex only/);
  assert.match(parseHex('abc').error, /odd number/);
  assert.match(parseHex('{nope').error, /JSON/);
  assert.match(parseHex('{"a":1}').error, /No "S"/);
  assert.match(parseHex('ab'.repeat(3000)).error, /longer than/);
});

test('parseInput: decimal, hex, bare hex, and a public_inputs file', () => {
  const dec = ex('vending').input, hex = '0x0df13c9af39038221eec2895eb0d0307fa55cb763314edd2050b72fd639b2041';
  assert.equal(parseInput(dec).value, BigInt(dec));
  assert.equal(parseInput(hex).value, BigInt(dec));
  assert.equal(parseInput(hex.slice(2)).value, BigInt(dec));
  assert.equal(parseInput(JSON.stringify({ public_inputs: ['1', dec, '0', '4', '5'] })).value, BigInt(dec));
  assert.equal(parseInput(JSON.stringify([1, dec, 0, 4, 5])).value, BigInt(dec));
  assert.equal(parseInput(JSON.stringify({ digest: hex })).value, BigInt(dec));
  assert.ok(parseInput('').empty);
  assert.match(parseInput('hello').error, /number/);
  assert.match(parseInput('[1,2]').error, /five public inputs/);
  assert.match(parseInput('0x' + 'f'.repeat(65)).error, /256 bits/);
});

test('scriptAddress and ethText', () => {
  const spk = Uint8Array.from(Buffer.from('001476bff32c62f85e4a7177c7a8a2fe138532365253', 'hex'));
  assert.equal(scriptAddress(spk), 'bc1qw6llxtrzlp0y5uthc7529lsns5erv5jn34e2vk');
  assert.equal(scriptAddress(Uint8Array.from([0x6a, 0x01, 0x00])), null);
  // the lock outputs of two demos, as P2TR programs
  const tr = (h) => Uint8Array.from(Buffer.from('5120' + h, 'hex'));
  assert.equal(scriptAddress(tr('5d9a4fbb0579e6af101c6164c1fcda350a2080e85e211371ab27bdb3b1819311')), 'bc1ptkdylwc908n27yquv9jvrlx6x59zpq8gtcs3xudty77m8vvpjvgsjuqvg3');
  assert.equal(scriptAddress(tr('39b299bf21d0dbd2631723849db438b4be22dde28f70cdd97f32b5b0b9935208')), 'bc1p8xefn0ep6rdaycchywzfmdpckjlz9h0z3acvmktlx26mpwvn2gyqvf5dkc');
  assert.equal(ethText(10n ** 15n), '0.001 ETH');
  assert.equal(ethText(75n * 10n ** 18n), '75 ETH');
  assert.equal(ethText(1234567n * 10n ** 18n), '1,234,567 ETH');
});
