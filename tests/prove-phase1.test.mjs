// node tests/prove-phase1.test.mjs -- the phase-1 setup card on /prove/: the coordinator's head turned into what the card shows
import { readFileSync } from 'node:fs';
import { cleanHead, phase1View, contributeCmd, PHASE1_API, PHASE1_COORD, PHASE1_KEY, MIN_RAM_GB, cleanLocal, localView } from '../dapp/prove/phase1.js';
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
  check('an open ceremony says so, counts contributions, shows the queue and the line to run', v.state === 'Open · 3 contributions' && v.queue === '2' && v.cmd === contributeCmd(COORD, KEY));
  check('one contribution is singular', phase1View({ api: API, coord: COORD, key: KEY, head: head({ index: 1 }) }).state === 'Open · 1 contribution');
  check('the line to run contributes to this coordinator, pins its key, from a checkout of the repo', v.cmd.includes(`--coordinator-key ${KEY}`) && v.cmd.includes(`--coordinator ${COORD} `) && v.cmd.includes('go run ./cmd/tacit-p1ceremony contribute') && v.cmd.startsWith('git clone https://github.com/z0r0z/tacit'));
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
process.exit(fails ? 1 : 0);
