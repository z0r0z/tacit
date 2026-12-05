// The /pq/ page's core: the 24-word backup phrase, the keys and secrets derived from it, and the calls to the PQ Recovery Registry
// (ERC-8810). No DOM, no network, no storage. The hashes and ML-DSA come in as arguments so the page and the tests share this code.
//
// Recipe (any FIPS 204 implementation reproduces it from the phrase and the account address):
//   E          = the 32 bytes the 24 BIP-39 words encode (standard checksum, no passphrase, no PBKDF2)
//   xi         = keccak256(abi.encode(keccak256("PQRecoveryRegistry/ml-dsa-44/v1"), E, account))
//   pk         = ML-DSA-44.KeyGen_internal(xi).pk, the 1312-byte FIPS 204 public key
//   commitment = keccak256(0xD1 || pk)          (EIP-7932 type 0xD1; its last 20 bytes are the 7932 address)
//   secret     = keccak256(abi.encode(keccak256("PQRecoveryRegistry/secret/v1"), E, chainId, account, nonce))
//   rotationHash = keccak256(abi.encode(ROTATION_TAG, chainId, registry, account, secret))
//
// Changing the key (rotation) moves an entry at rotation count `nonce` from phrase E to phrase E2: the current secret is E's at `nonce`,
// the new commitment is E2's, and the next rotation hash is E2's at nonce + 1. `seal` is sent first; `rotate` reveals the secret 7 days later.
//   seal = keccak256(abi.encode(SEAL_TAG, chainId, registry, account, alg, commitment, nextRotationHash, secret))

export const REGISTRY = '0x0000000000002128fD14004c9f5EA831e93f2022';
export const CHAIN_ID = 1;
export const ALG_MLDSA44 = 0xd1;
export const MLDSA44_PK_BYTES = 1312;
export const DEADLINE_SECONDS = 3600;
export const ROTATION_DELAY = 7 * 24 * 3600;

const enc = (s) => new TextEncoder().encode(s);

export function makePqCore({ ml_dsa44, keccak_256, sha256, words }) {
  if (!Array.isArray(words) || words.length !== 2048) throw new Error('word list');
  const index = new Map(words.map((w, i) => [w, i]));
  // BIP-39's English words differ in their first four letters, so four are enough (as the PQ ID's phrase reads them too).
  const prefix = new Map(words.map((w, i) => [w.slice(0, 4), i]));
  const wordAt = (w) => index.get(w) ?? (w.length >= 4 ? prefix.get(w.slice(0, 4)) : undefined);
  const split = (text) => String(text || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);

  const hex = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (h) => {
    const s = String(h).replace(/^0x/i, '');
    if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('hex');
    const o = new Uint8Array(s.length / 2);
    for (let i = 0; i < o.length; i++) o[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
    return o;
  };
  const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
  const keccak = (b) => keccak_256(b);
  const word = (v) => {   // one 32-byte ABI word: bigint/number, address hex or 32-byte hex/bytes
    if (v instanceof Uint8Array) { if (v.length !== 32) throw new Error('word'); return v; }
    if (typeof v === 'bigint' || typeof v === 'number') { const o = new Uint8Array(32); let x = BigInt(v); for (let i = 31; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; }
    const b = unhex(v); if (b.length > 32) throw new Error('word'); const o = new Uint8Array(32); o.set(b, 32 - b.length); return o;
  };
  const abi = (...vals) => cat(...vals.map(word));
  const sel = (sig) => keccak(enc(sig)).slice(0, 4);

  const TAG_KEY = keccak(enc('PQRecoveryRegistry/ml-dsa-44/v1'));
  const TAG_SECRET = keccak(enc('PQRecoveryRegistry/secret/v1'));
  const ROTATION_TAG = keccak(enc('PQRecoveryRegistry/rotation/v1'));
  const SEAL_TAG = keccak(enc('PQRecoveryRegistry/seal/v1'));
  const SEL = {
    register: sel('register(uint8,bytes32,bytes32)'),
    registerFor: sel('registerFor(address,uint8,bytes32,bytes32,uint256,bytes)'),
    entryOf: sel('entryOf(address)'),
    seal: sel('seal(bytes32)'),
    sealedAt: sel('sealedAt(bytes32)'),
    rotate: sel('rotate(address,uint8,bytes32,bytes32,bytes32)'),
  };

  const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || '').trim());
  // EIP-55 checksum form, for display and for typed data
  function checksum(a) {
    const s = String(a).toLowerCase().replace(/^0x/, '');
    const h = keccak(enc(s));
    let o = '0x';
    for (let i = 0; i < 40; i++) o += (h[i >> 1] >> (i % 2 ? 0 : 4)) & 8 ? s[i].toUpperCase() : s[i];
    return o;
  }

  // ── phrase ──
  function entropyToPhrase(E) {
    if (!(E instanceof Uint8Array) || E.length !== 32) throw new Error('entropy');
    const cs = sha256(E)[0];
    let bits = '';
    for (const b of E) bits += b.toString(2).padStart(8, '0');
    bits += cs.toString(2).padStart(8, '0');
    const out = [];
    for (let i = 0; i < 24; i++) out.push(words[parseInt(bits.slice(11 * i, 11 * i + 11), 2)]);
    return out;
  }
  // The 32 bytes behind a typed phrase, or null (unknown word, wrong count or a checksum that does not match).
  function phraseToEntropy(text) {
    const ws = split(text);
    if (ws.length !== 24) return null;
    let bits = '';
    for (const w of ws) { const i = wordAt(w); if (i === undefined) return null; bits += i.toString(2).padStart(11, '0'); }
    const E = new Uint8Array(32);
    for (let i = 0; i < 32; i++) E[i] = parseInt(bits.slice(8 * i, 8 * i + 8), 2);
    return parseInt(bits.slice(256), 2) === sha256(E)[0] ? E : null;
  }
  const unknownWords = (text) => split(text).filter((w) => wordAt(w) === undefined);
  // The word a typed one stands for (a whole word or its first four letters), or null.
  const fullWord = (w) => { const i = wordAt(String(w || '').toLowerCase().trim()); return i === undefined ? null : words[i]; };
  function freshEntropy(rng = globalThis.crypto) {
    const E = new Uint8Array(32);
    rng.getRandomValues(E);
    if (E.every((x) => x === 0)) throw new Error('random source');
    return E;
  }

  // ── keys and hashes ──
  function derive({ entropy, account, chainId = CHAIN_ID, registry = REGISTRY, nonce = 0 }) {
    if (!(entropy instanceof Uint8Array) || entropy.length !== 32) throw new Error('entropy');
    if (!isAddress(account)) throw new Error('account');
    const xi = keccak(abi(TAG_KEY, entropy, account));
    const { publicKey } = ml_dsa44.keygen(xi);
    if (publicKey.length !== MLDSA44_PK_BYTES) throw new Error('public key size');
    const commitment = keccak(cat(Uint8Array.of(ALG_MLDSA44), publicKey));
    const secret = keccak(abi(TAG_SECRET, entropy, chainId, account, nonce));
    const rotationHash = unhex(rotationHashOf({ account, secret, chainId, registry }));
    return {
      alg: ALG_MLDSA44,
      publicKey,
      commitment: hex(commitment),
      pqAddress: checksum(hex(commitment.slice(12))),
      secret: hex(secret),
      rotationHash: hex(rotationHash),
    };
  }

  const rotationHashOf = ({ account, secret, chainId = CHAIN_ID, registry = REGISTRY }) =>
    hex(keccak(abi(ROTATION_TAG, chainId, registry, account, secret)));
  const sealOf = ({ account, alg, commitment, nextRotationHash, secret, chainId = CHAIN_ID, registry = REGISTRY }) =>
    hex(keccak(abi(SEAL_TAG, chainId, registry, account, alg, commitment, nextRotationHash, secret)));
  // Everything a key change needs, from the current phrase (`entropy`, which opens the entry at rotation count `nonce`) and the new one.
  function rotation({ entropy, next, account, nonce, chainId = CHAIN_ID, registry = REGISTRY }) {
    const now = derive({ entropy, account, chainId, registry, nonce });
    const to = derive({ entropy: next, account, chainId, registry, nonce: nonce + 1 });
    const r = { account, alg: to.alg, commitment: to.commitment, nextRotationHash: to.rotationHash, secret: now.secret, current: now };
    r.seal = sealOf({ ...r, chainId, registry });
    return r;
  }

  // ── calls ──
  const encRegister = ({ alg, commitment, rotationHash }) => hex(cat(SEL.register, abi(alg, commitment, rotationHash)));
  const encSeal = (seal) => hex(cat(SEL.seal, abi(seal)));
  const encSealedAt = (seal) => hex(cat(SEL.sealedAt, abi(seal)));
  const encRotate = ({ account, alg, commitment, nextRotationHash, secret }) =>
    hex(cat(SEL.rotate, abi(account, alg, commitment, nextRotationHash, secret)));
  function encRegisterFor({ account, alg, commitment, rotationHash, deadline, signature }) {
    const sig = unhex(signature);
    const padded = new Uint8Array(Math.ceil(sig.length / 32) * 32); padded.set(sig);
    return hex(cat(SEL.registerFor, abi(account, alg, commitment, rotationHash, deadline, 6 * 32, sig.length), padded));
  }
  const encEntryOf = (account) => hex(cat(SEL.entryOf, abi(account)));
  function decodeEntry(ret) {
    const b = unhex(ret);
    if (b.length !== 8 * 32) throw new Error('entry');
    const w = (i) => b.slice(32 * i, 32 * i + 32);
    const n = (i) => Number(BigInt(hex(w(i))));
    const e = {
      commitment: hex(w(0)), rotationHash: hex(w(1)), registeredAt: n(2), updatedAt: n(3), nonce: n(4), alg: n(5),
      keyAuthorized: n(6) === 1, contestedAt: n(7),
    };
    e.registered = e.registeredAt !== 0;
    e.permanent = e.registered && /^0x0{64}$/.test(e.rotationHash);
    return e;
  }
  // What kind of account the code at an address is: a plain key, a key with an EIP-7702 delegation, or a contract.
  function codeKind(code) {
    const c = String(code || '0x').toLowerCase();
    if (c === '0x' || c === '0x0') return 'eoa';
    if (c.length === 2 + 46 && c.startsWith('0xef0100')) return '7702';
    return 'contract';
  }
  // EIP-712 message for registerFor, in eth_signTypedData_v4's shape.
  function typedData({ account, alg, commitment, rotationHash, deadline, chainId = CHAIN_ID, registry = REGISTRY }) {
    return {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
        ],
        Register: [
          { name: 'account', type: 'address' }, { name: 'alg', type: 'uint8' }, { name: 'commitment', type: 'bytes32' },
          { name: 'rotationHash', type: 'bytes32' }, { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Register',
      domain: { name: 'PQRecoveryRegistry', version: '1', chainId, verifyingContract: checksum(registry) },
      message: { account: checksum(account), alg, commitment, rotationHash, deadline: String(deadline) },
    };
  }
  // Does a phrase match the entry an account has now? The rotation secret is checked at the entry's current nonce.
  function matches({ entropy, account, entry, chainId = CHAIN_ID, registry = REGISTRY }) {
    const d = derive({ entropy, account, chainId, registry, nonce: entry.nonce });
    const key = entry.alg === ALG_MLDSA44 && d.commitment === entry.commitment.toLowerCase();
    const rotation = !entry.permanent && d.rotationHash === entry.rotationHash.toLowerCase();
    return { key, rotation, derived: d };
  }

  return {
    hex, unhex, checksum, isAddress, entropyToPhrase, phraseToEntropy, unknownWords, fullWord, freshEntropy, derive,
    rotationHashOf, sealOf, rotation, encRegister, encRegisterFor, encEntryOf, encSeal, encSealedAt, encRotate, decodeEntry, codeKind,
    typedData, matches, SEL: Object.fromEntries(Object.entries(SEL).map(([k, v]) => [k, hex(v)])),
  };
}
