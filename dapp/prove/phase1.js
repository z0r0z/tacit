// The phase-1 setup card on /prove/: where the BLS12-381 powers-of-tau ceremony's coordinator is (PHASE1_COORD, the plain-HTTP address the tool
// contributes to; PHASE1_API, the HTTPS window this page reads its head through: ceremony-phase2/proxy/server.mjs on Render, since an HTTPS page
// cannot read a plain-HTTP server; either empty and the card stays out of sight), and what its head says, turned into what the card shows.
// Nothing here reaches a network; app.js reads and paints. Plain HTTP is enough for the tool: the files are public, every one is checked by its
// hash, and the receipt must be signed by PHASE1_KEY and name the contribution the tool made.
// The ceremony: ceremony-phase1/ (2^25). A contribution is made by tacit-prover or the command-line tool: it streams about 10 GB down and back up and
// takes hours of CPU, which a browser tab cannot hold; this page says where the ceremony stands and gives the line to run.

export const PHASE1_API = 'https://tacit-p1-ceremony.onrender.com';   // the HTTPS window onto the coordinator, no trailing slash
export const PHASE1_COORD = 'http://136.36.139.116:18518';   // the coordinator itself, where the tool contributes
export const PHASE1_KEY = '109b804e1e20c7800965130016dcb1550e0de087f6e032057ad822588ee621ab';   // its ed25519 public key (64 hex digits): the tool checks the receipt against it
export const SOURCE = 'https://github.com/z0r0z/tacit/tree/main/ceremony-phase1';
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
export const contributeCmd = (coord, key) => `git clone https://github.com/z0r0z/tacit && cd tacit/ceremony-phase1 && go run ./cmd/tacit-p1ceremony contribute --coordinator ${coord} --coordinator-key ${key} --name '<your name>'`;

// -> null (no coordinator yet: the card is not shown), or { state, queue, cmd (the line to run, '' when the ceremony is closed), head }
export function phase1View({ api, coord = PHASE1_COORD, key = PHASE1_KEY, head }) {
  if (!/^https:\/\/[^/\s]+$/.test(String(api || '')) || !/^https?:\/\/[^/\s'"]+$/.test(String(coord || '')) || !/^[0-9a-f]{64}$/.test(String(key || ''))) return null;
  if (!head) return { state: 'Not reachable right now', queue: '—', cmd: '', head: null };
  const n = `${head.contributions} contribution${head.contributions === 1 ? '' : 's'}`;
  if (head.closed) return { state: `Closed · ${n}`, queue: '—', cmd: '', head: head.sha256 };
  return { state: `Open · ${n}`, queue: String(head.queue), cmd: contributeCmd(coord, key), head: head.sha256 };
}

// tacit-prover's GET /ceremony (device-prover/src/ceremony.rs), reduced to what the card uses: an older prover answers nothing (null)
export function cleanLocal(c) {
  if (!c || typeof c !== 'object' || typeof c.on !== 'boolean') return null;
  const text = (x) => (typeof x === 'string' && x.trim() ? x.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : null);
  const index = c.receipt && typeof c.receipt === 'object' && Number.isSafeInteger(c.receipt.index) && c.receipt.index > 0 ? c.receipt.index : null;
  return { on: c.on, state: text(c.state) || 'idle', why: text(c.error), index };
}

// -> { state, button (null: none) } for this computer's row: proverUp says tacit-prover answered at all
export function localView({ proverUp, local }) {
  if (!proverUp) return { state: 'Needs tacit-prover, above', button: null };
  if (!local) return { state: 'Update tacit-prover to take part', button: null };
  if (local.index) return { state: `Contributed · phase1-${local.index}`, button: null };
  if (!local.on) return { state: 'Off', button: 'Turn on' };
  if (local.state === 'contributing') return { state: 'Contributing now', button: 'Turn off' };
  if (local.state !== 'idle') return { state: local.state[0].toUpperCase() + local.state.slice(1), button: 'Turn off' };
  return { state: local.why ? `On · ${local.why}` : 'On · takes a turn while mining', button: 'Turn off' };
}
