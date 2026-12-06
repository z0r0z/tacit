// The receive side of post-quantum stealth exits (ERC-8441 scheme 3, stealth-pq.js), next to scheme 1's (stealth-receive.js). Loaded only where the
// node says it takes scheme 3 exits (pqExits on /state), as it brings ML-KEM-768 with it.
//
//   keys       derived from the wallet's PQ ID root (HMAC-SHA256 under fixed labels of their own), NOT from its Tacit key: that key's public half is published,
//              so keys made from it would fall to a quantum computer. The PQ ID's passkey or 24 words covers them: a spending key, a viewing key, and the
//              64-byte ML-KEM-768 seed (d ‖ z) whose keygen gives the encapsulation key in the meta-address.
//              The tracking key (viewing key ‖ d ‖ z) finds payments; the spending key never leaves the device.
//   meta       spending_pk (33) ‖ viewing_pk (33) ‖ ek (1,184) = 1,250 bytes, registered in ERC-6538 under schemeId 3.
//   scan       the Announcer's scheme 3 logs, in the same bounded ranges as scheme 1 (stealth-receive.js scanAnnouncements).
//   moving on  what a scheme 3 one-time address holds moves like scheme 1's (reshieldStealth for TAC, sweepEthTx for ETH): only its key differs.
import { secp, hmac, sha256, keccak_256 } from './vendor/tacit-deps.min.js';
import { ml_kem768 } from './vendor/tacit-pq.min.js';
import * as SW from './stealth-withdraw.js';
import * as PQ from './stealth-pq.js';
import { scanAnnouncements } from './stealth-receive.js';

const te = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const strip = (h) => String(h).replace(/^0x/, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const N = secp.CURVE.n;
const sel = (sig) => hex(keccak_256(te.encode(sig)).slice(0, 4));

export const PQ_KEY_LABELS = { spend: 'tacit/stealth/v1/pq/spend', view: 'tacit/stealth/v1/pq/view', d: 'tacit/stealth/v1/pq/kem-d', z: 'tacit/stealth/v1/pq/kem-z' };

// The root of a PQ ID (a passkey's PRF output or a 24-word phrase: 32 bytes no published key leads to).
const rootBytes = (root) => {
  const k = typeof root === 'string' ? Uint8Array.from(strip(root).match(/../g) || [], (x) => parseInt(x, 16)) : Uint8Array.from(root || []);
  if (k.length !== 32) throw new Error('stealth: a PQ ID root is 32 bytes');
  return k;
};

/// The scheme 3 keys a wallet receives with: { spendingSk, spendingPk, trackingKey (viewing ‖ d ‖ z), meta (0x + 2,500 hex), st }. They come from the
/// wallet's PQ ID ROOT, never from its Tacit key: the Tacit key's public half is published (it is in every tacit1 address), so keys made from it
/// would fall to the quantum computer these addresses exist for, which could rebuild all of them. The root leads to no published key, so the
/// ML-KEM-768 half stays closed. The same root gives the same keys on every device, and they are unrelated to the scheme 1 keys (those come from the
/// Tacit key) and to the chain's keys (other labels).
export function stealthKeysPq(root) {
  const k = rootBytes(root);
  const scalar = (label) => {
    for (let i = 0; i < 256; i++) {
      const d = BigInt('0x' + hex(hmac(sha256, k, te.encode(i ? `${label}/${i}` : label))));
      if (d > 0n && d < N) return word(d);
    }
    throw new Error('stealth: no key');
  };
  const spendingSk = scalar(PQ_KEY_LABELS.spend), viewingSk = scalar(PQ_KEY_LABELS.view);
  const d = hmac(sha256, k, te.encode(PQ_KEY_LABELS.d)), z = hmac(sha256, k, te.encode(PQ_KEY_LABELS.z));
  k.fill(0);
  const { publicKey: ek } = ml_kem768.keygen(new Uint8Array([...d, ...z]));
  const spendingPk = '0x' + hex(secp.getPublicKey(spendingSk, true));
  const meta = PQ.parsePqMeta('0x' + strip(spendingPk) + hex(secp.getPublicKey(viewingSk, true)) + hex(ek)).meta;
  return { spendingSk: '0x' + spendingSk, spendingPk, trackingKey: '0x' + viewingSk + hex(d) + hex(z), meta, st: 'st:eth:' + meta };
}

const SCANNERS = new WeakMap();
const scannerOf = (keys) => { let sc = SCANNERS.get(keys); if (!sc) { sc = PQ.pqScanner(keys.trackingKey, keys.spendingPk); SCANNERS.set(keys, sc); } return sc; };

/// ERC-6538 registerKeys(3, meta): 1,250 bytes, so it costs more gas than scheme 1's.
export function registerCalldataPq(meta) {
  const m = strip(PQ.parsePqMeta(meta).meta);
  return '0x' + sel('registerKeys(uint256,bytes)') + word(PQ.PQ_SCHEME_ID) + word(64) + word(m.length / 2) + m.padEnd(Math.ceil(m.length / 64) * 64, '0');
}

/// Whether `address` has `meta` registered under scheme 3: 'same', 'other' or 'none'.
export async function registrationPq(address, meta, rpcCall) {
  const now = await PQ.pqMetaOf(address, rpcCall);
  return !now ? 'none' : now.toLowerCase() === PQ.parsePqMeta(meta).meta.toLowerCase() ? 'same' : 'other';
}

/// The Announcer filter for scheme 3 over [from, to].
export const announceFilterPq = (from, to) => ({ ...SW.announceFilter(from, to), topics: [SW.T_ANNOUNCE, PQ.PQ_SCHEME_TOPIC] });

/// Scheme 3 logs → the payments these keys open, each with tx, block and scheme: 3 (and its one-time key only when `withKeys`).
export function scanLogsPq(logs, keys, { token = null, withKeys = false } = {}) {
  const sc = scannerOf(keys), out = [];
  for (const l of logs || []) {
    for (const h of PQ.scanStealthPq([l], sc, withKeys ? keys.spendingSk : null)) {
      if (token && String(h.token || '').toLowerCase() !== String(token).toLowerCase()) continue;
      out.push({ ...h, scheme: 3, tx: l.transactionHash ?? null, block: l.blockNumber != null ? Number(BigInt(l.blockNumber)) : null });
    }
  }
  return out;
}

/// The scheme 3 payments to `keys` announced in [from, to], read as stealth-receive.js scanAnnouncements reads scheme 1's (same options, same answer).
export function scanAnnouncementsPq({ keys, token = null, ...o }) {
  return scanAnnouncements({ ...o, keys, filter: announceFilterPq, scan: (logs) => scanLogsPq(logs, keys, { token }) });
}

/// The one-time private key of a scheme 3 payment found earlier, from what is kept of it (its ephemeral key, view tag and address): the page keeps no
/// private key and derives this again when one is needed. Throws if these keys do not open that address.
export function oneTimeKeyPq(keys, { ephemeralPublicKey, viewTag, stealthAddress }) {
  const m = PQ.openPq(scannerOf(keys), { stealthAddress, ephemeralPublicKey, metadata: viewTag });
  if (!m) throw new Error('stealth: these keys do not open that address');
  return PQ.pqStealthKey(keys.spendingSk, m.ss);
}
