// Opens a Tacit key with a Bitcoin wallet. The wallet signs the identity message and the key is the hash of its signature: the same key tacit.js opens with that
// wallet (btcWallet there), without loading tacit.js. Each wallet is asked through the object it puts in the page.
//
//   btcWallets()                                            -> the Bitcoin wallets in this browser: [{ id, name, logo, icon }]
//   openWithBtc({ known, wallet, pick, records, kept, signal, onStep }) -> { mode: 'btc', priv, pubHex, address, btc }
//   btcSender(btc)                                          -> the account as tacit.js's extWallet keeps it
//   payWithBtc({ to, sats, btc, pick })                     -> { txid, address, name }: a payment from a Bitcoin wallet, in one prompt of its own
//   btcPayer(btc)                                           -> the wallet that would pay, where there is only one it could be
//
// `known` is the public record of a wallet this browser opened before: it signs once, and only the key it opened then is accepted. A wallet pressed by its own name is
// held to the keys this browser has a record of for its account (`records(address)`, tacit-wallet-known.js). One that is new here signs twice and both signatures
// must match, since a wallet that signs differently each time could not open the key again; an account that has a key saved for it here (`kept(address)`) opens that.
import { secp, sha256, ripemd160, bech32, base58, bytesToHex } from './vendor/tacit-deps.min.js';
import { prfBytesToScalar } from './prf-wallet.js';
import { identityMessage } from './identity-message.js';

const UNISAT = 'unisat', XVERSE = 'XverseProviders.BitcoinProvider', LEATHER = 'LeatherProvider';
const LAST = 'sats-connect_defaultProvider';      // the wallet the sats-connect bundle used last in this browser
const AGAIN_MS = 500;                             // between two requests: a wallet's popup takes a moment to close

const lc = (s) => String(s || '').toLowerCase();
const short = (a) => (a && a.length > 18 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a || '');
const isPub = (h) => /^0[23][0-9a-f]{64}$/.test(lc(h));
const stored = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const at = (id) => { try { return String(id).split('.').reduce((o, k) => o?.[k], window) || null; } catch { return null; } };

// ── the wallets ──
// UniSat's own name in the page first: other wallets answer to `window.unisat` too.
const providerOf = (id) => (id === UNISAT ? [window.unisat_wallet, window.unisat].find((p) => typeof p?.signMessage === 'function') || null
  : id === XVERSE ? at(XVERSE) || window.BitcoinProvider || null : at(id));

export function btcWallets() {
  const out = [], seen = new Set();
  const add = (id, name, more) => { const p = providerOf(id); if (p && !seen.has(p)) { seen.add(p); out.push({ id, name, ...more }); } };
  add(UNISAT, 'UniSat', { logo: 'unisat' });
  add(XVERSE, 'Xverse', { logo: 'xverse' });
  add(LEATHER, 'Leather', { logo: 'leather' });
  // any other wallet that lists itself the way these do
  for (const w of Array.isArray(window.btc_providers) ? window.btc_providers : []) {
    if (typeof w?.id === 'string' && typeof at(w.id)?.request === 'function') add(w.id, String(w.name || 'Bitcoin wallet').slice(0, 32), /^data:image\//.test(w.icon || '') ? { icon: w.icon } : {});
  }
  return out;
}
const NAMED = new Set([UNISAT, XVERSE, LEATHER]);

async function choose(known, id, pick) {
  const here = btcWallets(), b = known?.btc, by = (x) => here.find((w) => w.id === x);
  const use = (w) => ({ ...w, provider: providerOf(w.id) });
  const missing = (name) => say(`${name} isn’t in this browser. Install it, or open your Tacit wallet another way.`);
  if (id) { if (by(id)) return use(by(id)); throw missing({ [UNISAT]: 'UniSat', [XVERSE]: 'Xverse', [LEATHER]: 'Leather' }[id] || 'That wallet'); }
  if (!here.length) throw say('No Bitcoin wallet found in this browser. Install Xverse, Leather or UniSat, or use a passkey.');
  if (b?.provider === 'unisat') { if (by(UNISAT)) return use(by(UNISAT)); throw missing('UniSat'); }
  if (b?.provider === 'sats-connect') {
    let id = b.providerId;
    if (!id) {                                     // a record that does not name its wallet: the one with that account in front, or the one used last
      const has = (await Promise.all(here.filter((w) => NAMED.has(w.id)).map(async (w) => (await account(use(w), { quiet: true }).catch(() => null))?.address === known.address && w.id))).filter(Boolean);
      id = has.length && !has.includes(stored(LAST)) ? has[0] : stored(LAST);
    }
    if (by(id)) return use(by(id));
  }
  if (here.length === 1) return use(here[0]);
  const got = pick ? await pick(here) : stored(LAST);
  if (pick && !got) throw cancelled();
  return use(by(got) || here[0]);
}

// ── what a wallet answers ──
const cancelled = () => Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, unlockCancelled: true });
const say = (words, more) => Object.assign(new Error(words), { said: true, ...more });
const stopped = (signal) => { if (signal?.aborted) throw cancelled(); };

// A refusal in words a person can act on. A wallet rejects with an error, or with its whole answer ({ error: { code, message } }).
function trouble(e, name) {
  if (e?.said || e?.unlockCancelled) return e;
  const o = e?.error && typeof e.error === 'object' ? e.error : e, code = Number(o?.code);
  const text = String((typeof o === 'string' ? o : o?.message) || '').replace(/\s+/g, ' ').trim();
  if (/pending|already (processing|open)/i.test(text)) return say('Your wallet already has a request open. Answer it there, then try again.');
  if (code === 4001 || /reject|declin|cancel|user denied|closed the/i.test(text)) return cancelled();
  if (code === -32002 || code === 4100 || code === 16 || /access denied|not connected|unauthori[sz]ed|no longer available/i.test(text)) return say(`${name} isn’t connected to this page. Connect it, then try again.`, { away: true });
  if (code === -32601 || code === -32602 || code === -32001 || /not supported|unsupported|not support|unknown method|invalid param/i.test(text)) return say(`${name} can’t sign in here. Update it, or use another wallet.`, { unsupported: true });
  return say(text && text.length < 160 ? `${name}: ${text}` : `${name} did not answer as expected. Try again.`);
}
async function ask(w, method, params) {
  let r;
  try { r = await w.provider.request(method, params); } catch (e) { throw trouble(e, w.name); }
  if (!r || r.error || r.status === 'error') throw trouble(r || {}, w.name);
  return r.result ?? null;
}
const call = async (w, run) => { try { return await run(); } catch (e) { throw trouble(e, w.name); } };

// ── the account ──
// The one of an answer's addresses that signs in: the payment address (Xverse), or the native segwit one (Leather).
function signer(answer) {
  const all = (Array.isArray(answer) ? answer : answer?.addresses || answer?.addressses || []).filter((a) => typeof a?.address === 'string' && (!a.symbol || a.symbol === 'BTC'));
  const a = all.find((x) => x.purpose === 'payment') || all.find((x) => x.type === 'p2wpkh' || x.addressType === 'p2wpkh');
  return a ? { address: a.address, pubkey: a.publicKey || null } : null;
}
// `quiet`: only what the wallet says without showing anything, null when that is nothing.
async function account(w, { quiet = false } = {}) {
  const p = w.provider;
  if (w.id === UNISAT) {
    const a = (await call(w, () => p.getAccounts()).catch(() => []))?.[0] || (quiet ? null : (await call(w, () => p.requestAccounts()))?.[0]);
    if (!a) { if (quiet) return null; throw say('UniSat shared no account. Unlock it, then try again.'); }
    return { address: a, pubkey: await Promise.resolve(p.getPublicKey?.()).catch(() => null) || null };
  }
  if (w.id === LEATHER) {
    if (quiet) return null;                       // Leather's read of the account is its connect prompt
    const a = signer(await ask(w, 'getAddresses'));
    if (!a) throw say('That Leather account has no native segwit address to sign in with. Choose another account in Leather.');
    return a;
  }
  const now = signer(await ask(w, 'wallet_getAccount', null).catch(() => null));
  if (now || quiet) return now;
  const want = ['payment', 'ordinals'], message = 'Sign in to Tacit with this account.';
  const a = signer(await ask(w, 'getAccounts', { purposes: want, message }).catch((e) => { if (e.unsupported) return ask(w, 'wallet_connect', { addresses: want, message }); throw e; }));
  if (!a) throw say(`${w.name} shared no Bitcoin payment address. Choose another account in it.`);
  return a;
}
// The wallet is on another account than the one this Tacit wallet was opened with. With a cancel to hand, UniSat is waited for: it says when its account changes.
function switched(w, want, have, { signal, onStep }) {
  const p = w.provider;
  if (w.id !== UNISAT || !signal || typeof p.on !== 'function') throw say(`Switch ${w.name} to ${short(want)}, the account this Tacit wallet was opened with, then try again.`);
  onStep?.('switch', { want, have });
  return new Promise((ok, no) => {
    const end = (settle, v) => { p.removeListener?.('accountsChanged', heard); signal.removeEventListener('abort', stop); settle(v); };
    const heard = (a) => { if (a?.[0] === want) end(ok, { address: want, pubkey: null }); };
    const stop = () => end(no, cancelled());
    p.on('accountsChanged', heard);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) return stop();
    p.getAccounts().then(heard, () => {});
  });
}

// ── the signature ──
async function sign(w, acct, text, kind, signal) {
  stopped(signal);
  let b64;
  if (w.id === UNISAT) {
    // UniSat signs with whichever account it has in front
    const now = (await call(w, () => w.provider.getAccounts()).catch(() => []))?.[0];
    if (now !== acct.address) throw say(now ? `UniSat is on ${short(now)}, not ${short(acct.address)}. Switch it to ${short(acct.address)}, then try again. Nothing was signed.` : 'Unlock UniSat, then try again. Nothing was signed.');
    b64 = await call(w, () => w.provider.signMessage(text, kind === 'bip322' ? 'bip322-simple' : 'ecdsa'));
  } else {
    const r = await ask(w, 'signMessage', w.id === LEATHER ? { message: text, paymentType: 'p2wpkh', network: 'mainnet' } : { address: acct.address, message: text, protocol: kind === 'ecdsa' ? 'ECDSA' : 'BIP322' });
    if (r?.address && r.address !== acct.address) throw elsewhere(w, acct);
    b64 = r?.signature;
  }
  stopped(signal);
  let sig = null;
  try { sig = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); } catch { /* said below */ }
  if (!sig?.length || typeof b64 !== 'string') throw say(`${w.name} returned no signature. Try again.`);
  return sig;
}
const elsewhere = (w, acct) => say(`${w.name} signed with another account than ${short(acct.address)}, so nothing was opened. Switch it to that account, then try again.`);

// The public key behind a signature: recovered from a message signature, or read from the witness of a BIP-322 one. Null where the signature shows none (taproot).
const MAGIC = new TextEncoder().encode('\x18Bitcoin Signed Message:\n');
function signedBy(sig, text) {
  try {
    if (sig.length === 65 && sig[0] >= 27 && sig[0] <= 42) {
      const t = new TextEncoder().encode(text), head = t.length < 253 ? [t.length] : [253, t.length & 255, t.length >> 8];
      return secp.Signature.fromCompact(sig.slice(1)).addRecoveryBit((sig[0] - 27) & 3).recoverPublicKey(sha256(sha256(Uint8Array.of(...MAGIC, ...head, ...t)))).toRawBytes(true);
    }
    if (sig[0] === 2 && sig[2 + sig[1]] === 33 && sig.length === 2 + sig[1] + 34) return sig.slice(3 + sig[1]);
  } catch { /* not a form that shows its key */ }
  return null;
}
const base58check = (version, body) => { const p = Uint8Array.of(version, ...body); return base58.encode(Uint8Array.of(...p, ...sha256(sha256(p)).slice(0, 4))); };
function owns(pub, { address, pubkey }) {
  if (pubkey && lc(pubkey).slice(-64) === bytesToHex(pub).slice(2)) return true;      // (33 bytes, or the 32 of a taproot key)
  const h = ripemd160(sha256(pub));
  return [bech32.encode('bc', [0, ...bech32.toWords(h)]), base58check(5, ripemd160(sha256(Uint8Array.of(0, 20, ...h)))), base58check(0, h)].some((a) => a === address || a === lc(address));
}
function checkSigner(w, sig, text, acct) {
  const pub = signedBy(sig, text);
  if (pub ? owns(pub, acct) || (/^bc1p/i.test(acct.address) && !acct.pubkey) : NAMED.has(w.id)) return;
  throw pub ? elsewhere(w, acct) : say(`${w.name}’s signature does not show which account signed, so it can’t open a Tacit wallet. Use another wallet.`);
}

const keyOf = (sig) => { const priv = prfBytesToScalar(sha256(sig)); return { priv, pubHex: bytesToHex(secp.getPublicKey(priv, true)) }; };
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return !d; };

export async function openWithBtc({ known = null, wallet = null, pick = null, records = () => [], kept = () => false, signal, onStep } = {}) {
  const text = identityMessage({ netName: 'mainnet' });
  const w = await choose(known, wallet, pick), want = known?.address || null;
  stopped(signal);
  onStep?.('account');
  let acct = await account(w, { quiet: true });
  // Leather names the account in what it signs, so one opened before signs without connecting again
  const direct = !acct && want && w.id === LEATHER;
  if (direct) acct = { address: want, pubkey: known.btc?.btcPubkey || null };
  stopped(signal);
  const connect = async () => { onStep?.('connect'); const a = await account(w); stopped(signal); return a; };
  if (!acct) acct = await connect();
  if (want && acct.address !== want) acct = await switched(w, want, acct.address, { signal, onStep });
  if (!/^(bc1|[13])/i.test(acct.address)) throw say(`${w.name} is on a test network. Switch it to mainnet, then try again.`);

  const record = (tacitPubkey, kind, was = null) => {
    const sats = w.id !== UNISAT || was?.provider === 'sats-connect';
    return { address: acct.address, provider: sats ? 'sats-connect' : 'unisat', ...(sats ? { providerId: w.id } : {}), btcPubkey: acct.pubkey || was?.btcPubkey || null, tacitPubkey, kind };
  };
  const done = ({ priv, pubHex }, kind, was) => {
    if (w.id === XVERSE) { try { localStorage.setItem(LAST, XVERSE); } catch { /* storage is a convenience */ } }
    const hex = bytesToHex(priv); priv.fill(0);
    return { mode: 'btc', priv: hex, pubHex, address: acct.address, btc: record(pubHex, kind, was) };
  };
  const kinds = w.id === LEATHER ? ['bip322'] : ['ecdsa', 'bip322'];

  // opened before: one signature, which has to give a key it gave then
  const own = known?.btc?.address === acct.address && isPub(known.btc.tacitPubkey) ? known.btc : null, pub = lc(known?.pubHex);
  const before = own ? [own] : isPub(pub) ? [records(acct.address).find((r) => r.tacitPubkey === pub) || { tacitPubkey: pub }] : records(acct.address);
  if (before.length) {
    onStep?.('sign');
    // The form each was signed in, where its record says: through sats-connect, UniSat signs a segwit or taproot account by BIP-322 whatever it was asked for.
    const forms = before.map((r) => (w.id === UNISAT && r.provider === 'sats-connect' && /^bc1/i.test(acct.address) ? 'bip322' : r.kind || null));
    const order = [...new Set([...forms.filter(Boolean), ...kinds])];
    for (const [i, kind] of order.entries()) {
      let sig;
      try {
        sig = await sign(w, acct, text, kind, signal).catch(async (e) => {
          if (!direct || !e.away) throw e;
          acct = await connect();
          if (acct.address !== want) throw say(`Choose ${short(want)} in ${w.name}, the account this Tacit wallet was opened with, then try again.`);
          onStep?.('sign');
          return sign(w, acct, text, kind, signal);
        });
      } catch (e) { if (e.unsupported && i + 1 < order.length) continue; throw e; }
      const k = keyOf(sig), was = before.find((r) => lc(r.tacitPubkey) === k.pubHex); sig.fill(0);
      if (was) return done(k, was.kind || kind, was);
      k.priv.fill(0);
      if (!forms.includes(null) && !order.slice(i + 1).some((x) => forms.includes(x))) break;      // every form they were signed in was tried
    }
    if (!before.some((r) => r.netUnverified)) throw say(`${w.name} signed differently from when this Tacit wallet was made, so nothing was opened. Your funds are safe. Use the same wallet app and account as before.`, { recover: true });
  }
  if (!known && kept(acct.address)) throw say('This browser has a Tacit key saved for that account. Open it with its passphrase.', { _btcKept: true, sender: btcSender(record(null)) });

  // new here: two signatures, which have to match
  onStep?.('sign', { of: 2 });
  let kind = kinds[0], first;
  try { first = await sign(w, acct, text, kind, signal); } catch (e) {
    if (!e.unsupported || kinds.length < 2) throw e;
    first = await sign(w, acct, text, kind = 'bip322', signal);
  }
  checkSigner(w, first, text, acct);
  onStep?.('confirm', { of: 2 });
  await new Promise((r) => { setTimeout(r, AGAIN_MS); });
  const second = await sign(w, acct, text, kind, signal), match = same(first, second);
  second.fill(0);
  if (!match) { first.fill(0); throw say('This Bitcoin wallet signs differently each time, so it can’t open a Tacit wallet. Use a passkey or an Ethereum wallet.', { _btcNonDeterministic: true, sender: btcSender(record(null)) }); }
  const k = keyOf(first); first.fill(0);
  return done(k, kind);
}

const payerId = (btc) => (btc?.provider === 'unisat' ? UNISAT : btc ? btc.providerId || stored(LAST) : null);
export function btcPayer(btc = null) {
  const here = btcWallets(), id = payerId(btc);
  return here.find((w) => w.id === id) || (here.length === 1 ? here[0] : null);
}

// The wallet picks its own coins and does not know Tacit: one with a coin that may carry a Tacit note is not asked at all, and a read that could not be made in full
// asks nothing either (trade/ext-notes.js).
async function plainCoins(from) {
  let r;
  try { r = await (await import('/trade/ext-notes.js?cb=94ecc6ff')).notesAt(from); } catch (cause) {
    throw say('The coins of your Bitcoin wallet could not be checked for TAC just now, so nothing was sent. Try again in a moment.', { scanFailed: true, cause });
  }
  if (r.carriers.length) throw say('Your Bitcoin wallet holds TAC on some of its coins. Sending from it now could spend them as plain sats and lose the TAC, so nothing was sent.', { carriers: r.carriers.length, from });
}

// `btc` is the record of the Bitcoin wallet that opened the key: it pays while it is here, else the one `pick` chooses.
// `look(address)` sees the account that is about to pay, before the wallet is asked; what it throws stops the payment.
export async function payWithBtc({ to, sats, btc = null, pick = null, look = plainCoins } = {}) {
  const n = Number(sats);
  if (!/^(bc1|[13])[a-z0-9]{20,}$/i.test(String(to || '')) || !Number.isSafeInteger(n) || n <= 0) throw say('There is nothing to send.');
  const w = await choose(null, btcPayer(btc)?.id || null, pick), leather = w.id === LEATHER;
  const mainnet = (a) => { if (!/^(bc1|[13])/i.test(a.address)) throw say(`${w.name} is on a test network. Switch it to mainnet, then try again.`); return a; };
  const send = async () => {
    if (w.id === UNISAT) return call(w, () => w.provider.sendBitcoin(to, n));
    const r = await ask(w, 'sendTransfer', { recipients: [{ address: to, amount: leather ? String(n) : n }], ...(leather ? { network: 'mainnet' } : {}) });
    return r?.txid;
  };
  // A wallet pays from the account it has in front, so the one looked at has to be in front still. Leather tells only by its connect prompt, which comes first.
  const from = mainnet(await account(w, { quiet: true }) || await account(w));
  await look(from.address);
  const now = leather ? from : await account(w, { quiet: true });
  if (now ? now.address !== from.address : w.id === UNISAT) throw say(`${w.name} is on another account than the one whose coins were checked. Nothing was sent. Try again.`);
  const txid = await send();
  if (!/^[0-9a-f]{64}$/i.test(String(txid || ''))) throw say(`${w.name} did not say what it sent. Check its activity before you send again.`);
  return { txid: String(txid).toLowerCase(), address: from.address, name: w.name };
}

export const btcSender = (btc) => (btc?.address ? { provider: btc.provider, ...(btc.providerId ? { providerId: btc.providerId } : {}), address: btc.address, pubkey: btc.btcPubkey || null, network: 'mainnet' } : null);
