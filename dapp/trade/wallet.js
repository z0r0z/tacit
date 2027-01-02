
import { guardProvider, declinedWords } from '../wallet-prompts.js';

export const MAINNET = '0x1';
export class UserStopped extends Error { constructor(quick = false) { super(declinedWords({ quick }, 'Nothing was sent.')); this.userStopped = true; this.quick = quick; } }
export const hexChain = (c) => { try { return `0x${BigInt(c).toString(16)}`; } catch { return null; } };
function plain(e) {
  const m = e?.message || '';
  if (e?.code === 4001 || /user (rejected|denied)|rejected the request|request rejected|denied (transaction|message)/i.test(m)) return new UserStopped(!!e?.quick);
  if (e?.code === -32002 || /already (pending|processing)|request of type .* pending/i.test(m)) return new Error('Your wallet already has a request open. Answer it there, then try again.');
  if (e?.code === 4100 && !/WalletConnect/.test(m)) return new Error('Your wallet is locked or has not allowed this site. Unlock it and connect again.');
  if (/chain.*not approved|does not support 'wallet_switchEthereumChain'/i.test(m)) return new Error('Your wallet app did not allow Ethereum. Disconnect, then connect again.');
  return e;
}
const lacks = (e) => e?.code === -32601 || e?.code === 4200 || /not (supported|implemented|found)|unsupported|does not (exist|support)|unknown method|invalid method/i.test(e?.message || '');
const lcs = (a) => String(a || '').toLowerCase();
const revokeSite = (provider) => Promise.race([
  Promise.resolve().then(() => provider?.request?.({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })).catch(() => {}),
  new Promise((done) => setTimeout(done, 1500)),
]);

export function makeWallet({ rpc, leave = null, busy = () => false }) {
  const found = new Map();
  const W = { prov: null, name: '', uuid: null, account: null, chain: null, listeners: new Set() };
  const emit = () => { for (const f of W.listeners) f(); };
  addEventListener('eip6963:announceProvider', (e) => { if (e.detail?.provider?.request) found.set(e.detail.info?.uuid || String(found.size), e.detail); });
  dispatchEvent(new Event('eip6963:requestProvider'));
  const available = () => {
    const l = [...found.values()];
    // Brave's own wallet is not always announced: with another wallet installed it is only at window.braveEthereum, and a Brave that does not announce leaves it as window.ethereum.
    // Either way it is listed beside the announced wallets, unless one of them already is it. (The two ids here are evm-wallet.js's for the same wallets.)
    for (const b of [globalThis.braveEthereum, globalThis.ethereum?.isBraveWallet ? globalThis.ethereum : null]) {
      if (b?.request && !l.some((w) => w.provider === b || /brave/i.test(`${w.info?.rdns} ${w.info?.name}`))) l.push({ info: { uuid: 'brave-wallet', name: 'Brave Wallet', rdns: 'com.brave.wallet' }, provider: b });
    }
    if (!l.length && globalThis.ethereum?.request) l.push({ info: { uuid: 'injected', name: 'Browser wallet' }, provider: globalThis.ethereum });
    const rank = (w) => (idOf(w) === last ? 0 : w.provider?.isWalletConnect ? 2 : 1);
    return l.sort((a, b) => rank(a) - rank(b));
  };
  const wrap = async (p) => { try { return await p; } catch (e) { throw plain(e); } };
  const req = (method, params) => wrap(W.prov.request({ method, params }));

  let off = null;
  const KEY = 'tacit-trade-wallet';
  const idOf = (w) => w.info?.rdns || w.info?.name || 'Browser wallet';
  let last = null;
  try { last = localStorage.getItem(KEY); } catch { }
  const remember = (w) => { last = w ? idOf(w) : null; try { if (w) localStorage.setItem(KEY, last); else localStorage.removeItem(KEY); } catch { } };
  // `silent`: only what the wallet shows without a prompt (false when that is nothing). `signal`: the person's Cancel, after which an answer connects nothing.
  async function connect(w, { silent = false, signal = null } = {}) {
    const prov = guardProvider(w.provider), ask = async (method, params) => {
      const r = await wrap(prov.request({ method, params }));
      if (signal?.aborted) throw new UserStopped();
      return r;
    };
    const accounts = await ask(silent ? 'eth_accounts' : 'eth_requestAccounts');
    if (silent && !accounts?.[0]) return false;
    const chain = hexChain(await ask('eth_chainId'));
    off?.(); off = null;
    W.prov = prov; W.name = w.info?.name || 'Wallet'; W.uuid = w.info?.uuid || null;
    W.account = accounts?.[0] ? String(accounts[0]) : null; W.chain = chain;
    const onAccounts = (a) => { if (prov === W.prov) { W.account = a?.[0] ? String(a[0]) : null; emit(); } }, onChain = (c) => { if (prov === W.prov) { W.chain = hexChain(c); emit(); } };
    prov.on?.('accountsChanged', onAccounts); prov.on?.('chainChanged', onChain);
    off = () => { prov.removeListener?.('accountsChanged', onAccounts); prov.removeListener?.('chainChanged', onChain); };
    remember(w);
    emit();
    return true;
  }
  async function chooseAccount() {
    if (!W.prov) throw new Error('Connect a wallet first.');
    try { await req('wallet_requestPermissions', [{ eth_accounts: {} }]); }
    catch (e) { throw lacks(e) ? new Error('Choose another account in your wallet. This page follows it.') : e; }
    const a = (await req('eth_accounts'))?.[0], next = a ? String(a) : null;
    if (next !== W.account) { W.account = next; emit(); }
  }
  async function restore() {
    let id = null;
    try { id = localStorage.getItem(KEY); } catch { }
    if (!id) return false;
    for (let i = 0; i < 6 && !available().some((w) => idOf(w) === id); i++) { dispatchEvent(new Event('eip6963:requestProvider')); await new Promise((r) => setTimeout(r, 100)); }
    const w = available().find((x) => idOf(x) === id);
    listenLate(w);
    if (!w) return false;
    try { return await connect(w, { silent: true }); } catch { return false; }
  }
  // The remembered wallet was not ready when the page loaded (an extension still starting, a wallet still locked): it is asked again, silently, when it
  // announces itself, when it opens, and when the page is looked at (as evm-wallet.js onLate).
  let lateOn = false, lateBusy = false, lateAt = 0;
  const heardFrom = new WeakSet();
  function goLate(gap = 0) {
    if (W.prov || lateBusy || Date.now() - lateAt < gap) return;
    lateBusy = true; lateAt = Date.now();
    restore().catch(() => {}).finally(() => { lateBusy = false; });
  }
  function listenLate(w) {
    if (w?.provider && !heardFrom.has(w.provider)) { heardFrom.add(w.provider); try { w.provider.on?.('accountsChanged', (a) => { if (a?.length) goLate(); }); } catch { } }
    if (lateOn) return;
    lateOn = true;
    addEventListener('eip6963:announceProvider', (e) => { let id = null; try { id = localStorage.getItem(KEY); } catch { } if (id && e.detail && idOf(e.detail) === id) setTimeout(() => goLate(1000), 50); });
    addEventListener('focus', () => goLate(1000));
    globalThis.document?.addEventListener?.('visibilitychange', () => { if (!document.hidden) goLate(1000); });
  }
  addEventListener('storage', (e) => {
    if (e.storageArea !== localStorage || (e.key !== KEY && e.key !== null)) return;
    if (e.newValue) { if (!W.prov) restore().catch(() => {}); return; }
    const prov = W.prov;
    if (!prov || busy()) return;
    off?.(); off = null; last = null;
    W.prov = null; W.name = ''; W.uuid = null; W.account = null; W.chain = null;
    emit();
    if (prov.isWalletConnect) Promise.resolve(leave?.(prov)).catch(() => {});
  });
  async function disconnect() {
    off?.(); off = null;
    const prov = W.prov;
    W.prov = null; W.name = ''; W.uuid = null; W.account = null; W.chain = null;
    remember(null);
    emit();
    try { await (prov?.isWalletConnect ? leave?.(prov) : revokeSite(prov)); } catch { }
  }
  const same = (from) => { if (from && String(from).toLowerCase() !== String(W.account || '').toLowerCase()) throw new Error('The wallet’s account changed. Nothing was sent; review it again.'); };
  async function ensureMainnet() {
    W.chain = hexChain(await req('eth_chainId'));
    if (W.chain === MAINNET) return;
    await req('wallet_switchEthereumChain', [{ chainId: MAINNET }]);
    W.chain = hexChain(await req('eth_chainId'));
    if (W.chain !== MAINNET) throw new Error('Switch your wallet to Ethereum mainnet.');
  }
  async function ensureChain(chain) {
    const want = hexChain(chain.id);
    W.chain = hexChain(await req('eth_chainId'));
    if (W.chain === want) return;
    try { await req('wallet_switchEthereumChain', [{ chainId: want }]); }
    catch (e) {
      if (!(e?.code === 4902 || /unrecogni[sz]ed|not been added|unknown chain|try adding/i.test(e?.message || ''))) throw e;
      await req('wallet_addEthereumChain', [{ chainId: want, chainName: chain.name, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: chain.rpc, blockExplorerUrls: [chain.explorer], ...(chain.icon ? { iconUrls: [chain.icon] } : {}) }]);
      if (hexChain(await req('eth_chainId')) !== want) await req('wallet_switchEthereumChain', [{ chainId: want }]);
    }
    W.chain = hexChain(await req('eth_chainId'));
    if (W.chain !== want) throw new Error(`Switch your wallet to ${chain.name}, then try again.`);
  }
  async function sendTx({ to, data, value = 0n, from = null, chain = null, gas = null }) {
    same(from);
    const on = chain ? hexChain(chain.id) : MAINNET;
    if (on !== MAINNET) await ensureChain(chain); else await ensureMainnet();
    same(from);
    const sender = from || W.account, n0 = Promise.resolve(read0('eth_getTransactionCount', [sender, 'pending'])).then(BigInt, () => null);   // (read while the wallet is being asked)
    const h = await req('eth_sendTransaction', [{ from: sender, ...(to ? { to } : {}), data, ...(value ? { value: '0x' + BigInt(value).toString(16) } : {}), ...(gas ? { gas: '0x' + BigInt(gas).toString(16) } : {}), chainId: on }]);   // (named, so a wallet that has moved to another chain since refuses it)
    Promise.all([n0, actOf()]).then(([n, m]) => { if (n != null && m?.guessSeen) GUESS.set(lcs(h), m.guessSeen({ from: sender, to, value, data, nonce: n })); }).catch(() => {});
    return h;
  }
  // What the wallet was asked to send and the nonce it most likely used, by hash: where no node holds the transaction (a private mempool) the wait and the trace still have something to go on.
  const GUESS = new Map();
  const read0 = (m, p) => rpc(m, p);
  const BATCH_NO = [4200, -32601, -32602, 5700, 5710, 5740, 5750, 5760], noBatch = new Set();
  async function canBatch() {
    if (!W.prov || !W.account || noBatch.has(lcs(W.account))) return false;
    const caps = await Promise.race([W.prov.request({ method: 'wallet_getCapabilities', params: [W.account] }), new Promise((r) => setTimeout(() => r(null), 4000))]).catch(() => null);
    if (!caps || typeof caps !== 'object') return false;
    const at = (id) => Object.keys(caps).find((k) => { try { return BigInt(k) === BigInt(id); } catch { return false; } });
    return ['supported', 'ready'].includes(caps[at(1) ?? at(0)]?.atomic?.status);
  }
  async function sendCalls(calls, { from = null, sent = () => {} } = {}) {
    same(from);
    await ensureMainnet();
    same(from);
    let id;
    try {
      const r = await W.prov.request({ method: 'wallet_sendCalls', params: [{ version: '2.0.0', chainId: MAINNET, from: from || W.account, atomicRequired: true,
        calls: calls.map(({ to, data, value }) => ({ to, data, value: '0x' + BigInt(value || 0).toString(16) })) }] });
      id = typeof r === 'string' ? r : r?.id;
    } catch (e) {
      if (!BATCH_NO.includes(e?.code)) throw plain(e);
      noBatch.add(lcs(W.account));
      throw Object.assign(new Error('Your wallet does not send these together.'), { noBatch: true });
    }
    const unknown = (m) => Object.assign(new Error(m), { said: true });
    if (!id) throw unknown('Your wallet did not say what it sent. Check its activity before trying again.');
    sent();
    for (let i = 0, quiet = 0; i < 600; i++) {
      const st = await Promise.race([W.prov.request({ method: 'wallet_getCallsStatus', params: [id] }), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 9000))])
        .then((x) => { quiet = 0; return x; }, () => { if (++quiet > 9) throw unknown('Your wallet sent it but cannot say how it went. Check its activity before trying again.'); return null; });
      const rs = st?.receipts || [], q = String(st?.status ?? '');
      if (rs.some((r) => r?.status === '0x0') || /^(400|500|600)$/.test(q) || /fail|revert|reject/i.test(q)) throw new Error('The wallet’s transaction failed. Nothing was lost but its network fee.');
      const last = rs[rs.length - 1], h = last && (q === '200' || /CONFIRMED|SUCCESS/i.test(q) || rs.length >= calls.length) ? last.transactionHash || last.hash : null;
      if (h) return h;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw unknown('Your wallet has not confirmed it yet. Check its activity before trying again.');
  }
  async function signPermit({ token, name, spender, value, deadline, nonce, owner = null }) {
    same(owner);
    await ensureMainnet();
    same(owner);
    const typed = {
      types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
        Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit', domain: { name, version: '1', chainId: 1, verifyingContract: token },
      message: { owner: owner || W.account, spender, value: String(value), nonce: String(nonce), deadline: String(deadline) },
    };
    const sig = await req('eth_signTypedData_v4', [owner || W.account, JSON.stringify(typed)]);
    const h = String(sig).replace(/^0x/, '');
    if (h.length !== 130) throw new Error('The wallet returned a signature of the wrong length.');
    let v = parseInt(h.slice(128, 130), 16); if (v < 27) v += 27;
    return { v, r: '0x' + h.slice(0, 64), s: '0x' + h.slice(64, 128) };
  }
  // Any EIP-712 message the caller has built (a listing for the shop). -> the signature: 65 bytes with v as 27 or 28 from an account with a key, or what a
  // smart-contract account returns as it is (the contract asking checks it with ERC-1271).
  async function signTyped(typed, owner = null) {
    same(owner);
    await ensureMainnet();
    same(owner);
    const sig = await req('eth_signTypedData_v4', [owner || W.account, JSON.stringify(typed)]);
    same(owner);
    const h = String(sig).replace(/^0x/, '');
    if (!/^[0-9a-fA-F]+$/.test(h) || h.length < 130 || h.length % 2) throw new Error('The wallet returned a signature that cannot be used.');
    if (h.length !== 130) return '0x' + h;
    let v = parseInt(h.slice(128, 130), 16); if (v < 27) v += 27;
    return '0x' + h.slice(0, 128) + v.toString(16).padStart(2, '0');
  }
  async function signMessage(message, from = null) {
    same(from);
    const hex = [...new TextEncoder().encode(message)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const sig = String(await req('personal_sign', ['0x' + hex, from || W.account]));
    same(from);
    if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error('This wallet signs in a form that cannot be checked here (a smart-contract wallet). Use an account with its own key.');
    return sig;
  }
  async function watchAsset(options) {
    if (!W.prov) return false;
    try { return !!(await req('wallet_watchAsset', { type: 'ERC20', options })); } catch { return false; }
  }
  // A wallet's "speed up" and "cancel" send another transaction at the same nonce, and the first hash never confirms. While it waits, now and then
  // the chain is asked whether a mined transaction has taken that nonce (activity.js lookReplaced, loaded the first time it is wanted): the same call
  // at a higher fee gives its receipt, under its own hash (`transactionHash`), and anything else means the first never ran, which is thrown.
  let acts = null;
  const actOf = () => (acts ||= import('../activity.js').catch(() => null));
  async function receipt(hash, { timeoutMs = 5 * 60e3, every = null, read = rpc, where = 'Etherscan', look = null, probeMs = 15e3 } = {}) {
    const t0 = Date.now(), st = { last: t0, seen: GUESS.get(lcs(hash)) || null, found: null };
    for (;;) {
      if (st.found && !st.found.same) throw Object.assign(new Error('It was replaced in your wallet, by a cancel or another transaction, before it was mined.'), { replaced: true, hash: st.found.hash });
      const r = await read('eth_getTransactionReceipt', [st.found ? st.found.hash : hash]).catch(() => null);
      if (r) return r;
      if (Date.now() - t0 > timeoutMs) throw Object.assign(new Error(`Sent, not confirmed yet. Check it on ${where} before sending anything again.`), { seen: st.seen });   // (what was learned of it goes with the error: see trace)
      if (!st.found && Date.now() - st.last >= probeMs) {
        st.last = Date.now();
        const f = look || (await actOf())?.lookReplaced, v = f ? await f({ read, hash, seen: st.seen }).catch(() => ({})) : {};
        if (v.seen) st.seen = v.seen;
        if (v.found) st.found = v.found;
      }
      await new Promise((res) => setTimeout(res, every ?? (Date.now() - t0 < 90e3 ? 1000 : 3000)));
    }
  }
  // What became of a transaction whose wait ran out, asked again when a page next needs to know (activity.js traceTx). `seen` is the `seen` on the error the wait threw.
  // { landed: receipt } (its own, or a speed-up's: `transactionHash` says which), { pending }, { replaced: hash } (a cancel took its place: it never ran), { dropped }, { unknown }.
  // Throws when the chain could not be read; where activity.js could not be loaded there is no telling, which is { unknown } (a page then does what it does with no `seen`).
  async function trace(hash, seen = null, { read = rpc } = {}) {
    const m = await actOf();
    return m?.traceTx ? m.traceTx({ read, hash, seen }) : { unknown: true };
  }
  return { state: W, available, connect, restore, disconnect, chooseAccount, ensureMainnet, ensureChain, sendTx, canBatch, sendCalls, signPermit, signTyped, signMessage, receipt, trace, watchAsset, onChange: (f) => { W.listeners.add(f); return () => W.listeners.delete(f); } };
}
