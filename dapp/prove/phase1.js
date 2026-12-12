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

// The tool's release (ceremony-phase1/release.sh builds it reproducibly) and its SHA256SUMS, pinned here as tacit-prover pins them
// (device-prover/src/ceremony.rs TOOLS): the line checks the download against this page's hash, not only against a file from the same release.
export const RELEASE = 'https://github.com/z0r0z/tacit/releases/download/ceremony1-v1.0.0';
export const TOOL_SHA256 = {
  'darwin-arm64': '218adede703438f1114d2a0f56db140011b3000898d150c5f9470571ad95a09a',
  'darwin-amd64': 'd46eda01655618ee24e48899db056a350d6af41a573d9c2490c75f941608e065',
  'linux-amd64': '3f4f38ed1dc4eee692ccd0d5197afd37228273c487166686ce171797ce9b5d05',
  'linux-arm64': '5ef14ee49996541de542f649732629981dbfe4622624e478e534745898f0d6be',
  'windows-amd64': '27a22d6152341eb9b3a0d870e41b167a309591586e9724c72ba7aca8c5ebd6cf',
};
// the computers the card has a line for, as its switch names them; 'source' builds the tool from the repo with Go
export const PLATFORMS = [['darwin-arm64', 'Mac'], ['darwin-amd64', 'Intel Mac'], ['linux-amd64', 'Linux'], ['linux-arm64', 'Linux ARM'], ['windows-amd64', 'Windows'], ['source', 'Go']];
export const toolFile = (plat) => `tacit-p1ceremony-${plat}${plat.startsWith('windows') ? '.exe' : ''}`;

// The visitor's computer, from the browser: arch is navigator.userAgentData's 'architecture' where the browser gives it ('arm' or 'x86');
// otherwise a Mac is taken to be Apple silicon (browsers on both say "Intel Mac OS X"), and the switch corrects it.
export function platformGuess(ua = '', platform = '', arch = '') {
  const s = `${ua} ${platform}`.toLowerCase(), a = String(arch || '').toLowerCase();
  if (/windows|win32|win64/.test(s)) return 'windows-amd64';
  if (/mac|iphone|ipad/.test(s)) return a === 'x86' ? 'darwin-amd64' : 'darwin-arm64';
  if (/linux|x11|cros/.test(s) && !/android/.test(s)) return a === 'arm' || /aarch64|arm64|armv8/.test(s) ? 'linux-arm64' : 'linux-amd64';
  return 'darwin-arm64';
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const handleOf = (h) => (ADDR.test(String(h || '').trim()) ? String(h).trim() : '0xYourAddress');
const args = (coord, key, handle) => `contribute --coordinator ${coord} --coordinator-key ${key} --name '<your name>' --handle ${handleOf(handle)}`;

// the source line: a checkout of the repo, so the tool is the one in the repo and not a download
export const contributeCmd = (coord, key, handle = '') => `git clone --depth 1 https://github.com/z0r0z/tacit && cd tacit/ceremony-phase1 && go run ./cmd/tacit-p1ceremony ${args(coord, key, handle)}`;

// The line a contributor pastes for their computer: download the release's tool, check it against the pinned SHA-256, and run it only if it matches.
// Mac and Linux: one chain of && (a line that ends in && goes on to the next), so a failed check stops it before chmod. Windows (PowerShell): curl.exe
// (Windows 10 and 11 ship it; it leaves no mark of the web, so SmartScreen does not stop the tool), then Get-FileHash (SHA-256 by default) gates the run.
// handle: the address the ceremony's points go to (a placeholder when it is not a 0x address).
export function contributeLines({ plat = 'darwin-arm64', coord = PHASE1_COORD, key = PHASE1_KEY, handle = '' } = {}) {
  if (plat === 'source' || !TOOL_SHA256[plat]) return contributeCmd(coord, key, handle);
  const f = toolFile(plat), sha = TOOL_SHA256[plat];
  if (plat.startsWith('windows')) {
    return [
      `curl.exe -fLO ${RELEASE}/${f}`,
      `if ((Get-FileHash ${f}).Hash -eq '${sha}') { .\\${f} ${args(coord, key, handle)} } else { 'The download does not match its SHA-256: not run' }`,
    ].join('\n');
  }
  return [
    `curl -fLO ${RELEASE}/${f} &&`,
    `echo '${sha}  ${f}' | ${plat.startsWith('darwin') ? 'shasum -a 256' : 'sha256sum'} -c - &&`,
    `chmod +x ${f} &&`,
    `./${f} ${args(coord, key, handle)}`,
  ].join('\n');
}

// what to paste it into, and what the computer needs
export function platformHint(plat) {
  if (plat === 'source') return 'Builds the tool from the repo: needs git, Go 1.26 or newer and about 22 GB of free disk.';
  const where = plat.startsWith('darwin') ? 'Paste in Terminal.' : plat.startsWith('windows') ? 'Paste in PowerShell.' : 'Paste in a terminal.';
  const mac = plat.startsWith('darwin') ? ' macOS does not block a tool fetched with curl.' : '';
  return `${where} It runs the tool only if its SHA-256 matches.${mac} Needs about 22 GB of free disk and 4 cores; keep the computer awake and plugged in.`;
}

// -> null (no coordinator yet: the card is not shown), or { state, queue, cmd (the line to run, '' when the ceremony is closed), head }
export function phase1View({ api, coord = PHASE1_COORD, key = PHASE1_KEY, head, plat = 'darwin-arm64', handle = '' }) {
  if (!/^https:\/\/[^/\s]+$/.test(String(api || '')) || !/^https?:\/\/[^/\s'"]+$/.test(String(coord || '')) || !/^[0-9a-f]{64}$/.test(String(key || ''))) return null;
  if (!head) return { state: 'Not reachable right now', queue: '—', cmd: '', head: null };
  const n = `${head.contributions} contribution${head.contributions === 1 ? '' : 's'}`;
  if (head.closed) return { state: `Closed · ${n}`, queue: '—', cmd: '', head: head.sha256 };
  return { state: `Open · ${n}`, queue: String(head.queue), cmd: contributeLines({ plat, coord, key, handle }), head: head.sha256 };
}

// What a contribution earns, from tacit-points' GET /ceremony (worker-relay points-indexer, the ceremony campaign): the most one credit pays (the
// day's cap a point times the points the window gives a credit, CEREMONY_POINTS, 100 by default) while the campaign reads this ceremony's feed and
// has TAC left. null otherwise (the row stays hidden): before the campaign is pointed here it pays nothing for this ceremony.
export const POINTS_PER_CONTRIBUTION = 100n;
export function payView(v, api = PHASE1_API) {
  if (!v || v.enabled !== true || !v.terms || v.terms.off || !v.pocket) return null;
  if (![].concat(v.feed || []).includes(`${api}/api/credits`)) return null;
  let cap, left;
  try { cap = BigInt(v.terms.capWeiPerPoint); left = BigInt(v.pocket.remainingWei); } catch { return null; }
  if (cap <= 0n || left <= 0n) return null;
  return { eachWei: cap * POINTS_PER_CONTRIBUTION, leftWei: left };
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
