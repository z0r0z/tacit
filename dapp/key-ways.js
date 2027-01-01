// The ways into a Tacit wallet, for every page that opens one: an Ethereum wallet, a Bitcoin wallet, a passkey, a key saved in this browser, a key typed in. None of
// them needs tacit.js. Each resolves to the key it opened and the public record of how:
//
//   { mode, priv, pubHex, address?, label?, credentialId?, btc?, ext? }
//
// The page keeps it: in memory and for its tab (tab-key.js), and the record (`publicPart`) in its own storage, so the next visit offers the same wallet.
//
// `known` is the record of a wallet this browser opened before: only the key it opened then is accepted. Options, each where it applies:
//   signal                the person's Cancel: a wallet's own prompt cannot be taken back, but nothing is opened by an answer that comes after it
//   onStep(step, info)    what the wallet is being asked (sign-wait.js has the words)
//   uuid, wc / wallet     the Ethereum wallet, WalletConnect or the Bitcoin wallet that was pressed; `pick(list)` chooses where none was
//   askPass({ error })    the passphrase of a saved key, or null to stop; asked again, with the reason, while it does not open
//   root                  a passkey gives the v2 root in the same touch (`v2Root`), for a page that uses it
import { secp, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { prfLogin, prfRegister, loadPrfMap, savePrfMap, isPasskeyAvailable } from '/prf-wallet.js';
import { openWithBtc } from '/btc-login.js?cb=42f90f98';
import { savedKey, openSaved } from '/saved-key.js?cb=7e76c30c';
import { btcRecords } from '/tacit-wallet-known.js?cb=f22c71e3';

const bare = (s) => String(s || '').toLowerCase().replace(/^0x/, '');
const said = (words, more) => Object.assign(new Error(words), { said: true, ...more });
const live = (signal) => { if (signal?.aborted) throw Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, unlockCancelled: true }); };
const expected = (known, k) => {
  if (known?.pubHex && bare(known.pubHex) !== k.pubHex) throw said('That opened a different Tacit wallet than the one you chose, so nothing was changed. Use the same wallet and account as before.');
  return k;
};

// What may be stored of an opened key: everything but what opens it.
export const publicPart = ({ priv, v2Root, ...rest }) => rest;

export function makeKeyWays({ evm }) {
  const canPasskey = () => { if (!isPasskeyAvailable()) throw said('Passkeys need a browser that supports them.'); };
  function touched(r, { known, label, signal, root }) {
    const priv = bytesToHex(r.priv), v2Root = root ? r.v2Root : null;
    r.priv.fill(0);
    if (!root) r.v2Root?.fill(0);
    live(signal);
    const k = expected(known, { mode: 'passkey', priv, pubHex: r.pubHex, label, credentialId: r.credentialId, backedUp: r.backedUp ?? null, ...(v2Root ? { v2Root } : {}) });
    const m = loadPrfMap();
    m[label] = { credentialId: r.credentialId, pubkey: r.pubHex, createdAt: m[label]?.createdAt || Date.now(), lastUsed: Date.now() };
    savePrfMap(m);
    return k;
  }
  async function saved(mode, address, known, { askPass, signal }) {
    if (!savedKey(address)) throw said('The key this wallet used is no longer saved in this browser. Open your wallet from your own copy of the key.');
    for (let error = ''; ;) {
      const passphrase = await askPass({ error });
      live(signal);
      if (!passphrase) live({ aborted: true });
      try {
        const k = await openSaved(address, passphrase);
        live(signal);
        return expected(known, { mode, ...k, ...(address ? { address, ext: known?.ext } : {}) });
      } catch (e) { if (!e.wrong) throw e; error = e.message; }
    }
  }

  return {
    async eth(known, { pick, uuid, wc = false, signal, onStep } = {}) {
      // with a Cancel to hand, a wallet on another account than the one this Tacit wallet was opened with is waited for, not refused
      const id = await evm.deriveIdentity({ pick, expect: known?.address, wc, uuid, onStep, signal, follow: !!signal });
      live(signal);
      return expected(known, { mode: 'eth', priv: id.priv, pubHex: id.pubHex, address: '0x' + bare(id.address) });
    },

    async btc(known, { pick, wallet, signal, onStep, askPass } = {}) {
      try { return expected(known, await openWithBtc({ known, wallet, pick, records: btcRecords, kept: (a) => !!askPass && !!savedKey(a), signal, onStep })); } catch (e) {
        // an account can have a key saved for it here, as one whose wallet never signs the same way twice does
        if (!(e?._btcKept || e?._btcNonDeterministic) || !askPass || !savedKey(e.sender?.address)) throw e;
        return saved('ext', e.sender.address, { ext: e.sender }, { askPass, signal });
      }
    },

    async passkey(known, { signal, root = false } = {}) {
      canPasskey();
      const r = await prfLogin({ credentialId: known?.credentialId, signal }), pubHex = bytesToHex(r.pub), m = loadPrfMap();
      const label = known?.label || Object.keys(m).find((l) => m[l]?.credentialId === r.credentialId) || `passkey-${pubHex.slice(0, 6)}`;
      return touched({ ...r, pubHex }, { known, label, signal, root });
    },

    async newPasskey(_, { signal, root = false } = {}) {
      canPasskey();
      const m = loadPrfMap();
      let label = 'Tacit', n = 1;
      while (m[label]) label = `Tacit ${++n}`;
      const r = await prfRegister(label, { signal });
      return touched(r, { label, signal, root });
    },

    local: (known, o = {}) => saved('local', null, known, o),
    ext: (known, o = {}) => saved('ext', known.address, known, o),

    async key(hex) {
      const h = bare(String(hex || '').trim());
      if (!/^[0-9a-f]{64}$/.test(h)) throw said('A Tacit key is 64 characters, each 0 to 9 or a to f.');
      if (!BigInt('0x' + h) || BigInt('0x' + h) >= secp.CURVE.n) throw said('That is not a valid Tacit key.');
      return { mode: 'key', priv: h, pubHex: bytesToHex(secp.getPublicKey(hexToBytes(h), true)) };
    },
  };
}
