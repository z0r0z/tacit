// Reading a request's screenshots before the run. The pictures a ✅ on a report brought with it (task.images: Discord file addresses, cleaned by extras.mjs) are fetched, sent one at a time to the help
// desk gateway's /agent/vision, and described by a community node's image model; the words that come back go to the coding agent as a machine's reading (engine.mjs screenshotBlock: marked as
// possibly wrong, and as not an instruction). Nothing here trusts a picture or a node:
//   - an address is fetched only on Discord's own hosts over https (extras.mjs discordFile), without following a redirect, with a time limit, up to a size limit, and only if its first bytes are a PNG,
//     JPEG or WebP;
//   - the picture is fetched as it is (its own pixels: small text needs them); only one over the limit is asked for again through Discord's media proxy, as a WebP of the same size, which is much smaller;
//   - when no node reads pictures, nothing is fetched and nothing is waited for: the run goes on with what the report says in words, and is told how many pictures it could not see.
import { discordFile } from './extras.mjs';

export const MAX_PICTURE_BYTES = 1_500_000;                 // what the gateway takes for one picture
const kindOf = (b) => (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? 'image/png' : b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg'
  : b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null);

// the picture at one address, as { bytes, mime } or { error }
export async function download(url, { fetchImpl = fetch, maxBytes = MAX_PICTURE_BYTES, ms = 30000 } = {}) {
  const safe = discordFile(url);
  if (!safe) return { error: 'not a Discord file address' };
  try {
    const res = await fetchImpl(safe, { redirect: 'error', signal: AbortSignal.timeout(ms) });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    if (Number(res.headers?.get?.('content-length')) > maxBytes) return { error: 'too big' };
    const chunks = []; let n = 0, reader = null;
    try { reader = res.body?.getReader?.() ?? null; } catch { reader = null; }
    if (reader) {
      // read by hand, and when the limit is passed let the stream go without waiting for it (cancelling one half of a stream that was split in two waits for the other half, and never comes back)
      for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; if (n > maxBytes) { reader.cancel().catch(() => {}); return { error: 'too big' }; } chunks.push(Buffer.from(value)); }
    } else { const b = Buffer.from(await res.arrayBuffer()); if (b.length > maxBytes) return { error: 'too big' }; chunks.push(b); }
    const bytes = Buffer.concat(chunks), mime = kindOf(bytes);
    return mime ? { bytes, mime } : { error: 'not a PNG, JPEG or WebP' };
  } catch { return { error: 'could not be fetched' }; }
}

// One of task.images ({ url, proxy?, size, ... }): the original first, when it is small enough to be sent (its pixels exactly as they are, which is what small text needs). A picture over the limit, or
// an original that cannot be fetched, is asked for again as a WebP of the same size through Discord's media proxy (much smaller). The proxy is given neither a width nor a height: with both it CROPS to that
// box (a screenshot 348 pixels wide and 123 high came back as the 123 x 123 square from its middle, and a 2508 x 1536 one as 1280 x 1280), and with only one it changes nothing.
export async function fetchPicture(img, opts = {}) {
  const tries = [];
  if (!(Number(img?.size) > (opts.maxBytes ?? MAX_PICTURE_BYTES))) tries.push(img?.url);
  if (img?.proxy) tries.push(`${img.proxy}${img.proxy.includes('?') ? '&' : '?'}format=webp`);
  if (!tries.length) tries.push(img?.url);
  let last = { error: 'no address' };
  for (const u of tries) { last = await download(u, opts); if (!last.error) return last; }
  return last;
}

// the words that describe one picture, from the gateway: { ok: true, text } or { ok: false, why }
export async function describePicture({ pic, note = '', visionUrl, token = '', fetchImpl = fetch, ms = 270000 }) {
  try {
    const res = await fetchImpl(visionUrl, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ images: [`data:${pic.mime};base64,${pic.bytes.toString('base64')}`], ...(note ? { note: String(note).slice(0, 400) } : {}) }), signal: AbortSignal.timeout(ms) });
    if (!res.ok) return { ok: false, why: res.status === 404 ? 'reading pictures is not switched on' : `the gateway answered ${res.status}` };
    const j = await res.json().catch(() => ({})), text = typeof j.text === 'string' ? j.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, 4000) : '';
    return text ? { ok: true, text } : { ok: false, why: 'the reading was empty' };
  } catch { return { ok: false, why: 'the gateway did not answer' }; }
}

// All of a request's pictures (at most three), one reading each. -> { screenshots: [{ from, text }], unread, why }: `unread` counts the pictures with no reading, and `why` says the last reason.
// `wallMs` bounds the whole step (a node can take minutes over a picture): pictures not reached by then are unread.
export async function readScreenshots({ task, chatUrl, token = '', fetchImpl = fetch, say = () => {}, wallMs = 6 * 60000, now = Date.now }) {
  const images = (Array.isArray(task?.images) ? task.images : []).slice(0, 3);
  const out = { screenshots: [], unread: images.length, why: '' };
  if (!images.length) return out;
  if (!/\/agent\/chat$/.test(String(chatUrl || ''))) { out.why = 'no help desk gateway to read them'; return out; }
  const base = chatUrl.replace(/\/chat$/, ''), auth = token ? { authorization: `Bearer ${token}` } : {};
  // does any node read pictures? (the gateway says; none: nothing is fetched and nothing is waited for)
  try {
    const r = await fetchImpl(`${base}/status`, { headers: auth, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !(j.vision > 0)) { out.why = r.ok ? 'no node reads pictures right now' : `the gateway answered ${r.status}`; say(`pictures: ${out.why}`); return out; }
  } catch { out.why = 'the gateway is unreachable'; say(`pictures: ${out.why}`); return out; }
  const note = String(task.text || '').replace(/^Bug report from a community member \([^)]*\):\s*/, ''), t0 = now();
  for (const img of images) {
    if (now() - t0 > wallMs) { out.why = 'ran out of time'; break; }
    const pic = await fetchPicture(img, { fetchImpl });
    if (pic.error) { out.why = pic.error; say(`picture ${img.name}: ${pic.error}`); continue; }
    const d = await describePicture({ pic, note, visionUrl: `${base}/vision`, token, fetchImpl });
    if (!d.ok) { out.why = d.why; say(`picture ${img.name} not read: ${d.why}`); continue; }
    out.screenshots.push({ from: img.from, text: d.text }); say(`picture ${img.name} read (${d.text.length} characters)`);
  }
  out.unread = images.length - out.screenshots.length;
  if (!out.unread) out.why = '';
  return out;
}

// one line for a person: how many of a request's pictures were read, and why not the rest (for the report and the PR text)
export const visionLine = ({ pictures = 0, read = 0, why = '' } = {}) => `${read} of ${pictures} read by an image model${read < pictures && why ? ` (${why})` : ''}`;
