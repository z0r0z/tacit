// A Tacit key kept in this browser under a passphrase, in the form tacit.js keeps it: AES-GCM under a PBKDF2 key, in localStorage. One is the browser's own; each
// of the others was made for one Bitcoin account (`address`), which funds it.
//
//   savedKey(address)               -> { pubHex, address } of the key kept there, or null
//   savedKeys()                     -> every one kept here, the browser's own first
//   openSaved(address, passphrase)  -> { priv, pubHex }; rejects with { wrong: true } when the passphrase does not open it
import { secp, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';

const ROUNDS = 600_000, MOST = 5_000_000, LEAST = 100_000;
const slot = (address) => `tacit-wallet-v1:mainnet${address ? `:by:${String(address).toLowerCase()}` : ''}`;
const read = (address) => { try { return localStorage.getItem(slot(address)); } catch { return null; } };
const parse = (raw) => { try { const b = JSON.parse(raw); return b?.v === 1 && b.kdf === 'pbkdf2' && b.ct ? b : null; } catch { return null; } };
const roundsOf = (b) => (Number.isInteger(b.iter) && b.iter >= LEAST ? Math.min(b.iter, MOST) : ROUNDS);
const said = (words, more) => Object.assign(new Error(words), { said: true, ...more });

async function cipher(passphrase, salt, iterations, use) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, use);
}

export function savedKey(address = null) {
  const pub = String(parse(read(address))?.pub || '').toLowerCase();
  return /^0[23][0-9a-f]{64}$/.test(pub) ? { pubHex: pub, address: address || null } : null;
}

export function savedKeys() {
  const by = `${slot()}:by:`, at = [null];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(by)) at.push(k.slice(by.length)); } } catch { /* storage is off */ }
  return at.map((address) => savedKey(address)).filter(Boolean);
}

export async function openSaved(address, passphrase) {
  const raw = read(address), blob = parse(raw);
  if (!blob) throw said('No Tacit key is saved in this browser.');
  let key;
  try {
    const aes = await cipher(passphrase, hexToBytes(blob.salt), roundsOf(blob), ['decrypt']);
    key = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: hexToBytes(blob.iv) }, aes, hexToBytes(blob.ct)));
  } catch { throw said('That passphrase did not open your key. Check it and try again.', { wrong: true }); }
  if (key.length !== 32) { key.fill(0); throw said('The key saved in this browser is damaged. Open your wallet from your own copy of the key.'); }
  const priv = bytesToHex(key), pubHex = bytesToHex(secp.getPublicKey(key, true));
  key.fill(0);
  if (roundsOf(blob) < ROUNDS) strengthen(address, raw, priv, pubHex, passphrase).catch(() => { });
  return { priv, pubHex };
}

// A key kept under fewer rounds is kept again under today's. The new copy is opened before it takes the old one's place, and only where the old one still is.
async function strengthen(address, raw, priv, pub, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await cipher(passphrase, salt, ROUNDS, ['encrypt', 'decrypt']);
  const key = hexToBytes(priv), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, key));
  const back = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, ct)), same = bytesToHex(back) === priv;
  key.fill(0); back.fill(0);
  if (same && read(address) === raw) localStorage.setItem(slot(address), JSON.stringify({ v: 1, kdf: 'pbkdf2', iter: ROUNDS, salt: bytesToHex(salt), iv: bytesToHex(iv), ct: bytesToHex(ct), pub }));
}
