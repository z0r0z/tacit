// A wallet's own NFTs, the face it chose and the sheet it picks one from (dapp/own-nfts.js, pfp.js, pfp-ui.js), drawn in jsdom over a stand-in private route: what is asked by the route, what in the
// open, and what the page says when the route is down. Nothing that names the account connected here may be asked in the open.
//   node --test tests/own-nfts.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.split('?')[0] === '/private-route.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const nftFetch = (o) => { globalThis.__roads++; return (u, i) => globalThis.__road(u, i, o?.nostr === false); };'), format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.split('?')[0].endsWith('.js')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const dom = new JSDOM('<!doctype html><html><head></head><body><button id="wallet-chip"><span id="wallet-label"></span></button></body></html>', { url: 'https://tacit.finance/shop/' });
Object.assign(globalThis, { document: dom.window.document, Image: dom.window.Image, localStorage: dom.window.localStorage, MutationObserver: dom.window.MutationObserver });
// (what jsdom leaves out of a window and a dialog)
globalThis.matchMedia = dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const Dialog = dom.window.HTMLDialogElement?.prototype;
if (Dialog && !Dialog.showModal) Object.assign(Dialog, { showModal() { this.open = true; }, close() { if (this.open) { this.open = false; this.dispatchEvent(new dom.window.Event('close')); } } });
// (the pictures kept on the device: one box, in the order they were put)
const box = new Map(); globalThis.caches = { open: async () => ({ match: async (k) => box.get(k)?.clone(), put: async (k, r) => { box.delete(k); box.set(k, r); }, keys: async () => [...box.keys()], delete: async (k) => box.delete(k) }) };

const API = 'https://api.tacit.finance', PNG = 'data:image/png;base64,AAAA', DOWN = 'The private route is not answering. Try again in a minute.', json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
const ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6', MILADY = '0x5af0d9827e0c53e4799bb226655a1de152a425a5', NORMIES = '0x9eb6e2025b64f340691e424b7fe7022ffde12438', WNS = '0x0000000000696760e15f265e828db644a0c242eb';
const who = (n) => '0x' + n.toString(16).padStart(40, 'c'), other = (n) => '0x' + n.toString(16).padStart(40, 'd'), path = (u) => String(u).replace(API, '');
let road = [], open = [], answer = () => json({ ok: true });
const downNow = () => Promise.reject(Object.assign(new Error(DOWN), { routeDown: true }));
globalThis.__roads = 0;
globalThis.__road = async (u, i, near) => { road.push({ near, path: path(u), method: i?.method || 'GET', body: i?.body ? JSON.parse(i.body) : null, signal: i?.signal }); return answer(path(u), i); };
globalThis.fetch = async (u) => { open.push(path(u)); return path(u).startsWith('/profile/pfps') ? json({ ok: true, pfps: {} }) : json({ ok: true, image: PNG }); };
const { ownList, ownArt, keptPicture, keepPicture } = await import('../dapp/own-nfts.js'), { ensurePfps, pfpSrc, pfpChoice, setPfp, pfpMessage } = await import('../dapp/pfp.js'), { openPicker, paintChip } = await import('../dapp/pfp-ui.js');
const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error(`never: ${what}`); };
const inTheOpen = (a) => open.filter((u) => u.toLowerCase().includes(a.toLowerCase()));
beforeEach(() => { road = []; open = []; globalThis.__roads = 0; answer = () => json({ ok: true }); globalThis.__tacitPfp.rest = 0; document.querySelectorAll('.bsheet').forEach((x) => x.remove()); });

test('the list is one read by the route, whole, and a list that did not come is an error, not an empty wallet', async () => {
  answer = () => json({ ok: true, cards: [{ collection: ZOMBI, tokenId: '7' }], stale: false });
  assert.equal((await ownList(who(1).toUpperCase().replace('0X', '0x'))).cards.length, 1);
  assert.deepEqual(road.map((r) => r.path), [`/nft/holdings?owner=${who(1)}&all=1`]); assert.deepEqual(open, []);
  for (const [a, words] of [[() => json({ ok: false, error: 'busy' }, 503), /busy/], [() => json({ ok: true }), /HTTP 200/], [() => new Response('<html>', { status: 502 }), /HTTP 502/], [downNow, /private route is not answering/]]) { answer = a; await assert.rejects(ownList(who(1)), words); }
  const c = new AbortController(); answer = () => json({ ok: true, cards: [] }); await ownList(who(1), { signal: c.signal }); assert.equal(road.at(-1).signal, c.signal, 'the page can stop waiting for it');
});

test('pictures asked for at the same moment go together, sixteen to an envelope; a slow collection holds up none of the others; one this device has is not asked for', async () => {
  const waits = []; let shy = 1;
  answer = (u) => (u.includes('id=3') && !u.includes('id=3&') && /id=3$/.test(u) && shy-- > 0 ? json({ ok: false, retryAfter: 7 }, 429) : /id=5$/.test(u) ? json({ ok: false }) : json({ ok: true, image: PNG }));
  await keepPicture(ZOMBI, '9', 'data:image/png;base64,KEPT');
  const art = ownArt({ wait: async (ms) => { waits.push(ms); } }), got = await Promise.all([...Array.from({ length: 20 }, (_, i) => art(ZOMBI, String(i + 1))), art(MILADY, '1'), art(ZOMBI, '1')]);
  assert.equal(got[8], 'data:image/png;base64,KEPT'); assert.equal(got[2], PNG, 'told to wait, it came the second time'); assert.equal(got[4], null, 'one that never came is none'); assert.ok(got.every((x, i) => i === 4 || x));
  assert.ok(waits.includes(7000), `it waited as long as it was told (${waits})`);
  const asked = road.map((r) => r.path), zombis = asked.filter((u) => u.includes(ZOMBI));
  assert.equal(asked.filter((u) => /id=9$/.test(u)).length, 0, 'kept here'); assert.equal(asked.filter((u) => u.endsWith(`${ZOMBI}&id=1`)).length, 1, 'asked for once, however many want it'); assert.equal(zombis.filter((u) => /id=5$/.test(u)).length, 3, 'three tries');
  assert.ok(asked.indexOf(`/nft/art?c=${MILADY}&id=1`) >= 0); assert.ok(globalThis.__roads <= 6, `a route for each envelope, not for each picture (${globalThis.__roads})`); assert.deepEqual(open, []);
  assert.equal(await keptPicture(ZOMBI, '1'), PNG, 'and kept'); road = []; await art(ZOMBI, '5'); assert.ok(road.length > 0, 'one that never came is asked for again when something shows it again');
});

test('the account connected here is asked about by the route and by itself, once at a time; the others on a board in the open, without it', async () => {
  const me = who(2), a = other(1), b = other(2); let go; const held = new Promise((r) => { go = r; });
  answer = async (u) => { if (u.startsWith('/profile/pfps')) { await held; return json({ ok: true, pfps: { [me]: { c: ZOMBI, id: '77' } } }); } return json({ ok: true, image: PNG }); };
  const first = ensurePfps([me], true); await until(() => road.length === 1, 'asked');
  const again = [ensurePfps([a, me, b]), new Promise((r) => setTimeout(() => r(ensurePfps([me])), 60))]; await new Promise((r) => setTimeout(r, 180)); go(); await Promise.all([first, ...again]);
  assert.deepEqual(road.filter((r) => r.path.startsWith('/profile')).map((r) => r.path), [`/profile/pfps?owners=${me}`], 'the page drew it three times while the answer was on its way');
  assert.deepEqual(open, [`/profile/pfps?owners=${a},${b}`]); assert.deepEqual(pfpChoice(me), { c: ZOMBI, id: '77' });
  await until(() => pfpSrc(me) === PNG, 'its picture'); assert.deepEqual(road.at(-1).path, `/nft/art?c=${ZOMBI}&id=77`, 'the picture it chose, by the route too'); assert.ok(road.every((r) => r.near), 'by the forwarders alone: a page opens no socket for a face'); assert.deepEqual(inTheOpen(me), []); assert.deepEqual(open.filter((u) => u.startsWith('/nft')), []);
});

test('each address of this person\'s own goes by the route and by itself: the account connected here, and one typed as theirs on a page', async () => {
  const me = who(5), typed = who(6), pfps = () => road.filter((r) => r.path.startsWith('/profile')).map((r) => r.path).sort(), one = (a) => `/profile/pfps?owners=${a}`;
  answer = () => json({ ok: true, pfps: {} });
  await ensurePfps([me], true); await ensurePfps([typed], true); await ensurePfps([other(7), typed, me]);
  assert.deepEqual(pfps(), [one(me), one(typed)].sort()); assert.deepEqual(open, [one(other(7))]);
  for (const k of [me, typed]) globalThis.__tacitPfp.known.delete(k);      // (ten minutes later)
  road = []; open = []; await ensurePfps([typed, other(8), me]);
  assert.deepEqual(pfps(), [one(me), one(typed)].sort(), 'later too, the first one no less than the last'); assert.deepEqual(open, [one(other(8))]);
});

test('a page that only tags the faces it draws asks for the connected account\'s by the route as well: the header says which account that is before the page draws it', async () => {
  const me = who(9); answer = () => json({ ok: true, pfps: {} });
  const head = readFileSync(new URL('../dapp/trade/connect.js', import.meta.url), 'utf8'), chip = head.slice(head.indexOf('function renderChip()'), head.indexOf('function accountSheet()'));
  const says = chip.match(/if \(on\) (\(globalThis\.__tacitOwn[^;]*\.add\(W\.account\.toLowerCase\(\)\));/); assert.ok(says, 'the header says it'); assert.ok(says.index < chip.indexOf('/pfp-ui.js'), 'without waiting for a file');
  assert.match(head, /wallet\.onChange\(\(\) => \{ renderChip\(\); onChange\(\);/, 'and before the page is told of the account');
  new Function('W', says[1])({ account: me.toUpperCase().replace('0X', '0x') });
  await ensurePfps([other(9), me]);
  assert.deepEqual(road.map((r) => r.path), [`/profile/pfps?owners=${me}`]); assert.deepEqual(open, [`/profile/pfps?owners=${other(9)}`]);
});

test('with the road down its face stays the usual one, nothing is asked in the open, and it is not asked again at once', async () => {
  const me = who(3); answer = downNow;
  paintChip(me); await until(() => road.length === 1 && globalThis.__tacitPfp.rest > Date.now(), 'tried');
  await ensurePfps([me]); await ensurePfps([other(3), me]); assert.equal(road.length, 1); assert.deepEqual(inTheOpen(me), []); assert.equal(open.length, 1); assert.equal(document.getElementById('wallet-pfp'), null);
  globalThis.__tacitPfp.rest = Date.now() - 1; answer = () => json({ ok: true, pfps: { [me]: { c: ZORGZ, id: '12' } } });
  await ensurePfps([me]); assert.equal(road.length, 2, 'a minute later it is'); assert.match(document.getElementById('wallet-pfp').src, /^data:image\/svg\+xml;base64,/);
  paintChip(null); assert.equal(document.getElementById('wallet-pfp'), null);
});

test('a choice is saved by the route: the wallet signs the first time, the kept token is enough after that, and a failure is said and changes nothing', async () => {
  const me = who(4), signed = [], signMessage = async (m, from) => { signed.push([m, from]); return '0xsig'; }, pic = { c: NORMIES, id: '4' };
  answer = (u, i) => (i?.method === 'POST' ? json({ ok: true, token: 'tok' }) : json({ ok: true, image: PNG }));
  assert.equal((await setPfp({ account: me, pic, signMessage })).ok, true);
  const p = road[0]; assert.deepEqual([p.method, p.path, p.near], ['POST', '/profile/pfp', false]); assert.deepEqual([p.body.owner, p.body.collection, p.body.tokenId, p.body.sig], [me, NORMIES, '4', '0xsig']); assert.deepEqual(signed, [[pfpMessage(me, pic, p.body.at), me]]); assert.ok(p.signal, 'it is not waited on for ever');
  await until(() => pfpSrc(me) === PNG, 'its picture');
  road = []; assert.equal((await setPfp({ account: me, pic: null, signMessage })).ok, true); assert.equal(signed.length, 1); assert.equal(road[0].body.token, 'tok'); assert.equal(pfpChoice(me), null);
  for (const [a, words] of [[downNow, new RegExp(DOWN)], [() => Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })), /It was not saved: no answer came/]]) { answer = a; await assert.rejects(setPfp({ account: me, pic, signMessage }), words); assert.equal(pfpChoice(me), null, 'as it was'); }
  assert.deepEqual(open, []);
});

test('the sheet lists the pictures this wallet holds from one read by the route, and a press saves it; with the road down it says so and can be tried again', async () => {
  const me = who(5), signed = [], W = { account: me }, wallet = { signMessage: async () => { signed.push(1); return '0xsig'; } }; let done = 0;
  const body = () => document.querySelector('.bsheet-body'), say = () => body().textContent.replace(/\s+/g, ' ').trim();
  answer = downNow; openPicker({ W, wallet, onDone: () => { done++; } }); await until(() => /not answering/.test(say()), 'it says the road is down');
  assert.match(say(), /^The private route is not answering, so the NFTs in this wallet could not be read\. Try again$/);
  answer = (u, i) => (u.startsWith('/nft/holdings') ? json({ ok: true, cards: [{ collection: ZOMBI, tokenId: '112' }, { collection: ZORGZ, tokenId: '5' }, { collection: NORMIES, tokenId: '8' }, { collection: WNS, tokenId: '9'.repeat(70) }] }) : i?.method === 'POST' ? json({ ok: true, token: 'tok' }) : json({ ok: true, image: PNG }));
  road = []; body().querySelector('[data-again]').click(); await until(() => body().querySelectorAll('.pfp-opt').length === 3, 'the three of them');
  assert.deepEqual([...body().querySelectorAll('.pfp-opt small')].map((x) => x.textContent), ['Zombi #112', 'zOrg #5', 'Normie #8']);
  await until(() => body().querySelectorAll('img.pfp-art').length === 3, 'their pictures');
  assert.deepEqual(road.map((r) => r.path).sort(), [`/nft/art?c=${ZOMBI}&id=112`, `/nft/art?c=${NORMIES}&id=8`, `/nft/holdings?owner=${me}&all=1`].sort(), 'one list, and the pictures of those not drawn here');
  body().querySelector('.pfp-opt[data-id="5"]').click(); assert.match(body().querySelector('.pfp-note').textContent, /^Confirm in your wallet\./); await until(() => done === 1, 'saved');
  assert.equal(document.querySelector('.bsheet'), null); assert.deepEqual(pfpChoice(me), { c: ZORGZ, id: '5' }); assert.equal(signed.length, 1);
  // the second time nothing is signed, and it does not say that something will be
  openPicker({ W, wallet }); await until(() => body()?.querySelectorAll('.pfp-opt').length === 3, 'again'); body().querySelector('[data-none]').click(); assert.equal(body().querySelector('.pfp-note').textContent, 'Saving…'); await until(() => !pfpChoice(me), 'taken down'); assert.equal(signed.length, 1);
  // a wallet with very many is shown the first of them, and told so
  answer = (u) => (u.startsWith('/nft/holdings') ? json({ ok: true, cards: Array.from({ length: 1234 }, (_, i) => ({ collection: ZORGZ, tokenId: String(i + 1) })) }) : json({ ok: true, image: PNG })); openPicker({ W, wallet }); await until(() => /The first 400 of 1,234 are shown\./.test(say()), 'the first of them'); assert.equal(body().querySelectorAll('.pfp-opt').length, 400); document.querySelector('.bsheet').remove();
  answer = () => json({ ok: true, cards: [{ collection: WNS, tokenId: '9'.repeat(70) }], stale: false }); openPicker({ W, wallet }); await until(() => /holds no NFT/.test(say()), 'none'); assert.ok(!/card/i.test(say()));
  answer = () => json({ ok: true, cards: [], stale: true }); openPicker({ W, wallet }); await until(() => [...document.querySelectorAll('.bsheet-body')].some((x) => /too soon to say/.test(x.textContent)), 'catching up is not none');
  assert.deepEqual(open, []);
});
