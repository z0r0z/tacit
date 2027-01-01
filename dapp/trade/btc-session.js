// The key session of the Bitcoin market: trade/key.js's, with tacit.js under it, which builds and signs what the market sends. tacit.js is loaded for this visit,
// beside the sign-in and not before it, and the open key sits in its wallet object until it is locked.
import { makeKeySession } from '/trade/key.js?cb=f53fd6cf';
import { makeTacitSession } from '/tacit-session.js?cb=4636e436';
import { mountExportDialog } from '/trade/export-dialog.js?cb=8fa64033';
import { makeEvmAccount } from '/evm-account.js';
import { secp, sha256, keccak_256, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';

const TACIT_URL = '/tacit.js?cb=adcd56c7';
const KEPT_MS = 1500;                                                         // how long a key this tab already held may take to open again before a sign-in is offered

export const short = (a, n = 4) => (!a ? '' : a.length > 2 * n + 4 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a);

// `moved`, `busy`, `record`: trade/key.js's. `settled()`: a page that reads with tacit.js outside its actions resolves it once the reads begun with the last key are done,
// so none of them ends with another key under it.
export function makeBtcSession({ moved = null, busy = null, record = undefined, settled = null } = {}) {
  const TS = makeTacitSession({ url: TACIT_URL, key: () => null, secp, bytesToHex, hexToBytes });
  const unloaded = (e) => { throw Object.assign(new Error('Your wallet did not load. Check your connection and try again.'), { said: true, cause: e }); };
  const S = makeKeySession({ moved, busy, record, load: () => TS.load().catch(unloaded) });
  const account = makeEvmAccount({ secp, keccak256: keccak_256, sha256 });
  const listeners = new Set(), emit = () => listeners.forEach((f) => { try { f(); } catch { /* a listener must not break the session */ } });
  let held = null, evmAddress = null, putting = null;                         // `held`: the key tacit.js has, by its record

  // (the reference is dropped and the bytes left as they are: work under way holds them, and a key wiped under it would derive from zeros)
  function drop() {
    held = null; evmAddress = null;
    if (!TS.T) return;
    TS.T.wallet.priv = null; TS.T.wallet.pub = null; TS.T.wallet.mode = null;
    try { TS.T.invalidateHoldingsCache?.(); } catch { /* the cache is rebuilt on the next read */ }
  }
  const put = () => (putting ||= (async () => {
    while (S.unlocked && held !== S.key) {
      const k = S.key;
      await settled?.();
      await TS.turn(() => {
        if (S.key !== k) return;
        const T = TS.T;
        T.wallet.priv = S.priv(); T.wallet.pub = hexToBytes(k.pubHex);
        // tacit.js asks for a copy of a key kept in this browser before it lists with it; the others are brought back by the wallet, the passkey or the person who typed it
        if (k.mode === 'local' || k.mode === 'ext') { T.wallet.mode = null; mountExportDialog(); } else T.wallet.mode = k.mode === 'key' ? 'passkey' : k.mode;
        try { T.invalidateHoldingsCache?.(); } catch { /* as above */ }
        evmAddress = account.deriveEvmAccount(S.priv(), 'mainnet').address;
        held = k;
      });
    }
    emit();
  })().catch(unloaded).finally(() => { putting = null; }));
  S.onChange(() => {
    if (held && held !== S.key) drop();
    if (S.unlocked) put().catch(() => { /* asked again by ready() */ }); else emit();
  });

  const open = Object.fromEntries(Object.entries(S.open).map(([way, run]) => [way, async (known, options) => {
    TS.load().catch(() => { /* said once the wallet has answered */ });
    const key = await run(known, options);
    await put();
    return key;
  }]));
  return {
    open, evm: S.evm, load: TS.load, known: S.known, other: S.other, lock: S.lock, priv: S.priv,
    // settles with the open key in tacit.js, or with no key open: a key this tab already held is opened again first
    async ready() { await Promise.race([S.ready(), new Promise((r) => { setTimeout(r, KEPT_MS); })]); if (S.unlocked) await put(); },
    get evmAddress() { return evmAddress; }, get T() { return TS.T; }, get key() { return held; },
    get unlocked() { return !!(held && held === S.key && TS.T?.wallet.priv); },
    get opening() { return S.unlocked && !this.unlocked; },            // a key is open and tacit.js does not have it yet
    get address() { return held && TS.T ? TS.T.wallet.address() : null; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
