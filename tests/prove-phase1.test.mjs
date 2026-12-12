// node tests/prove-phase1.test.mjs -- the phase-1 setup card on /prove/: the coordinator's head turned into what the card shows
import { cleanHead, phase1View, contributeCmd, PHASE1_API, MIN_RAM_GB } from '../dapp/prove/phase1.js';
let fails = 0; const check = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) fails++; };

const API = 'https://p1.example.org', SHA = 'a'.repeat(64);
const head = (o = {}) => cleanHead({ index: 3, sha256: SHA, size: 4985, url: '/f/phase1-3', closed: false, queue: 2, ...o });

check('no coordinator is configured yet, so the card stays out of sight', PHASE1_API === '' && phase1View({ api: PHASE1_API, head: null }) === null);
check('a coordinator address must be a bare https:// origin', ['', 'http://x.org', 'https://x.org/path', 'x.org', 'https://a b'].every((a) => phase1View({ api: a, head: head() }) === null));
check('the head is read: contributions so far, the queue, closed, the hash', (() => { const h = head(); return h.contributions === 3 && h.queue === 2 && h.closed === false && h.sha256 === SHA; })());
check('a head with odd fields is read as nothing', cleanHead(null) === null && cleanHead('x') === null && cleanHead({ index: -1, queue: 0, closed: false }) === null && cleanHead({ index: 1, queue: 0 }) === null && cleanHead({ index: 'a', queue: 0, closed: false }) === null);
check('an odd hash is dropped, not shown', head({ sha256: 'zz' }).sha256 === null && head({ sha256: 7 }).sha256 === null);
{
  const v = phase1View({ api: API, head: head() });
  check('an open ceremony says so, counts contributions, shows the queue and the line to run', v.state === 'Open · 3 contributions' && v.queue === '2' && v.cmd === contributeCmd(API));
  check('one contribution is singular', phase1View({ api: API, head: head({ index: 1 }) }).state === 'Open · 1 contribution');
  check('the line to run contributes to this coordinator, from a checkout of the repo', v.cmd.includes(`--coordinator ${API}`) && v.cmd.includes('go run ./cmd/tacit-p1ceremony contribute') && v.cmd.startsWith('git clone https://github.com/src-company/tacit'));
}
{
  const v = phase1View({ api: API, head: head({ closed: true }) });
  check('a closed ceremony gives no line to run, and shows its last file\'s hash', v.state === 'Closed · 3 contributions' && v.cmd === '' && v.head === SHA && v.queue === '—');
}
{
  const v = phase1View({ api: API, head: null });
  check('a coordinator that does not answer is said to be unreachable, with no line to run', v.state === 'Not reachable right now' && v.cmd === '');
}
check('the memory the page names is the one the tool enforces (48 GB)', MIN_RAM_GB === 48);
process.exit(fails ? 1 : 0);
