import { identityMessage, v2IdentityMessage } from './identity-message.js';
import { guardProvider } from './wallet-prompts.js';

export { declinedWords, stillWaiting } from './wallet-prompts.js';

const ETH_SIGNED_PREFIX = '\x19Ethereum Signed Message:\n';

const REMEMBERED = 'tacit-trade-wallet';
const BARE = 'Browser wallet';
const idOf = (info) => info?.rdns || info?.name || BARE;

const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

// What a refused opening of the v2 wallet says (deriveV2Root), and what it offers in its place by default: a PQ ID, whose v2 root needs no Ethereum signature.
export const V2_PQ_OFFER = 'Use a PQ ID instead: a passkey, or its 24-word backup phrase.';
export const V2_REFUSED = Object.freeze({
  unstable: 'This wallet gives a different signature each time, so it cannot hold a Tacit v2 wallet safely: what is sent to it could not be opened again. Nothing was opened or saved.',
  contract: 'This account is a smart-contract wallet, which does not give the same signature each time, so it cannot hold a Tacit v2 wallet safely. Nothing was opened or saved.',
  changed: 'This signature does not match the Tacit v2 wallet this account opened on this device before, so nothing was opened, and what that wallet holds stays in it. This wallet may give a different signature each time.',
});

export function makeEvmWallet({ secp, sha256, hmac, keccak256, bytesToHex, hexToBytes, prfBytesToScalar, netName = 'mainnet' } = {}) {
  const enc = (s) => new TextEncoder().encode(s);
  const concat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

  const providers = [];
  let selected = null;
  let active = null;
  const heard = new WeakSet();
  // Brave's own wallet is not always announced: with another wallet installed it is only at window.braveEthereum, and a Brave that does not announce leaves it as window.ethereum.
  // It is listed with the announced wallets, unless one of them already is it.
  function addBrave() {
    for (const b of [window.braveEthereum, window.ethereum?.isBraveWallet ? window.ethereum : null]) {
      if (typeof b?.request === 'function' && !providers.some((p) => p.provider === b || /brave/i.test(`${p.info?.rdns} ${p.info?.name}`))) providers.push({ info: { uuid: 'brave-wallet', name: 'Brave Wallet', icon: '', rdns: 'com.brave.wallet' }, provider: b });
    }
  }
  function refresh() { try { window.dispatchEvent(new Event('eip6963:requestProvider')); } catch { } addBrave(); }
  if (typeof window !== 'undefined') {
    window.addEventListener('eip6963:announceProvider', (e) => {
      const d = e.detail; if (!d || !d.info || !d.provider) return;
      if (!providers.find((p) => p.info.uuid === d.info.uuid || p.provider === d.provider)) providers.push(d);
    });
    refresh();
  }
  const injected = () => (typeof window !== 'undefined' ? window.ethereum : null);
  const currentProvider = () => guardProvider(selected || injected());
  const available = () => !!currentProvider() || providers.length > 0;
  const hasBrowserWallet = () => !!injected() || providers.some((p) => !p.provider.isWalletConnect);
  const ordered = () => [...providers].sort((a, b) => !!a.provider.isWalletConnect - !!b.provider.isWalletConnect);
  function listProviders() { return ordered().map((p) => ({ uuid: p.info.uuid, name: p.info.name, icon: p.info.icon, rdns: p.info.rdns, walletConnect: !!p.provider.isWalletConnect })); }
  const pairing = () => providers.find((p) => p.provider.isWalletConnect) || null;
  function sole() {
    if (selected) return providers.find((p) => p.provider === selected) || { info: { name: BARE }, provider: selected };
    const own = providers.filter((p) => !p.provider.isWalletConnect);
    if (own.length === 1) return own[0];
    if (!own.length && !providers.length && injected()) return { info: { name: BARE }, provider: injected() };
    return null;
  }
  const hear = () => { if (typeof window !== 'undefined') refresh(); };
  const soleWallet = () => { hear(); const p = sole(); return p ? { name: p.info.name || BARE, icon: p.info.icon || null, named: !!p.info.name && p.info.name !== BARE } : null; };
  const canPair = () => { hear(); const s = sole(); return !!s && !s.provider.isWalletConnect && !!pairing(); };
  function selectProvider(uuid) { const p = providers.find((x) => x.info.uuid === uuid); if (p) selected = p.provider; return !!p; }
  function deselectProvider() { selected = null; }
  function providerLabel() { const a = providers.find((p) => p.provider === currentProvider()); return a?.info?.name || 'Ethereum wallet'; }

  function derivationMsg() { return identityMessage({ netName }); }
  // The curve's tables are built by its first use (about a tenth of a second on a phone). Done while the wallet's window is up, so that the signature
  // coming back is not what waits for it.
  let curved = false;
  const warmCurve = () => { if (curved) return; curved = true; setTimeout(() => { try { secp.getPublicKey(new Uint8Array(32).fill(1), true); } catch { curved = false; } }, 60); };
  // One signature of the v2 message: its HMAC under the root's label, or a refusal for a signature that is not the account's, a high-s one or a short one.
  async function signV2Root({ provider, address, live }) {
    const msg = v2IdentityMessage({ netName });
    const asking = provider.request({ method: 'personal_sign', params: ['0x' + bytesToHex(enc(msg)), '0x' + address] });
    warmCurve();
    const sig = await asking;
    live();
    if (typeof sig !== 'string' || !sig.startsWith('0x')) throw new Error('wallet returned invalid signature for the v2 wallet');
    const b = hexToBytes(sig.slice(2));
    if (b.length !== 65) throw new Error('the v2 signature must be 65 bytes');
    const recovered = recoverAddr(msg, sig);
    if (recovered !== address) throw new Error(`Your wallet signed as ${short4(recovered)}, not ${short4(address)}. Switch it to ${short4(address)} and try again.`);
    if (b[64] === 0 || b[64] === 1) b[64] += 27;
    let s = 0n;
    for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(b[i]);
    if (s > SECP_N / 2n) { b.fill(0); throw new Error('wallet returned a non-canonical (high-s) signature for the v2 wallet — nothing was derived'); }
    const root = hmac(sha256, b, enc('tacit-v2-identity-root'));
    b.fill(0);
    return root;
  }
  function eip191Hash(msg) { const m = enc(msg); return keccak256(concat(enc(`${ETH_SIGNED_PREFIX}${m.length}`), m)); }
  function recoverAddr(msg, sigHex) {
    const clean = String(sigHex).toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{130}$/.test(clean)) throw new Error('eth signature must be 65 bytes');
    const r = clean.slice(0, 64), s = clean.slice(64, 128), vByte = parseInt(clean.slice(128, 130), 16);
    let rec; if (vByte === 27 || vByte === 28) rec = vByte - 27; else if (vByte === 0 || vByte === 1) rec = vByte; else throw new Error(`unsupported v: ${vByte}`);
    const sig = secp.Signature.fromCompact(r + s).addRecoveryBit(rec);
    const pub = sig.recoverPublicKey(eip191Hash(msg)).toRawBytes(false);
    if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('recovered pubkey malformed');
    return bytesToHex(keccak256(pub.slice(1)).slice(12));
  }
  function isContractCode(code) {
    if (typeof code !== 'string' || !/^0x[0-9a-f]*$/i.test(code)) return false;
    if (/^0xef0100[0-9a-f]{40}$/i.test(code)) return false;
    return code.length > 2 && !/^0x0+$/i.test(code);
  }

  const capped = (p, ms, fallback) => new Promise((done) => {
    const t = setTimeout(() => done(fallback), ms);
    Promise.resolve(p).then(done, () => done(fallback)).finally(() => clearTimeout(t));
  });

  // The accounts a wallet shows this site (lowercase, no 0x): the one it has in front first. A wallet that lets a site use several lists them all.
  const shownOf = (a) => (Array.isArray(a) ? a.map((x) => String(x || '').toLowerCase().replace(/^0x/, '')).filter((x) => /^[0-9a-f]{40}$/.test(x)) : []);
  const sameAccount = (a, address) => shownOf(a).includes(address);
  // The account a wallet answers as: the one in front, or `expect` (the account a kept session was opened with) when the wallet shows the site that one too.
  const accountOf = (accounts, expect = null) => {
    const want = expect ? String(expect).toLowerCase().replace(/^0x/, '') : null;
    return want && sameAccount(accounts, want) ? want : String(accounts?.[0] || '').toLowerCase().replace(/^0x/, '');
  };
  // Which wallet already shows the site this account. WalletConnect is asked only when it is the wallet used last: asking it loads its whole
  // library and opens its relay connection, for a visitor who has never paired a phone.
  function holderOf(address) {
    let last = null;
    try { last = localStorage.getItem(REMEMBERED); } catch { }
    const list = ordered().filter((p) => !p.provider.isWalletConnect || idOf(p.info) === last);
    if (list.length < 2) return Promise.resolve(null);
    return new Promise((done) => {
      let left = list.length;
      for (const p of list) capped(Promise.resolve().then(() => p.provider.request({ method: 'eth_accounts' })), 400, []).then((a) => { if (sameAccount(a, address)) done(p.provider); else if (!--left) done(null); });
    });
  }
  const lastUsed = () => {
    let id = null;
    try { id = localStorage.getItem(REMEMBERED); } catch { }
    return id ? ordered().find((p) => idOf(p.info) === id)?.provider || null : null;
  };

  async function reach({ pick, silent = false, quiet = false, expect = null, wc = false, ask = false, uuid, onConnect } = {}) {
    hear();
    if (!selected && !providers.length) await new Promise((r) => setTimeout(r, 120));
    let provider = wc || ask || uuid ? null : selected, chosen = null, guessed = false;
    if (!provider) {
      if (uuid) {
        chosen = uuid === 'injected' ? injected() : providers.find((p) => p.info.uuid === uuid && !p.provider.isWalletConnect)?.provider;
        if (!chosen) throw new Error('Wallet not detected. Reopen the wallet picker and try again.');
      } else if (wc) {
        chosen = pairing()?.provider || null;
        if (!chosen) throw new Error('WalletConnect is not available on this page. Reload and try again.');
      } else if (silent && !ask) {
        chosen = expect ? await holderOf(expect) : null;
        if (!chosen) { chosen = (expect && lastUsed()) || sole()?.provider || null; guessed = !!chosen; }
      }
      if (!chosen && providers.length >= 2 && typeof pick === 'function') {
        const uuid = await pick(listProviders());
        if (!uuid) throw Object.assign(new Error('Wallet choice cancelled'), { code: 4001 });
        chosen = providers.find((x) => x.info.uuid === uuid)?.provider;
        if (!chosen) throw new Error('selected wallet vanished — reload the page and reconnect');
      }
      else if (!chosen && providers.length >= 1) chosen = ordered()[0].provider;
      provider = chosen || injected();
    }
    if (!provider || typeof provider.request !== 'function') throw new Error('no Ethereum wallet detected — install MetaMask, Rabby, Rainbow, or Coinbase Wallet');
    guardProvider(provider);
    let accounts = silent ? await capped(provider.request({ method: 'eth_accounts' }), 1500, []) : [];
    if (quiet && !accounts?.length) return null;
    if (!Array.isArray(accounts) || !accounts.length) { try { onConnect?.(); } catch { } accounts = await provider.request({ method: 'eth_requestAccounts' }); }
    if (!Array.isArray(accounts) || !accounts.length) throw new Error('no accounts returned');
    const front = String(accounts[0]).toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{40}$/.test(front)) throw new Error('wallet returned malformed address');
    // A sign-in for one account takes it when the wallet shows the site that account, whichever one the wallet has in front: it is asked to sign as that
    // account, and a signature that is another account's is refused where it is checked.
    const addr = expect && sameAccount(accounts, expect) ? expect : front;
    return { provider, address: addr, chosen, guessed };
  }
  const remember = (provider) => {
    const info = providers.find((p) => p.provider === provider)?.info;
    try { localStorage.setItem(REMEMBERED, idOf(info)); } catch { }
  };
  function forget() {
    selected = null; active = null;
    try { localStorage.removeItem(REMEMBERED); } catch { }
  }
  const revoke = (p) => Promise.race([
    Promise.resolve().then(() => p.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })).catch(() => {}),
    new Promise((done) => setTimeout(done, 1500)),
  ]);
  async function disconnect() {
    const was = active || selected;
    forget();
    if (!was) return;
    try { window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: [], provider: was } })); } catch { }
    try { await (was.isWalletConnect ? was.endSession?.() : revoke(was)); } catch { }
  }
  const elsewhere = new Set();
  const onElsewhere = (fn) => { elsewhere.add(fn); return () => elsewhere.delete(fn); };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.storageArea !== localStorage || (e.key !== REMEMBERED && e.key !== null)) return;
      if (e.newValue) { if (!active) for (const fn of elsewhere) { try { fn(); } catch { } } return; }
      const was = active;
      if (!was) return;
      selected = null; active = null;
      try { window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: [], provider: was } })); } catch { }
      if (was.isWalletConnect) Promise.resolve(was.endSession?.()).catch(() => {});
    });
  }
  async function restore({ expect = null } = {}) {
    let id = null;
    try { id = localStorage.getItem(REMEMBERED); } catch { }
    if (!id || typeof window === 'undefined') return null;
    const find = () => ordered().find((p) => idOf(p.info) === id)?.provider || (id === BARE ? injected() : null);
    let provider = find();
    for (let i = 0; !provider && i < 6; i++) {
      refresh();
      await new Promise((r) => setTimeout(r, 100));
      provider = find();
    }
    if (typeof provider?.request !== 'function') return null;
    guardProvider(provider);
    let accounts;
    try { accounts = await provider.request({ method: 'eth_accounts' }); } catch { return null; }
    const address = accountOf(accounts, expect);
    if (!/^[0-9a-f]{40}$/.test(address)) { whenOpen(provider); return null; }
    if (active) return null;
    use({ provider, chosen: provider });
    return { provider, address };
  }
  // The account the wallet in use answers as now, or the remembered wallet's (restore): never a prompt, and null when no wallet answers with one.
  // `expect` is the account a kept session was opened with: a wallet that still shows the site that account answers as it, whichever one it has in front.
  async function holding({ expect = null } = {}) {
    const provider = active;
    if (!provider) return restore({ expect });
    let accounts;
    try { accounts = await provider.request({ method: 'eth_accounts' }); } catch { return null; }
    const address = accountOf(accounts, expect);
    return /^[0-9a-f]{40}$/.test(address) ? { provider, address } : null;
  }
  // A remembered wallet that was not ready when the page loaded (an extension still starting, a wallet still locked) is asked again, silently, when it
  // announces itself, when it opens, and when the page is looked at. `fn` restores it as the page does at load.
  const late = new Set(), waitingOn = new WeakSet();
  let lateBusy = false, lateAt = 0;
  async function goLate(gap = 0) {
    if (active || lateBusy || !late.size || Date.now() - lateAt < gap) return;
    try { if (!localStorage.getItem(REMEMBERED)) return; } catch { return; }
    lateBusy = true; lateAt = Date.now();
    try { for (const fn of late) { try { await fn(); } catch { } } } finally { lateBusy = false; }
  }
  function whenOpen(provider) {
    if (waitingOn.has(provider)) return;
    waitingOn.add(provider);
    try { provider.on?.('accountsChanged', (a) => { if (a?.length) goLate(); }); } catch { }
  }
  function onLate(fn) {
    if (typeof window === 'undefined') return;
    if (!late.size) {
      window.addEventListener('eip6963:announceProvider', (e) => {
        let id = null;
        try { id = localStorage.getItem(REMEMBERED); } catch { }
        if (id && idOf(e.detail?.info) === id) setTimeout(() => goLate(1000), 50);
      });
      window.addEventListener('focus', () => goLate(1000));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) goLate(1000); });
    }
    late.add(fn);
  }
  function use({ provider, chosen }) {
    if (chosen) selected = chosen;
    active = provider;
    remember(provider);
    if (heard.has(provider)) return;
    heard.add(provider);
    try {
      provider.on?.('accountsChanged', (accs) => {
        if (provider !== active) return;
        try { window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: accs || [], provider } })); } catch { }
      });
    } catch { }
  }

  // `direct`: the one wallet this browser has is asked at once, with no choice between it and WalletConnect: for a page that offers WalletConnect
  // beside its button, or after a refusal. `wc`: WalletConnect by name. `uuid`: that wallet. `quiet`: only the account it shows without a prompt, else null.
  // `signal`: the person's Cancel, after which an answer connects nothing.
  async function connect({ pick, direct = false, wc = false, uuid = null, quiet = false, signal = null } = {}) {
    hear();
    const one = direct && !wc && !uuid ? sole() : null;
    const c = await reach(uuid ? { uuid, silent: quiet, quiet } : one?.info?.uuid && !one.provider.isWalletConnect ? { pick, uuid: one.info.uuid } : { pick, wc });
    if (signal?.aborted) throw Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, cancelled: true });
    if (!c) return null;
    use(c);
    return { provider: c.provider, address: c.address };
  }

  async function changeAccount({ pick } = {}) {
    const provider = active || selected || injected();
    if (!provider || typeof provider.request !== 'function') throw new Error('no Ethereum wallet connected');
    guardProvider(provider);
    if (provider.isWalletConnect) { await disconnect(); return connect({ pick }); }
    try { await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] }); }
    catch (e) {
      if (e?.code === -32601 || e?.code === 4200 || /not (supported|implemented|found)|unsupported|does not (exist|support)|unknown method|invalid method/i.test(e?.message || '')) throw new Error('Choose another account in your wallet. This page follows it.');
      throw e;
    }
    const address = String((await provider.request({ method: 'eth_accounts' }))?.[0] || '').toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{40}$/.test(address)) throw new Error('no accounts returned');
    use({ provider, chosen: provider });
    return { provider, address };
  }

  const NO_ANSWER = Symbol('no answer'), STILL_READING = Symbol('still reading');
  const CODE_WAIT_MS = 250;
  const CONTRACT_WALLET = 'Smart-contract wallets produce non-deterministic signatures and cannot derive a stable tacit identity — use a passkey, seed, or an EOA wallet.';
  const codes = new Map();
  function codeOf(provider, address) {
    let read = codes.get(address);
    if (!read) {
      read = capped(provider.request({ method: 'eth_getCode', params: ['0x' + address, 'latest'] }), 1500, NO_ANSWER).then((code) => { if (code === NO_ANSWER) codes.delete(address); return code; });
      codes.set(address, read);
    }
    return read;
  }
  async function warm() {
    const provider = active || selected;
    if (!provider || typeof provider.request !== 'function') return;
    try {
      const accounts = await capped(provider.request({ method: 'eth_accounts' }), 1500, []);
      const address = String(accounts?.[0] || '').toLowerCase().replace(/^0x/, '');
      if (/^[0-9a-f]{40}$/.test(address) && !readAnchor(address)) codeOf(provider, address);
    } catch { }
  }

  const ANCHOR_KEY = 'tacit-eth-identity-anchor:';
  function readAnchor(address) {
    try { return localStorage.getItem(ANCHOR_KEY + String(address).toLowerCase()) || null; } catch { return null; }
  }
  function writeAnchor(address, pubHex) {
    try { localStorage.setItem(ANCHOR_KEY + String(address).toLowerCase(), pubHex); } catch { }
  }

  // `signal`: aborted when the person cancels. A wallet's request cannot be taken back, so a prompt already open stays open there, but nothing
  // is asked after it, and a signature that arrives late opens nothing.
  // A sign-in for one account (`want`) found the wallet answering as another (`have`).
  const short4 = (a) => `0x${a.slice(0, 4)}…${a.slice(-4)}`;
  const wrongAccount = (want, have) => Object.assign(
    new Error(`Switch your wallet to ${short4(want)}, the account this Tacit wallet was opened with. It is on ${short4(have)} now.`),
    { wrongAccount: { want: '0x' + want, have: '0x' + have } });
  // Waited for instead of refused, for a page that can show the wait (`follow`): the page is told both accounts (step 'switch', again if the wallet moves to a
  // third), the wallet's own account chooser is opened once where it has one, and this ends when the wallet shows the site the account: chosen there, or
  // switched to in the wallet. `follow: true` waits until the page cancels (`signal`); a number waits that many milliseconds, then refuses as it would have.
  // A WalletConnect wallet has no chooser to open (its accounts are its session's), so it is only waited for.
  const FOLLOW_MS = 1500;
  function awaitAccount({ provider, want, have, step, signal, waitMs = 0 }) {
    step('switch', { want: '0x' + want, have: '0x' + have });
    return new Promise((done, fail) => {
      let over = false, timer = null, late = null;
      const end = (fn, v) => {
        if (over) return;
        over = true; clearInterval(timer); clearTimeout(late);
        try { provider.removeListener?.('accountsChanged', seen); } catch { }
        try { signal?.removeEventListener('abort', stop); } catch { }
        fn(v);
      };
      const seen = (accs) => {
        if (sameAccount(accs, want)) { end(done); return; }
        const front = shownOf(accs)[0];
        if (front && front !== have && !over) { have = front; step('switch', { want: '0x' + want, have: '0x' + have }); }
      };
      const stop = () => end(fail, Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, cancelled: true }));
      if (waitMs > 0) late = setTimeout(() => end(fail, wrongAccount(want, have)), waitMs);
      const look = () => capped(Promise.resolve().then(() => provider.request({ method: 'eth_accounts' })), FOLLOW_MS, []).then(seen);
      if (signal?.aborted) { stop(); return; }
      try { signal?.addEventListener('abort', stop, { once: true }); } catch { }
      try { provider.on?.('accountsChanged', seen); } catch { }
      timer = setInterval(look, FOLLOW_MS);
      if (!provider.isWalletConnect) Promise.resolve().then(() => provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] })).then(look, () => {});
    });
  }
  // The wallet and the account a sign-in signs with. `follow`: a wallet on another account than `want` is waited for (awaitAccount) instead of refused.
  async function accountFor({ pick, want, wc, uuid, onConnect, follow, step, signal, live }) {
    let c = await reach({ pick, silent: true, expect: want, wc, uuid, onConnect });
    live();
    if (want && c.address !== want && c.guessed && providers.length >= 2 && typeof pick === 'function') { c = await reach({ pick, silent: true, ask: true, expect: want, onConnect }); live(); }
    if (want && c.address !== want) {
      if (!follow) throw wrongAccount(want, c.address);
      await awaitAccount({ provider: c.provider, want, have: c.address, step, signal, waitMs: typeof follow === 'number' ? follow : 0 });
      live();
      c = { ...c, address: want };
    }
    return c;
  }

  async function deriveIdentity({ pick, expect, onStep, wc = false, uuid, signal = null, follow = false } = {}) {
    const step = (s, info) => { try { onStep?.(s, info); } catch { } };
    const live = () => { if (signal?.aborted) throw Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, cancelled: true }); };
    live();
    step('account');
    const want = expect ? String(expect).toLowerCase().replace(/^0x/, '') : null;
    const onConnect = () => step('connect');
    const c = await accountFor({ pick, want, wc, uuid, onConnect, follow, step, signal, live });
    const { provider, address } = c;
    const anchored = !!readAnchor(address);
    const reading = anchored ? null : codeOf(provider, address);
    const early = reading ? await capped(reading, CODE_WAIT_MS, STILL_READING) : '0x';
    if (isContractCode(early)) throw new Error(CONTRACT_WALLET);
    live();
    const msg = derivationMsg();
    step('sign', { of: anchored ? 1 : 2 });
    const asking = provider.request({ method: 'personal_sign', params: ['0x' + bytesToHex(enc(msg)), '0x' + address] });
    warmCurve();
    const sig = await asking;
    live();
    if (early === STILL_READING && isContractCode(await reading)) throw new Error(CONTRACT_WALLET);
    if (typeof sig !== 'string' || !sig.startsWith('0x')) throw new Error('wallet returned invalid signature');
    const sigBytes = hexToBytes(sig.slice(2));
    if (sigBytes.length !== 65) throw new Error('signature must be 65 bytes');
    const recovered = recoverAddr(msg, sig);
    if (recovered !== address) throw new Error(`Your wallet signed as ${short4(recovered)}, not ${short4(address)}. Switch it to ${short4(address)} and try again.`);
    if (sigBytes[64] === 0 || sigBytes[64] === 1) sigBytes[64] += 27;

    const sHigh = (() => {
      let s = 0n;
      for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(sigBytes[i]);
      return s > SECP_N / 2n;
    })();
    if (sHigh) {
      sigBytes.fill(0);
      throw new Error('wallet returned a non-canonical (high-s) signature — refusing to derive an identity '
        + 'from it. Every compliant signer produces the canonical form, so this usually means the signature '
        + 'was altered in transit. Reconnect with a wallet you trust and retry; nothing was derived or spent.');
    }
    if (!anchored) {
      step('confirm', { of: 2 });
      const again = await provider.request({ method: 'personal_sign', params: ['0x' + bytesToHex(enc(msg)), '0x' + address] });
      if (signal?.aborted) { sigBytes.fill(0); live(); }
      const b = typeof again === 'string' && again.startsWith('0x') ? hexToBytes(again.slice(2)) : null;
      if (b && b.length === 65 && (b[64] === 0 || b[64] === 1)) b[64] += 27;
      const same = !!b && b.length === 65 && b.every((x, i) => x === sigBytes[i]);
      if (b) b.fill(0);
      if (!same) {
        sigBytes.fill(0);
        throw new Error('This wallet signed the Tacit message differently the second time, so it cannot hold a stable Tacit key: '
        + 'anything sent to it could not be opened again. Nothing was derived. Use a passkey or another wallet.');
      }
    }
    const priv = prfBytesToScalar(sha256(sigBytes)); sigBytes.fill(0);
    const privHex = priv instanceof Uint8Array ? bytesToHex(priv) : String(priv);
    const pubHex = bytesToHex(secp.getPublicKey(priv instanceof Uint8Array ? priv : hexToBytes(privHex), true));
    const prior = readAnchor(address);
    if (prior && prior !== pubHex) {
      throw new Error('this account previously derived a different Tacit identity — refusing to open a different, '
        + 'empty wallet. Your funds are safe on-chain under the original key; reconnect the original wallet/account, '
        + 'or clear this account\u2019s anchor if you are certain you want the new derivation.');
    }
    if (!prior) writeAnchor(address, pubHex);
    use(c);
    return { priv: privHex, pubHex, address, provider, label: providerLabel() };
  }

  // The v2 anchor: for each account, a fingerprint of the v2 root it opened on this device (an HMAC under the root, with a label of its own, of the network and the
  // account), never the root, kept like the sign-in's anchor under a key of its own. The root itself is never kept by this module.
  const V2_ANCHOR_KEY = 'tacit-v2-identity-anchor:';
  const bare = (a) => String(a || '').toLowerCase().replace(/^0x/, '');
  const v2AnchorKey = (address) => `${V2_ANCHOR_KEY}${netName}:${bare(address)}`;
  function readV2Anchor(address) {
    try { return localStorage.getItem(v2AnchorKey(address)) || null; } catch { return null; }
  }
  function writeV2Anchor(address, fingerprint) {
    try { localStorage.setItem(v2AnchorKey(address), fingerprint); } catch { }
  }
  const v2Fingerprint = (address, root) => bytesToHex(hmac(sha256, root, enc(`tacit-v2-root-anchor-v1:${netName}:${bare(address)}`)).slice(0, 16));
  const v2Refusal = (kind, offer = V2_PQ_OFFER) => Object.assign(new Error(`${V2_REFUSED[kind]} ${offer}`), { code: 'TACIT_V2_REFUSED', kind, refusal: V2_REFUSED[kind], offer, pqId: true, said: true });
  const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  // The v2 identity root comes from a signature of its own message (v2IdentityMessage), never from the sign-in one: the Tacit identity message is public and asked
  // by every Tacit app, so one signature of it must not also be every v2 key. It is asked here, when the v2 wallet is opened, and never at sign-in (deriveIdentity
  // asks what it always did). The root is HMAC-SHA256(key = the 65-byte signature, v as 27/28, "tacit-v2-identity-root"), so only a wallet that signs the same
  // message the same way every time gives the same root every time; one that does not (some hardware, MPC and smart-contract wallets) would open a new, empty
  // wallet at each opening, and what was sent to the first could never be opened again. So, as at sign-in:
  //   - a smart-contract account is refused (its code is read, as deriveIdentity reads it, while the first prompt is up);
  //   - the first opening of an account on this device (no v2 anchor) asks for the signature twice and goes on only when both give the same root, then keeps
  //     the anchor; nothing is kept when they differ;
  //   - a later opening asks once and goes on only when the root matches the anchor.
  // A refusal is an Error with { code: 'TACIT_V2_REFUSED', kind: 'unstable' | 'contract' | 'changed', refusal, offer, pqId: true, said: true }; its message is
  // the refusal and then `offer` (a page whose v2 wallet opens only with an Ethereum wallet passes its own; the default offers a PQ ID). The root is never
  // persisted here. `expect`: the account the sign-in opened, as for a sign-in. A root kept by a page (keptV2Root) is never refused by this.
  // `guard: false`: one signature and nothing weighed or kept, for a page that asks twice and keeps its own mark (the one-file app's steady.js), so
  // the reader is not asked a third time.
  async function deriveV2Root({ pick, expect, onStep, wc = false, signal = null, follow = false, offer = V2_PQ_OFFER, guard = true } = {}) {
    if (typeof hmac !== 'function') throw new Error('This page cannot make a v2 key.');
    const step = (s, info) => { try { onStep?.(s, info); } catch { } };
    const live = () => { if (signal?.aborted) throw Object.assign(new Error('Cancelled in your wallet.'), { code: 4001, cancelled: true }); };
    live();
    step('account');
    const want = expect ? String(expect).toLowerCase().replace(/^0x/, '') : null;
    const onConnect = () => step('connect');
    const c = await accountFor({ pick, want, wc, onConnect, follow, step, signal, live });
    const { provider, address } = c;
    if (!guard) {
      step('sign-v2', { of: 1 });
      const root = await signV2Root({ provider, address, live });
      use(c);
      return root;
    }
    const anchor = readV2Anchor(address);
    const reading = anchor ? null : codeOf(provider, address);
    const early = reading ? await capped(reading, CODE_WAIT_MS, STILL_READING) : '0x';
    if (isContractCode(early)) throw v2Refusal('contract', offer);
    live();
    step('sign-v2', { of: anchor ? 1 : 2 });
    const root = await signV2Root({ provider, address, live });
    try {
      if (early === STILL_READING && isContractCode(await reading)) throw v2Refusal('contract', offer);
      if (anchor) {
        if (v2Fingerprint(address, root) !== anchor) throw v2Refusal('changed', offer);
      } else {
        step('confirm', { of: 2 });
        const again = await signV2Root({ provider, address, live });
        const same = sameBytes(again, root);
        again.fill(0);
        if (!same) throw v2Refusal('unstable', offer);
        writeV2Anchor(address, v2Fingerprint(address, root));
      }
    } catch (e) { root.fill(0); throw e; }
    use(c);
    return root;
  }

  // A v2 root a page kept for an account (starfish/wallet/remember.js), weighed against the guard above without asking the wallet anything. The kept root always
  // stays the page's to use (its balances, sends and withdrawals): this says only whether opening the account afresh would now be refused, so the page can
  // offer to move what it holds out while it is still open. With no anchor yet the kept root's own becomes it: the kept root is the one that holds the account's
  // funds, so it is the one a later opening must give. -> { ok: true } or { ok: false, kind: 'contract' | 'changed', refusal }
  async function keptV2Root({ address, root, provider: via = null } = {}) {
    const a = bare(address);
    if (!/^[0-9a-f]{40}$/.test(a) || !(root instanceof Uint8Array) || root.length !== 32 || typeof hmac !== 'function') return { ok: true };
    const mine = v2Fingerprint(a, root), anchor = readV2Anchor(a);
    if (anchor && anchor !== mine) return { ok: false, kind: 'changed', refusal: V2_REFUSED.changed };
    const p = via || active || selected;
    const code = p && typeof p.request === 'function' ? await codeOf(p, a) : NO_ANSWER;
    if (isContractCode(code)) return { ok: false, kind: 'contract', refusal: V2_REFUSED.contract };
    if (!anchor) writeV2Anchor(a, mine);
    return { ok: true };
  }

  async function fundTx({ from, to, data, valueWei = 0n }) {
    const provider = currentProvider();
    if (!provider) throw new Error('no Ethereum wallet connected');
    const params = { from: '0x' + String(from).replace(/^0x/, ''), to, data };
    if (valueWei && BigInt(valueWei) > 0n) params.value = '0x' + BigInt(valueWei).toString(16);
    const h = await provider.request({ method: 'eth_sendTransaction', params: [params] });
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(h))) throw new Error('the wallet returned something that is not a transaction hash');
    return h;
  }

  async function chainId() { const p = currentProvider(); if (!p) return null; try { return Number(await p.request({ method: 'eth_chainId' })); } catch { return null; } }

  async function signErc2612({ token, name, version = '1', owner, spender, value, nonce, deadline, provider: via = null }) {
    const provider = via || currentProvider();
    if (!provider) throw new Error('no Ethereum wallet connected');
    const cid = via ? BigInt(await via.request({ method: 'eth_chainId' })) : await chainId();
    if (cid == null) throw new Error('could not read the wallet\'s network');
    const payload = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
        ],
        Permit: [
          { name: 'owner', type: 'address' }, { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      domain: { name, version, chainId: Number(cid), verifyingContract: token },
      message: {
        owner, spender, value: String(value), nonce: String(nonce), deadline: String(deadline),
      },
    };
    const sig = await provider.request({ method: 'eth_signTypedData_v4', params: [owner, JSON.stringify(payload)] });
    const h = String(sig).replace(/^0x/, '');
    if (h.length !== 130) throw new Error('permit signature malformed');
    let v = parseInt(h.slice(128, 130), 16);
    if (v < 27) v += 27;
    return { v, r: '0x' + h.slice(0, 64), s: '0x' + h.slice(64, 128) };
  }

  const provider = () => currentProvider() || null;
  // The wallet in use, under listProviders()'s name for it: { uuid }, or { wc: true } for a wallet app. Null while there is none.
  const using = () => { const p = active || selected; return !p ? null : p.isWalletConnect ? { wc: true } : { uuid: providers.find((x) => x.provider === p)?.info?.uuid || 'injected' }; };
  return { provider, using, available, hasBrowserWallet, listProviders, soleWallet, canPair, selectProvider, deselectProvider, providerLabel, connect, changeAccount, restore, holding, onLate, onElsewhere, forget, disconnect, deriveIdentity, deriveV2Root, keptV2Root, warm, signErc2612, fundTx, chainId, derivationMsg };
}
