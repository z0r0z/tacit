// node tests/prove-phase1.test.mjs -- the phase-1 setup card on /prove/: the coordinator's head turned into what the card shows
import { readFileSync } from 'node:fs';
import { cleanHead, phase1View, contributeCmd, contributeLines, platformGuess, platformHint, payView, toolFile, PLATFORMS, RELEASE, TOOL_SHA256, POINTS_PER_CONTRIBUTION, PHASE1_API, PHASE1_COORD, PHASE1_KEY, MIN_RAM_GB, cleanLocal, localView, CEREMONIES, ceremonyView, liveCeremonies, pickCeremony, P2_RELEASE, P2_TOOL_SHA256 } from '../dapp/prove/phase1.js';
let fails = 0; const check = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) fails++; };

const API = 'https://p1.example.org', COORD = 'http://198.51.100.7:18518', SHA = 'a'.repeat(64), KEY = 'c'.repeat(64);
const head = (o = {}) => cleanHead({ index: 3, sha256: SHA, size: 4985, url: '/f/phase1-3', closed: false, queue: 2, ...o });

check('the coordinator is pinned: its address, an https window the page may reach, and its key', /^https?:\/\/[^/\s]+$/.test(PHASE1_COORD) && /^https:\/\/[^/\s]+$/.test(PHASE1_API) && /^[0-9a-f]{64}$/.test(PHASE1_KEY) && readFileSync(new URL('../dapp/prove/index.html', import.meta.url), 'utf8').includes(`connect-src 'self' ${PHASE1_API} `));
check('the window the page reads must be a bare https:// origin', ['', 'http://x.org', 'https://x.org/path', 'x.org', 'https://a b'].every((a) => phase1View({ api: a, coord: COORD, key: KEY, head: head() }) === null));
check('the coordinator the tool contributes to must be a bare http(s):// origin', ['', 'ftp://x.org', 'http://x.org/path', 'x.org', "http://a'b", 'http://a b'].every((c) => phase1View({ api: API, coord: c, key: KEY, head: head() }) === null) && phase1View({ api: API, coord: 'https://x.org:8443', key: KEY, head: head() }) !== null);
check('the head is read: contributions so far, the queue, closed, the hash', (() => { const h = head(); return h.contributions === 3 && h.queue === 2 && h.closed === false && h.sha256 === SHA; })());
check('no key, or a malformed one, keeps the card out of sight', phase1View({ api: API, coord: COORD, key: '', head: head() }) === null && phase1View({ api: API, coord: COORD, key: 'C'.repeat(64), head: head() }) === null);
check('a head with odd fields is read as nothing', cleanHead(null) === null && cleanHead('x') === null && cleanHead({ index: -1, queue: 0, closed: false }) === null && cleanHead({ index: 1, queue: 0 }) === null && cleanHead({ index: 'a', queue: 0, closed: false }) === null);
check('an odd hash is dropped, not shown', head({ sha256: 'zz' }).sha256 === null && head({ sha256: 7 }).sha256 === null);
{
  const v = phase1View({ api: API, coord: COORD, key: KEY, head: head() });
  check('an open ceremony says so, counts contributions, shows the queue and the line to run', v.state === 'Open · 3 contributions' && v.queue === '2' && v.cmd === contributeLines({ plat: 'darwin-arm64', coord: COORD, key: KEY }));
  check('one contribution is singular', phase1View({ api: API, coord: COORD, key: KEY, head: head({ index: 1 }) }).state === 'Open · 1 contribution');
  const src = phase1View({ api: API, coord: COORD, key: KEY, head: head(), plat: 'source' }).cmd;
  check('the source line contributes to this coordinator, pins its key, from a shallow checkout of the repo', src === contributeCmd(COORD, KEY) && src.includes(`--coordinator-key ${KEY}`) && src.includes(`--coordinator ${COORD} `) && src.includes('go run ./cmd/tacit-p1ceremony contribute') && src.startsWith('git clone --depth 1 https://github.com/z0r0z/tacit '));
}
// --- the laptop lines: the release's tool, checked against the pinned SHA-256 before it runs
{
  const ADDR = '0x1111111111111111111111111111111111111111';
  const repo = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  check('a line for every computer the release has, and the source line', PLATFORMS.map(([p]) => p).join() === 'darwin-arm64,darwin-amd64,linux-amd64,linux-arm64,windows-amd64,source' && Object.keys(TOOL_SHA256).length === 5);
  check('every pinned hash is 64 hex digits and names a release file', Object.entries(TOOL_SHA256).every(([p, h]) => /^[0-9a-f]{64}$/.test(h) && /^tacit-p1ceremony-(darwin|linux|windows)-(arm64|amd64)(\.exe)?$/.test(toolFile(p))) && toolFile('windows-amd64') === 'tacit-p1ceremony-windows-amd64.exe');
  // tacit-prover fetches the same tool and pins the same hashes: the page and the prover must agree on what the release is
  const rs = repo('contracts/sp1/confidential/device-prover/src/ceremony.rs');
  const rsPin = (os, arch) => (rs.match(new RegExp(`\\("${os}", "${arch}", "([0-9a-f]{64})"\\)`)) || [])[1];
  check('the hashes are the ones tacit-prover pins (device-prover ceremony.rs TOOLS)', rsPin('macos', 'aarch64') === TOOL_SHA256['darwin-arm64'] && rsPin('macos', 'x86_64') === TOOL_SHA256['darwin-amd64'] && rsPin('linux', 'x86_64') === TOOL_SHA256['linux-amd64'] && rsPin('linux', 'aarch64') === TOOL_SHA256['linux-arm64']);
  check('the release is the one tacit-prover downloads from, and the key the one it and the tool pin', rs.includes(`const RELEASE: &str = "${RELEASE}";`) && rs.includes(`const KEY: &str = "${PHASE1_KEY}";`) && repo('ceremony-phase1/client.go').includes(`PinnedCoordinatorKey = "${PHASE1_KEY}"`));
  for (const plat of ['darwin-arm64', 'darwin-amd64', 'linux-amd64', 'linux-arm64']) {
    const l = contributeLines({ plat, coord: COORD, key: KEY, handle: ADDR }).split('\n'), f = toolFile(plat);
    const sum = plat.startsWith('darwin') ? 'shasum -a 256 -c -' : 'sha256sum -c -';
    check(`${plat}: download, check the pinned SHA-256, chmod, run; each step only after the one before (&&)`,
      l.length === 4 && l[0] === `curl -fLO ${RELEASE}/${f} &&` && l[1] === `echo '${TOOL_SHA256[plat]}  ${f}' | ${sum} &&` && l[2] === `chmod +x ${f} &&`
      && l[3] === `./${f} contribute --coordinator ${COORD} --coordinator-key ${KEY} --name '<your name>' --handle ${ADDR}`);
  }
  {
    const l = contributeLines({ plat: 'windows-amd64', coord: COORD, key: KEY, handle: ADDR }).split('\n'), f = toolFile('windows-amd64');
    check('windows: curl.exe (not PowerShell\'s curl alias), and the tool runs only inside the hash check', l.length === 2 && l[0] === `curl.exe -fLO ${RELEASE}/${f}`
      && l[1] === `if ((Get-FileHash ${f}).Hash -eq '${TOOL_SHA256['windows-amd64']}') { .\\${f} contribute --coordinator ${COORD} --coordinator-key ${KEY} --name '<your name>' --handle ${ADDR} } else { 'The download does not match its SHA-256: not run' }`);
  }
  check('no address yet: the handle is a placeholder; an odd one is not put in the line', ['', 'nope', '0x123', `${ADDR}; rm -rf ~`, "0x'"].every((h) => contributeLines({ plat: 'linux-amd64', handle: h }).endsWith('--handle 0xYourAddress') && contributeCmd(COORD, KEY, h).endsWith('--handle 0xYourAddress')));
  check('the address is carried into every line as the handle', PLATFORMS.every(([plat]) => contributeLines({ plat, coord: COORD, key: KEY, handle: ADDR }).includes(`--handle ${ADDR}`)));
  check('the coordinator and key on the card are the pinned ones by default', contributeLines({ plat: 'linux-amd64' }).includes(`--coordinator ${PHASE1_COORD} --coordinator-key ${PHASE1_KEY} `));
  check('an unknown computer gets the source line', contributeLines({ plat: 'plan9-mips', coord: COORD, key: KEY }) === contributeCmd(COORD, KEY));
  // the browser's word for the computer
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const LIN = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const LINARM = 'Mozilla/5.0 (X11; Linux aarch64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const DROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  check('a Mac is taken as Apple silicon, unless the browser says x86', platformGuess(MAC, 'MacIntel') === 'darwin-arm64' && platformGuess(MAC, 'MacIntel', 'x86') === 'darwin-amd64' && platformGuess(MAC, 'MacIntel', 'arm') === 'darwin-arm64');
  check('Windows, Linux and Linux on ARM are told apart', platformGuess(WIN, 'Win32') === 'windows-amd64' && platformGuess(LIN, 'Linux x86_64') === 'linux-amd64' && platformGuess(LINARM, 'Linux aarch64') === 'linux-arm64' && platformGuess(LIN, 'Linux x86_64', 'arm') === 'linux-arm64');
  check('a phone or an unknown browser starts on the Mac line', platformGuess(DROID, 'Linux armv8l') === 'darwin-arm64' && platformGuess('', '') === 'darwin-arm64');
  check('the hint says where to paste it, that the hash is checked, and what the computer needs', platformHint('darwin-arm64').startsWith('Paste in Terminal.') && /curl/.test(platformHint('darwin-amd64')) && platformHint('windows-amd64').startsWith('Paste in PowerShell.') && platformHint('linux-arm64').startsWith('Paste in a terminal.')
    && PLATFORMS.filter(([p]) => p !== 'source').every(([p]) => /SHA-256/.test(platformHint(p)) && /22 GB/.test(platformHint(p))) && /Go 1\.26/.test(platformHint('source')));
  check('the Go line asks for the Go the tool is built with', /^go 1\.26\./m.test(repo('ceremony-phase1/go.mod')));
  // the card's switch has a button for every line, and nothing else
  const html = repo('dapp/prove/index.html');
  check('the switch on the card names each computer once', PLATFORMS.every(([p, name]) => html.includes(`data-p1="${p}" aria-pressed="false">${name}</button>`)) && (html.match(/<button type="button" data-p1="/g) || []).length === PLATFORMS.length);
}
// --- what a contribution pays (tacit-points GET /ceremony)
{
  const FEED = `${API}/api/credits`;
  const view = (o = {}) => ({ enabled: true, feed: FEED, pocket: { totalWei: '2150000000000000000000', creditedWei: '1250000000000000000000', remainingWei: '900000000000000000000' }, terms: { fromDay: 20799, dailyWei: '300000000000000000000', capWeiPerPoint: '200000000000000000' }, ...o });
  const p = payView(view(), API);
  check('a campaign on this ceremony\'s feed with TAC left: the most one contribution pays (cap x 100 points)', p && p.eachWei === 200000000000000000n * 100n && p.eachWei === 20n * 10n ** 18n && p.leftWei === 900n * 10n ** 18n && POINTS_PER_CONTRIBUTION === 100n);
  check('a feed list that includes this ceremony\'s counts', payView(view({ feed: ['https://other.example/api/credits', FEED] }), API) !== null);
  check('the campaign still on the last ceremony\'s feed pays nothing for this one: no row', payView(view({ feed: 'https://tacit-praxis-ceremony.onrender.com/api/credits' }), API) === null);
  check('no TAC left, off, ended terms or an odd view: no row', payView(view({ pocket: { totalWei: '1', creditedWei: '1', remainingWei: '0' } }), API) === null && payView(view({ enabled: false }), API) === null
    && payView(view({ terms: { fromDay: 20802, off: true } }), API) === null && payView(view({ terms: null }), API) === null && payView(view({ terms: { capWeiPerPoint: 'x' } }), API) === null && payView(null, API) === null && payView({ enabled: false }, API) === null);
  check('the points a credit carries are the window\'s default (CEREMONY_POINTS)', /CEREMONY_POINTS \|\| 100\b/.test(readFileSync(new URL('../ceremony-phase2/proxy/server.mjs', import.meta.url), 'utf8')));
  // the live campaign today (still on the Praxis feed, pocket spent) shows no row
  check('today\'s live campaign (Praxis feed, nothing left) shows no row', payView({ enabled: true, endSec: 1798761600, feed: 'https://tacit-praxis-ceremony.onrender.com/api/credits', pocket: { totalWei: '1250000000000000000000', creditedWei: '1250000000000000000000', remainingWei: '0' }, terms: { fromDay: 20782, dailyWei: '1250000000000000000000', capWeiPerPoint: '50000000000000000' } }) === null);
}
{
  const v = phase1View({ api: API, coord: COORD, key: KEY, head: head({ closed: true }) });
  check('a closed ceremony gives no line to run, and shows its last file\'s hash', v.state === 'Closed · 3 contributions' && v.cmd === '' && v.head === SHA && v.queue === '—');
}
{
  const v = phase1View({ api: API, coord: COORD, key: KEY, head: null });
  check('a coordinator that does not answer is said to be unreachable, with no line to run', v.state === 'Not reachable right now' && v.cmd === '');
}
check('the memory the page names is the one the tool enforces (2 GB)', MIN_RAM_GB === 2);
// --- this computer (tacit-prover's /ceremony)
check('an older prover, or none, is read as nothing', cleanLocal(null) === null && cleanLocal({ state: 'idle' }) === null && cleanLocal('x') === null);
check('no prover: the row points up to it, no button', localView({ proverUp: false, local: null }).button === null && localView({ proverUp: false, local: null }).state === 'Needs tacit-prover, above');
check('a prover without the job asks for an update', localView({ proverUp: true, local: null }).state === 'Update tacit-prover to take part');
{
  const off = localView({ proverUp: true, local: cleanLocal({ on: false, state: 'idle', error: 'switched off' }) });
  check('off: says so, button turns it on', off.state === 'Off' && off.button === 'Turn on');
  const idle = localView({ proverUp: true, local: cleanLocal({ on: true, state: 'idle', error: 'the ceremony is not open' }) });
  check('on but waiting: says why, button turns it off', idle.state === 'On · the ceremony is not open' && idle.button === 'Turn off');
  const run = localView({ proverUp: true, local: cleanLocal({ on: true, state: 'contributing' }) });
  check('contributing: says so', run.state === 'Contributing now' && run.button === 'Turn off');
  const wait = localView({ proverUp: true, local: cleanLocal({ on: true, state: 'waiting for the pool job to finish' }) });
  check('other states are shown as the prover says them', wait.state === 'Waiting for the pool job to finish');
  const done = localView({ proverUp: true, local: cleanLocal({ on: true, state: 'done', receipt: { index: 7, name: 'tacit-prover' } }) });
  check('done: names its place in the chain, no button', done.state === 'Contributed · phase1-7' && done.button === null);
  check('control characters in the prover\'s words are dropped', cleanLocal({ on: true, state: 'idle', error: 'a\u0007b\nc' }).why === 'a b c');
}
// --- the list: phase 1, then each phase 2 (the lock keys: SP1's wrap circuit; the pool keys: pool v2's transact circuit)
{
  const repo = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const html = repo('dapp/prove/index.html'), rs = repo('contracts/sp1/confidential/device-prover/src/ceremony.rs');
  check('the list is phase 1, the lock keys and the pool keys, in that order', CEREMONIES.map((c) => c.id).join() === 'phase1,wrap,pool');
  check('phase 1 on the list is the pinned one', CEREMONIES[0].api === PHASE1_API && CEREMONIES[0].coord === PHASE1_COORD && CEREMONIES[0].key === PHASE1_KEY && CEREMONIES[0].tool === 'tacit-p1ceremony');
  check('the card lists only what is set up (a window, a coordinator, a key): today phase 1', liveCeremonies().map((c) => c.id).join() === CEREMONIES.filter((c) => c.api && c.coord && c.key).map((c) => c.id).join());
  check('every window the card reads is allowed by the page (connect-src)', liveCeremonies().every((c) => html.includes(` ${c.api} `)));
  check('the card has its switch between ceremonies', html.includes('id="cer-pick" role="group" aria-label="Ceremony"') && html.includes('id="phase1-about"'));
  const W = { ...CEREMONIES[1], api: 'https://p2w.example.org', coord: 'http://198.51.100.8:18520', key: 'd'.repeat(64), release: 'https://github.com/z0r0z/tacit/releases/download/ceremony2-v1.0.0', sha: { 'linux-amd64': 'e'.repeat(64) } };
  const P = { ...CEREMONIES[2], api: 'https://p2p.example.org', coord: 'http://198.51.100.8:18521', key: 'f'.repeat(64), release: W.release, sha: W.sha };
  check('a phase 2 not set up stays off the card', ceremonyView(CEREMONIES[1], { head: head() }) === null || (CEREMONIES[1].api && CEREMONIES[1].key));
  {
    const v = ceremonyView(W, { head: head({ index: 5 }), plat: 'linux-amd64', handle: '0x1111111111111111111111111111111111111111' }), l = v.cmd.split('\n');
    check('a phase 2 line fetches tacit-bls-p2ceremony from its own release, checks its own pinned hash, and contributes to its own coordinator with its key',
      v.state === 'Open · 5 contributions' && l[0] === `curl -fLO ${W.release}/tacit-bls-p2ceremony-linux-amd64 &&` && l[1] === `echo '${'e'.repeat(64)}  tacit-bls-p2ceremony-linux-amd64' | sha256sum -c - &&`
      && l[3] === `./tacit-bls-p2ceremony-linux-amd64 contribute --coordinator ${W.coord} --coordinator-key ${W.key} --name '<your name>' --handle 0x1111111111111111111111111111111111111111`);
    const src = ceremonyView(P, { head: head(), plat: 'source' }).cmd;
    check('its source line builds the phase-2 tool from the repo', src === `git clone --depth 1 https://github.com/z0r0z/tacit && cd tacit/ceremony-bls-phase2 && go run ./cmd/tacit-bls-p2ceremony contribute --coordinator ${P.coord} --coordinator-key ${P.key} --name '<your name>' --handle 0xYourAddress`);
    check('a computer its release has no tool for gets the source line', ceremonyView(P, { head: head(), plat: 'darwin-arm64' }).cmd === src);
    check('the hint names what each ceremony needs on disk', /about 4 GB/.test(platformHint('linux-amd64', W)) && /about 1 GB/.test(platformHint('linux-amd64', P)) && /about 22 GB/.test(platformHint('linux-amd64')));
  }
  {
    const L = [CEREMONIES[0], W, P], open = head(), closed = head({ closed: true });
    check('the card opens on the first open ceremony', pickCeremony(L, { phase1: open, wrap: open, pool: open }) === 'phase1' && pickCeremony(L, { phase1: closed, wrap: open, pool: open }) === 'wrap');
    check('...one this computer has not contributed to yet', pickCeremony(L, { phase1: closed, wrap: open, pool: open }, cleanLocal({ on: true, state: 'idle', chains: { wrap: { receipt: { index: 4 } } } })) === 'pool');
    check('...else the first open one, else the first', pickCeremony(L, { phase1: closed, wrap: closed, pool: open }, cleanLocal({ on: true, state: 'idle', chains: { pool: { receipt: { index: 2 } } } })) === 'pool' && pickCeremony(L, {}) === 'phase1' && pickCeremony([], {}) === null);
    const lc = cleanLocal({ on: true, state: 'contributing', chain: 'wrap', receipt: { index: 7 }, chains: { phase1: { receipt: { index: 7 } }, wrap: { receipt: null }, pool: { receipt: { index: 3 } } } });
    check('this computer, ceremony by ceremony', localView({ proverUp: true, local: lc }).state === 'Contributed · phase1-7' && localView({ proverUp: true, local: lc, cer: W }).state === 'Contributing now' && localView({ proverUp: true, local: lc, cer: P }).state === 'Contributed · phase2-3');
    const busy = cleanLocal({ on: true, state: 'contributing', chain: 'wrap', chains: { phase1: {}, wrap: {}, pool: {} } });
    check('a turn on another ceremony is said so on this one', localView({ proverUp: true, local: busy, cer: P }).state === 'Taking its turn on another ceremony');
    check('a prover that knows only phase 1 asks for an update on a phase 2', localView({ proverUp: true, local: cleanLocal({ on: true, state: 'idle' }), cer: W }).state === 'Update tacit-prover to take part');
    check('an odd chain name from the prover is dropped', cleanLocal({ on: true, state: 'idle', chain: 'x;y' }).at === null);
  }
  // tacit-prover takes turns on the same list: the same windows (its info files), keys, release and hashes
  const rsConst = (name) => (rs.match(new RegExp(`const ${name}: &str = "([^"]*)";`)) || [])[1];
  check('tacit-prover pins the same phase-2 release and keys as the card', rsConst('P2_RELEASE') === P2_RELEASE && rsConst('WRAP_KEY') === CEREMONIES[1].key && rsConst('POOL_KEY') === CEREMONIES[2].key);
  const rsP2 = [...rs.matchAll(/\("(macos|linux)", "(aarch64|x86_64)", "([0-9a-f]{64})"\), \/\/ p2/g)].length;
  check('and the same phase-2 tool hashes (none until the release)', rsP2 === Object.keys(P2_TOOL_SHA256).filter((p) => !p.startsWith('windows')).length);
  for (const id of ['wrap', 'pool']) {
    const info = JSON.parse(repo(`dapp/ceremony2-${id}/info.json`));
    check(`its info file for the ${id} chain is served by the page and closed until the chain opens`, typeof info.open === 'boolean' && (info.open === false || /^https?:\/\//.test(info.coordinator)) && rs.includes(`https://tacit.finance/ceremony2-${id}/info.json`));
  }
}
process.exit(fails ? 1 : 0);
