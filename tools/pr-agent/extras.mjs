// What a request that came from a chat carries besides its text (the API's /bugs/approve builds it from what the watcher read around a ✅): the messages around it and the pictures on it.
// Both are cut down here to the shape and size the prompt and the picture reader expect, whatever the task holds: a person's words are never used as they come, and an address is never
// fetched unless it is one of Discord's own file hosts over https.
export const WHO = ['the same person', 'a maintainer', 'another member'], RELS = ['before', 'after', 'replied-to'], FROMS = ['report', 'before', 'after', 'replied-to'];
export const IMAGE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']), IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']), MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// -> [{ who, rel, mins, text }], at most six, each with words in it and at most 400 characters
export const cleanContext = (list) => (Array.isArray(list) ? list : []).slice(0, 6).flatMap((n) => (n && typeof n.text === 'string' && n.text.trim()
  ? [{ who: WHO.includes(n.who) ? n.who : 'another member', rel: RELS.includes(n.rel) ? n.rel : 'before', mins: Number.isFinite(n.mins) && n.mins >= 0 && n.mins < 100000 ? Math.round(n.mins) : null, text: n.text.slice(0, 400) }] : []));

// a file address Discord serves: https, no name and password, one of its two hosts (the host is compared whole: cdn.discordapp.com.evil.example is not it)
export const discordFile = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password && IMAGE_HOSTS.has(x.hostname) ? x.href : ''; } catch { return ''; } };

// -> [{ url, proxy?, name, type, size, from }], at most three, each a PNG, JPEG or WebP on one of Discord's hosts and up to 10 MB
export const cleanImages = (list) => {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const url = discordFile(a?.url), size = Math.floor(Number(a?.size));
    if (!url || !IMAGE_TYPES.has(String(a?.type)) || !(size > 0 && size <= MAX_IMAGE_BYTES)) continue;
    const proxy = discordFile(a?.proxy);
    out.push({ url, ...(proxy ? { proxy } : {}), name: String(a?.name ?? '').replace(/[^\w. -]/g, '').slice(0, 60) || 'image', type: String(a.type), size, from: FROMS.includes(a?.from) ? a.from : 'report' });
    if (out.length >= 3) break;
  }
  return out;
};

// the task with only the clean parts of what it carries (a request; any other kind carries neither)
export function cleanExtras(task) {
  const { context: c, images: i, screenshots: _s, unread: _u, ...rest } = task || {};
  if (rest.kind !== 'request') return rest;
  const context = cleanContext(c), images = cleanImages(i);
  return { ...rest, ...(context.length ? { context } : {}), ...(images.length ? { images } : {}) };
}
