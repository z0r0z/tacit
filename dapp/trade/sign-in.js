// The sign-in of every page beside the front page, and its connect: the shared view (sign-in.js) in a sheet of its own.
import { mountSignIn, pickWallet } from '/sign-in.js?cb=70566c2b';
import { announceWalletConnect, wcOffered, wcSheets, WC_PROJECT_ID } from '/walletconnect.js?cb=dc58f42a';
import { overlay } from '/trade/sheet.js?cb=cbbc864b';
import { bytesToHex } from '/vendor/tacit-deps.min.js';

export class Cancelled extends Error { constructor(m = 'Cancelled.') { super(m); this.unlockCancelled = true; } }

// Wallet apps, by WalletConnect, on a page that does not offer them itself: with its first sheet, or as it opens when one is already paired here (trade/key.js).
export function offerApps() {
  if (wcOffered()) return;
  const sheets = wcSheets((title, onClose) => overlay({ title, slim: true, onClose }), { qrFirst: true });
  announceWalletConnect({ projectId: WC_PROJECT_ID, chains: [1], rpcMap: {}, metadata: { name: 'tacit', description: 'Private DeFi on Bitcoin and Ethereum', url: location.origin, icons: [`${location.origin}/tac-logo.png`] }, onPair: sheets.onPair, onAsk: sheets.onAsk });
}

// Which of several wallets ([{ uuid, name, icon }]) answers: resolves to its uuid, or null when closed.
export const pickWalletSheet = (list) => pickWallet(list, (o) => overlay({ ...o, slim: true }));

// Resolves once a key is open; rejects with Cancelled when the sheet is closed without one. `session` is a page's key session (trade/key.js, trade/btc-session.js);
// `why` says what the key is for; `first: 'btc'` puts Bitcoin wallets first; `here` is the Ethereum account the page has connected (trade/connect.js `here()`).
export function signInSheet(session, { why = '', first = 'eth', here = null } = {}) {
  offerApps();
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

// ── connecting an Ethereum account ──
const QUIET_MS = 400;                                   // how long a wallet that already knows this site may take to say so before the sheet opens
const within = (p) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => { setTimeout(r, QUIET_MS, null); })]);
// `evm` lists the wallets here, `reach({ uuid, wc, signal })` asks one, `done()` is true once an account is connected, `onChange(fn)` says that one showed up by itself.
function connectIn({ evm, reach, done, instead = null, onChange = () => () => {} }) {
  offerApps();
  return new Promise((resolve) => {
    let view = null;
    const o = overlay({ title: 'Connect a wallet', slim: true, onClose() { off(); view?.stop(); resolve(); } });
    const off = onChange(() => { if (done()) o.close(); });
    view = mountSignIn(o.body, { connect: true, instead, frame: o, onOpen: o.close, evm, open: (way, known, how) => reach(how) });
    view.start();
  });
}

// To a page's trade/wallet.js. Resolves true once there is an account, false when the sheet was closed without.
export async function connectSheet(wallet) {
  const W = wallet.state, byCode = (w) => !!w.provider?.isWalletConnect, here = () => wallet.available();
  const [one, more] = here().filter((w) => !byCode(w));
  if (one && !more) await within(wallet.connect(one, { silent: true }));
  if (!W.account) await connectIn({
    // the wallets here under evm-wallet.js's names for them
    evm: {
      listProviders: () => here().map((w) => ({ uuid: w.info?.uuid, name: w.info?.name, icon: w.info?.icon, rdns: w.info?.rdns, walletConnect: byCode(w) })),
      hasBrowserWallet: () => here().some((w) => !byCode(w)),
      soleWallet: () => { dispatchEvent(new Event('eip6963:requestProvider')); },
    },
    done: () => !!W.account, onChange: wallet.onChange,
    async reach({ uuid, wc, signal }) {
      const w = here().find((x) => (wc ? byCode(x) : x.info?.uuid === uuid));
      if (!w) throw new Error('That wallet is not in this browser any more. Reload the page.');
      await wallet.connect(w, { signal });
      if (!W.account) throw new Error('Your wallet shared no account. Unlock it, then try again.');
    },
  });
  return !!W.account;
}

// To a page's evm-wallet.js. Resolves to { provider, address }, or null when the sheet was closed without. `instead`: sign-in.js's.
export async function connectEvmSheet(evm, { instead = null } = {}) {
  const [one, more] = evm.listProviders().filter((w) => !w.walletConnect);
  let got = one && !more ? await within(evm.connect({ uuid: one.uuid, quiet: true })) : null;
  if (!got) await connectIn({ evm, instead, done: () => !!got, async reach({ uuid, wc, signal }) { got = await evm.connect({ uuid, wc, signal }); } });
  return got;
}
