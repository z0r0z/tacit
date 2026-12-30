// One public room on the same single-process API as the order board. Every change is made under one lock. A wallet signs once to let a
// browser key post for it (dapp/chat/message.js sessionMessage); each post, reaction and delete is signed by that key. Signatures and IPs
// are not stored. Reading is open to all; posting and reacting take a holding (`eligible`). Pictures are kept apart from the room, by the hash of their bytes, and go when no post shows them.
import { CHAT_GIF_MAX, CHAT_IMAGE_MAX, CHAT_MODERATOR, CHAT_MOD_SESSION_MS, CHAT_REACTIONS_MAX, CHAT_SESSION_MS, actionMessage, modMessage, revokeMessage, sessionMessage, validEmoji, validPost } from '../../dapp/chat/message.js';

const KEY = 'chat:public:v1', MOD_KEY = 'chat:public:mod:v1', IMG = 'chat:img:', LINK = 'chat:link:', LINK_OF = 'chat:linkof:';
const LINK_DAYS = 30, LINKS = 8, REVOKED = 'chat:revoked:', NONCE_SECRET = 'chat:nonce-secret';
// one wallet: ten posts in five minutes, and two hundred of the room's thousand (its own oldest goes first), so no one wallet empties the room
const BURST = 10, BURST_MS = 300000, SHARE = 200;
const PICTURE_SIDE = 6000;
// An X post's words, for the card under a link to it. Asked from here, so that reading the room tells X nothing about the reader.
const X_KEY = 'chat:x:2:';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", mdash: '—', ndash: '–', nbsp: ' ', hellip: '…' };
const decoded = (s) => s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]+);/g, (all, e) => {
  if (e[0] !== '#') return Object.hasOwn(ENTITIES, e) ? ENTITIES[e] : all;
  const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n <= 0x10ffff ? String.fromCodePoint(n) : all;
});
// what X's oEmbed answer says, as plain words: nothing of its HTML is passed on. null where it is not a post.
export function xPost(answer) {
  const html = typeof answer?.html === 'string' ? answer.html : '';
  const body = /<p\b[^>]*>([\s\S]*?)<\/p>/.exec(html);
  if (!body || typeof answer.author_name !== 'string') return null;
  const plain = (s) => decoded(s.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, '')).replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
  const words = plain(body[1]), media = /pic\.(twitter|x)\.com\/\w+/.test(words);
  return { name: answer.author_name.slice(0, 80), handle: /\/([A-Za-z0-9_]{1,15})\/?$/.exec(answer.author_url || '')?.[1] || '',
    text: words.replace(/\s*pic\.(twitter|x)\.com\/\w+/g, '').replace(/(\s*https:\/\/t\.co\/\w+)+\s*$/, '').trim().slice(0, 1000), media, date: plain(/<a\b[^>]*>([^<]{1,40})<\/a>\s*<\/blockquote>/.exec(html)?.[1] || '') };
}
export const NOT_HOLDING = 'Posting takes 1 TAC or an NFT from the shop.';
const DAY = 86400, WINDOW = 120000, SKEW = 30000, ROOM = 1000;
// a page is sent the newest hundred, and more only to a reader who scrolls back; pictures take disk, so fewer of them are kept
const PAGE = 100, PICTURES = 150, PICTURE_BYTES = 200000000;
// GIF links: only these two hosts, only these shapes of path, and no more than this many bytes passed on
const GIF_LINK = /^g\/([A-Za-z0-9]{5,40})$|^t\/([\w-]{6,40})\/([\w%.-]{1,80}\.gif)$/, GIF_LINK_MAX = 8000000;
async function upTo(res, max) {
  const parts = []; let size = 0;
  for await (const part of res.body) { size += part.length; if (size > max) return null; parts.push(part); }
  const all = new Uint8Array(size);
  parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
  return all;
}
const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-f]{40}$/.test(a);

// the kind of picture these bytes are, by their first bytes; no SVG, which can carry script
export function imageType(b) {
  if (b.length < 12) return null;
  const s = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0x89 && s(1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (s(0, 6) === 'GIF87a' || s(0, 6) === 'GIF89a') return 'image/gif';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp';
  return null;
}
// [width, height] as the file's own header says, or null
export function imageSize(b, type) {
  const be = (i, n) => { let v = 0; for (let k = 0; k < n; k++) v = v * 256 + b[i + k]; return v; };
  const le = (i, n) => { let v = 0; for (let k = n - 1; k >= 0; k--) v = v * 256 + b[i + k]; return v; };
  if (type === 'image/png') return b.length >= 24 ? [be(16, 4), be(20, 4)] : null;
  if (type === 'image/gif') return [le(6, 2), le(8, 2)];
  if (type === 'image/webp') {
    const kind = String.fromCharCode(...b.subarray(12, 16));
    if (kind === 'VP8X' && b.length >= 30) return [le(24, 3) + 1, le(27, 3) + 1];
    if (kind === 'VP8 ' && b.length >= 30) return [le(26, 2) & 0x3fff, le(28, 2) & 0x3fff];
    if (kind === 'VP8L' && b.length >= 25) { const v = le(21, 4); return [(v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1]; }
    return null;
  }
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }   // markers with no length
    if (m === 0xd9 || m < 0xc0) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [be(i + 7, 2), be(i + 5, 2)];
    i += 2 + be(i + 2, 2);
  }
  return null;
}

// deps: recover(message, sig) -> address; limit(env, ip, bucket, burst, refillMs); lock(key, fn); read(req, max); json(body, status, headers); sha256hex(bytes);
// eligible(env, account, links) -> true | false | null (could not be read); verifyLink(env, envelopeHex, account) -> { ok, pub, outpoints } | { ok: false, status, reason };
// linkAlive(env, link) -> false once any of its notes is spent, true while unspent, null if unread; keccak(bytes) for the sign-in's address
export function makeChat({ recover, limit, lock, read, json, sha256hex, eligible, verifyLink, linkAlive, keccak }) {
  const signer = (message, sig) => { try { return recover(message, String(sig)); } catch { return null; } };
  const present = new Map(), watchers = new Map(); // who is here now (in memory only): account -> t, and page id -> t
  const HERE = 45000, current = (map) => { const now = Date.now(); for (const [k, t] of map) if (now - t > HERE) map.delete(k); return map; };
  const known = new Map(), asking = new Map();     // account -> { t, ok }: a holding is read again after two minutes, a lack of one or a failed read after ten seconds

  // a sign-in's nonce is the time it was given out and a mark only this server can make
  let secret = null;
  const mark = async (kv, t) => {
    secret ||= await lock(NONCE_SECRET, async () => {
      let v = await kv.get(NONCE_SECRET);
      if (!v) { v = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join(''); await kv.put(NONCE_SECRET, v); }
      return v;
    });
    return (await sha256hex(new TextEncoder().encode(secret + ':' + t))).slice(0, 32);
  };

  return async function handleChat(req, env, url, cors) {
    const headers = { ...cors, 'Cache-Control': 'no-store' };
    const fail = (error, status = 400) => json({ error }, status, headers);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const reading = req.method === 'GET';
    if (!reading && req.method !== 'POST') return fail('Method not allowed.', 405);
    const kv = env.REGISTRY_KV;
    if (!kv) return fail('Chat is unavailable.', 503);
    const ip = req.headers.get('CF-Connecting-IP');
    const slow = (bucket, burst, refill) => {
      const rl = limit(env, ip, bucket, burst, refill);
      return rl.ok ? null : json({ error: 'Too many requests. Try again shortly.' }, 429, { ...headers, 'Retry-After': String(rl.retryAfter) });
    };
    const moderator = env.CHAT_MODERATOR || CHAT_MODERATOR;
    const loadRoom = async () => {
      const v = JSON.parse((await kv.get(KEY)) || 'null');
      const room = Array.isArray(v) ? { rev: 0, posts: v } : v || { rev: 0, posts: [] };   // the first version kept the posts alone
      room.posts = room.posts.filter((p) => p.at > Date.now() - DAY * 1000);
      return room;
    };
    const loadMod = async () => JSON.parse((await kv.get(MOD_KEY)) || 'null') || { blocked: [], signedAt: 0, rev: 0 };
    // keep the room, and drop the pictures of `gone` posts that no kept post shows
    const save = async (room, gone = []) => {
      room.rev++;
      await kv.put(KEY, JSON.stringify(room), { expirationTtl: DAY });
      const held = new Set(room.posts.map((p) => p.img?.id));
      for (const p of gone) if (p.img && !held.has(p.img.id)) await kv.delete(IMG + p.img.id);
    };

    // may this account post? The moderator always may. A Bitcoin link is read only for someone signed in as the account, so that asking
    // about an address does not say whether it linked one.
    const holds = async (account, linked = true) => {
      if (account === moderator) return true;
      const id = account + (linked ? '+' : '');
      const hit = known.get(id);
      if (hit && Date.now() - hit.t < (hit.ok ? 120000 : 10000)) return hit.ok;
      // each new read costs calls to the chain: a limit for one asker, and one for everybody together, which someone already let in
      // does not wait on, so that a crowd of strangers cannot shut the regulars out
      if (!asking.has(id) && !(limit(env, ip, 'chat-holds', 20, 3000).ok && (hit?.ok || limit(env, 'all', 'chat-gate-all', 60, 250).ok))) return null;
      if (!asking.has(id)) asking.set(id, (async () => {
        const links = linked ? JSON.parse((await kv.get(LINK + account)) || '[]') : [];
        const ok = await (typeof env.CHAT_ELIGIBLE === 'function' ? env.CHAT_ELIGIBLE : eligible)(env, account, links);
        if (known.size > 5000) known.clear();
        known.set(id, { t: Date.now(), ok });
        return ok;
      })().finally(() => asking.delete(id)));
      return asking.get(id);
    };
    // the wallet's signature over this key, asked for no more than a week ago, and not ended since
    const signedIn = async (account, { key, nonce, expires, auth }) => {
      if (!isAddr(key) || typeof nonce !== 'string' || !/^[0-9]{13}[0-9a-f]{32}$/.test(nonce) || !Number.isSafeInteger(expires) || typeof auth !== 'string') return false;
      const issuedAt = Number(nonce.slice(0, 13)), now = Date.now();
      if (issuedAt > now + SKEW || expires <= now || expires > issuedAt + (account === moderator ? CHAT_MOD_SESSION_MS : CHAT_SESSION_MS)) return false;
      if (nonce.slice(13) !== await mark(kv, issuedAt)) return false;
      if (signer(sessionMessage({ account, key, nonce, issuedAt, expires }, keccak), auth) !== account) return false;
      return issuedAt > Number((await kv.get(REVOKED + account)) || 0);
    };

    if (reading && url.pathname === '/chat/nonce') {
      const limited = slow('chat-nonce', 20, 3000);
      if (limited) return limited;
      const issuedAt = Date.now();
      return json({ nonce: issuedAt + await mark(kv, issuedAt), issuedAt }, 200, headers);
    }
    if (url.pathname === '/chat/eligible') {
      let q = { account: String(url.searchParams.get('account') || '').toLowerCase() };
      const limited = slow('chat-gate', 10, 3000);
      if (limited) return limited;
      if (!reading) { try { q = JSON.parse(await read(req, 4096)) || {}; } catch { return fail('Invalid JSON.'); } }
      if (!isAddr(q.account)) return fail('Invalid request.');
      const mine = !reading && await signedIn(q.account, q);
      return json({ eligible: await holds(q.account, mine) }, 200, headers);
    }
    // who is here: a signed-in wallet says so every little while, and is forgotten when it stops
    if (!reading && url.pathname === '/chat/here') {
      const limited = slow('chat-here', 20, 3000);
      if (limited) return limited;
      let body;
      try { body = JSON.parse(await read(req, 4096)) || {}; } catch { return fail('Invalid JSON.'); }
      const { account, key, sig, signedAt, on } = body;
      if (!isAddr(account) || typeof sig !== 'string' || typeof on !== 'boolean' || !Number.isSafeInteger(signedAt) || Math.abs(Date.now() - signedAt) > WINDOW) return fail('Invalid request.');
      if (!await signedIn(account, body)) return fail('Sign in again.', 401);
      if (signer(actionMessage({ type: 'here', account, signedAt, on }), sig) !== key) return fail('Signature does not match.', 403);
      // named only with what posting takes, so the list cannot be filled with empty wallets (asked once, while they stay)
      if (on && !(await loadMod()).blocked.includes(account) && (present.has(account) || await holds(account))) present.set(account, Date.now());
      else present.delete(account);
      return json({ ok: true, listed: present.has(account) }, 200, headers);
    }
    if (!reading && url.pathname === '/chat/revoke') {
      const limited = slow('chat-revoke', 5, 5000);
      if (limited) return limited;
      let body;
      try { body = JSON.parse(await read(req, 4096)) || {}; } catch { return fail('Invalid JSON.'); }
      const { account, signedAt, signature } = body;
      if (!isAddr(account) || !Number.isSafeInteger(signedAt) || Math.abs(Date.now() - signedAt) > WINDOW || typeof signature !== 'string') return fail('Invalid request.');
      if (signer(revokeMessage(body), signature) !== account) return fail('Signature does not match.', 403);
      await kv.put(REVOKED + account, String(Date.now()), { expirationTtl: CHAT_SESSION_MS / 1000 + DAY });
      return json({ ok: true }, 200, headers);
    }
    // TAC held on Bitcoin: a proof made for this account. One Bitcoin key unlocks one account at a time.
    if (!reading && url.pathname === '/chat/link') {
      const limited = slow('chat-link', 4, 15000);
      if (limited) return limited;
      const raw = await read(req, 16384);
      let body;
      try { body = JSON.parse(raw); } catch { return fail('Invalid JSON.'); }
      const { account, envelope_hex: envelope } = body || {};
      if (!isAddr(account) || typeof envelope !== 'string' || !/^([0-9a-f]{2}){100,}$/.test(envelope)) return fail('Invalid request.');
      const proof = await verifyLink(env, envelope, account);
      if (!proof.ok) return fail(proof.reason, proof.status);
      // An account keeps up to eight proofs. A stranger's proof never pushes one out: only a spent one is dropped to make room.
      const linksOf = async (who) => JSON.parse((await kv.get(LINK + who)) || '[]').filter((l) => l.pub !== proof.pub);
      const spent = new Set();
      for (const l of await linksOf(account)) if (await linkAlive(env, l) === false) spent.add(l.pub);
      return lock(KEY, async () => {
        const ttl = { expirationTtl: LINK_DAYS * DAY };
        const kept = (await linksOf(account)).filter((l) => !spent.has(l.pub));
        if (kept.length >= LINKS) return fail('This account already has its eight Bitcoin proofs.', 409);
        const before = await kv.get(LINK_OF + proof.pub);
        if (before && before !== account) await kv.put(LINK + before, JSON.stringify(await linksOf(before)), ttl);
        await kv.put(LINK_OF + proof.pub, account, ttl);
        await kv.put(LINK + account, JSON.stringify([...kept, { pub: proof.pub, outpoints: proof.outpoints }]), ttl);
        known.clear();
        return json({ ok: true }, 200, headers);
      });
    }

    if (reading && url.pathname.startsWith('/chat/x/')) {
      const id = url.pathname.slice('/chat/x/'.length);
      if (!/^[0-9]{5,25}$/.test(id)) return fail('No such post.', 404);
      const limited = slow('chat-x', 30, 500);
      if (limited) return limited;
      let post = JSON.parse((await kv.get(X_KEY + id)) || 'null');
      if (!post) {
        try {
          const res = await (env.CHAT_FETCH || fetch)(`https://publish.x.com/oembed?url=${encodeURIComponent('https://twitter.com/i/status/' + id)}&omit_script=1&dnt=true`, { signal: AbortSignal.timeout(8000) });
          post = (res.ok && xPost(await res.json())) || (res.status === 404 || res.status === 403 ? { gone: true } : null);
        } catch { post = null; }
        if (!post) return fail('X did not answer. Try again later.', 502);
        await kv.put(X_KEY + id, JSON.stringify(post), { expirationTtl: post.gone ? 600 : DAY });
      }
      return post.gone ? fail('No such post.', 404) : json(post, 200, { ...headers, 'Cache-Control': 'public, max-age=600' });
    }
    if (reading && url.pathname.startsWith('/chat/gif/')) {
      const m = GIF_LINK.exec(url.pathname.slice('/chat/gif/'.length));
      if (!m) return fail('No such picture.', 404);
      const limited = slow('chat-gif', 60, 300);
      if (limited) return limited;
      let bytes = null;
      try {
        const res = await (env.CHAT_FETCH || fetch)(m[1] ? `https://i.giphy.com/media/${m[1]}/giphy.gif` : `https://media.tenor.com/${m[2]}/${m[3]}`, { signal: AbortSignal.timeout(10000) });
        const from = res.url ? new URL(res.url).hostname : '';
        if (res.ok && (!from || /(^|\.)(giphy|tenor)\.com$/.test(from))) bytes = await upTo(res, GIF_LINK_MAX);
      } catch { bytes = null; }
      const type = bytes && imageType(bytes);
      if (!type) return fail('That GIF could not be fetched.', 502);
      return new Response(bytes, { headers: { ...cors, 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'",
        'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=86400' } });
    }
    if (reading && url.pathname.startsWith('/chat/img/')) {
      const id = url.pathname.slice('/chat/img/'.length);
      const limited = slow('chat-img', 200, 100);
      if (limited) return limited;
      const stored = /^[0-9a-f]{64}$/.test(id) && await kv.get(IMG + id);
      if (!stored) return fail('No such picture.', 404);
      const { type, data } = JSON.parse(stored);
      return new Response(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { headers: { ...cors, 'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'", 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=3600' } });
    }
    if (reading) {
      if (url.pathname !== '/chat') return fail('Method not allowed.', 405);
      const limited = slow('chat-read', 30, 400);
      if (limited) return limited;
      const room = await loadRoom(), { blocked, rev } = await loadMod();
      const version = [room.rev, room.posts.length, room.posts[0]?.at || 0, rev].join('.');
      // a page that names itself (a random id, gone with the tab) is counted, and told who is here
      const page = url.searchParams.get('c') || '';
      let here = {};
      if (/^[0-9a-f]{8,32}$/.test(page)) {
        if (watchers.size < 5000 || watchers.has(page)) watchers.set(page, Date.now());
        here = { online: [...current(present).keys()].filter((a) => !blocked.includes(a)).slice(0, 200), watching: current(watchers).size };
      }
      if (url.searchParams.get('v') === version) return json({ version, ...here }, 200, headers);
      // `from` is the oldest post a reader scrolled back to; `more` asks for a page before it. Posts replied to from further back come
      // along for the quote above the reply.
      const from = Number(url.searchParams.get('from')) || 0;
      let start = Math.max(0, room.posts.length - PAGE);
      if (from) {
        const i = room.posts.findIndex((p) => p.at >= from);
        if (i >= 0) start = Math.min(start, i);
        if (url.searchParams.has('more')) start = Math.max(0, start - PAGE);
      }
      const posts = room.posts.slice(start), wanted = new Set(posts.map((p) => p.reply).filter((at) => at != null));
      const quoted = room.posts.slice(0, start).filter((p) => wanted.has(p.at)).map(({ account, at, text, img }) => ({ account, at, text, ...(img && { img }) }));
      return json({ version, posts, quoted, earlier: start > 0, blocked, ...here }, 200, headers);
    }

    const moderating = url.pathname === '/chat/mod';
    if (!moderating && url.pathname !== '/chat') return fail('Method not allowed.', 405);
    const limited = moderating ? slow('chat-mod', 30, 1000) : slow('chat-write', 30, 1000);
    if (limited) return limited;
    const raw = await read(req, moderating ? 4096 : Math.ceil(CHAT_GIF_MAX * 4 / 3) + 8192);
    if (raw === null) return fail('Too large.', 413);
    let body;
    try { body = JSON.parse(raw) || {}; } catch { return fail('Invalid JSON.'); }
    const { signedAt } = body;
    if (!Number.isSafeInteger(signedAt)) return fail('Invalid request.');
    const age = Date.now() - signedAt;
    if (age > WINDOW || age < -SKEW) return fail('Check your clock and try again.');

    if (moderating) {
      const { action, target, signature } = body;
      if (!['remove', 'block', 'unblock'].includes(action) || typeof target !== 'string'
          || !(action === 'remove' ? /^[0-9]{1,16}$/ : /^0x[0-9a-f]{40}$/).test(target) || typeof signature !== 'string') return fail('Invalid request.');
      if (signer(modMessage(body), signature) !== moderator) return fail('Only the moderator can do that.', 403);
      if (action === 'block' && target === moderator) return fail('The moderator cannot be blocked.');
      return lock(KEY, async () => {
        const mod = await loadMod();
        if (signedAt <= mod.signedAt) return fail('Already done.', 409);
        const others = mod.blocked.filter((a) => a !== target);
        const blocked = action === 'block' ? [...others, target] : action === 'unblock' ? others : mod.blocked;
        await kv.put(MOD_KEY, JSON.stringify({ blocked, signedAt, rev: mod.rev + 1 }));
        if (action !== 'unblock') {
          const room = await loadRoom();
          const out = (p) => (action === 'remove' ? String(p.at) === target : p.account === target);
          const gone = room.posts.filter(out);
          room.posts = room.posts.filter((p) => !out(p));
          if (action === 'block') for (const p of room.posts) for (const [e, who] of Object.entries(p.re || {})) {
            p.re[e] = who.filter((a) => a !== target);
            if (!p.re[e].length) delete p.re[e];
          }
          await save(room, gone);
        }
        return json({ ok: true }, 200, headers);
      });
    }

    const { type, account, key, sig, text = '', reply = null, image = null, id = null, emoji = '', on = false } = body;
    if (!['post', 'react', 'delete'].includes(type) || !isAddr(account) || typeof sig !== 'string') return fail('Invalid request.');
    if (!await signedIn(account, body)) return fail('Sign in again.', 401);

    let bytes = null, picture = null;
    if (type === 'post') {
      if (image !== null) {
        if (typeof image !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) return fail('That picture could not be read.');
        try { bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0)); } catch { return fail('That picture could not be read.'); }
        const kind = imageType(bytes);
        if (bytes.length > (kind === 'image/gif' ? CHAT_GIF_MAX : CHAT_IMAGE_MAX)) return fail('Picture too large.', 413);
        if (!kind) return fail('Only PNG, JPEG, GIF or WebP pictures.');
        const size = imageSize(bytes, kind);
        if (!size || !size[0] || !size[1] || size[0] > PICTURE_SIDE || size[1] > PICTURE_SIDE) return fail('That picture could not be read, or is too large in pixels.');
        picture = { id: await sha256hex(bytes), type: kind, w: size[0], h: size[1], n: bytes.length };   // the size lets a page hold its place
      }
      if (!validPost(text, !!picture) || !(reply === null || Number.isSafeInteger(reply))) return fail('Invalid post.');
    } else if (!Number.isSafeInteger(id) || (type === 'react' && (!validEmoji(emoji) || typeof on !== 'boolean'))) return fail('Invalid request.');
    if (signer(actionMessage({ type, account, signedAt, text, reply, image: picture?.id || '', id, emoji, on }), sig) !== key) return fail('Signature does not match.', 403);
    if (type === 'post') {
      const busy = slow('chat-post', 6, 5000) || (picture && slow('chat-upload', 4, 20000));
      if (busy) return busy;
    }
    if (type !== 'delete') {
      const ok = await holds(account);
      if (ok === null) return fail('Your holdings could not be read just now. Try again.', 503);
      if (!ok) return fail(NOT_HOLDING, 403);
    }

    return lock(KEY, async () => {
      if ((await loadMod()).blocked.includes(account)) return fail('This wallet cannot post here.', 403);
      const room = await loadRoom(), now = Date.now();
      if (type === 'delete') {
        const i = room.posts.findIndex((p) => p.at === id);
        if (i < 0) return json({ ok: true }, 200, headers);
        if (room.posts[i].account !== account) return fail('That is not your post.', 403);
        const gone = room.posts.splice(i, 1);
        await save(room, gone);
        return json({ ok: true }, 200, headers);
      }
      if (type === 'react') {
        const p = room.posts.find((x) => x.at === id);
        if (!p) return fail('That post is gone.', 404);
        const re = (p.re ||= {}), who = (re[emoji] || []).filter((a) => a !== account);
        if (on) {
          if (!re[emoji] && Object.keys(re).length >= CHAT_REACTIONS_MAX) return fail('This post has enough different reactions.');
          who.push(account);
        }
        if (who.length) re[emoji] = who; else delete re[emoji];
        await save(room);
        return json({ ok: true }, 200, headers);
      }
      const at = Math.max(now, (room.posts.at(-1)?.at || 0) + 1);
      // posts seen while their signature could still be sent again, kept apart from the room so evicting or deleting one does not forget it
      room.seen = (room.seen || []).filter(([, , t]) => now - t <= BURST_MS);
      if (room.seen.some(([a, s]) => a === account && s === signedAt) || room.posts.some((p) => p.account === account && p.signedAt === signedAt)) return fail('Already posted.', 409);
      const own = room.posts.filter((p) => p.account === account);
      if (own.some((p) => at - p.at < 2000)) return fail('Wait two seconds between posts.', 429);
      if (account !== moderator && room.seen.filter(([a, , t]) => a === account && now - t < BURST_MS).length >= BURST) return fail('That is a lot of posts. Wait a few minutes.', 429);
      room.seen.push([account, signedAt, now]);
      if (picture) await kv.put(IMG + picture.id, JSON.stringify({ type: picture.type, data: image }), { expirationTtl: DAY });
      room.posts.push({ account, text, signedAt, at, ...(reply !== null && { reply }), ...(picture && { img: picture }) });
      const gone = [];
      if (account !== moderator && own.length >= SHARE) { const i = room.posts.indexOf(own[0]); gone.push(...room.posts.splice(i, 1)); }
      gone.push(...room.posts.splice(0, Math.max(0, room.posts.length - ROOM)));
      if (picture) {
        // the newest pictures are kept, up to a count and a total size
        const held = room.posts.filter((p) => p.img).reverse();
        let total = 0;
        const drop = new Set(held.filter((p, i) => (total += p.img.n || CHAT_IMAGE_MAX) > PICTURE_BYTES || i >= PICTURES));
        if (drop.size) { gone.push(...drop); room.posts = room.posts.filter((p) => !drop.has(p)); }
      }
      await save(room, gone);
      return json({ ok: true, at }, 201, headers);
    });
  };
}
