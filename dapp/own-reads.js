// What our services say of one wallet, for the pages that show it: its points and what it can claim (the Portfolio, /rewards/, /pay/eth/ and the mark on the wallet button), its part in a season's
// campaign (/farm/, /prove/, /vault/, tETH on Bitcoin), who it votes through (/govern/) and whether it may post in the chat.
// Each of these reads names the wallet, so our API is asked by the private route alone (private-route.js ownFetch): it sees a forwarder and not the person, and a points service sees the API. When the
// road is down the read fails and the page says so; it is never sent in the open. What names nobody (a campaign's terms, a leaderboard) is not asked here.
const API = 'https://api.tacit.finance';
const route = () => import('/private-route.js?cb=5190c3fe');
const within = (ms, s) => (s && AbortSignal.any ? AbortSignal.any([s, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

// A fetch for those reads and nothing else. The road is taken anew for each: one that failed would be left alone for a minute.
export const ownFetch = (url, init) => route().then((m) => m.ownFetch()(url, init));
// (for the mark by the wallet button, which every page reads and none needs: the forwarders alone, without the public relays the road falls back on)
export const ownFetchNear = (url, init) => route().then((m) => m.ownFetch({ nostr: false })(url, init));

// One read's answer, or null whatever went wrong. `path` as the API has it: /claim/0x…, /s2/points/0x…, /s2/lp?address=0x…
export const ownJson = (path, { ms = 20e3, signal = null, near = false } = {}) => (near ? ownFetchNear : ownFetch)(`${API}${path}`, { signal: within(ms, signal) })
  .then((r) => (r.ok ? r.json() : null)).catch(() => null);
