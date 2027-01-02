// The front page's real sheets (dapp/front/sheets.js) with the page's own small helpers (cut out of dapp/front/main.js) in a jsdom document, for the tests of what a form does when it is
// typed in and pressed. Everything a sheet asks the page for beyond those helpers is a stand-in: `over` gives the ones a test cares about, the rest answer with nothing.
//   const { H: { $ }, render, window, ctx } = boot({ body: '<dialog …>', over: { … } });
// `deposits` is whether the older pool takes deposits, `pays` whether the Pay pool does.
import fs from 'node:fs';
import { JSDOM } from '../_jsdom.mjs';

const D = new URL('../../dapp', import.meta.url).pathname;
const M = fs.readFileSync(D + '/front/main.js', 'utf8').split('\n');
export const lineOf = (re, from = 0) => { const i = M.findIndex((l, k) => k >= from && re.test(l)); if (i < 0) throw new Error('no line for ' + re); return i; };
// from a line that starts a statement to the line that closes it (brace count at column 0)
export const block = (re) => { const a = lineOf(re); if (/;\s*$/.test(M[a]) && !/\{\s*$/.test(M[a])) return M[a]; let b = a; while (!/^[})]/.test(M[++b])); return M.slice(a, b + 1).join('\n'); };
export function boot({ body, over = {}, deposits = true, pays = deposits }) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}<div id="toast-container"></div><div id="live"></div><dialog id="pass-dialog"><div id="pass-modal" style="display:none"></div></dialog></body></html>`, { url: 'https://tacit.finance/', pretendToBeVisual: true });
  const { window } = dom, { document } = window;
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  // jsdom has no layout: an element is "visible" unless it or a parent is hidden
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { get() { for (let e = this; e; e = e.parentElement) if (e.hidden) return null; return this.parentElement; }, configurable: true });
  window.HTMLDialogElement && (window.HTMLDialogElement.prototype.showModal = function () { this.open = true; });
  const a = lineOf(/^const \$ = \(s, el = document\)/), b = lineOf(/^const acked = \{\};/);
  const code = [
    M.slice(a, b).join('\n'),
    block(/^function rerender\(name\)/),
    block(/^const VIEW = /), block(/^const segSubAll = /), M[lineOf(/^const SEG_DEPOSIT = /)], block(/^const segSub = /), block(/^function wireSub\(/),
    M[lineOf(/^const SEG_NAME = /)], M[lineOf(/^const SEG_NAME = /) + 1],
    (() => { const k = M.findIndex((l, i) => /^document\.addEventListener\('keydown'/.test(l) && /e\.key !== 'Enter'/.test(M[i + 2])); return M.slice(k, M.findIndex((l, i) => i > k && /^\}\);/.test(l)) + 1).join('\n'); })(),
    block(/^function goOf\(/), M[lineOf(/^const btcTxLink = /)], M[lineOf(/^const btcSentSay = /)], M.slice(lineOf(/^const btcSendErr = /), lineOf(/^const btcSendErr = /) + 2).join('\n'),
  ].join('\n');
  const names = ['window', 'document', 'localStorage', 'sessionStorage', 'NodeFilter', 'requestAnimationFrame', 'matchMedia', 'innerHeight', 'navigator', 'CustomEvent', 'Event', 'CSS', 'MutationObserver', 'homeStakeActive', 'render', 'TACP', 'transactionDialog', 'TAC_CODE', 'tcard', 'syncLink', 'v1DepositsOpen', 'payDepositsOpen', 'DEPOSITS_PAUSED', 'addrView', 'addressId', 'copy', 'calmText', 'walletDeclined', 'declinedWords', 'revertText', 'relayCode', 'proveCapped', 'proofsBusy', 'failText', 'spMsg', 'proved', 'newRun', 'endRun', 'isPasskeyAvailable', 'rpc', 'rpcsOf', 'LOWFUNDS', 'shortOf', 'MEMPOOL'];
  const render = {};
  const esc = { escape: (s) => String(s).replace(/[^\w-]/g, (c) => '\\' + c) };
  const stub = {
    window, document, localStorage: window.localStorage, sessionStorage: window.sessionStorage, NodeFilter: window.NodeFilter, requestAnimationFrame: (f) => setTimeout(f, 0), matchMedia: window.matchMedia, innerHeight: 900, navigator: window.navigator, CustomEvent: window.CustomEvent, Event: window.Event, CSS: esc, MutationObserver: window.MutationObserver,
    homeStakeActive: () => false, render, TACP: { on: false }, transactionDialog: null, TAC_CODE: null, tcard: null, syncLink: () => {}, v1DepositsOpen: () => deposits, payDepositsOpen: () => pays, DEPOSITS_PAUSED: false, addrView: (x, n) => `<span>${x}</span>`, addressId: () => 'AAAA-BBBB', copy: () => {}, calmText: (t) => t, walletDeclined: () => false, declinedWords: () => '', revertText: () => '', relayCode: () => null, proveCapped: () => false, proofsBusy: () => false, failText: () => '', spMsg: () => '', proved: () => false,
    newRun: (sheet) => ({ sheet, check() {}, step() {} }), endRun: () => {}, isPasskeyAvailable: () => false, rpc: over.rpc || (async () => '0x0'), rpcsOf: () => [], LOWFUNDS: /zzz/, shortOf: () => null, MEMPOOL: 'https://mempool.space',
  };
  const out = ['$', '$$', 'strip', 'word', 'addrWord', 'wordAt', 'short', 'now', 'E10', 'store', 'Raw', 'html', 'part', 'mount', 'fmt', 'parseUnits', 'plain', 'big', 'lsKv', 'pctFmt', 'nfmt', 'dfmt', 'dayFmt', 'chainFull', 'chainMark', 'chainTag', 'chainMarks', 'tacitShort', 'viewAddr', 'say', 'sayErr', 'sayLive', 'errText', 'FLASH', 'warn', 'quoteErr', 'idRow', 'sheetOf', 'shown', 'running', 'busy', 'KEPT', 'TICKED', 'clearField', 'keep', 'debounce', 'sleep', 'onEdit', 'tooFine', 'segSub', 'segSubAll', 'wireSub', 'rerender', 'memoRoute', 'pinned', 'RETRY', 'INFLIGHT', 'btcTxLink', 'btcSentSay', 'btcSendErr'];
  const use = names.filter((n) => !new RegExp('^(?:const|let|var|function|async function|class) ' + n + '\\b', 'm').test(code) && !new RegExp('^(?:const|let|var) [^;]*[,{] ?' + n + '\\b(?: =|,| })', 'm').test(code));
  const H = new Function(...use, `${code}\nreturn { ${out.join(', ')} };`)(...use.map((n) => stub[n]));
  const missing = new Set();
  const ctx = new Proxy({ ...H, render, v1DepositsOpen: () => deposits, payDepositsOpen: () => pays, signHere: () => false, ...over }, {      // (signHere: the wallet sheet asks for the sign-in only without a key)
    get(t, k) { if (k in t) return t[k]; if (typeof k === 'symbol') return undefined; missing.add(k); return /^[A-Z][A-Z0-9_]*$/.test(k) ? (t[k] = {}) : (t[k] = () => H.html``); },
  });
  const src = fs.readFileSync(D + '/front/sheets.js', 'utf8').replace(/^import [^\n]*\n/gm, '').replace('export default function install', 'return function install');
  const g = ['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history', 'CustomEvent', 'Event', 'matchMedia', 'requestAnimationFrame', 'CSS', 'activityHistory', 'v1DepositsOpen', 'payDepositsOpen', 'copySecret', 'clearCopied', 'COPIED'];
  // the way a key goes on the clipboard and off it, which the sheets share with the sign-in, on this window's clipboard
  const si = fs.readFileSync(D + '/sign-in.js', 'utf8'), from = si.indexOf('export const COPIED = ');
  if (from < 0) throw new Error('no COPIED in dapp/sign-in.js');
  const clip = new Function('navigator', 'document', 'addEventListener', 'AbortController', `${si.slice(from).replace(/^export /gm, '')}\nreturn { copySecret, clearCopied, COPIED };`)(window.navigator, document, window.addEventListener.bind(window), window.AbortController);
  const vals = { ...stub, ...clip, location: window.location, history: window.history, activityHistory: () => [], requestAnimationFrame: stub.requestAnimationFrame };
  const install = new Function(...g, src)(...g.map((n) => vals[n]));
  const api = install(ctx);
  return { dom, window, document, H, ctx, render, api, missing };
}
export const type = (window, el, text) => { el.value = text; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
