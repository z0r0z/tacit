// A second ledger copies binds and claims from the one people post to, so both credit a Box deposit to the same payer.
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from '../worker-relay/node_modules/better-sqlite3/lib/index.js';
import { privateKeyToAccount } from '../worker-relay/node_modules/viem/_esm/accounts/index.js';
import { createStarfish, startStarfishPoints, linksSource, loadExcluded, bindMessage } from '../worker-relay/src/lib/points-starfish-service.js';
import { parseParams } from '../worker-relay/src/lib/points-starfish.js';

const p = parseParams('{}');
const addr = (n) => '0x' + n.toString(16).padStart(40, '0');
const hex32 = (n) => '0x' + n.toString(16).padStart(64, '0');
const alice = privateKeyToAccount('0x' + '11'.repeat(32));
const A = alice.address.toLowerCase(), F = addr(0xf1), GONE = addr(0xee);
const client = { readContract: async () => 10n ** 18n };
const dir = mkdtempSync(join(tmpdir(), 'sflinks-'));
let n = 0;
const ledger = () => {
  const db = new Database(join(dir, `${++n}.db`));
  const sf = createStarfish({ db, client, params: p, excluded: loadExcluded({ inline: GONE }) });
  let li = 0;
  const deposit = (box) => db.prepare(`INSERT INTO sf_deposits VALUES (?, ?, 1, '0xaa', ?, 1, '1', '100000000', ?, NULL, 'box', '0')`).run(20, ++li, hex32(li), box);
  const claim = (tx, box, payer, block = 10) => db.prepare('INSERT INTO sf_claims VALUES (?, ?, ?, ?, ?, ?)').run(tx, box, payer, 'claim', 5, block);
  return { db, sf, deposit, claim, who: (box) => db.prepare('SELECT payer, why FROM sf_deposits WHERE refund = ?').get(box) };
};

const main = ledger(), copy = ledger();
const bound = addr(0xb1), claimed = addr(0xb2), shut = addr(0xb3);
main.db.prepare('INSERT INTO sf_binds VALUES (?, ?, ?, ?)').run(bound, A, await alice.signMessage({ message: bindMessage(bound, A) }), 3);
main.claim(hex32(1), claimed, A);
main.claim(hex32(2), shut, GONE);
main.claim(hex32(3), addr(0xb4), A, null); // not yet checked: not shared
for (const box of [bound, claimed, shut]) copy.deposit(box);
// the copy had already credited the bound box to whoever funded it: a bind comes first
copy.claim(hex32(9), bound, F);
await copy.sf.resolveBoxes();
assert.deepEqual(copy.who(bound), { payer: F, why: 'box-claim' });

const out = main.sf.exportLinks();
assert.equal(out.claims.length, 2);
assert.deepEqual(await copy.sf.importLinks(out), { changed: 3, moved: 1, skipped: 0 });
await copy.sf.resolveBoxes();
assert.deepEqual(copy.who(bound), { payer: A, why: 'box-bind' });
assert.deepEqual(copy.who(claimed), { payer: A, why: 'box-claim' });
assert.equal(copy.who(shut).payer, null, 'an excluded payer is not credited');
assert.deepEqual(await copy.sf.importLinks(out), { changed: 0, moved: 0, skipped: 0 }, 'reading them again changes nothing');
const forged = { box: addr(0xb5), address: A, signature: out.binds[0].signature, time: 3 };
assert.equal((await copy.sf.importLinks({ binds: [forged], claims: [{ tx_hash: 'x' }] })).skipped, 2);
await assert.rejects(copy.sf.importLinks({}), /needed/);

// served only with the token, and only by the service that has no source of its own
const TOKEN = 'k'.repeat(40);
const serve = (env) => startStarfishPoints({ env: { POINTS_STARFISH: '1', POINTS_STARFISH_EXCLUDE: GONE, POINTS_STARFISH_DB_PATH: join(dir, `s${++n}.db`), ...env }, client, pointsDbPath: join(dir, 'points.db'), run: false });
const get = (svc, authorization) => {
  let body = '';
  const res = { statusCode: 200, setHeader() {}, end(s) { body = s; } };
  const handled = svc.handle(new URL('http://x/starfish/links'), res, { method: 'GET', headers: { authorization } });
  return { handled, status: res.statusCode, body: body && JSON.parse(body) };
};
const on = serve({ POINTS_STARFISH_LINKS_TOKEN: TOKEN });
assert.equal(get(on).status, 401);
assert.equal(get(on, `Bearer ${'j'.repeat(40)}`).status, 401);
assert.deepEqual(get(on, `Bearer ${TOKEN}`).body, { binds: [], claims: [] });
assert.equal(get(serve({})).handled, false);
assert.equal(get(serve({ POINTS_STARFISH_LINKS_TOKEN: 'short' })).handled, false);
assert.equal(get(serve({ POINTS_STARFISH_LINKS_TOKEN: TOKEN, POINTS_STARFISH_LINKS_URL: 'https://a.example/starfish/links' })).handled, false);

// the reading side sends the token over https only, and never follows a redirect with it
assert.equal(linksSource({ url: 'http://a.example/x', token: TOKEN }), null);
assert.equal(linksSource({ url: 'https://a.example/x', token: 'short' }), null);
let sent;
await linksSource({ url: 'https://a.example/x', token: TOKEN, fetchImpl: async (u, o) => { sent = o; return { ok: true, json: async () => out }; } })();
assert.equal(sent.headers.authorization, `Bearer ${TOKEN}`);
assert.equal(sent.redirect, 'error');
rmSync(dir, { recursive: true, force: true });
console.log('points-starfish-links: ok');
