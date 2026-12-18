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
export const RELEASE = 'https://github.com/z0r0z/tacit/releases/download/ceremony1-v1.2.0';
export const TOOL_SHA256 = {
  'darwin-arm64': 'c570e911ca510ce7a80a5aee8c4e95ec97b42642f1bed68fb955412aa70c5c52',
  'darwin-amd64': '82a53ddbcf72c7f6f9729b83f9103e065dc1f527b2bc6d5cb4dc0ce9c0f4bb37',
  'linux-amd64': 'b6e15f3070547d49978ae15bb8b4192d62bba3c02a52eef23c31c394e01b525d',
  'linux-arm64': 'c267c1faeb4ed8ce10121aacfe8eb9b963fb88740e35d88f227d4648bfabee73',
  'windows-amd64': '3370a85230a7ea4d212d0b6af76d8dc4a80220bc4b1bec9bc0f834d53ed77913',
};
// the computers the card has a line for, as its switch names them; 'source' builds the tool from the repo with Go
export const PLATFORMS = [['darwin-arm64', 'Mac'], ['darwin-amd64', 'Intel Mac'], ['linux-amd64', 'Linux'], ['linux-arm64', 'Linux ARM'], ['windows-amd64', 'Windows'], ['source', 'Go']];
export const toolFile = (plat) => `tacit-p1ceremony-${plat}${plat.startsWith('windows') ? '.exe' : ''}`;
const cerToolFile = (cer, plat) => `${cer.tool}-${plat}${plat.startsWith('windows') ? '.exe' : ''}`;

// The phase-2 ceremonies (ceremony-bls-phase2/: one tool, tacit-bls-p2ceremony, for both chains), each with its own coordinator, HTTPS
// window (the same proxy code, one Render service a chain) and key; empty until that chain is set up, and then the card lists it. They
// open on the sealed phase 1: the lock-proof keys (SP1's wrap circuit on BLS12-381, 2^24: about 1.6 GB down and back, a streamed
// contribution under 1 GB of memory) and pool v2's (transact.circom, 2^15: a snarkjs zkey of a few MB, seconds of work).
export const P2_RELEASE = 'https://github.com/z0r0z/tacit/releases/download/ceremony2-v1.0.0';   // https://github.com/z0r0z/tacit/releases/download/ceremony2-v1.0.0 once released (ceremony-bls-phase2/release.sh)
export const P2_TOOL_SHA256 = {
  'darwin-arm64': '8d3ecdd7ebb6ff03a2f91025fe8bfa64b249efb9c3035e780e7c72dfe28bd492',
  'darwin-amd64': '41a8eb1ef252ccbfae2f2b891ca621ccc6c11eefcf2c50a61b57a76f9ccc3da0',
  'linux-amd64': '0bdec670bd89a87a12a866a7221483367cdc13d426891df47e84e457827c37cb',
  'linux-arm64': 'e19bec4d8f11d673925f6c042030251f253f7e6ba6adae715e7ccaec7348a5f5',
  'windows-amd64': 'ffdc7ec0e1986d7695b35154c3a8a3621b9a9b4cd9f9340287f60721726b8e04',
};   // the release's SHA256SUMS, as for phase 1 (device-prover ceremony.rs P2_TOOLS pins the same)
export const WRAP_API = 'https://tacit-p2-wrap.onrender.com', WRAP_COORD = 'http://62.182.199.113:40229', WRAP_KEY = 'b98378934e80ff2a2d1c724d27927646fa7ec3c2bccbf404d3dddaf5b0ecc363';
export const POOL_API = 'https://tacit-p2-pool.onrender.com', POOL_COORD = 'http://62.182.199.113:40491', POOL_KEY = '01d49af0ade5734108aa290ae437619553f343ac4d4b9d648b140374b06ba64c';
const PHASE1 = { id: 'phase1', name: 'Phase 1', file: 'phase1', tool: 'tacit-p1ceremony', src: 'ceremony-phase1', release: RELEASE, sha: TOOL_SHA256, disk: 22, api: PHASE1_API, coord: PHASE1_COORD, key: PHASE1_KEY,
  kind: 'Setup ceremony · BLS12-381', title: 'Add your randomness to the setup',
  what: "A public setup on BLS12-381, a stronger curve than the BN254 behind today's proofs. The Praxis lock keys and the private pool's keys are built on it. One honest contribution anywhere in the chain is enough, so each one adds safety. Every contribution is checked in public, and the end is mixed with a Bitcoin block and a drand round announced beforehand.",
  about: 'Your computer streams about 10 GB down, works on it for a few hours in the background, and sends about 10 GB back. A connection of about 15 Mbit/s or better each way finishes inside the five-hour slot.' };
export const CEREMONIES = [
  PHASE1,
  { id: 'wrap', name: 'Lock keys', file: 'phase2', tool: 'tacit-bls-p2ceremony', src: 'ceremony-bls-phase2', release: P2_RELEASE, sha: P2_TOOL_SHA256, disk: 4, api: WRAP_API, coord: WRAP_COORD, key: WRAP_KEY,
    kind: 'Setup ceremony · phase 2 · BLS12-381', title: 'Help unlock txBTC',
    what: 'Lock keys unlock txBTC: lock real bitcoin on Bitcoin, prove it, mint txBTC on Ethereum, and use it across DeFi. No custodian holding your coins, just a proof anyone can check. These are the keys that check it, and one honest contribution is enough to keep them safe. Add yours.',
    about: 'Takes about an hour on most computers (1.6 GB down and back). Copy the line, paste it in a terminal, and leave it open: it waits in line and takes your turn by itself. In a hurry? Pool keys takes a few minutes.' },
  { id: 'pool', name: 'Pool keys', file: 'phase2', tool: 'tacit-bls-p2ceremony', src: 'ceremony-bls-phase2', release: P2_RELEASE, sha: P2_TOOL_SHA256, disk: 1, api: POOL_API, coord: POOL_COORD, key: POOL_KEY,
    kind: 'Setup ceremony · phase 2 · BLS12-381', title: 'Help unlock private Ethereum',
    what: 'Pool keys unlock Tacit\'s new private pool: shield ETH and tokens, send them without showing who paid whom or how much, and swap straight into a private balance. Immutable, on BLS12-381, with no admin keys. One honest contribution is enough to keep these keys safe. Add yours.',
    about: 'Takes a few minutes. Copy the line, paste it in a terminal, done. If someone is ahead of you, leave it open and it takes your turn by itself.' },
];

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
export const contributeCmd = (coord, key, handle = '') => sourceLine(PHASE1, coord, key, handle);
const sourceLine = (cer, coord, key, handle) => `git clone --depth 1 https://github.com/z0r0z/tacit && cd tacit/${cer.src} && go run ./cmd/${cer.tool} ${args(coord, key, handle)}`;

// The line a contributor pastes for their computer: download the release's tool, check it against the pinned SHA-256, and run it only if it matches.
// Mac and Linux: one chain of && (a line that ends in && goes on to the next), so a failed check stops it before chmod. Windows (PowerShell): curl.exe
// (Windows 10 and 11 ship it; it leaves no mark of the web, so SmartScreen does not stop the tool), then Get-FileHash (SHA-256 by default) gates the run.
// handle: the address the ceremony's points go to (a placeholder when it is not a 0x address).
export function contributeLines({ plat = 'darwin-arm64', coord = PHASE1_COORD, key = PHASE1_KEY, handle = '', cer = PHASE1 } = {}) {
  if (plat === 'source' || !cer.sha[plat]) return sourceLine(cer, coord, key, handle);
  const f = cerToolFile(cer, plat), sha = cer.sha[plat], RELEASE = cer.release;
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
export function platformHint(plat, cer = PHASE1) {
  if (plat === 'source') return `Builds the tool from the repo: needs git, Go 1.26 or newer and about ${cer.disk} GB of free disk.`;
  const where = plat.startsWith('darwin') ? 'Paste in Terminal.' : plat.startsWith('windows') ? 'Paste in PowerShell.' : 'Paste in a terminal.';
  const mac = plat.startsWith('darwin') ? ' macOS does not block a tool fetched with curl.' : '';
  return `${where} It runs the tool only if its SHA-256 matches.${mac} Needs about ${cer.disk} GB of free disk and 4 cores; keep the computer awake and plugged in.`;
}

// -> null (no coordinator yet: the card is not shown), or { state, queue, cmd (the line to run, '' when the ceremony is closed), head }
export function phase1View({ api, coord = PHASE1_COORD, key = PHASE1_KEY, head, plat = 'darwin-arm64', handle = '', cer = PHASE1 }) {
  if (!/^https:\/\/[^/\s]+$/.test(String(api || '')) || !/^https?:\/\/[^/\s'"]+$/.test(String(coord || '')) || !/^[0-9a-f]{64}$/.test(String(key || ''))) return null;
  if (!head) return { state: 'Not reachable right now', queue: '—', cmd: '', head: null };
  const n = `${head.contributions} contribution${head.contributions === 1 ? '' : 's'}`;
  if (head.closed) return { state: `Closed · ${n}`, queue: '—', cmd: '', head: head.sha256 };
  return { state: `Open · ${n}`, queue: String(head.queue), cmd: contributeLines({ plat, coord, key, handle, cer }), head: head.sha256 };
}

// One ceremony of the list: its view (phase1View with its own window, coordinator, key, tool and release); null while it is not set up.
export const ceremonyView = (cer, { head, plat = 'darwin-arm64', handle = '' } = {}) => phase1View({ api: cer.api, coord: cer.coord, key: cer.key, head, plat, handle, cer });
// The ceremonies set up so far (a window, a coordinator and a key each), in the list's order: the card shows these.
export const liveCeremonies = (list = CEREMONIES) => list.filter((c) => ceremonyView(c, { head: null }) !== null);
// The ceremony the card opens on: the first open one this computer has not contributed to, else the first open one, else the first.
export function pickCeremony(live, heads = {}, local = null) {
  const open = live.filter((c) => heads[c.id] && !heads[c.id].closed);
  return (open.find((c) => !local?.chains?.[c.id]?.index) || open[0] || live[0] || null)?.id ?? null;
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
  // a prover that takes turns on several ceremonies names each one's receipt (device-prover ceremony.rs status: chains)
  const chains = {};
  if (c.chains && typeof c.chains === 'object') {
    for (const id of ['phase1', 'wrap', 'pool']) {
      const r = c.chains[id]?.receipt;
      chains[id] = { index: r && typeof r === 'object' && Number.isSafeInteger(r.index) && r.index > 0 ? r.index : null };
    }
  }
  return { on: c.on, state: text(c.state) || 'idle', why: text(c.error), index, chains, at: typeof c.chain === 'string' && /^(phase1|wrap|pool)$/.test(c.chain) ? c.chain : null };
}

// -> { state, button (null: none) } for this computer's row: proverUp says tacit-prover answered at all
export function localView({ proverUp, local, cer = PHASE1 }) {
  if (!proverUp) return { state: 'Needs tacit-prover, above', button: null };
  if (!local) return { state: 'Update tacit-prover to take part', button: null };
  if (cer.id !== 'phase1' && !local.chains?.[cer.id]) return { state: 'Update tacit-prover to take part', button: null };
  const index = cer.id === 'phase1' ? local.index : local.chains[cer.id].index;
  if (index) return { state: `Contributed · ${cer.file}-${index}`, button: null };
  if (local.at && local.at !== cer.id && local.state !== 'idle') return { state: 'Taking its turn on another ceremony', button: 'Turn off' };
  if (!local.on) return { state: 'Off', button: 'Turn on' };
  if (local.state === 'contributing') return { state: 'Contributing now', button: 'Turn off' };
  if (local.state !== 'idle') return { state: local.state[0].toUpperCase() + local.state.slice(1), button: 'Turn off' };
  return { state: local.why ? `On · ${local.why}` : 'On · takes a turn while mining', button: 'Turn off' };
}
