
import { assertNotPausedDeposit } from './deposit-pause.js';

const PROMPTS = new Set([
  'eth_requestAccounts', 'wallet_requestPermissions', 'personal_sign', 'eth_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4',
  'eth_sendTransaction', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_watchAsset', 'wallet_sendCalls',
]);
export const QUIET_MS = 600;
export const RETRY_QUIET_MS = 1200;
export const QUICK_MS = 2000;
export const SLOW_MS = 45e3;
const SHOWN_MS = 300;

// The wallets already guarded, in one set that every copy of this module shares (a page can load it under two cache-bust URLs). Kept here, not
// as a mark on the wallet: MetaMask's window.ethereum is a Proxy that does not pass unknown keys through, so a fixed mark left on it broke a
// Proxy invariant on the next read ("'get' on proxy: property 'Symbol(tacit.promptGuard)' is a read-only and non-configurable data property...")
// and the wallet could not be connected.
const guarded = (globalThis[Symbol.for('tacit.promptGuarded')] ||= new WeakSet());

// Keep checks out of the RPC payload. Other copies of this module can use
// the same installed wrapper, including its quiet period and retry state.
const wrappers = (globalThis[Symbol.for('tacit.promptWrappers')] ||= new WeakMap());
export function assertPromptProvider(provider) {
  const wrapper = wrappers.get(provider);
  // A different version may have installed a queue without per-attempt checks.
  if ((guarded.has(provider) && !wrapper) || (wrapper && provider.request !== wrapper.request)) {
    throw Object.assign(new Error('Wallet provider changed. Reload this page.'), { code: 4100, reloadWallet: true });
  }
}

export async function checkedPrompt(provider, args, beforeAsk) {
  assertPromptProvider(provider);
  const wrapper = wrappers.get(provider);
  if (wrapper?.dispatch) return wrapper.dispatch(args, beforeAsk);
  // Read-only providers have no prompt queue.
  beforeAsk();
  return provider.request(args);
}

// How many prompts this page has put to a wallet that have not been answered. A wallet that is showing a signature request should not also be
// the page's read node (eth-nodes.js walletNode): its extension has the request to serve, and a hung read queued in front of it is how a prompt
// fails to appear.
let openPrompts = 0;
export const promptOpen = () => openPrompts > 0;
const refused = (e) => e?.code === 4001 || /user (rejected|denied)|rejected the request|request rejected|denied (transaction|message)/i.test(String(e?.shortMessage || e?.message || e || ''));

const instantly = (e) => Object.assign(new Error(e?.message || 'User rejected the request.'), { code: e?.code ?? 4001, quick: true, cause: e });

export const declinedWords = (e, tail = '') => (e?.quick
  ? `Your wallet declined it straight away.${tail ? ` ${tail}` : ''} If that was not you, close any request still open in your wallet, then press again.`
  : `Cancelled in your wallet.${tail ? ` ${tail}` : ''}`);

export function guardProvider(provider, { quiet = QUIET_MS, retryQuiet = RETRY_QUIET_MS, quick = QUICK_MS, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  if (!provider || typeof provider.request !== 'function' || guarded.has(provider)) return provider;
  const ask = provider.request;
  let answered = 0;
  const prompted = async (args, beforeAsk) => {
    openPrompts++;
    try { return await promptedNow(args, beforeAsk); } finally { openPrompts--; }
  };
  const promptedNow = async (args, beforeAsk) => {
    for (let tries = 0; ; tries++) {
      const wait = answered + (tries ? retryQuiet : quiet) - now();
      if (wait > 0) await sleep(wait);
      beforeAsk?.();
      const asked = now();
      try {
        const answer = await ask.call(provider, args);
        if (now() - asked >= SHOWN_MS) answered = now();
        return answer;
      } catch (e) {
        const took = now() - asked;
        if (!e?.cancelled && refused(e) && took < quick) {
          answered = now();
          if (tries) throw instantly(e);
          continue;
        }
        if (took >= SHOWN_MS) answered = now();
        throw e;
      }
    }
  };
  const dispatch = (args, beforeAsk) => {
    try {
      if (args?.method === 'eth_sendTransaction') assertNotPausedDeposit(args.params?.[0]);
      if (args?.method === 'wallet_sendCalls') assertNotPausedDeposit(args.params?.[0]?.calls || []);
    } catch (e) { return Promise.reject(e); }
    return PROMPTS.has(args?.method) ? prompted(args, beforeAsk) : ask.call(provider, args);
  };
  const request = args => dispatch(args);
  try {
    Object.defineProperty(provider, 'request', { value: request, writable: true, configurable: true });
    wrappers.set(provider, { request, dispatch });
  } catch {
    wrappers.set(provider, { request: ask });
  }
  guarded.add(provider);
  return provider;
}

export function stillWaiting(tell, { after = SLOW_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let off = null;
  const timer = setTimer(() => { off = tell(); }, after);
  return () => { clearTimer(timer); if (typeof off === 'function') off(); off = null; };
}
