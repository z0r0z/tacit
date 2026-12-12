// The phase-1 setup card on /prove/: where the BLS12-381 powers-of-tau ceremony's coordinator is (PHASE1_API; empty until one is running, and the
// card stays out of sight), and what its head says, turned into what the card shows. Nothing here reaches a network; app.js reads and paints.
// The ceremony: ceremony-phase1/. A contribution is made by tacit-prover or the command-line tool: it streams a 5 GB file down and back up and
// takes hours of CPU, which a browser tab cannot hold; this page says where the ceremony stands and gives the line to run.

export const PHASE1_API = '';   // the coordinator's https:// address, no trailing slash
export const SOURCE = 'https://github.com/src-company/tacit/tree/main/ceremony-phase1';
export const MIN_RAM_GB = 2;

const count = (x) => (Number.isSafeInteger(Number(x)) && Number(x) >= 0 ? Number(x) : null);

// the coordinator's /api/head, reduced to what the card uses
export function cleanHead(h) {
  if (!h || typeof h !== 'object') return null;
  const index = count(h.index), queue = count(h.queue);
  if (index == null || queue == null || typeof h.closed !== 'boolean') return null;
  return { contributions: index, queue, closed: h.closed, sha256: /^[0-9a-f]{64}$/.test(String(h.sha256)) ? h.sha256 : null };
}

// the line a contributor runs: from a checkout of the repo, so the tool is the one in the repo and not a download
export const contributeCmd = (api) => `git clone https://github.com/src-company/tacit && cd tacit/ceremony-phase1 && go run ./cmd/tacit-p1ceremony contribute --coordinator ${api} --name '<your name>'`;

// -> null (no coordinator yet: the card is not shown), or { state, queue, cmd (the line to run, '' when the ceremony is closed), head }
export function phase1View({ api, head }) {
  if (!/^https:\/\/[^/\s]+$/.test(String(api || ''))) return null;
  if (!head) return { state: 'Not reachable right now', queue: '—', cmd: '', head: null };
  const n = `${head.contributions} contribution${head.contributions === 1 ? '' : 's'}`;
  if (head.closed) return { state: `Closed · ${n}`, queue: '—', cmd: '', head: head.sha256 };
  return { state: `Open · ${n}`, queue: String(head.queue), cmd: contributeCmd(api), head: head.sha256 };
}
