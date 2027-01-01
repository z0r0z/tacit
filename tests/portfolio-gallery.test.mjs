// The Portfolio's NFTs (dapp/front/gallery.js): what it asks of the chain and makes of the answers, the vaults' rows and their worth, and the card itself, drawn in jsdom over a fake private route.
//   node --test tests/portfolio-gallery.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { existsSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.split('?')[0].endsWith('.js')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://tacit.finance/' });
Object.assign(globalThis, { document: dom.window.document, Image: dom.window.Image });
const { SETS, callsFor, readOf, vaultRows, clean, firstOf, floorOf, titleOf, lineOf, hrefOf, gallery } = await import('../dapp/front/gallery.js');
const { COLLECTIONS, WIDE } = await import('../dapp/shop/cards.js'), { VAULTS } = await import('../dapp/shop/vault-core.js'), { portfolio, byAsset } = await import('../dapp/portfolio.js');

const A = '0x' + 'aa'.repeat(20), B = '0x' + 'BB'.repeat(20), E18 = 10n ** 18n, PX = { eth: 2000, tac: 0.5 }, hex = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const HABIT = { first: true, r0: 9340662331975635311n, r1: 1303202996348364104881n, supply: 109170708385581210543n, fee: 10000n, lo: 9486832980505137n, hi: 9486832980505137995000n, address: VAULTS.habit.pool.toLowerCase(), plain: true };      // (as it was in block 26,758,000)

test('every collection the shop sells is counted, and nothing else', () => {
  assert.deepEqual(SETS.map((s) => [s.kind, s.at]), [...COLLECTIONS, ...WIDE].map((c) => [c.key, c.address.toLowerCase()]));
});

test('what is asked of the chain: each collection, each vault token and the vaults\' pools, for each wallet, and the answers read back', () => {
  const calls = callsFor([A, B]), per = SETS.length + Object.keys(VAULTS).length + Object.values(VAULTS).filter((v) => v.pool).length;
  assert.equal(calls.length, 2 * per);
  assert.deepEqual(calls[0], { to: SETS[0].at, data: '0x70a08231' + 'aa'.repeat(20).padStart(64, '0') }); assert.equal(calls[per].data, '0x70a08231' + 'bb'.repeat(20).padStart(64, '0'));
  const at = (to, who) => calls.findIndex((c) => c.to.toLowerCase() === to.toLowerCase() && c.data.endsWith(who.slice(2).toLowerCase())), out = calls.map(() => hex(0));
  out[at(SETS[0].at, A)] = hex(3); out[at(SETS[2].at, B)] = hex(1); out[at(SETS[1].at, A)] = null; out[at(SETS[3].at, B)] = '0x';
  out[at(VAULTS.habit.vault, A)] = hex(2n * E18); out[at(VAULTS.habit.vault, B)] = hex(E18 / 2n); out[at(VAULTS.zombi.pool, B)] = hex(7n); out[at(VAULTS.zorgz.vault, B)] = null;
  const got = readOf(out, [A, B]);
  assert.equal(got.counts[0].zombi, 3); assert.equal(got.counts[1].milady, 1); assert.equal(got.counts[0].face, 0);
  assert.equal(got.counts[0].zorgz, null, 'no answer is not none'); assert.equal(got.counts[1].aeon, null);
  assert.equal(got.tokens.habit, 5n * E18 / 2n, 'both wallets together'); assert.equal(got.shares.zombi, 7n); assert.equal(got.tokens.zorgz, null, 'half an answer is none'); assert.equal(got.tokens.milady, 0n);
  // a pool found since is asked about too, and read from where it was put
  const pool = '0x' + 'cc'.repeat(20), more = callsFor([A], { milady: pool }), i = more.findIndex((c) => c.to === pool);
  assert.ok(i > 0); assert.equal(readOf(more.map((_, k) => hex(k === i ? 9 : 0)), [A], { milady: pool }).shares.milady, 9n);
});

test('a vault token is worth its pool\'s price, and a share of the pool its part of both sides; with no price it is listed and not counted', () => {
  const rows = vaultRows({ tokens: { habit: 2n * E18, milady: E18, zombi: 0n }, shares: { habit: HABIT.supply / 10n }, vaults: { habit: { pool: HABIT }, milady: { pool: null } } }, PX), by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.deepEqual(Object.keys(by).sort(), ['nfv-habit', 'nfv-milady', 'publ-nfv-habit']);
  assert.ok(Math.abs(by['nfv-habit'].usdPer - 139.45840266834455 * 0.5) < 1e-9); assert.equal(by['nfv-milady'].usdPer, null);
  const lp = Number(by['publ-nfv-habit'].v) / 1e18; assert.ok(Math.abs(lp - (130.3202996 + 0.93406623 * 139.4584)) < 0.001, `a tenth of the pool, both sides in TAC (${lp})`);
  assert.equal(by['nfv-habit'].href, '/shop/#habit/vault'); assert.deepEqual(by['nfv-habit'].acts, [['Open the vault', '/shop/#habit/vault']]);
  // where the page puts them: an asset of its own, public, and a position
  const usd = (r) => (r.v == null ? null : r.usdPer != null ? Number(r.v) / 1e18 * r.usdPer : r.kind === 'tac' ? Number(r.v) / 1e18 * PX.tac : null), pf = byAsset(portfolio(rows, { usd }));
  assert.deepEqual(pf.assets.map((a) => [a.name, a.rows[0].placeName, a.rows[0].note]), [['vHABIT', 'Public', 'Bad Habits vault'], ['vMIL', 'Public', 'Milady Maker vault']]); assert.deepEqual(pf.positions.map((p) => p.label), ['vHABIT / TAC']);
  const wait = vaultRows({ tokens: {}, shares: { habit: 5n * E18 }, vaults: null }, PX)[0], bad = vaultRows({ tokens: {}, shares: { habit: 5n * E18 }, vaults: null, failed: true }, PX)[0];
  assert.equal(wait.v, null); assert.equal(wait.err, false); assert.equal(bad.err, true);
  assert.deepEqual(vaultRows({ tokens: { habit: 10n ** 14n }, shares: { habit: 1000n }, vaults: null }, PX), [], 'what is left over when all of it was moved is not a holding');
});

test('every vault has its picture, a file of this site', () => {
  const rows = vaultRows({ tokens: Object.fromEntries(Object.keys(VAULTS).map((k) => [k, E18])), shares: { habit: E18 } }, PX), icons = rows.flatMap((r) => r.icons || [r.icon]).filter((i) => i !== 'tk-tac');
  assert.equal(icons.length, Object.keys(VAULTS).length + 1);
  for (const i of icons) assert.ok(/^I:\/[\w./-]+$/.test(i) && existsSync(new URL('.' + i.slice(2), DAPP)), i);
});

test('what the API sends is checked, put in order and named', () => {
  const sale = { tac: '5000000000000000000', eth: '0' };
  const cards = clean([{ kind: 'wns', tokenId: '9'.repeat(77), name: 'zed.wei', expires: 1801440000 }, { kind: 'zombi', tokenId: '12', rank: 40 }, { kind: 'zorgified', tokenId: '1000007', rank: 3, sale }, { kind: 'zombi', tokenId: '7', rank: 12 }, { kind: 'vanity', tokenId: '5', address: '0x' + '0'.repeat(36) + 'beef' },
    { kind: 'wns', tokenId: '8', name: 'abe.wei' }, { kind: 'constructor', tokenId: '1' }, { kind: 'zombi', tokenId: '1" onerror="x' }, { kind: 'milady', tokenId: '3', rank: '<b>', name: 7, address: 'x', sale: 'y' }, null]);
  assert.deepEqual(cards.map(titleOf), ['Zorgified #7', 'Zombi #7', 'Zombi #12', 'Milady #3', '0x000000…beef', 'abe.wei', 'zed.wei']);
  assert.deepEqual(cards[3], { kind: 'milady', tokenId: '3' }); assert.deepEqual(cards[0].sale, { tac: sale.tac }); assert.equal(hrefOf(cards[0]), '/shop/#zombi/1000007');
  assert.deepEqual(clean(null), []);
  const now = 1800000000, day = 86400, line = (c) => lineOf(c, { now, amount: (v) => String(v / E18) });
  assert.deepEqual(line({ kind: 'zombi', sale: { tac: sale.tac, eth: (2n * E18).toString() }, rank: 4 }), { t: 'On sale, 5 TAC or 2 ETH' }); assert.deepEqual(line({ kind: 'zombi', rank: 1234 }), { t: 'Rank 1,234' }); assert.equal(line({ kind: 'face' }), null);
  assert.equal(line({ kind: 'wns', expires: now + 400 * day }).hot, undefined); assert.deepEqual(line({ kind: 'wns', expires: now + 10 * day, sale: { tac: sale.tac } }), { t: 'Ends 25 Jan 2027', hot: true }); assert.match(line({ kind: 'wns', expires: now - day }).t, /^Ended /);
});

test('a name or an address that did not come this time is the one it had, and one never read is shown after the others', () => {
  const at = '0x' + '0'.repeat(36) + 'beef', before = clean([{ kind: 'wns', tokenId: '1', name: 'abe.wei', expires: 1801440000 }, { kind: 'wns', tokenId: '2', name: 'bob.wei', expires: 1801440000 }, { kind: 'vanity', tokenId: '5', address: at }, { kind: 'zombi', tokenId: '7', rank: 12, sale: { tac: '5' } }]);
  const now = clean([{ kind: 'wns', tokenId: '9' }, { kind: 'wns', tokenId: '1' }, { kind: 'wns', tokenId: '2', name: 'bob.wei', expires: 1832976000 }, { kind: 'wns', tokenId: '3', name: 'zed.wei' }, { kind: 'vanity', tokenId: '5' }, { kind: 'zombi', tokenId: '7' }], before);
  assert.deepEqual(now.map(titleOf), ['Zombi #7', '0x000000…beef', 'abe.wei', 'bob.wei', 'zed.wei', '.wei name']);
  assert.deepEqual(now.map((c) => c.expires), [undefined, undefined, 1801440000, 1832976000, undefined, undefined], 'and the day it runs out with it, the new one where that came');
  assert.deepEqual(now[0], { kind: 'zombi', tokenId: '7' }, 'a price or a rank that is gone is gone');
});

test('the first ones shown are some of every collection, and their floor is what each kind sells for at the least', () => {
  const many = (kind, n) => Array.from({ length: n }, (_, i) => ({ kind, tokenId: String(i) })), all = [...many('zombi', 50), ...many('milady', 1), ...many('wns', 5)], first = firstOf(all, 12), count = (k) => first.filter((c) => c.kind === k).length;
  assert.deepEqual([first.length, count('zombi'), count('milady'), count('wns')], [12, 6, 1, 5]); assert.deepEqual(first.slice(0, 2).map((c) => c.tokenId), ['0', '1']); assert.equal(firstOf(all.slice(0, 5), 12).length, 5);
  const floors = { zombi: { tac: (4n * E18).toString(), eth: (E18 / 100n).toString() }, wns: { eth: (E18 / 1000n).toString() } };
  assert.equal(floorOf(all, floors, PX), 50 * 2 + 5 * 2, 'the cheaper of the two prices, and a kind nobody sells adds nothing'); assert.equal(floorOf(all, {}, PX), null); assert.equal(floorOf(all, floors, null), null);
});

// ── the card ──
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`), part = (v) => (v?.s !== undefined ? v.s : Array.isArray(v) ? v.map(part).join('') : v == null || v === false ? '' : esc(v));
const html = (strs, ...vals) => ({ s: strs.reduce((a, s, i) => a + part(vals[i - 1]) + s) });
function open({ cards = {}, art = async () => ({ ok: true, image: 'data:image/png;base64,AA' }), down = false, keep = new Map() } = {}) {
  const asked = [], waits = [], turns = [], io = { down, art }, node = document.createElement('section');
  document.body.replaceChildren(node);
  const answer = (status, j) => ({ ok: status < 400, status, json: async () => j });
  const deps = { html, fmt: (v, dec) => String(Number(v) / 10 ** dec), usd: (n) => `$${n.toFixed(2)}`, patch: (el, s) => { io.patched = (io.patched || 0) + 1; el.innerHTML = s; }, store: { get: (k) => JSON.parse(keep.get(k) ?? 'null'), set: (k, v) => (v === null ? keep.delete(k) : keep.set(k, JSON.stringify(v))) },
    api: 'https://api.test', many: async () => [], px: () => PX, soon: () => { io.soon = (io.soon || 0) + 1; }, wait: async (ms) => { waits.push(ms); await new Promise((r) => setTimeout(r)); },
    route: async () => async (u) => { asked.push(u); if (!io.turn) { turns.push(0); io.turn = setTimeout(() => { io.turn = null; }); } turns[turns.length - 1]++; await new Promise((r) => setTimeout(r)); if (io.down) throw new Error('down'); const q = new URL(u), owner = q.searchParams.get('owner'); if (q.pathname === '/nft/art') { const a = await io.art(q.searchParams.get('id'), q.searchParams.get('c')); return answer(a.status || 200, a); } return answer(200, { ok: true, owner, cards: cards[owner] || [], floors: { zombi: { tac: (4n * E18).toString() } }, stale: false }); } };
  const g = gallery(deps), hold = (who, counts) => { const q = g.ask(who), per = q.calls.length / who.length; q.take(q.calls.map((_, i) => hex(counts[Math.floor(i / per)]?.[SETS[i % per]?.kind] || 0))); };
  const text = () => node.textContent.replace(/\s+/g, ' ').trim(), lists = () => asked.filter((u) => u.includes('/holdings')), settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r)); };
  return { g, node, hold, text, asked, turns, lists, settle, waits, io, keep, draw: (who) => g.draw(node, who) };
}
const until = async (f) => { for (const end = Date.now() + 20000; !f() && Date.now() < end;) await new Promise((r) => setTimeout(r, 5)); };      // (for what is loaded from disk)
const a = A.toLowerCase(), b = B.toLowerCase(), zombis = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'zombi', tokenId: String(i + 1), rank: i + 1 }));

test('a wallet with none is asked about once, on the chain, and sees nothing of it', async () => {
  const t = open(); t.draw([A]); t.hold([A], [{}]); await t.settle();
  assert.equal(t.node.hidden, true); assert.equal(t.node.innerHTML, ''); assert.deepEqual(t.asked, []); assert.equal(t.keep.size, 0);
});

test('places are held while the list is read, and then each is drawn with its picture, once', async () => {
  const t = open({ cards: { [a]: [...zombis(3), { kind: 'wns', tokenId: '77', name: 'al.wei' }] } });
  t.draw([A, B]); t.hold([A, B], [{ zombi: 3, wns: 1 }, {}]);
  assert.equal(t.g.held([A, B]), 4); assert.equal(t.g.held([B]), 0, 'and not another wallet\'s');
  assert.equal(t.node.hidden, false); assert.equal(t.node.querySelectorAll('.nf').length, 4, 'as many places as the chain says it holds'); assert.match(t.text(), /^NFTs ?4/);
  await t.settle();
  assert.deepEqual(t.lists(), [`https://api.test/nft/holdings?owner=${a}&all=1`], 'only the wallet that holds some is asked about');
  assert.deepEqual([...t.node.querySelectorAll('.nf b')].map((x) => x.textContent), ['Zombi #1', 'Zombi #2', 'Zombi #3', 'al.wei']); assert.equal(t.node.querySelectorAll('.nf-art img').length, 3); assert.equal(t.node.querySelector('.nf-art.nm').textContent, 'al.wei', 'a name is its own picture');
  assert.match(t.text(), /4 · about \$6\.00 at the shop’s lowest prices, not in the total/); assert.deepEqual([...t.node.querySelectorAll('[data-nf-kind]')].map((x) => x.textContent), ['All', 'Zombis 3', '.wei names 1']);
  const n = t.asked.length; t.hold([A, B], [{ zombi: 3, wns: 1 }, {}]); await t.settle(); assert.equal(t.asked.length, n, 'the same numbers ask for nothing');
  t.hold([A, B], [{ zombi: 2, wns: 1 }, {}]); await t.settle(); assert.equal(t.lists().length, 2, 'and other numbers ask again');
  t.g.again(); t.hold([A, B], [{ zombi: 2, wns: 1 }, {}]); await t.settle(); assert.equal(t.lists().length, 3, 'as Refresh does');
});

test('twelve are shown, some of each, then all; a collection by itself', async () => {
  const t = open({ cards: { [a]: [...zombis(20), { kind: 'milady', tokenId: '9' }] } }), tiles = () => [...t.node.querySelectorAll('.nf b')].map((x) => x.textContent), press = (s) => t.node.querySelector(s).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.draw([A]); t.hold([A], [{ zombi: 20, milady: 1 }]); await t.settle();
  assert.equal(tiles().length, 12); assert.ok(tiles().includes('Milady #9')); assert.match(t.text(), /Show all 21/); assert.equal(t.asked.filter((u) => u.includes('/nft/art')).length, 12, 'a picture not shown is not asked for');
  press('[data-nf-open]'); await t.settle(); assert.equal(tiles().length, 21); assert.match(t.text(), /Show fewer/);
  press('[data-nf-kind="milady"]'); await t.settle(); assert.deepEqual(tiles(), ['Milady #9']); assert.equal(t.asked.filter((u) => u.includes('/nft/art')).length, 21, 'each picture once');
});

test('the next visit opens with the last list, for that wallet alone, and a sold one goes', async () => {
  const keep = new Map(), t = open({ cards: { [a]: zombis(2) }, keep }); t.draw([A]); t.hold([A], [{ zombi: 2 }]); await t.settle();
  const u = open({ cards: { [a]: zombis(2) }, keep }); u.draw([A]); assert.equal(u.node.querySelectorAll('.nf').length, 2, 'there before anything is read');
  u.hold([A], [{ zombi: 2 }]); await u.settle(); assert.deepEqual(u.lists(), [], 'and, a moment old with the numbers the same, not read again');
  const v = open({ keep }); v.draw([B]); assert.equal(v.node.hidden, true, 'another wallet sees none of it'); v.draw([A]); assert.equal(v.node.hidden, false); v.draw([]); assert.equal(v.node.hidden, true, 'nor does nobody');
  const w = open({ keep }); w.draw([A]); w.hold([A], [{}]); await w.settle(); assert.equal(w.node.hidden, true); assert.equal(keep.size, 0);
});

test('a wallet with hundreds opens with all of them the next time, and nothing is said to be on its way', async () => {
  const keep = new Map(), t = open({ cards: { [a]: zombis(720) }, keep }); t.draw([A]); t.hold([A], [{ zombi: 720 }]); await t.settle();
  const u = open({ cards: { [a]: zombis(720) }, keep }); u.draw([A]); u.hold([A], [{ zombi: 720 }]); await u.settle();
  assert.deepEqual(u.lists(), []); assert.match(u.text(), /Show all 720/); assert.doesNotMatch(u.text(), /still being listed/);
});

test('a read that lands while the list is on its way asks for no second one, and a list for a wallet since left is not shown to the next', async () => {
  const t = open({ cards: { [a]: zombis(3) } }); t.draw([A]); t.hold([A], [{ zombi: 3 }]); t.hold([A], [{ zombi: 3 }]); await t.settle();
  assert.equal(t.lists().length, 1); assert.equal(t.node.querySelectorAll('.nf').length, 3);
  const n = t.io.patched; t.draw([A]); t.hold([A], [{ zombi: 3 }]); assert.equal(t.io.patched, n, 'and with nothing new the page is left as it is');
  const u = open({ cards: { [a]: zombis(3) } }); u.draw([A]); u.hold([A], [{ zombi: 3 }]); u.draw([B]); await u.settle(); u.draw([B]); assert.equal(u.lists().length, 1); assert.equal(u.node.hidden, true); assert.equal(u.node.querySelectorAll('.nf').length, 0);
});

test('when the route does not answer the page says so, keeps what it had and asks again on a press', async () => {
  const t = open({ cards: { [a]: zombis(2) }, down: true }); t.draw([A]); t.hold([A], [{ zombi: 2 }]); await t.settle();
  assert.match(t.text(), /^NFTs ?2 ?Could not list them just now\. Try again$/); assert.equal(t.node.querySelectorAll('.nf').length, 0);
  t.io.down = false; t.node.querySelector('[data-nf-again]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await t.settle(); assert.equal(t.node.querySelectorAll('.nf').length, 2);
  t.io.down = true; t.hold([A], [{ zombi: 1 }]); await t.settle(); assert.equal(t.node.querySelectorAll('.nf').length, 2); assert.match(t.text(), /Could not check for changes just now/);
  t.hold([A], [{ zombi: 3 }]); t.io.down = false; await t.settle(); assert.match(t.text(), /1 more is still being listed/, 'the chain says three and the list two');
});

test('pictures in sight together are asked together, sixteen at the most', async () => {
  const t = open({ cards: { [a]: zombis(40) } }); t.draw([A]); t.hold([A], [{ zombi: 40 }]); await t.settle();
  t.node.querySelector('[data-nf-open]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await t.settle();
  assert.deepEqual(t.turns, [1, 12, 16, 12], 'the list, the twelve first shown, then the rest'); assert.equal(t.node.querySelectorAll('.nf-art img').length, 40);
});

test('told to wait it waits, a picture that never comes says so, and some are drawn here', async () => {
  const t = open({ cards: { [a]: [...zombis(20), { kind: 'zorgz', tokenId: '5' }, { kind: 'vanity', tokenId: '6', address: '0x' + '0'.repeat(38) + '12' }] },
    art: async (id) => { if (id === '3') return { ok: false, status: 503 }; if (id === '4' && !t.slept) { t.slept = true; return { ok: false, status: 429, retryAfter: 7 }; } return { ok: true, image: id === '8' ? 'javascript:1' : 'data:image/svg+xml;base64,AA' }; } });
  t.draw([A]); t.hold([A], [{ zombi: 20, zorgz: 1, vanity: 1 }]); await t.settle(); t.node.querySelector('[data-nf-open]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await t.settle(); await until(() => t.node.querySelectorAll('[data-art^="zorgz"] img, [data-art^="vanity"] img').length === 2); await t.settle();
  const img = (k) => t.node.querySelector(`[data-art="${k}"]`), asks = (id) => t.asked.filter((u) => u.endsWith(`&id=${id}`) && u.includes('/nft/art')).length;
  assert.ok(t.waits.includes(7000), 'as long as it was told'); assert.equal(asks(4), 2); assert.ok(img('zombi/4').querySelector('img'));
  assert.equal(asks(3), 3); assert.equal(img('zombi/3').textContent, 'No picture just now'); assert.equal(img('zombi/8').textContent, 'No picture just now', 'and what is no picture is not shown as one');
  assert.match(img('zorgz/5').querySelector('img').src, /^data:image\/svg\+xml;base64,/); assert.match(img('vanity/6').querySelector('img').src, /^data:image\/svg/); assert.equal(t.asked.some((u) => u.includes(SETS[1].at) || u.includes(SETS[6].at)), false, 'the ones drawn here are not asked for');
  const n = t.asked.length; t.g.again(); await t.settle(); await t.settle(); assert.ok(asks(3) > 3 && t.asked.length > n, 'Refresh tries those again');
});

test('a vault held is read and given to the page\'s total, and says when it is waited for', async () => {
  const t = open(), q = t.g.ask([A]), i = q.calls.findIndex((c) => c.to === VAULTS.habit.vault); assert.equal(t.g.state([A]), 'reading', 'before the chain has answered');
  q.take(q.calls.map((_, k) => hex(k === i ? E18 : 0))); assert.equal(t.g.state([A]), 'reading'); assert.equal(t.g.rows([A])[0].v, E18); assert.equal(t.g.rows([A])[0].usdPer, null);
  await t.settle(); assert.equal(t.g.state([A]), 'failed', 'a vault that did not answer'); assert.equal(t.io.soon, 1); assert.deepEqual(t.g.rows([B]), [], 'and never another wallet\'s');
  const none = open(); none.hold([A], [{}]); assert.equal(none.g.state([A]), null);
});
