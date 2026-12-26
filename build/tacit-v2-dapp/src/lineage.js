// Where this page is served from, as tacit.wei's page reads it: a version of the tacit.wei lineage (TacitPay8244) stores the page on Ethereum.
// An <address>.w4eth.io (or w3eth.io, 1.w3link.io, eth.limo) host names the contract; tacit.wei.limo and tacit.gwei.limo are resolved through WNS
// and GNS. A newer version is pointed to only when tacit.wei itself now resolves to it, so the lineage alone (whoever its steward is) cannot steer
// an earlier version anywhere, and nothing is redirected.
// Signing in is the account's key, so it is asked without a question only where the page is known: tacit.wei.limo, tacit.gwei.limo, tacit.finance,
// this computer (a file or localhost), or a w4eth.io / wei.limo / gwei.limo host whose contract is tacit.wei's or one tacit.wei follows. Anywhere
// else the reader is asked first.
const WNS = '0x0000000000696760e15f265e828db644a0c242eb', GNS = '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6';
const TACIT_WEI = 'fa79457ac14c695d77c9fd1a03c40a9406f456c5dff814af7b11a140c9a94095';   // namehash("tacit.wei"), WNS's id for it
const RESOLVE = '0x4f896d4f', LATEST = '0x52bfe789';                                    // resolve(uint256), latest()
const KNOWN = ['tacit.wei.limo', 'tacit.gwei.limo', 'tacit.finance', 'www.tacit.finance'];

export function makeLineage({ crossRead, endpoints, quorum = () => 2, location = globalThis.location, keccak, utf8 = (s) => new TextEncoder().encode(s) }) {
  const host = String(location?.hostname || '').toLowerCase();
  const local = location?.protocol === 'file:' || /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(host) || host.endsWith('.localhost');
  const state = { ok: KNOWN.includes(host) || local ? true : null, here: null, tip: null, home: null };
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const namehash = (name) => { let n = new Uint8Array(32); for (const l of name.split('.').reverse()) n = keccak(new Uint8Array([...n, ...keccak(utf8(l))])); return hex(n); };
  const addrOf = (w) => ('0x' + String(w || '').slice(-40)).toLowerCase();
  const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(a) && BigInt(a) !== 0n;
  // What these reads decide is where a reader is sent to sign in, so one endpoint's word is never enough for them: `quorum()` endpoints must give the
  // same answer, and more of them than give any other. (An endpoint that lies, alone or while the others are not answering, then shows nothing, where
  // it could have shown a link to a page of its own.)
  const call = async (to, data) => {
    const r = await crossRead(endpoints(), 'eth_call', [{ to, data }, 'latest']);
    if (!r.result || r.result.length < 66 || r.agree < quorum() || r.agree <= (r.differ || []).length) throw new Error('the endpoints did not agree');
    return r.result;
  };
  const resolve = (id, tld = 'wei') => call(tld === 'gwei' ? GNS : WNS, RESOLVE + id).then(addrOf);
  const done = (async () => {
    let here = (/^(0x[0-9a-f]{40})\.(w3eth\.io|w4eth\.io|(?:1\.)?w3link\.io|eth\.limo)$/.exec(host)?.[1] || '').toLowerCase();
    const [, name = '', tld = ''] = /^([a-z0-9-]+)\.(g?wei)\.limo$/.exec(host) || [];
    if (!here && !name) return state;
    const homeAt = resolve(TACIT_WEI);
    homeAt.catch(() => {});
    if (!here) here = name === 'tacit' && tld === 'wei' ? await homeAt : await resolve(namehash(`${name}.${tld}`), tld);
    if (!isAddr(here)) { state.ok ??= false; return state; }
    const [tip, home] = await Promise.all([call(here, LATEST).then(addrOf), homeAt]);
    Object.assign(state, { here, tip, home });
    // a host naming tacit.wei's contract (or one it follows) is safe to sign on only through this project's gateways: another gateway could serve
    // any bytes under the contract's name, so a page from one still asks first; a host naming another contract is not safe either way
    const named = here === home || tip === home;
    if (!named || /(^|\.)(wei\.limo|gwei\.limo|w4eth\.io)$/.test(host)) state.ok ??= named;
    if (isAddr(tip) && tip !== here && home === tip) {
      state.newer = lc(location.href).includes(here.slice(2)) ? location.href.replace(new RegExp(here.slice(2), 'i'), tip.slice(2)) : `https://${tip}.w4eth.io/`;
    }
    return state;
  })().catch(() => state);
  return { state, done };
}
const lc = (s) => String(s).toLowerCase();
