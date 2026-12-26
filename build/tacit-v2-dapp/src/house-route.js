// The house leader is reached the way the main site reaches it: over Tacit's private route. A request is sealed to the leader's gateway key and carried
// by a forwarder, so the forwarder sees this browser's internet address and not the request, and the leader sees the request and not the address.
// When no forwarder carries a request:
//   - a read that names nothing of the reader's (the fee, the state) goes to the leader straight, and the route is left alone for a minute;
//   - what names what the reader does (a spend, a posted spend, an address published or looked up, a registration) is not sent until the reader has said
//     yes, once a visit; a "no" sends nothing and is not asked again for a minute;
//   - a spend's receipt, which the page asks for on its own while a spend lands, is never asked about: it waits for the route, or for that yes.
// A leader the reader added is reached straight, always: the route carries the house leader only, and the page says so.
//   base: the house leader's address. routed(url, init): the request over the route, which rejects when the route cannot carry it and never sends it
//   straight. straight(url, init): the plain request. ask(): the reader's yes or no.
export const ROUTE_DOWN = 'The private route to the house leader is not answering, so nothing was sent to it straight. Try again in a minute, or use another leader (Settings → Leaders).';
const NAMES = /^\/(receipt|address|register)(\/|$)/, ASKED = /^\/(address|register)(\/|$)/;
export function makeHouseFetch({ base, routed, straight, ask, now = () => Date.now(), restMs = 60_000, readWaitMs = 5000, sendMs = 15_000 }) {
  let agreed = false, asking = null, declinedUntil = 0, restUntil = 0;
  const down = () => Object.assign(new Error(ROUTE_DOWN), { routeDown: true });
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if (agreed || !u.startsWith(`${base}/`)) return straight(url, init);
    const method = String(init.method || 'GET').toUpperCase(), path = u.slice(base.length).split('?')[0];
    if (method === 'GET' && !NAMES.test(path)) {
      if (now() < restUntil) return straight(url, init);
      let timer;
      try { return await Promise.race([routed(url, init), new Promise((_, no) => { timer = setTimeout(() => no(new Error('the route did not answer in time')), readWaitMs); })]); }
      catch { restUntil = now() + restMs; return straight(url, init); }
      finally { clearTimeout(timer); }
    }
    try { return await routed(url, init); }
    catch (e) {
      if (method === 'GET' && !ASKED.test(path)) throw down();
      if (!agreed) {
        if (now() < declinedUntil) throw down();
        asking ||= Promise.resolve().then(ask).then((yes) => yes === true, () => false).finally(() => { asking = null; });
        if (!(await asking)) { declinedUntil = now() + restMs; throw down(); }
        agreed = true;
      }
      // (the request's own time limit may have run out while the route was tried and the reader read the question: sent straight, it gets its own)
      return straight(url, init.signal?.aborted ? { ...init, signal: AbortSignal.timeout(sendMs) } : init);
    }
  };
  return Object.assign(fetcher, { straightNow: () => agreed });
}
