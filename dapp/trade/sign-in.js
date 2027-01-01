// The sign-in of every page beside the front page, and its connect: the shared view (sign-in.js) in a sheet of its own.
import { mountSignIn, pickWallet } from '/sign-in.js?cb=00000000';
import { overlay } from '/trade/sheet.js?cb=dc9667e1';
import { bytesToHex } from '/vendor/tacit-deps.min.js';

export class Cancelled extends Error { constructor(m = 'Cancelled.') { super(m); this.unlockCancelled = true; } }

// Which of several wallets ([{ uuid, name, icon }]) answers: resolves to its uuid, or null when closed.
export const pickWalletSheet = (list) => pickWallet(list, (o) => overlay({ ...o, slim: true }));

// Resolves once a key is open; rejects with Cancelled when the sheet is closed without one. `session` is a page's key session (trade/key.js, trade/btc-session.js);
// `why` says what the key is for; `first: 'btc'` puts Bitcoin wallets first; `here` is the Ethereum account the page has connected (trade/connect.js `here()`).
export function signInSheet(session, { why = '', first = 'eth', here = null } = {}) {
  return new Promise((resolve, reject) => {
    let view = null, own = false;
    const o = overlay({ title: 'Sign in', slim: true, onClose() { off?.(); view?.stop(); if (session.unlocked) resolve(); else reject(new Cancelled()); } });
    // a key this tab held, or one opened in another tab, can open under the sheet
    const off = session.onChange(() => { if (session.unlocked && !own) o.close(); });
    view = mountSignIn(o.body, {
      async open(way, known, options) { own = true; try { return await session.open[way](known, options); } catch (e) { own = false; throw e; } },
      evm: session.evm, known: session.known(), other: session.other(), here, why, first, frame: o, onOpen: o.close,
      secret() { const b = session.priv(), h = bytesToHex(b); b.fill(0); return h; },
    });
    view.start();
  });
}

// Connects an Ethereum account to a page's wallet (trade/wallet.js). Resolves true once there is one, false when the sheet was closed without.
const QUIET_MS = 400;                                   // how long a wallet that already knows this site may take to say so before the sheet opens
export async function connectSheet(wallet) {
  const W = wallet.state, byCode = (w) => !!w.provider?.isWalletConnect, here = () => wallet.available();
  const [one, more] = here().filter((w) => !byCode(w));
  if (one && !more) await Promise.race([wallet.connect(one, { silent: true }).catch(() => {}), new Promise((r) => { setTimeout(r, QUIET_MS); })]);
  if (W.account) return true;
  return new Promise((resolve) => {
    let view = null;
    const o = overlay({ title: 'Connect a wallet', slim: true, onClose() { off(); view?.stop(); resolve(!!W.account); } });
    // an account that shows up meanwhile, from a wallet that was slow to say so or from another tab, is connected
    const off = wallet.onChange(() => { if (W.account) o.close(); });
    view = mountSignIn(o.body, {
      connect: true, frame: o, onOpen: o.close,
      // the wallets here under evm-wallet.js's names for them
      evm: {
        listProviders: () => here().map((w) => ({ uuid: w.info?.uuid, name: w.info?.name, icon: w.info?.icon, rdns: w.info?.rdns, walletConnect: byCode(w) })),
        hasBrowserWallet: () => here().some((w) => !byCode(w)),
        soleWallet: () => { dispatchEvent(new Event('eip6963:requestProvider')); },
      },
      async open(way, known, { uuid, wc, signal }) {
        const w = here().find((x) => (wc ? byCode(x) : x.info?.uuid === uuid));
        if (!w) throw new Error('That wallet is not in this browser any more. Reload the page.');
        await wallet.connect(w, { signal });
        if (!W.account) throw new Error('Your wallet shared no account. Unlock it, then try again.');
      },
    });
    view.start();
  });
}
