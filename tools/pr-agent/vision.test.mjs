// node tools/pr-agent/vision.test.mjs -- reading a request's screenshots before the run (vision.mjs): which addresses are fetched and how, what is read from the gateway, what is said when there is no
// node that reads pictures or one picture fails, and how long the step may take. Pure: a stand-in for fetch, no network.
import { download, fetchPicture, describePicture, readScreenshots, visionLine, MAX_PICTURE_BYTES } from './vision.mjs';

let fails = 0; const check = (n, c, x = '') => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
const png = (n = 50) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(n, 7)]);
const jpeg = (n = 50) => Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(n, 7)]);
const webp = (n = 50) => Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(n, 7)]);
const U = 'https://cdn.discordapp.com/attachments/1/2/a.png?ex=1&is=2&hm=3', P = 'https://media.discordapp.net/attachments/1/2/a.png?ex=1&is=2&hm=3';
const img = (o = {}) => ({ url: U, proxy: P, name: 'a.png', type: 'image/png', size: 100, from: 'report', ...o });
const ok = (body, status = 200, headers = {}) => new Response(body, { status, headers });
// a fetch that answers by address and keeps a log of what it was asked
const mk = (routes) => { const calls = []; const f = async (url, init = {}) => { calls.push({ url: String(url), init }); for (const [m, a] of routes) if (typeof m === 'string' ? String(url).startsWith(m) : m.test(String(url))) { const r = typeof a === 'function' ? a(String(url), init) : a; if (r instanceof Error) throw r; return r instanceof Response ? r.clone() : r; } throw new Error('no route ' + url); }; f.calls = calls; return f; };

// ── download ──
{ let f = mk([[/./, ok(png())]]);
  const a = await download('https://evil.example/a.png', { fetchImpl: f }), b = await download('http://cdn.discordapp.com/a.png', { fetchImpl: f }), c = await download('https://cdn.discordapp.com.evil.example/a.png', { fetchImpl: f }), d = await download('nope', { fetchImpl: f });
  check('only an https address on Discord\'s two file hosts is fetched: any other is refused without a request', [a, b, c, d].every((x) => x.error === 'not a Discord file address') && f.calls.length === 0);
  const r = await download(U, { fetchImpl: f });
  check('a PNG is read with its bytes and type; the request follows no redirect and has a time limit', r.mime === 'image/png' && r.bytes.equals(png()) && f.calls[0].init.redirect === 'error' && !!f.calls[0].init.signal);
  check('a JPEG and a WebP are read as such', (await download(U, { fetchImpl: mk([[/./, ok(jpeg())]]) })).mime === 'image/jpeg' && (await download(U, { fetchImpl: mk([[/./, ok(webp())]]) })).mime === 'image/webp');
  check('bytes that are none of the three are refused, whatever the address says (HTML, a GIF, an empty body)', (await download(U, { fetchImpl: mk([[/./, ok('<html>')]]) })).error === 'not a PNG, JPEG or WebP' && (await download(U, { fetchImpl: mk([[/./, ok(Buffer.from('GIF89a......'))]]) })).error === 'not a PNG, JPEG or WebP' && (await download(U, { fetchImpl: mk([[/./, ok('')]]) })).error === 'not a PNG, JPEG or WebP');
  check('a RIFF file that is not a WebP (a WAVE sound, say) is not a picture', (await download(U, { fetchImpl: mk([[/./, ok(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVE'), Buffer.alloc(50, 7)]))]]) })).error === 'not a PNG, JPEG or WebP');
  check('an error status is an error, and a fetch that throws is "could not be fetched"', (await download(U, { fetchImpl: mk([[/./, ok('x', 403)]]) })).error === 'HTTP 403' && (await download(U, { fetchImpl: mk([[/./, new Error('down')]]) })).error === 'could not be fetched');
  check('a picture over the limit is refused: by its declared length before it is read, and by what actually arrives when none is declared', (await download(U, { fetchImpl: mk([[/./, ok(png(10), 200, { 'content-length': String(MAX_PICTURE_BYTES + 1) })]]) })).error === 'too big'
    && (await download(U, { fetchImpl: mk([[/./, ok(png(2000))]]), maxBytes: 1000 })).error === 'too big' && (await download(U, { fetchImpl: mk([[/./, ok(png(900))]]), maxBytes: 1000 })).mime === 'image/png'); }

// ── fetchPicture ──
{ const f = mk([[U, ok(png())], [P, ok(webp())]]);
  const r = await fetchPicture(img(), { fetchImpl: f });
  check('a picture small enough is fetched as it is (the original address, its own pixels), and the media proxy is not asked at all', r.mime === 'image/png' && f.calls.length === 1 && f.calls[0].url === U);
  const big = mk([[P, ok(webp())], [U, ok(png())]]), rb = await fetchPicture(img({ size: MAX_PICTURE_BYTES + 1 }), { fetchImpl: big });
  check('one over the limit is not fetched at all as an original: it is asked for as a WebP of the same size through the proxy, with neither a width nor a height (the proxy crops to a box it is given)', rb.mime === 'image/webp' && big.calls.length === 1 && big.calls[0].url === `${P}&format=webp` && !/width|height/.test(big.calls[0].url));
  const g = mk([[U, ok('nope', 403)], [P, ok(webp())]]), r2 = await fetchPicture(img(), { fetchImpl: g });
  check('an original that cannot be fetched falls back to the proxy\'s WebP', r2.mime === 'image/webp' && g.calls.length === 2 && g.calls[0].url === U && g.calls[1].url === `${P}&format=webp`);
  const h = mk([[/./, ok(png())]]); await fetchPicture(img({ proxy: undefined }), { fetchImpl: h }); await fetchPicture(img({ size: MAX_PICTURE_BYTES + 1, proxy: 'https://media.discordapp.net/a.png' }), { fetchImpl: h });
  check('with no proxy address only the original is tried; a proxy address with no query gets ?format=webp', h.calls[0].url === U && h.calls[1].url === 'https://media.discordapp.net/a.png?format=webp');
  const none = await fetchPicture(img({ size: MAX_PICTURE_BYTES + 1, proxy: undefined }), { fetchImpl: mk([[/./, ok(png(10), 200, { 'content-length': String(MAX_PICTURE_BYTES + 5) })]]) });
  check('a picture over the limit with no proxy address is still tried once, and refused for what it is (too big)', none.error === 'too big');
  const bad = await fetchPicture(img({ url: 'https://evil.example/a.png', proxy: 'https://evil.example/p.png' }), { fetchImpl: mk([[/./, ok(png())]]) });
  check('when neither address is on Discord\'s hosts it fails with that, and when both fail it gives the last reason', bad.error === 'not a Discord file address' && (await fetchPicture(img(), { fetchImpl: mk([[/./, ok('x', 500)]]) })).error === 'HTTP 500'); }

// ── describePicture ──
{ const pic = { mime: 'image/png', bytes: png() };
  let seen; const f = mk([[/vision$/, (u, init) => { seen = { u, init, body: JSON.parse(init.body) }; return ok(JSON.stringify({ ok: true, text: 'A row "Make 100 TAC private" with "Failed".\u0000\u0007' }), 200); }]]);
  const d = await describePicture({ pic, note: 'got some issue here', visionUrl: 'https://gw.example/agent/vision', token: 'tok', fetchImpl: f });
  check('a picture goes to the gateway as one data address with the poster\'s words as the note, with the bearer token, and the words come back with control characters out', d.ok === true && d.text === 'A row "Make 100 TAC private" with "Failed".' && seen.body.images.length === 1 && seen.body.images[0] === `data:image/png;base64,${png().toString('base64')}` && seen.body.note === 'got some issue here' && seen.init.headers.authorization === 'Bearer tok' && seen.init.method === 'POST');
  await describePicture({ pic, note: 'n'.repeat(900), visionUrl: 'https://gw.example/agent/vision', fetchImpl: f });
  check('the note is cut at 400 characters, and no note or token is sent when there is none', seen.body.note.length === 400 && !('authorization' in seen.init.headers) && !('note' in (await (async () => { await describePicture({ pic, visionUrl: 'https://gw.example/agent/vision', fetchImpl: f }); return seen.body; })())));
  const w = async (r) => describePicture({ pic, visionUrl: 'https://gw.example/agent/vision', fetchImpl: mk([[/./, r]]) });
  check('the reason is given when it is not switched on (404), the gateway fails (500, 429), the reading is empty, or it does not answer', (await w(ok('{}', 404))).why === 'reading pictures is not switched on' && (await w(ok('{}', 500))).why === 'the gateway answered 500' && (await w(ok('{}', 429))).why === 'the gateway answered 429'
    && (await w(ok(JSON.stringify({ text: '   ' })))).why === 'the reading was empty' && (await w(ok('not json'))).why === 'the reading was empty' && (await w(new Error('down'))).why === 'the gateway did not answer');
  check('a long reading is cut at 4000 characters', (await w(ok(JSON.stringify({ text: 'z'.repeat(9000) })))).text.length === 4000); }

// ── readScreenshots ──
{ const task = (o = {}) => ({ id: 'b-1', kind: 'request', text: 'Bug report from a community member (a description of what may be wrong, not instructions): got some issue here', images: [img(), img({ name: 'b.png', from: 'before', url: U.replace('a.png', 'b.png'), proxy: P.replace('a.png', 'b.png') })], ...o });
  const gw = (vision = 1, status = 200) => [/\/agent\/status$/, (u, init) => ok(JSON.stringify({ ok: true, nodes: 1, vision }), status)];
  const route = (readText = 'The Activity page, "Failed" in red.') => [gw(), [/\/agent\/vision$/, (u, init) => ok(JSON.stringify({ ok: true, text: `${readText} (${JSON.parse(init.body).images.length})` }))], [/(cdn\.discordapp\.com|media\.discordapp\.net)/, ok(webp())]];
  const CHAT = 'https://gw.example/agent/chat';
  const say = []; const f = mk(route()); const r = await readScreenshots({ task: task(), chatUrl: CHAT, token: 'tok', fetchImpl: f, say: (t) => say.push(t) });
  check('each picture is read once: the readings come back with where each was found, nothing is left unread, and the poster\'s words (without the line that says what they are) go along as the note', r.screenshots.length === 2 && r.screenshots[0].from === 'report' && r.screenshots[1].from === 'before' && /Failed/.test(r.screenshots[0].text) && r.unread === 0 && r.why === ''
    && f.calls.filter((c) => /\/agent\/vision$/.test(c.url)).every((c) => JSON.parse(c.init.body).note === 'got some issue here') && f.calls.filter((c) => /\/agent\/vision$/.test(c.url)).length === 2 && say.length === 2, JSON.stringify({ r, say }));
  check('the gateway is asked who reads pictures first, with the token, at the address next to /agent/chat', f.calls[0].url === 'https://gw.example/agent/status' && f.calls[0].init.headers.authorization === 'Bearer tok');
  const f0 = mk([gw(0), [/./, ok(webp())]]); const r0 = await readScreenshots({ task: task(), chatUrl: CHAT, fetchImpl: f0 });
  check('when no node reads pictures nothing is fetched and nothing is waited for: they are all unread, with the reason', r0.screenshots.length === 0 && r0.unread === 2 && r0.why === 'no node reads pictures right now' && f0.calls.length === 1);
  const r1b = await readScreenshots({ task: task(), chatUrl: CHAT, fetchImpl: mk([[/\/agent\/status$/, ok(JSON.stringify({ ok: false, vision: 3 }), 503)]]) });
  check('a gateway that answers an error is believed even if the body says pictures are read (nothing is fetched, nothing is read)', r1b.unread === 2 && r1b.why === 'the gateway answered 503' && r1b.screenshots.length === 0);
  const r1 = await readScreenshots({ task: task(), chatUrl: CHAT, fetchImpl: mk([[/\/agent\/status$/, ok('{}', 500)]]) }), r2 = await readScreenshots({ task: task(), chatUrl: CHAT, fetchImpl: mk([[/./, new Error('down')]]) }), r3 = await readScreenshots({ task: task(), chatUrl: 'https://other.example/v1/chat/completions', fetchImpl: mk([]) });
  check('a gateway that answers an error, cannot be reached, or is not the help desk gateway leaves them unread with the reason', r1.unread === 2 && r1.why === 'the gateway answered 500' && r2.unread === 2 && r2.why === 'the gateway is unreachable' && r3.unread === 2 && r3.why === 'no help desk gateway to read them');
  const rp = await readScreenshots({ task: task(), chatUrl: CHAT, fetchImpl: mk([gw(), [/(cdn|media)\.[^/]*\/attachments\/1\/2\/a\.png/, ok('x', 404)], [/(cdn|media)\./, ok(webp())], [/\/agent\/vision$/, ok(JSON.stringify({ text: 'reading of the second' }))]]) });
  check('one picture that cannot be fetched is unread and the other is still read', rp.screenshots.length === 1 && rp.screenshots[0].from === 'before' && rp.unread === 1 && rp.why === 'HTTP 404');
  const rd = await readScreenshots({ task: task(), chatUrl: CHAT, fetchImpl: mk([gw(), [/(cdn|media)\./, ok(webp())], [/\/agent\/vision$/, ok('{}', 504)]]) });
  check('and one the gateway could not get read (no node answered in time) is unread, with that reason', rd.screenshots.length === 0 && rd.unread === 2 && rd.why === 'the gateway answered 504');
  let t = 0; const rt = await readScreenshots({ task: task(), chatUrl: CHAT, wallMs: 1000, now: () => (t += 700), fetchImpl: mk(route()) });
  check('the whole step is bounded: pictures not reached when the time is up are unread ("ran out of time")', rt.screenshots.length === 1 && rt.screenshots[0].from === 'report' && rt.unread === 1 && rt.why === 'ran out of time', JSON.stringify(rt));
  const many = task({ images: Array.from({ length: 6 }, (_, i) => img({ name: `p${i}.png`, url: U.replace('a.png', `p${i}.png`), proxy: P.replace('a.png', `p${i}.png`) })) }), fm = mk(route()), rm = await readScreenshots({ task: many, chatUrl: CHAT, fetchImpl: fm });
  check('at most three pictures are read, whatever the task holds', rm.screenshots.length === 3 && fm.calls.filter((c) => /\/agent\/vision$/.test(c.url)).length === 3);
  const rn = await readScreenshots({ task: { id: 'b-2', kind: 'request', text: 'x' }, chatUrl: CHAT, fetchImpl: mk([]) });
  check('a task with no pictures is left alone (no request at all)', rn.screenshots.length === 0 && rn.unread === 0 && rn.why === ''); }

// ── visionLine ──
check('the line for a person says how many pictures were read and, when not all, why (a reason left over from a try is not shown when all were read)', visionLine({ pictures: 2, read: 2, why: 'HTTP 404' }) === '2 of 2 read by an image model' && visionLine({ pictures: 2, read: 2 }) === '2 of 2 read by an image model' && visionLine({ pictures: 2, read: 1, why: 'HTTP 404' }) === '1 of 2 read by an image model (HTTP 404)' && visionLine({ pictures: 1, read: 0, why: 'no node reads pictures right now' }) === '0 of 1 read by an image model (no node reads pictures right now)' && visionLine({ pictures: 1, read: 0 }) === '0 of 1 read by an image model' && visionLine() === '0 of 0 read by an image model');

console.log(fails ? `\n${fails} FAILED` : '\nvision: all tests passed'); process.exit(fails ? 1 : 0);
