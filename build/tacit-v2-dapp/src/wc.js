// WalletConnect for a phone wallet, as an EIP-1193 provider that announces itself next to the browser's wallets (EIP-6963). Nothing reaches the
// relay until the user picks it: the client is made on the first request that needs the wallet. Signatures and transactions go to the phone;
// reads go to the page's own Ethereum endpoints. The relay sees that a session exists and when messages pass, not their contents.
import { createClient } from '../vendor/walletconnect-zswap.js';
import { qrSvg } from '/qr.js';

const PROJECT = '1e8390ef1c1d8a185e035912a1409749';   // the WalletConnect project tacit.wei.limo uses
const KEEP = 'tacit-v2-dapp-wc';
const ASK = new Set(['personal_sign', 'eth_signTypedData_v4', 'eth_sendTransaction', 'wallet_switchEthereumChain', 'wallet_addEthereumChain']);
export const WC_INFO = Object.freeze({ uuid: 'tacit-v2-walletconnect', name: 'WalletConnect', rdns: 'com.walletconnect',
  icon: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" rx="7" fill="#3B99FC"/><path d="M8.6 11.2c3-2.9 7.8-2.9 10.8 0l.4.4c.1.1.1.4 0 .5l-1.2 1.2c-.1.1-.2.1-.3 0l-.5-.5c-2.1-2-5.5-2-7.6 0l-.5.5c-.1.1-.2.1-.3 0l-1.2-1.2c-.1-.1-.1-.4 0-.5l.6-.4zm13.3 2.5 1.1 1.1c.1.1.1.4 0 .5l-4.9 4.8c-.1.1-.4.1-.5 0L14.2 17c0 0-.1 0-.1 0l-3.5 3.4c-.1.1-.4.1-.5 0l-4.9-4.8c-.1-.1-.1-.4 0-.5l1.1-1.1c.1-.1.4-.1.5 0l3.5 3.4c0 0 .1 0 .1 0l3.5-3.4c.1-.1.4-.1.5 0l3.5 3.4c0 0 .1 0 .1 0l3.5-3.4c.2-.1.4-.1.4 0z" fill="#fff"/></svg>') });

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));
const kept = () => { try { const s = JSON.parse(globalThis.localStorage?.getItem(KEEP) || 'null'); return s && s.exp * 1000 > Date.now() ? { ...s, key: unhex(s.key) } : null; } catch { return null; } };
const keep = (s) => { try { if (s) globalThis.localStorage?.setItem(KEEP, JSON.stringify({ topic: s.topic, key: hex(s.key), accounts: s.accounts, exp: s.exp })); else globalThis.localStorage?.removeItem(KEEP); } catch { /* kept for this page only */ } };
const accountsOf = (s) => [...new Set((s?.accounts || []).filter((a) => /^eip155:1:0x[0-9a-f]{40}$/i.test(a)).map((a) => a.split(':')[2].toLowerCase()))];
const cancelled = () => Object.assign(new Error('Cancelled. Nothing was changed.'), { code: 4001 });

// The pairing sheet: the QR for a phone, the link that opens a wallet app on this device, and Copy.
function pairingSheet(uri) {
  const d = document.createElement('dialog'); d.className = 'review wcpair';
  const box = document.createElement('div'); box.className = 'rbox';
  const h = document.createElement('h2'); h.className = 'rtitle'; h.textContent = 'Scan with your wallet app'; d.setAttribute('aria-label', h.textContent);
  const qr = document.createElement('div'); qr.className = 'qr'; qr.innerHTML = qrSvg(uri, 240, 'WalletConnect pairing code');
  const btns = document.createElement('div'); btns.className = 'rbtns';
  const open = document.createElement('a'); open.className = 'pill'; open.href = uri; open.textContent = 'Open wallet app';
  const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'pill'; copy.textContent = 'Copy link';
  copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(uri); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; } });
  const no = document.createElement('button'); no.type = 'button'; no.className = 'pill'; no.textContent = 'Cancel';
  no.addEventListener('click', () => d.close());
  const fine = document.createElement('p'); fine.className = 'rnote'; fine.textContent = 'Pairs through the WalletConnect relay, which sees that your wallet and this page are connected.';
  btns.append(open, copy, no); box.append(h, qr, btns, fine); d.append(box);
  document.body.append(d); d.showModal();
  return d;
}

export function makeWcProvider({ read, status = () => {} }) {
  let client = null, sess = null, pairing = null;
  const listeners = {};
  const emit = (ev, v) => { for (const f of listeners[ev] || []) try { f(v); } catch { /* a listener's own error */ } };
  const fresh = () => {
    client?.close?.();
    client = createClient({ chains: [1] });
    client.on((e) => { if (e.t === 'closed' && e.del) { sess = null; keep(null); emit('accountsChanged', []); } });
    return client;
  };
  async function ensure() {
    if (sess && client) return sess;
    const k = kept();
    if (k) { try { await fresh().resume(PROJECT, k); sess = k; return sess; } catch { keep(null); } }
    if (pairing) return pairing;
    pairing = (async () => {
      status('Connecting to the WalletConnect relay…');   // the pairing sheet waits for the relay: until it answers, this is all there is to see
      let paired;
      try { paired = await fresh().pair(PROJECT, { name: 'Tacit V2', description: 'Private money on Ethereum', url: location.origin === 'null' ? 'https://github.com/z0r0z/tacit' : location.origin, icons: [] }); }
      catch (e) { client?.close?.(); client = null; pairing = null; const why = 'The WalletConnect relay could not be reached. Try again, or use a browser wallet.'; status(why); throw new Error(why, { cause: e }); }
      const { uri, done } = paired;
      const sheet = pairingSheet(uri);
      const shut = new Promise((_, no) => sheet.addEventListener('close', () => no(cancelled())));
      try { sess = await Promise.race([done, shut]); keep(sess); return sess; }
      catch (e) { client?.close?.(); client = null; throw e; }
      finally { if (sheet.open) sheet.close(); sheet.remove(); pairing = null; }
    })();
    return pairing;
  }
  return {
    isWalletConnect: true,
    async request({ method, params } = {}) {
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_accounts') return accountsOf(sess || kept());
      if (method === 'eth_requestAccounts') return accountsOf(await ensure());
      if (ASK.has(method)) { const s = await ensure(); return client.request(s, method, params || []); }
      return read(method, params || []);
    },
    on(ev, f) { (listeners[ev] ||= []).push(f); },
    removeListener(ev, f) { listeners[ev] = (listeners[ev] || []).filter((x) => x !== f); },
    // the session ends on the phone too, and is forgotten here
    async endSession() { const s = sess || kept(); sess = null; keep(null); try { if (s) { if (!client) { fresh(); await client.resume(PROJECT, s); } await client.end(s); } } catch { /* the phone will see it expire */ } client = null; },
  };
}
