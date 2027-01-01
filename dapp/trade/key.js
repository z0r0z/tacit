// The Tacit key of a page: opened in any of the ways key-ways.js has, held in memory and kept for this tab (tab-key.js). What is stored is the public record of
// how it was opened, which every page that opens a Tacit key reads (tacit-wallet-known.js), so a visitor is offered the wallet they already use.
import { secp, sha256, keccak_256, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { prfBytesToScalar } from '/prf-wallet.js';
import { knownWallets } from '/tacit-wallet-known.js?cb=498aaae3';
import { makeEvmWallet } from '/evm-wallet.js?cb=ea13b67f';
import { makeKeyWays, publicPart } from '/key-ways.js?cb=084adf00';
import { wcKept } from '/walletconnect.js?cb=dc58f42a';
import { signInSheet, pickWalletSheet, offerApps, Cancelled } from '/trade/sign-in.js?cb=7a308a93';
import { tabKeyRead, tabKeyWrite, tabKeyClear, tabKeyLock, tabKeyWatch, onTabKey } from '/tab-key.js?cb=72e0208a';

const RECORD = 'tacit-trade-id-v1';                                           // how the market pages last opened a key: public data only

const lc = (s) => String(s || '').toLowerCase();

// `moved(text)`: the wallet that opened the key has moved to another account or locked, and `text` says so. The page locks the key in full (what it
// holds besides the session goes with it) and says it; a page that gives no `moved` has the session lock.
// `busy()`: true while the page is in the middle of an action; a key is not locked for lack of use while it is.
// `record`: where a page that keeps its own writes how it last opened a key (tacit-wallet-known.js).
// `load()`: what has to be there before the page takes a key, waited for once the wallet has answered and before the key is opened.
export function makeKeySession({ moved = null, busy = null, record = RECORD, load = null } = {}) {
  const evm = makeEvmWallet({ secp, sha256, keccak256: keccak_256, bytesToHex, hexToBytes, prfBytesToScalar, netName: 'mainnet' });
  const ways = makeKeyWays({ evm });
  let priv = null, key = null;
  const listeners = new Set(), emit = () => listeners.forEach((f) => { try { f(); } catch { /* a listener must not break the session */ } });
  const pubOf = (hex) => bytesToHex(secp.getPublicKey(hexToBytes(hex), true));

  function set(k) {
    const pubHex = lc(k.pubHex || pubOf(k.priv)).replace(/^0x/, '');
    if (pubOf(k.priv) !== pubHex) throw new Error('That wallet opened a different key than expected. Nothing was changed.');
    priv = k.priv; key = { ...publicPart(k), pubHex };
    // a key typed in leaves no record: the wallet this browser opens by itself stays the one it offers
    if (k.mode !== 'key') { try { localStorage.setItem(record, JSON.stringify(key)); } catch { /* storage is a convenience */ } }
    tabKeyWrite({ ...k, pubHex });
    emit();
    return key;
  }
  // open.eth(known, options), and the same for each way in key-ways.js: each resolves to the public record of the key it opened
  const open = Object.fromEntries(Object.entries(ways).map(([way, run]) => [way, async (known, options) => {
    const k = await run(known, options);
    await load?.();
    if (options?.signal?.aborted) throw new Cancelled();
    return set(k);
  }]));
  const ids = () => knownWallets(record);
  const lockFor = (why) => { if (moved) moved(why); else { priv = null; key = null; emit(); } };
  // The wallet that opened a key is the proof of it: when that wallet moves to another account, or locks, the key is locked too, as on every other
  // page of the site.
  addEventListener('tacit:evm-accounts', (e) => {
    if (key?.mode !== 'eth') return;
    const shown = (e.detail?.accounts || []).map(lc), a = shown[0];
    if (shown.includes(lc(key.address))) return;                         // the wallet still shows the site the account that opened the key, whichever it has in front
    tabKeyClear();
    lockFor(`Your wallet ${a ? 'switched accounts' : 'locked'}, so the Tacit key opened with it was locked. Open it again to continue.`);
  });
  // an open key is locked after IDLE with no use of the site, or by Lock in another tab (tab-key.js)
  tabKeyWatch({ busy, onIdle: (why) => { if (key) lockFor(why); } });
  // The key this tab opened on another page of the site, or another tab has open (tab-key.js), opened with no sign-in: one that needs no wallet at
  // once, an Ethereum wallet's once that wallet answers, without a prompt, as the account that opened it. Another account lets it go; a wallet
  // that does not answer yet (still starting, or locked) opens nothing, and is asked again when it is ready.
  let adopting = null;
  const adopt = () => (adopting ||= (async () => {
    const kept = key ? null : tabKeyRead();
    if (!kept) return;
    if (kept.mode === 'eth') {
      const c = await evm.holding({ expect: kept.address });
      if (!c || key || tabKeyRead()?.priv !== kept.priv) return;       // (locked, or another opened, while the wallet was asked)
      if ('0x' + lc(c.address) !== lc(kept.address)) { tabKeyClear(); return; }
    }
    try { set(kept); } catch { tabKeyClear(); }
  })().catch(() => { }).finally(() => { adopting = null; }));
  const restored = adopt();
  // a wallet app paired here holds the key of a page that does not offer wallet apps itself too: offered once the page has had its say
  if (wcKept()) setTimeout(offerApps, 0);
  onTabKey(adopt);
  evm.onLate(adopt);
  return {
    open, evm,
    get unlocked() { return !!(key && priv); }, get key() { return key; },
    // A fresh copy each time, as the front page's walletPriv: whatever takes it may wipe it.
    priv() { if (!priv) throw Object.assign(new Error('Your Tacit key was locked, so this stopped. Open it again to continue.'), { said: true }); return hexToBytes(priv); },
    known: () => ids().primary, other: () => ids().other,
    // the Ethereum wallet the key was opened with (null for a key opened another way): a page's last-resort node for reads
    walletProvider: () => (key && key.mode === 'eth' ? evm.provider() : null),
    // settles once the key this tab already held has been opened again, or let go: at once unless an Ethereum wallet has to answer first
    ready: () => restored,
    // `here`: this tab only. Otherwise the site's other tabs lock too, unless this key was already let go (its wallet moved, or it sat idle).
    lock({ here = false } = {}) { priv = null; key = null; if (here) tabKeyClear(); else tabKeyLock(); emit(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

// The sheets that open the key, from sign-in.js: the same on every page, and the front page's.
export { signInSheet, pickWalletSheet, Cancelled };
