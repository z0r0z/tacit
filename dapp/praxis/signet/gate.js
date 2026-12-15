// Calls to PraxisLocks, the pool over it and their signet header relay, and what a claim takes from an Esplora API.
// The page and tools/praxis-gate.mjs both use this.

export const SELECTOR = {
  claim: 'cd6847e6', reserve: '432ced04', burn: 'd0f52984', transfer: '79ce9fac', publish: '3831694a',
  locks: 'ed5e8437', advanceTip: 'b09e9e05', tipHeight: '1fd4827a', tip: '2755cd2d', blockHeight: '59a53331',
  initTestnetGenesis: 'adb2360e',
  // PraxisPool
  book: '67cdfcaa', bookedBy: '8a1964b5', deposit: '21690346', redeem: 'b31597ad', poolLocks: 'f557ab03', size: '949d225d',
  totalSupply: '18160ddd', balanceOf: '70a08231', relay: 'b59589d1',
  // the open-listing pool (praxis/DESIGN-open-listing.md): makers share, anyone lists by seed
  share: '8f765dbe', listSeed: 'eb8f70fb', header: '24e3047b', gateValues: '0bacc524', gateDigest: 'ef43d3b5', proofNonce: '003caae5',
  redeemKeyOf: '6fb0e625', seedOf: '6deec857', shareCount: 'e1cbca69', makers: '33f02fa2', makerCount: '471e2414', gateVkey: 'a3d4d7d1',
  outputKeyOf: '256ce221',
  // depth and wait fixed at deploy on PraxisLocks (praxis/sol/src/PraxisLocks.sol), and the pool's booking window and dates
  confirmations: '0438b0a4', delay: '69b41170', reserver: '06198f6a', seenAt: '8a6acff3', note: '9c546a64', advance: 'b5183257',
  bookedAt: '1d3b7b0f', listClose: '68562c50', redeemClose: '87a7bcfa', perDay: '959cf2ac',
  // the pay-first pool (praxis/sol/src/PraxisPool.sol): nothing is booked; a payment names who it mints to
  mintedOn: '64187e92', lastDepositAt: 'fa6c2f21', paymentOf: 'f25a0a89', redeemWait: 'ce4bab0f', shown: '4f2779ac',
  // the pool's canonical token
  token: 'fc0c546a', minter: 'fe6d8124', decimals: '313ce567',
};
export const TOPIC = {
  published: '0xd1d12debf2dfa2d82b1bf79bd9640d925a62fc8a9fb8b27d5561cfb9ae222047',
  reserved: '0x4963513eca575aba66fdcd25f267aae85958fe6fb97e75fa25d783f1a091a221',
  claimed: '0x09dc69381014d61c24bc5578732f8833eb039f947ae62129ecf9d830f25a1d1e',
  burned: '0x40eae64ba84de4e66b25187e5fb099f317db74961a411760355a4ebed5b2810f',
  transferred: '0x7b97c62130aa09acbbcbf7482630e756592496f1759eaf702f469cf64dfb7794',
  shared: '0xbbc0dc57f83c71aa4345481fc693d1248c0a5b4a35b98d1116f30d54b411fea0',
  listed: '0xd04bea82e925bbb9cd0fe060c1fbed6e0be2909eed14c16f212c8467ef77433c',
};
export const CONFIRMATIONS = 1;
// headers in one advanceTip. Each costs Sepolia about 700k gas, where new storage is dear, and one transaction
// gets 16,777,216 (EIP-7825)
const BATCH = 20;
export const BATCH_SIZE = BATCH;

const strip0x = (h) => String(h).replace(/^0x/, '').toLowerCase();
export const reverseHex = (h) => strip0x(h).match(/../g).reverse().join('');

const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const fixed = (h) => {
  const x = strip0x(h);
  if (!/^[0-9a-f]{64}$/.test(x)) throw new Error('expected 32 bytes: ' + h);
  return x;
};
const dynamic = (h) => {
  const x = strip0x(h);
  if (x.length % 2) throw new Error('odd hex');
  return word(x.length / 2) + x.padEnd(Math.ceil(x.length / 64) * 64, '0');
};

// args: ['uint', v] | ['bytes32', h] | ['address', a] | ['bytes', h] | ['bytes32[]', [h]] | ['string', s]
export function encodeCall(selector, args) {
  const head = [], tail = [];
  let offset = 32 * args.length;
  const push = (body) => { head.push(word(offset)); tail.push(body); offset += body.length / 2; };
  for (const [type, v] of args) {
    if (type === 'uint') head.push(word(v));
    else if (type === 'bytes32') head.push(fixed(v));
    else if (type === 'address') head.push(strip0x(v).padStart(64, '0'));
    else if (type === 'bytes') push(dynamic(v));
    else if (type === 'string') push(dynamic([...new TextEncoder().encode(v)].map((b) => b.toString(16).padStart(2, '0')).join('')));
    else if (type === 'bytes32[]') push(word(v.length) + v.map(fixed).join(''));
    else throw new Error('type ' + type);
  }
  return '0x' + selector + head.join('') + tail.join('');
}

export const reserveData = (outputKey) => encodeCall(SELECTOR.reserve, [['bytes32', outputKey]]);
export const burnData = (outputKey, redeemKey) => encodeCall(SELECTOR.burn, [['bytes32', outputKey], ['bytes32', redeemKey]]);
export const advanceData = (headers) => encodeCall(SELECTOR.advanceTip, [['bytes', headers]]);
export const publishData = ({ outputKey, header, shares, uri }) =>
  encodeCall(SELECTOR.publish, [['bytes32', outputKey], ['bytes', header], ['bytes', shares], ['string', uri]]);
/** `abi.encode(bytes32[] path, bytes coinbase, bytes32[] coinbasePath)`: what a claim or a deposit takes as its proof */
export const proofBytes = (c) =>
  encodeCall('', [['bytes32[]', c.proof], ['bytes', c.coinbase], ['bytes32[]', c.coinbaseProof]]).slice(2);
const shown = (selector, c) => encodeCall(selector, [
  ['bytes32', c.outputKey], ['bytes', c.newHeaders], ['bytes', c.headers], ['uint', c.height],
  ['bytes', c.rawTx], ['bytes', proofBytes(c)], ['uint', c.index], ['uint', c.vout],
]);
export const claimData = (c) => shown(SELECTOR.claim, c);
// the pool takes the same proof of a payment
export const depositData = (c) => shown(SELECTOR.deposit, c);
// open listing: a maker's share (an outputKey of 0 leaves the listing to `list`), and the listing anyone may send
export const shareData = ({ seed, point, proof, uri, outputKey = '0'.repeat(64) }) =>
  encodeCall(SELECTOR.share, [['bytes32', seed], ['bytes', point], ['bytes', proof], ['string', uri], ['bytes32', outputKey]]);
export const listSeedData = (seed, outputKey) => encodeCall(SELECTOR.listSeed, [['bytes32', seed], ['bytes32', outputKey]]);
export const headerData = (seed) => encodeCall(SELECTOR.header, [['bytes32', seed]]);
/** the bytes a `bytes` return carries */
export function returnedBytes(result) {
  const x = strip0x(result);
  const at = Number(BigInt('0x' + x.slice(0, 64))) * 2;
  const len = Number(BigInt('0x' + x.slice(at, at + 64))) * 2;
  return x.slice(at + 64, at + 64 + len);
}
// The pool before pay-first booked a lock for an account (book, bookedBy, bookedAt): the Sepolia pool that is live now.
export const bookData = (outputKey) => encodeCall(SELECTOR.book, [['bytes32', outputKey]]);
export const redeemData = (outputKey, redeemKey) => encodeCall(SELECTOR.redeem, [['bytes32', outputKey], ['bytes32', redeemKey]]);

/** the struct `locks(outputKey)` returns */
export function parseLock(result) {
  const w = strip0x(result).match(/.{64}/g);
  const address = (x) => '0x' + x.slice(24);
  return {
    holder: address(w[0]), sats: BigInt('0x' + w[1]), reserver: address(w[2]), deposit: w[3], redeemKey: w[4],
    claimed: BigInt('0x' + w[3]) !== 0n, burned: BigInt('0x' + w[4]) !== 0n,
  };
}

/** a transaction without its witness data, as its txid is taken over */
export function stripWitness(raw) {
  const x = strip0x(raw);
  const byte = (i) => parseInt(x.slice(2 * i, 2 * i + 2), 16);
  if (byte(4) !== 0) return x;
  const varint = (p) => {
    const f = byte(p);
    if (f < 0xfd) return [f, p + 1];
    const width = f === 0xfd ? 2 : 4;
    let v = 0;
    for (let i = width; i > 0; i--) v = v * 256 + byte(p + i);
    return [v, p + 1 + width];
  };
  const start = 6;
  let [inputs, p] = varint(start);
  for (let i = 0; i < inputs; i++) { const [len, q] = varint(p + 36); p = q + len + 4; }
  let [outputs, o] = varint(p);
  for (let i = 0; i < outputs; i++) { const [len, q] = varint(o + 8); o = q + len; }
  return x.slice(0, 8) + x.slice(2 * start, 2 * o) + x.slice(-8);
}

export function esplora(base, fetchImpl = (...a) => fetch(...a)) {
  const text = async (path) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(base + path, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) return (await res.text()).trim();
      if (attempt >= 3 || (res.status !== 429 && res.status < 500)) throw new Error(`${path}: ${res.status}`);
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  };
  const json = async (path) => JSON.parse(await text(path));
  const hashAt = (height) => text(`/block-height/${height}`);
  const header = async (height) => {
    const h = await text(`/block/${await hashAt(height)}/header`);
    if (!/^[0-9a-f]{160}$/.test(h)) throw new Error('bad header at ' + height);
    return h;
  };
  /** the headers of heights from..to, joined */
  const headers = async (from, to) => {
    const out = new Array(Math.max(0, to - from + 1));
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < out.length) { const i = next++; out[i] = await header(from + i); }
    }));
    return out.join('');
  };
  return {
    text, json, hashAt, header, headers,
    tipHeight: async () => Number(await text('/blocks/tip/height')),
    tx: (txid) => json(`/tx/${txid}`),
    rawTx: (txid) => text(`/tx/${txid}/hex`),
    merkleProof: (txid) => json(`/tx/${txid}/merkle-proof`),
    coinbaseTxid: async (height) => text(`/block/${await hashAt(height)}/txid/0`),
    outspend: (txid, vout) => json(`/tx/${txid}/outspend/${vout}`),
    address: (a) => json(`/address/${a}`),
    utxos: (a) => json(`/address/${a}/utxo`),
  };
}

/**
 * BIP350: the address of a taproot output, which a Praxis lock's output key is. The witness v1 program takes the
 * bech32m checksum, which the vendored bech32 encoder does not offer. hrp is 'tb' on signet and 'bc' on mainnet.
 * The key comes as 32 bytes or as their hex, whichever the caller holds.
 */
export const taprootAddress = (hrp, outputKey) => witnessAddress(hrp, 1, outputKey);

/** the address of a 32-byte witness program: version 1 (taproot, bech32m) or 0 (P2WSH, bech32) */
export function witnessAddress(hrp, version, outputKey) {
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const key = outputKey instanceof Uint8Array ? outputKey : fixed(outputKey).match(/../g).map((b) => parseInt(b, 16));
  if (key.length !== 32) throw new Error('expected 32 bytes: ' + outputKey);
  if (version !== 0 && version !== 1) throw new Error('witness version 0 or 1');
  const words = [version];
  let acc = 0, bits = 0;
  for (const byte of key) {
    acc = (acc << 8) | byte;
    for (bits += 8; bits >= 5; bits -= 5) words.push((acc >> (bits - 5)) & 31);
  }
  if (bits) words.push((acc << (5 - bits)) & 31);
  const chars = [...hrp].map((c) => c.charCodeAt(0));
  let c = 1;
  for (const v of [...chars.map((x) => x >> 5), 0, ...chars.map((x) => x & 31), ...words, 0, 0, 0, 0, 0, 0]) {
    const top = c >> 25;
    c = ((c & 0x1ffffff) << 5) ^ v;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >> i) & 1) c ^= g; });
  }
  c ^= version ? 0x2bc830a3 : 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (c >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...words, ...checksum].map((w) => alphabet[w]).join('');
}

/** what claimPlan reads from the header relay. `call(to, data)` is an eth_call. */
export const relayView = (call, relay) => ({
  tipHeight: async () => Number(BigInt(await call(relay, '0x' + SELECTOR.tipHeight))),
  knows: async (hash) => BigInt(await call(relay, encodeCall(SELECTOR.blockHeight, [['bytes32', hash]]))) !== 0n,
});

/** the highest block at or below `from` that the relay holds and the explorer still has on its chain */
export async function sharedHeight({ chain, relay, from }) {
  for (let back = 0; !(await relay.knows(reverseHex(await chain.hashAt(from)))); back++, from--) {
    // as far back as the proof of a payment could still fit one transaction
    if (back >= 2016) throw new Error('the relay and the explorer share no recent block');
  }
  return from;
}

/** the headers of heights above..to, in the batches advanceTip is sent */
export async function headerBatches({ chain, above, to }) {
  const batches = [];
  for (let at = above + 1; at <= to; at += BATCH) batches.push(await chain.headers(at, Math.min(to, at + BATCH - 1)));
  return batches;
}

/**
 * What it takes to claim `outputKey` with the payment `txid`.
 * relay: { tipHeight(): Promise<number>, knows(hashInternal): Promise<boolean> }
 * Returns { wait } while the payment lacks blocks, else { advances: [headers], claim } where each of `advances`
 * is sent first with advanceTip and `claim` is the argument of claimData. `prefix` is the two script bytes before the
 * lock's name: '5120', a taproot lock.
 */
export async function claimPlan({ chain, relay, txid, outputKey, confirmations = CONFIRMATIONS, prefix = '5120' }) {
  const key = fixed(outputKey);
  const tx = await chain.tx(txid);
  // the largest output to the lock: a pool deposit needs one of its size
  const vout = tx.vout.reduce((best, o, i) => (o.scriptpubkey === prefix + key && (best < 0 || o.value > tx.vout[best].value) ? i : best), -1);
  if (vout < 0) throw new Error('this transaction does not pay the lock');
  if (!tx.status.confirmed) return { wait: confirmations + 1 };
  const height = tx.status.block_height;
  const tip = await chain.tipHeight();
  if (tip < height + confirmations) return { wait: height + confirmations - tip };

  const from = await sharedHeight({ chain, relay, from: Math.min(await relay.tipHeight(), tip) });
  const end = Math.max(height + confirmations, from);
  const advances = await headerBatches({ chain, above: from, to: end });

  const proof = await chain.merkleProof(txid);
  if (proof.block_height !== height) throw new Error('the payment moved to another block, try again');
  // the block's coinbase and its path
  const coinbaseTxid = await chain.coinbaseTxid(height);
  const coinbaseProof = await chain.merkleProof(coinbaseTxid);
  if (coinbaseProof.block_height !== height || coinbaseProof.pos !== 0) throw new Error('the payment moved to another block, try again');
  return {
    advances: advances.slice(0, -1),
    // the height of the first header of the first batch, and the batch size: the locks contract notes headers by height
    advancesFrom: from + 1,
    batch: BATCH,
    claim: {
      outputKey: key,
      newHeaders: advances.at(-1) || '',
      headers: await chain.headers(height, end),
      height,
      rawTx: stripWitness(await chain.rawTx(txid)),
      proof: proof.merkle.map(reverseHex),
      coinbase: stripWitness(await chain.rawTx(coinbaseTxid)),
      coinbaseProof: coinbaseProof.merkle.map(reverseHex),
      index: proof.pos,
      vout,
    },
  };
}

// ---- pay-first: the OP_RETURN of a payment names who the pool mints to (praxis/src/pay.rs, PraxisLocks.show) ----

/** the first six bytes of the OP_RETURN's data: "PXMINT" */
export const MINT_TAG = '50584d494e54';

/**
 * The OP_RETURN script of a payment: 6a, a push of 26 bytes (58 with a reference), PXMINT, the 20 bytes of the account
 * that is minted to, and optionally 32 bytes the pool stores for an integrator. Hex in, hex out.
 */
export function mintScript(to, reference) {
  const account = strip0x(to);
  if (!/^[0-9a-f]{40}$/.test(account) || /^0{40}$/.test(account)) throw new Error('the account to mint to is 20 bytes and not zero: ' + to);
  const ref = reference ? fixed(reference) : '';
  return '6a' + (26 + ref.length / 2).toString(16) + MINT_TAG + account + ref;
}

/**
 * Who a payment mints to: the one output of `vout` (an explorer's list, each with `scriptpubkey` hex) that is a mint
 * script. Null when there is none, or two, or a zero account: the pool mints nothing for such a payment.
 */
export function mintOf(vout) {
  const found = [];
  for (const o of vout) {
    const s = String(o.scriptpubkey || '').toLowerCase();
    if ((s.length === 56 || s.length === 120) && s.startsWith('6a') && parseInt(s.slice(2, 4), 16) === s.length / 2 - 2 && s.slice(4, 16) === MINT_TAG) {
      found.push({ to: '0x' + s.slice(16, 56), reference: s.length === 120 ? s.slice(56) : '' });
    }
  }
  if (found.length !== 1 || /^0x0{40}$/.test(found[0].to)) return null;
  return found[0];
}
