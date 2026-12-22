// The statement decoder: a Taxis lock's terms are one short byte string S, public and hashed into the proof's second public input. This reads S in words,
// hashes it as the proof does (sha-256 with the top three bits cleared), and compares the result with a public input pasted by the visitor. It
// follows the layout the gate programs commit; nothing here touches the network, and every string is written to the page as text.

export const TAGS = {
  balance: 'tacit-praxis-demo-balance-v1',
  vending: 'tacit-praxis-demo-vend-v1',
  tripwire: 'tacit-praxis-demo-trip-v1',
};
export const KINDS = {
  balance: { title: 'Balance gate', says: 'an Ethereum account holds at least a threshold, in a finalized state' },
  vending: { title: 'Vending gate', says: 'a Bitcoin payment of at least a price reached a script, buried under confirmations' },
  tripwire: { title: 'Tripwire gate', says: 'a Bitcoin transaction spent a named coin, buried under confirmations' },
};
export const MAX_BYTES = 2048;

const enc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const hex = (b, a = 0, z = b.length) => Array.from(b.subarray(a, z), (x) => x.toString(16).padStart(2, '0')).join('');
const rev = (b, a, z) => hex(Uint8Array.from(b.subarray(a, z)).reverse());
const big = (b, a, z, little) => { let n = 0n; const s = Array.from(b.subarray(a, z)); for (const x of little ? s.reverse() : s) n = (n << 8n) | BigInt(x); return n; };
const startsWith = (b, tag) => { const t = enc(tag); return b.length >= t.length && t.every((x, i) => b[i] === x); };
const group = (n) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function ethText(wei) {
  const w = BigInt(wei), whole = w / 10n ** 18n, frac = (w % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return `${group(whole)}${frac ? `.${frac}` : ''} ETH`;
}

// ---- a pay script as an address, for the vending statement (segwit scripts only: the demo's pay script is a P2WPKH)
const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
}
function convertBits(data, from, to) {
  let acc = 0, bits = 0; const out = [], max = (1 << to) - 1;
  for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >>> bits) & max); } }
  if (bits > 0) out.push((acc << (to - bits)) & max);
  return out;
}
export function scriptAddress(script) {
  const n = script.length;
  if (n < 4 || n > 42 || script[1] !== n - 2 || (script[0] !== 0 && !(script[0] >= 0x51 && script[0] <= 0x60))) return null;
  const v = script[0] === 0 ? 0 : script[0] - 0x50, prog = Array.from(script.subarray(2));
  if (v === 0 && prog.length !== 20 && prog.length !== 32) return null;
  if (v === 1 && prog.length !== 32) return null;
  const hrp = 'bc', data = [v, ...convertBits(prog, 8, 5)], k = v === 0 ? 1 : 0x2bc830a3;
  const hrpx = [...enc(hrp)].map((c) => c >> 5).concat([0], [...enc(hrp)].map((c) => c & 31));
  const pm = polymod([...hrpx, ...data, 0, 0, 0, 0, 0, 0]) ^ k;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (pm >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...check].map((d) => B32[d]).join('')}`;
}
const scriptKind = (s) => (s.length === 22 && s[0] === 0 && s[1] === 20 ? 'P2WPKH' : s.length === 34 && s[0] === 0 && s[1] === 32 ? 'P2WSH' : s.length === 34 && s[0] === 0x51 && s[1] === 32 ? 'P2TR' : 'a script');

// ---- reading what the visitor pasted
// A statement as hex (0x or bare, spaces and line breaks allowed), or a statement file ({"S": "..."}).
export function parseHex(text) {
  let s = String(text ?? '').trim();
  if (!s) return { error: 'Paste a statement in hex.' };
  if (s[0] === '{') {
    try { const j = JSON.parse(s); s = String(j.S ?? j.statement ?? ''); } catch { return { error: 'That looks like JSON, but it does not parse.' }; }
    if (!s) return { error: 'No "S" field in that JSON.' };
  }
  s = s.replace(/^["']|["']$/g, '').replace(/^0x/i, '').replace(/[\s_:,]/g, '');
  if (!/^[0-9a-fA-F]*$/.test(s)) return { error: 'Hex only: 0-9 and a-f.' };
  if (s.length === 0) return { error: 'Paste a statement in hex.' };
  if (s.length % 2) return { error: 'An odd number of hex digits: a byte is two.' };
  if (s.length / 2 > MAX_BYTES) return { error: `That is longer than ${MAX_BYTES} bytes; a statement is a few hundred at most.` };
  const bytes = new Uint8Array(s.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return { bytes };
}

// A public input as a number: decimal, 0x hex, 64 bare hex digits, or a file's JSON (the array of five public inputs, or a {"digest": ...}). → { value } or { error }
export function parseInput(text) {
  let s = String(text ?? '').trim();
  if (!s) return { empty: true };
  if (s[0] === '{' || s[0] === '[') {
    let j;
    try { j = JSON.parse(s); } catch { return { error: 'That looks like JSON, but it does not parse.' }; }
    const list = Array.isArray(j) ? j : j.public_inputs;
    if (Array.isArray(list)) { if (list.length !== 5) return { error: 'A proof has five public inputs; this list has ' + list.length + '.' }; s = String(list[1]); }
    else if (j.digest != null) s = String(j.digest);
    else return { error: 'No public_inputs list or digest in that JSON.' };
  }
  s = s.replace(/^["']|["']$/g, '').replace(/[\s_]/g, '');
  let value;
  if (/^0x[0-9a-fA-F]+$/.test(s)) value = BigInt(s);
  else if (/^[0-9]+$/.test(s)) value = BigInt(s);
  else if (/^[0-9a-fA-F]{64}$/.test(s)) value = BigInt('0x' + s);
  else return { error: 'A number: decimal, or hex starting 0x.' };
  if (value >= 1n << 256n) return { error: 'That is larger than 256 bits.' };
  return { value };
}

// ---- S in words. → { kind, title, says, size, fields: [{ key, label, start, end, value, note? }] } or { error }
export function decodeStatement(bytes) {
  const n = bytes.length;
  const need = (kind, ok, why) => (ok ? null : { error: `The tag says ${kind}, but ${why}` });
  const f = (key, label, start, end, value, note) => ({ key, label, start, end, value, ...(note ? { note } : {}) });
  if (startsWith(bytes, TAGS.balance)) {
    const bad = need('a balance gate', n === 152, `its length is ${n} bytes, not 152.`);
    if (bad) return bad;
    const wei = big(bytes, 56, 88, false);
    return { kind: 'balance', ...KINDS.balance, size: n, fields: [
      f('tag', 'tag', 0, 28, TAGS.balance, 'names the kind of statement, so one kind is never taken for another'),
      f('chain', 'chain id', 28, 36, String(big(bytes, 28, 36, true)), 'little-endian; 1 is Ethereum mainnet'),
      f('account', 'account', 36, 56, '0x' + hex(bytes, 36, 56), 'the Ethereum account whose balance is read'),
      f('threshold', 'threshold', 56, 88, `${wei} wei = ${ethText(wei)}`, 'big-endian; the balance must be at least this'),
      f('redeemer', 'redeemer', 88, 120, hex(bytes, 88, 120), 'the BIP-340 key whose signature the proof must contain: only its holder can make the proof'),
      f('seed', 'seed', 120, 152, hex(bytes, 120, 152), 'makes every lock\u2019s statement different'),
    ] };
  }
  if (startsWith(bytes, TAGS.vending)) {
    if (n < 25 + 4 + 32 + 4 + 8 + 1 + 2 + 32) return { error: `The tag says a vending gate, but ${n} bytes is too short for one.` };
    const k = bytes[73], tail = 74 + k;
    const bad = need('a vending gate', n === tail + 34, `the bytes after the ${k}-byte pay script are ${n - tail}, not 34.`);
    if (bad) return bad;
    const script = bytes.subarray(74, tail), addr = scriptAddress(script);
    return { kind: 'vending', ...KINDS.vending, size: n, fields: [
      f('tag', 'tag', 0, 25, TAGS.vending),
      f('height', 'checkpoint height', 25, 29, String(big(bytes, 25, 29, true)), 'little-endian; the Bitcoin block the header chain starts from'),
      f('hash', 'checkpoint hash', 29, 61, rev(bytes, 29, 61), 'stored in the byte order a header carries; shown here as an explorer prints it'),
      f('bits', 'checkpoint bits', 61, 65, '0x' + big(bytes, 61, 65, true).toString(16), 'the difficulty every later header must carry'),
      f('price', 'price', 65, 73, `${big(bytes, 65, 73, true)} sats`, 'the payment must be at least this'),
      f('slen', 'pay script length', 73, 74, String(k)),
      f('script', 'pay script', 74, tail, hex(script), `${scriptKind(script)}${addr ? `, the address ${addr}` : ''}`),
      f('confs', 'confirmations', tail, tail + 2, String(big(bytes, tail, tail + 2, true)), 'the payment\u2019s block must be buried under this many headers'),
      f('seed', 'seed', tail + 2, n, hex(bytes, tail + 2, n)),
    ] };
  }
  if (startsWith(bytes, TAGS.tripwire)) {
    const bad = need('a tripwire gate', n === 167, `its length is ${n} bytes, not 167.`);
    if (bad) return bad;
    return { kind: 'tripwire', ...KINDS.tripwire, size: n, fields: [
      f('tag', 'tag', 0, 25, TAGS.tripwire),
      f('height', 'checkpoint height', 25, 29, String(big(bytes, 25, 29, true)), 'little-endian; the Bitcoin block the header chain starts from'),
      f('hash', 'checkpoint hash', 29, 61, rev(bytes, 29, 61), 'stored in the byte order a header carries; shown here as an explorer prints it'),
      f('bits', 'checkpoint bits', 61, 65, '0x' + big(bytes, 61, 65, true).toString(16), 'the difficulty every later header must carry'),
      f('coin', 'trigger coin', 65, 97, rev(bytes, 65, 97), 'the transaction that made the coin, shown as an explorer prints it; its output number follows'),
      f('vout', 'trigger output', 97, 101, String(big(bytes, 97, 101, true)), 'which output of that transaction'),
      f('confs', 'confirmations', 101, 103, String(big(bytes, 101, 103, true)), 'the spend must be buried under this many headers'),
      f('beneficiary', 'beneficiary', 103, 135, hex(bytes, 103, 135), 'the BIP-340 key whose signature the proof must contain'),
      f('seed', 'seed', 135, 167, hex(bytes, 135, 167)),
    ] };
  }
  const head = Array.from(bytes.subarray(0, 28), (x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '\u00b7')).join('');
  return { error: `This does not start with a known tag. The first bytes read "${head}". Known tags: ${Object.values(TAGS).join(', ')}.` };
}

// ---- the digest: sha-256 of S with the top three bits cleared, which is what the proof's second public input is. `subtle` is crypto.subtle.
export async function statementDigest(bytes, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new Error('This browser has no crypto.subtle.');
  const d = new Uint8Array(await subtle.digest('SHA-256', bytes));
  const full = hex(d);
  d[0] &= 0x1f;
  const value = big(d, 0, 32, false);
  return { full, hex: '0x' + hex(d), value, decimal: value.toString() };
}

// ---- worked examples: real statements of our mainnet demos, each with the second public input of its proof
export const EXAMPLES = [
  {
    id: 'vending', label: 'Vending lock',
    S: '74616369742d7072617869732d64656d6f2d76656e642d763142f70e00edb1e52af4e48af26f01487743b7cc96037f9ba503f60000000000000000000009170217580200000000000016001476bff32c62f85e4a7177c7a8a2fe13853236525302001c4bd7016f5234cc2162f3810bf84610ea684b6a8d07c0e5fe936d1ae38d03a0',
    input: '6306295456456863089541677889663583891842531431105308121755499086469287059521',
  },
  {
    id: 'canary', label: 'Ethereum balance (first run)',
    S: '74616369742d7072617869732d64656d6f2d62616c616e63652d7631010000000000000057b2632a0b312f584a4a00d7d404ef375afce8b200000000000000000000000000000000000000000000000000038d7ea4c680007593f83ead59ba453d9536081566c4d79587aee13afc79aff25bc2ef22721b838e01b3ec6d3b3ae18d6bf2c844f04704b8aa91f406d6015f660734db2f76241e',
    input: '6645876196358795559405226386859179940548680791291149093008405187267864303595',
  },
  {
    id: 'tripwire', label: 'Tripwire lock',
    S: '74616369742d7072617869732d64656d6f2d747269702d76314ff70e00317bb286b57f708f74a851a8482a5f2a89ea506048ed0100000000000000000009170217fa25eb775c710854dd1e97b1b95c8c7993596f5c92282177556fa205e5b00358020000000200aedecd32df20a6a36e418a5cd98e7833455f0f6add02aa891dd09ee993573187fb2bfd7c35c75e4382384b1b28b442c506aee70c20a4b533055f02ab9b3f2989',
    input: '11159747163300896785766214327046539396747493968931354989669323226568816634088',
  },
];
