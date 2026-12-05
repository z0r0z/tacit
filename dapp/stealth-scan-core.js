// The scan-side stealth math: what a recipient does with a transfer's inputs and outputs to find the payments made to its key (BIP-352 style: the sum of the
// inputs' keys, one shared secret with the wallet key, and each output tried against the commit that secret makes). It lives here, cut out of tacit.js unchanged,
// so the page and the worker that checks transfers off its thread (stealth-scan-worker.js) run the same code: a worker can only clear a transfer the page would.
// The one function that differs from what tacit.js had is recipientScanTxForStealth, which does the same work with two savings that cannot change its answer
// (see there); tests/stealth-scan-core.test.mjs holds it to the original on random transfers.
//
// Deps are the vendored curve and hashes; the three script helpers are the same one-line definitions tacit.js has.
import { secp, sha256, hmac, ripemd160, concatBytes, bytesToHex, hexToBytes } from './vendor/tacit-deps.min.js';

const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = secp.ProjectivePoint.BASE;
const ZERO = secp.ProjectivePoint.ZERO;
const hash160 = b => ripemd160(sha256(b));
const p2wpkhScript = pubkey => concatBytes(new Uint8Array([0x00, 0x14]), hash160(pubkey));
function p2trScript(Q_xonly) {
  return concatBytes(new Uint8Array([0x51, 0x20]), Q_xonly);
}

export function _stealthNetworkTagByte(net) {
  if (net === 'mainnet') return 0x00;
  if (net === 'signet')  return 0x01;
  if (net === 'regtest') return 0x02;
  if (typeof net === 'number') return net & 0xff;
  throw new Error(`unknown network: ${net}`);
}

export function isStealthEligibleKind(kind) {
  return kind === 'p2wpkh' || kind === 'p2tr-keypath';
}

export function aggregateStealthEligibleInputPubkeys(inputs) {
  let acc = ZERO, count = 0;
  for (const inp of inputs) {
    if (!isStealthEligibleKind(inp.kind)) continue;
    if (!inp.pub || inp.pub.length !== 33) continue;
    const Pt = secp.ProjectivePoint.fromHex(bytesToHex(inp.pub));
    acc = acc.add(Pt); count += 1;
  }
  if (count === 0 || acc.equals(ZERO)) return { aggregatePub: null, eligibleCount: 0 };
  return { aggregatePub: acc.toRawBytes(true), eligibleCount: count };
}

export function deriveStealthEcdhSharedSecret({ ourPriv, theirPub }) {
  if (ourPriv.length !== 32) throw new Error('ourPriv must be 32 bytes');
  if (theirPub.length !== 33) throw new Error('theirPub must be 33 bytes compressed');
  const ourPrivBig = BigInt('0x' + bytesToHex(ourPriv));
  const theirPt = secp.ProjectivePoint.fromHex(bytesToHex(theirPub));
  const sharedPt = theirPt.multiply(ourPrivBig);
  const sharedXonly = sharedPt.toRawBytes(true).slice(1);
  return sha256(sharedXonly);
}

// A post-quantum (0x6F) output's shared secret: the curve one bound to the ML-KEM secret its ciphertext carries, so linking the
// one-time address to the recipient needs the recipient's ML-KEM key, not only a break of the curve. `pq` = { kss(32), ct(1088) }.
const STEALTH_PQ_DOMAIN = new TextEncoder().encode('tacit-cxfer-stealth-pq-v1');
export function stealthSharedPq(shared, pq) {
  if (!pq || !(pq.kss instanceof Uint8Array) || pq.kss.length !== 32 || !(pq.ct instanceof Uint8Array) || pq.ct.length !== 1088) throw new Error('pq stealth keying needs a 32-byte secret and its 1088-byte ciphertext');
  return sha256(concatBytes(STEALTH_PQ_DOMAIN, shared, pq.kss, pq.ct));
}

export function deriveStealthBlindingFromShared({ shared, networkTag, domain, txAnchor }) {
  const tag = new Uint8Array([_stealthNetworkTagByte(networkTag) & 0xff]);
  const mac = hmac(sha256, shared, concatBytes(domain, tag, txAnchor));
  const b = BigInt('0x' + bytesToHex(mac)) % SECP_N;
  if (b === 0n) throw new Error('ECDH blinding derived zero (statistically impossible)');
  return b;
}

export function computeStealthCommit({ underlyingPub, blinding }) {
  if (underlyingPub.length !== 33) throw new Error('underlyingPub must be 33 bytes compressed');
  const Pt = secp.ProjectivePoint.fromHex(bytesToHex(underlyingPub));
  const commitPt = Pt.add(G.multiply(blinding));
  if (commitPt.equals(ZERO)) throw new Error('stealth commit equals point at infinity');
  return commitPt.toRawBytes(true);
}

export function computeStealthTweakedSk({ underlyingPriv, blinding }) {
  if (underlyingPriv.length !== 32) throw new Error('underlyingPriv must be 32 bytes');
  const d = BigInt('0x' + bytesToHex(underlyingPriv));
  if (d <= 0n || d >= SECP_N) throw new Error('underlyingPriv scalar out of range');
  const tweaked = (d + blinding) % SECP_N;
  if (tweaked === 0n) throw new Error('tweaked secret derived zero (statistically impossible)');
  let hex = tweaked.toString(16); while (hex.length < 64) hex = '0' + hex;
  return hexToBytes(hex);
}

export function _stealthU32le(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

// The credits a transfer holds for this key: its eligible inputs' keys summed, the shared secret with the wallet key, and each output tried against the commit that secret
// makes for it. Two things differ from the version tacit.js had, neither of which can change what it returns: the wallet's public key is read into a point once, not once for each
// output, and an output whose script is neither a 22-byte p2wpkh nor a 34-byte p2tr is passed over before anything is derived for it, because the comparison below can only
// ever match one of those two.
// `pqOf(v)` (0x6F transfers): undefined for an output with no ML-KEM ciphertext (the curve secret keys it), null for one this key
// cannot decapsulate (it is passed over: it cannot be this key's), or { kss, ct } (the secret is bound to it, stealthSharedPq).
export function recipientScanTxForStealth({
  classifiedInputs, outputs, walletPriv, walletPub, networkTag, domain, txAnchorHead, pqOf = null,
}) {
  const { aggregatePub } = aggregateStealthEligibleInputPubkeys(classifiedInputs);
  if (!aggregatePub) return [];
  let shared;
  try {
    shared = deriveStealthEcdhSharedSecret({ ourPriv: walletPriv, theirPub: aggregatePub });
  } catch { return []; }
  let walletPt = null;
  try { if (walletPub.length === 33) walletPt = secp.ProjectivePoint.fromHex(bytesToHex(walletPub)); } catch { walletPt = null; }
  const credits = [];
  for (let v = 0; v < outputs.length; v++) {
    const out = outputs[v].script;
    const couldBe = (out.length === 22 && out[0] === 0x00 && out[1] === 0x14) || (out.length === 34 && out[0] === 0x51 && out[1] === 0x20);
    if (!couldBe) continue;
    const txAnchor = concatBytes(txAnchorHead, _stealthU32le(v));
    const pq = pqOf ? pqOf(v) : undefined;
    if (pq === null) continue;
    let b;
    try {
      b = deriveStealthBlindingFromShared({ shared: pq ? stealthSharedPq(shared, pq) : shared, networkTag, domain, txAnchor });
    } catch { continue; }
    let commit;
    try {
      if (!walletPt) continue;
      const commitPt = walletPt.add(G.multiply(b));
      if (commitPt.equals(ZERO)) continue;
      commit = commitPt.toRawBytes(true);
    } catch { continue; }
    const wpkh = p2wpkhScript(commit);
    const tr = p2trScript(commit.slice(1));
    let scriptKind = null;
    if (out.length === wpkh.length && out.every((x, i) => x === wpkh[i])) scriptKind = 'p2wpkh';
    else if (out.length === tr.length && out.every((x, i) => x === tr[i])) scriptKind = 'p2tr';
    if (scriptKind) {
      const tweakedSk = computeStealthTweakedSk({ underlyingPriv: walletPriv, blinding: b });
      credits.push({
        voutIndex: v, scriptKind, tweakedSk, commit, blinding: b, senderAggregatePub: aggregatePub,
      });
    }
  }
  return credits;
}
