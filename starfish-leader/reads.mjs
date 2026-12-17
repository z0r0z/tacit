// Reads the leader makes of Ethereum that must hold when an endpoint refuses a range, an answer's size, or lags behind.

/// The blocks one eth_getLogs asks for at most, and how many reads that went through in a row before the span grows back.
export const MAX_SPAN = 4000, GROW_AFTER = 20;

// An endpoint's refusal that a smaller request may get past: a range or a result over its limit, an answer too big for it, a timeout.
const SHRINKABLE = /range|limit|too (many|large|big|much)|exceed|more than|query returned|response size|payload|results|window|time ?out|aborted|invalid (params|argument)|10000/i;
// An endpoint that is busy or out of allowance: a smaller request does not help it, and a dozen more only slow the leader while it is down.
const BUSY = /rate.?limit|too many requests|\b429\b|quota|daily|credits|capacity|overload/i;
// A lagging endpoint, which a smaller request does not help: the caller steps its head back instead.
const BEHIND = /beyond current head|after last block|not found|unknown block/i;

const said = (e) => String((e && e.message) || e).slice(0, 200);
const hex = (n) => '0x' + n.toString(16);
let refusedAt = 0;

/// The logs of `filter` for blocks `from`..`to`, in block order, read with `call(method, params)`. One request asks for at most `span.n` blocks (the
/// caller's `span` object keeps what the endpoints take between passes). A request an endpoint refuses for its range or size is asked again as two
/// halves, down to one block: a refusal of one block is thrown, as is any other error (an endpoint that is down, one that lags). After a refusal
/// `span.n` stays at the width that went through. After GROW_AFTER requests in a row it grows again: by doubling while no width was refused, else
/// to halfway to the smallest width that was (`span.hi`), so it settles on the endpoint's own limit in a few probes and then stops asking for more.
/// Each refusal is logged (at most one a half minute): a leader that cannot read the chain's logs must not be silent about it.
export async function readLogs(call, filter, from, to, { span = { n: MAX_SPAN, good: 0 }, log = () => {} } = {}) {
  const out = [];
  let a = from;
  while (a <= to) {
    let w = Math.max(1, Math.min(span.n, to - a + 1)), shrunk = false, refused = 0;
    for (;;) {
      const b = a + w - 1;
      try {
        out.push(...(await call('eth_getLogs', [{ ...filter, fromBlock: hex(a), toBlock: hex(b) }])));
        a = b + 1;
        // (the width is kept only once a smaller request went through: a refusal that no width gets past, a lagging endpoint's, teaches nothing)
        if (shrunk) { span.n = w; span.good = 0; span.hi = Math.min(span.hi || Infinity, refused); } else if (++span.good >= GROW_AFTER) {
          span.good = 0;
          const grown = span.hi ? Math.floor((span.n + span.hi) / 2) : span.n * 2;
          if (grown > span.n) span.n = Math.min(MAX_SPAN, grown);
        }
        break;
      } catch (e) {
        const why = said(e);
        if (w === 1 || BEHIND.test(why) || BUSY.test(why) || !SHRINKABLE.test(why)) throw e;
        if (Date.now() - refusedAt > 30_000) { refusedAt = Date.now(); log({ logsRefused: { from: a, to: b, blocks: w }, error: why, askingFewer: true }); }
        refused = w;
        w = Math.max(1, w >> 1);
        shrunk = true;
      }
    }
  }
  return out;
}

/// Whether a log whose handling keeps failing may be given up on after `tries` passes (`limit`). A landing never is: the leader follows the chain's
/// blocks in order, and one it did not take leaves every later one unreadable, so it holds the cursor and the alarm goes on until it is taken.
export const mayGiveUp = (isLanding, tries, limit) => !isLanding && tries >= limit;

/// Whether the chain is behind the node on EVERY endpoint that answered: `views` are `{ height, state }` as each endpoint read them. A reset
/// (which throws away what the node holds and replays it) is for a reorganisation all of them show, not for one endpoint that lags.
export function allBehind(views, node) {
  if (!views.length) return false;
  return views.every((v) => v.height < node.height || (v.height === node.height && v.state !== node.state));
}
