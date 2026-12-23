// node node/fetch.test.mjs -- the node installer's check of the model's vision file (fetch.sh --vision-only): a file that matches its pinned SHA-256 is kept, one that does not is thrown away and
// refused, one already there is not fetched again, and without its two settings it refuses. A local file stands in for the download (curl takes file:// addresses); nothing leaves this machine.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname), SH = path.join(HERE, 'fetch.sh');
let fails = 0; const check = (n, c, x = '') => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
const tmp = mkdtempSync(path.join(tmpdir(), 'fetch-')), src = path.join(tmp, 'v.gguf'), body = Buffer.from('a vision file, as far as the installer can tell');
writeFileSync(src, body);
const SHA = createHash('sha256').update(body).digest('hex');
const run = (dir, env = {}, args = ['--vision-only']) => spawnSync('bash', [SH, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, HELPDESK_NODE_DIR: dir, ...env } });
try {
  check('the script parses', spawnSync('bash', ['-n', SH]).status === 0);
  const d1 = path.join(tmp, 'n1'), ok = run(d1, { HELPDESK_MMPROJ_URL: `file://${src}`, HELPDESK_MMPROJ_SHA: SHA });
  check('a file that matches its pinned SHA-256 is kept as mmproj.gguf, with no half-downloaded copy left', ok.status === 0 && existsSync(path.join(d1, 'mmproj.gguf')) && readFileSync(path.join(d1, 'mmproj.gguf')).equals(body) && !existsSync(path.join(d1, 'mmproj.gguf.part')) && /done\./.test(ok.stdout), ok.stderr + ok.stdout);
  rmSync(src); const again = run(d1, { HELPDESK_MMPROJ_URL: `file://${src}`, HELPDESK_MMPROJ_SHA: SHA });
  check('one that is already there and matches is not fetched again (the source is gone and it still succeeds)', again.status === 0 && !/downloading/.test(again.stdout), again.stderr + again.stdout);
  writeFileSync(src, body);
  const d2 = path.join(tmp, 'n2'), bad = run(d2, { HELPDESK_MMPROJ_URL: `file://${src}`, HELPDESK_MMPROJ_SHA: 'ab'.repeat(32) });
  check('a file that does not match is refused (exit 1, "checksum mismatch") and nothing of it is kept', bad.status === 1 && /checksum mismatch/.test(bad.stderr) && !existsSync(path.join(d2, 'mmproj.gguf')) && !existsSync(path.join(d2, 'mmproj.gguf.part')), bad.stderr);
  const d3 = path.join(tmp, 'n3'); writeFileSync(path.join(tmp, 'x'), 'x'); const stale = run(d3, { HELPDESK_MMPROJ_URL: `file://${src}`, HELPDESK_MMPROJ_SHA: SHA });
  writeFileSync(path.join(d3, 'mmproj.gguf'), 'damaged'); const fixed = run(d3, { HELPDESK_MMPROJ_URL: `file://${src}`, HELPDESK_MMPROJ_SHA: SHA });
  check('a damaged copy already there is replaced by a good one', stale.status === 0 && fixed.status === 0 && readFileSync(path.join(d3, 'mmproj.gguf')).equals(body), fixed.stderr);
  const none = run(path.join(tmp, 'n4'), {}), half = run(path.join(tmp, 'n5'), { HELPDESK_MMPROJ_URL: `file://${src}` });
  check('without both settings it refuses and says which', none.status === 1 && /HELPDESK_MMPROJ_URL and HELPDESK_MMPROJ_SHA/.test(none.stderr) && half.status === 1);
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(fails ? `${fails} FAILED` : 'fetch: all tests passed'); process.exit(fails ? 1 : 0);
