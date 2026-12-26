// The one-file dapp's signature sign-in (build/tacit-v2-dapp/src/steady.js): how many signatures it asks for, what it keeps, and what it refuses.
// The second half opens the built file in a real Chrome with every outside request refused.
//   node build/tacit-v2-dapp/build.mjs && node --test tests/tacit-v2-dapp-steady.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hmac, sha256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

// steady.js imports the hashes by their site path; load it with that path pointed at the repo file
const src = readFileSync(new URL('../build/tacit-v2-dapp/src/steady.js', import.meta.url), 'utf8')
  .replace("'/vendor/tacit-deps.min.js'", JSON.stringify(new URL('../dapp/vendor/tacit-deps.min.js', import.meta.url).href));
const { steadyRoot, forgetOpened, markOf, slotOf, UNSTEADY } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

const WHO = '0x' + 'ab'.repeat(20);
const store = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const rootOf = (n) => new Uint8Array(32).fill(n);
// a wallet whose every signature gives the root named next in `roots`
const wallet = (...roots) => { let asked = 0; return { sign: async () => rootOf(roots[Math.min(asked++, roots.length - 1)]), get asked() { return asked; } }; };
const run = (w, st, more = {}) => steadyRoot({ sign: w.sign, account: async () => WHO, store: st, ...more });

test('the first opening asks twice, keeps a mark, and the next asks once', async () => {
  const st = store(), w = wallet(7);
  const steps = [];
  assert.deepEqual([...await run(w, st, { step: (n) => steps.push(n) })], [...rootOf(7)]);
  assert.equal(w.asked, 2);
  assert.deepEqual(steps, [1, 2]);
  assert.equal(st.m.size, 1);
  assert.equal(st.m.get(slotOf(WHO)), markOf(rootOf(7)));
  const again = wallet(7);
  assert.deepEqual([...await run(again, st)], [...rootOf(7)]);
  assert.equal(again.asked, 1);
});

test('a wallet whose two signatures differ opens nothing and keeps nothing', async () => {
  const st = store(), w = wallet(1, 2);
  await assert.rejects(run(w, st), (e) => e.code === 'UNSTEADY' && e.message === UNSTEADY);
  assert.equal(w.asked, 2);
  assert.equal(st.m.size, 0);
});

test('what is kept names neither the address nor the root, and only the root makes it', () => {
  const slot = slotOf(WHO), mark = markOf(rootOf(7));
  assert.ok(!slot.toLowerCase().includes('ab'.repeat(4)), 'the slot does not carry the address');
  assert.match(slot, /^tacit-v2-dapp-opened:[0-9a-f]{24}$/);
  assert.equal(slotOf(WHO.toUpperCase().replace('0X', '0x')), slot, 'an address in any case is the same slot');
  assert.equal(mark, bytesToHex(hmac(sha256, rootOf(7), new TextEncoder().encode('tacit-v2-dapp opened v1'))).slice(0, 32));
  assert.notEqual(markOf(rootOf(8)), mark);
  assert.ok(!mark.includes('07070707'));
});

test('a root that is not the one opened here before is asked for twice, and the reader chooses', async () => {
  const st = store();
  await run(wallet(7), st);
  // the wallet now signs another way, the same way twice: the reader says no
  let asked = 0;
  const no = wallet(9);
  await assert.rejects(run(no, st, { changed: async () => { asked++; return false; } }), (e) => e.code === 4001);
  assert.equal(no.asked, 2); assert.equal(asked, 1);
  assert.equal(st.m.get(slotOf(WHO)), markOf(rootOf(7)), 'the kept mark stands');
  // the reader says yes: that account opens and becomes the one kept
  const yes = wallet(9);
  assert.deepEqual([...await run(yes, st, { changed: async () => true })], [...rootOf(9)]);
  assert.equal(st.m.get(slotOf(WHO)), markOf(rootOf(9)));
  // a wallet that differs from the kept mark and from itself is refused without a question
  const wild = wallet(3, 4);
  await assert.rejects(run(wild, st, { changed: async () => { throw new Error('not asked'); } }), (e) => e.code === 'UNSTEADY');
});

test('a mark another page planted or removed costs a second signature, never opens another account unasked', async () => {
  const st = store();
  st.setItem(slotOf(WHO), 'f'.repeat(32));
  let asked = 0;
  await assert.rejects(run(wallet(7), st, { changed: async () => { asked++; return false; } }), (e) => e.code === 4001);
  assert.equal(asked, 1);
  st.removeItem(slotOf(WHO));
  const w = wallet(7);
  await run(w, st);
  assert.equal(w.asked, 2);
});

test('no storage, or storage that refuses: asked twice every time, still opens a steady wallet and still refuses another', async () => {
  for (const st of [null, { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } }]) {
    const w = wallet(5);
    assert.deepEqual([...await run(w, st)], [...rootOf(5)]);
    assert.equal(w.asked, 2);
    await assert.rejects(run(wallet(5, 6), st), (e) => e.code === 'UNSTEADY');
  }
});

test('a signature the wallet refuses passes its error on, and Disconnect and clear removes the mark', async () => {
  const st = store();
  await assert.rejects(steadyRoot({ sign: async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }); }, account: async () => WHO, store: st }), (e) => e.code === 4001);
  let n = 0;
  await assert.rejects(steadyRoot({ sign: async () => { if (n++) throw Object.assign(new Error('User rejected'), { code: 4001 }); return rootOf(7); }, account: async () => WHO, store: st }), (e) => e.code === 4001);
  assert.equal(st.m.size, 0, 'one signature alone keeps nothing');
  await run(wallet(7), st);
  forgetOpened(WHO, st);
  assert.equal(st.m.size, 0);
  forgetOpened(null, st);
});

// ---- the built file, in Chrome ------------------------------------------------------------------------------------------------------------------
const FILE = process.env.DAPP_FILE || fileURLToPath(new URL('../build/tacit-v2-dapp/dist/tacit-v2.html', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const canBrowse = existsSync(CHROME) && existsSync(FILE) && readFileSync(FILE, 'utf8').includes('tacit-v2-dapp-opened:');
let browser = null, server = null;
after(async () => { server?.close(); await browser?.close(); });

async function visitor(mode) {
  const { chromium } = await import('playwright-core');
  const secp = await import('@noble/secp256k1');
  const { hmac: h } = await import('@noble/hashes/hmac');
  const { sha256: s256 } = await import('@noble/hashes/sha256');
  const { keccak_256 } = await import('@noble/hashes/sha3');
  secp.etc.hmacSha256Sync = (k, ...m) => h(s256, k, secp.etc.concatBytes(...m));
  if (!server) { server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(readFileSync(FILE)); }); await new Promise((ok) => server.listen(0, '127.0.0.1', ok)); }
  browser ||= await chromium.launch({ executablePath: CHROME, headless: true });
  const hex = (u) => Buffer.from(u).toString('hex');
  const priv = s256(new TextEncoder().encode('tacit-v2-dapp-steady-test-key'));
  const address = '0x' + hex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(-20));
  const seen = { signs: 0, outside: [] };
  const ctx = await browser.newContext({ viewport: { width: 520, height: 1000 } });
  await ctx.exposeFunction('__personalSign', async (msgHex) => {
    seen.signs++;
    const m = Buffer.from(msgHex.replace(/^0x/, ''), 'hex');
    const digest = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m]));
    // 'random': fresh nonce entropy at every signature, as a signer that does not derive its nonce from the message does; 'steady': RFC 6979
    const s = await secp.signAsync(digest, priv, mode === 'random' ? { lowS: true, extraEntropy: randomBytes(32) } : { lowS: true });
    return '0x' + hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
  });
  await ctx.addInitScript((who) => {
    window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [who];
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_getCode') return '0x';
      if (method === 'personal_sign') return window.__personalSign(params[0]);
      throw Object.assign(new Error('this test wallet does not do ' + method), { code: 4200 });
    }, on() {}, removeListener() {} };
  }, address);
  // nothing leaves the machine: the sign-in needs no chain
  await ctx.route('**/*', (route) => { const u = new URL(route.request().url()); if (u.hostname === '127.0.0.1') return route.continue(); seen.outside.push(u.host); return route.abort(); });
  const page = await ctx.newPage();
  const url = `http://127.0.0.1:${server.address().port}/tacit-v2.html`;
  // one visit: load, press the card's button, choose the browser wallet, and wait until the account is open or the page has said why not
  const visit = async () => {
    const before = seen.signs;
    await page.goto(url);
    await page.click('#card [data-v2-go]');
    const row = page.locator('dialog.wpick[open] .wrow').filter({ hasNotText: 'WalletConnect' }).first();
    await row.waitFor({ timeout: 8000 }).then(() => row.click()).catch(() => { /* one wallet: no picker */ });
    await page.waitForFunction(() => document.body.dataset.open === '1' || /two different ways|Cancelled/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 60000 });
    return { open: await page.evaluate(() => document.body.dataset.open === '1'), note: (await page.textContent('#note')).trim(), signs: seen.signs - before, kept: await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tacit-v2-dapp-opened:')).length) };
  };
  return { ctx, page, visit, seen };
}

test('built file: a wallet that signs the same way opens after two signatures, and after one on the next visit', { skip: !canBrowse && 'needs Chrome and a build that holds the check' }, async () => {
  const v = await visitor('steady');
  try {
    const first = await v.visit();
    assert.deepEqual({ open: first.open, signs: first.signs, kept: first.kept }, { open: true, signs: 2, kept: 1 });
    const second = await v.visit();
    assert.deepEqual({ open: second.open, signs: second.signs, kept: second.kept }, { open: true, signs: 1, kept: 1 });
    // Disconnect and clear removes the mark, so the visit after it asks twice again
    await v.page.click('#connect');
    await v.page.locator('dialog.review[open] button.danger').click();
    await v.page.waitForFunction(() => document.body.dataset.open !== '1' && !!document.querySelector('#card [data-v2-go]'), null, { timeout: 30000 });
    assert.equal(await v.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tacit-v2-dapp-opened:')).length), 0);
    const third = await v.visit();
    assert.deepEqual({ open: third.open, signs: third.signs }, { open: true, signs: 2 });
  } finally { await v.ctx.close(); }
});

test('built file: a wallet that signs differently each time is refused on every visit, with the way out said', { skip: !canBrowse && 'needs Chrome and a build that holds the check' }, async () => {
  const v = await visitor('random');
  try {
    for (let i = 0; i < 2; i++) {
      const r = await v.visit();
      assert.equal(r.open, false, 'no account is opened');
      assert.equal(r.signs, 2);
      assert.equal(r.kept, 0, 'nothing is kept');
      assert.match(r.note, /two different ways/);
      assert.match(r.note, /recovery phrase/);
      assert.equal(await v.page.evaluate(() => !!globalThis.__tacitV2?.isOpen?.()), false);
      // the phrase sign-in the note points to is on the page
      assert.equal(await v.page.locator('button.phrase-alt').count(), 1);
    }
  } finally { await v.ctx.close(); }
});
