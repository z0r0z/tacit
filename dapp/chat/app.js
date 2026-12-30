import { makeConnect, UserStopped } from '/trade/connect.js?cb=fce51624';
import { CHAT_IMAGE_MAX, CHAT_LIMIT, CHAT_MODERATOR, CHAT_MOD_SESSION_MS, CHAT_SESSION_MS, actionMessage, modMessage, revokeMessage, sessionMessage, validPost } from '/chat/message.js?cb=42d7667f';
import { richText } from '/chat/text.js?cb=b7657642';
import { QUICK, findEmoji, openPicker as openEmoji } from '/chat/emoji.js?cb=a0a9f4b7';
import { watchWeiNames, weiName, ensureWeiNames } from '/wei-names.js?cb=5c01b5fc';
import { watchPfps, onPfp } from '/pfp.js?cb=2d28dd31';
import { secp, keccak_256, bytesToHex, hexToBytes, concatBytes, sha256 } from '/vendor/tacit-deps.min.js';

const API = location.hostname === '127.0.0.1' ? '/chat' : 'https://api.tacit.finance/chat';
const $ = (id) => document.getElementById(id);
const draft = $('draft'), send = $('send'), log = $('posts');
let busy = false, version = '', stirred = Date.now(), timer, poll, posts = [], blocked = [], replyTo = null, picture = null, unread = 0;
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* a convenience */ } } };
const { wallet, W, connect } = makeConnect({
  name: 'tacit chat', describe: 'Post to the public Tacit chat', rewards: false,
  busy: () => busy, say, onChange: () => { forget(); say(); compose(); draw(true); gate(); },
});
const me = () => (W.account ? W.account.toLowerCase() : null);
// a wallet that disconnects takes its chat key with it
let held = null;
const forget = () => { const now = me(); if (held && !now) store.set('tacit-chat-session:' + held, null); held = now; };
const isMod = () => me() === CHAT_MODERATOR;
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const el = (tag, className = '', text = '') => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };
const button = (className, label, onclick, title) => {
  const b = el('button', className, label);
  b.type = 'button'; b.onclick = onclick;
  if (title) { b.title = title; b.setAttribute('aria-label', title); }
  return b;
};

// posting takes a holding: say so before anything is typed or signed
let gated = null;
async function gate(again = false) {
  const account = me();
  if (!again && gated === account) return;
  gated = account;
  $('gate').hidden = true;
  if (!account) return;
  try {
    const s = savedSession(account);
    const data = await (await fetch(API + '/eligible' + (s ? '' : '?account=' + account), { signal: AbortSignal.timeout(20000),
      ...(s && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account, key: s.key, expires: s.expires, auth: s.auth }) }) })).json();
    if (me() !== account) return;
    $('gate').hidden = data.eligible !== false;
    $('prove-btc').href = '/classic.html#chatgate=' + account;
  } catch { /* the post itself is checked, and says so */ }
}
// back from buying, or from proving in the other tab
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('gate').hidden) gate(true); });

function say(message = '', bad = false) {
  $('say').textContent = message;
  $('say').classList.toggle('err', bad);
}

// ---- who is who: the .wei name (reverse record, checked both ways) and the chosen picture ----

// The name an address goes by, filled in by wei-names.js when it is read; the short address until then.
function nameEl(account) {
  const tag = el('span', 'wei'), fallback = el('span', 'wei-a', short(account));
  tag.dataset.wei = account;
  const known = weiName(account);
  if (known) { tag.classList.add('has'); tag.append(el('span', 'wei-n', known)); }
  tag.append(fallback);
  return tag;
}
// a small pattern from the address, for a wallet with no picture
const faces = new Map();
function identicon(account) {
  if (faces.has(account)) return faces.get(account);
  const icon = document.createElement('canvas');
  icon.width = icon.height = 7;
  const ctx = icon.getContext('2d');
  ctx.fillStyle = 'hsl(' + parseInt(account.slice(2, 6), 16) % 360 + ' 55% 46%)';
  for (let i = 0; i < 15; i++) {
    if (parseInt(account[i + 6], 16) & 1) {
      const x = i % 3 + 1, y = Math.floor(i / 3) + 1;
      ctx.fillRect(x, y, 1, 1);
      ctx.fillRect(6 - x, y, 1, 1);
    }
  }
  const url = icon.toDataURL();
  faces.set(account, url);
  return url;
}
function face(account) {
  const img = el('img', 'face');
  img.alt = ''; img.dataset.pfp = account; img.src = identicon(account);
  return img;
}

// ---- the chat key: one wallet signature lets this browser post for a week ----

const prefixed = (message) => {
  const m = new TextEncoder().encode(message);
  return keccak_256(concatBytes(new TextEncoder().encode('\x19Ethereum Signed Message:\n' + m.length), m));
};
const addressOf = (priv) => '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
const sessionKey = (account) => 'tacit-chat-session:' + account;
function savedSession(account) {
  try {
    const s = JSON.parse(store.get(sessionKey(account)));
    return s && s.expires > Date.now() + 60000 ? s : null;
  } catch { return null; }
}
async function session() {
  const account = me(), saved = savedSession(account);
  if (saved) return saved;
  say(account === CHAT_MODERATOR ? 'Sign in once in your wallet. It is free and lasts a day.' : 'Sign in once in your wallet. It is free and lasts a week.');
  const priv = secp.utils.randomPrivateKey(), key = addressOf(priv), expires = Date.now() + (account === CHAT_MODERATOR ? CHAT_MOD_SESSION_MS : CHAT_SESSION_MS);
  const auth = await wallet.signMessage(sessionMessage({ account, key, expires }), W.account);
  const s = { account, key, expires, auth, priv: bytesToHex(priv) };
  store.set(sessionKey(account), JSON.stringify(s));
  return s;
}
// one signed thing done: a post, a reaction or a delete
async function act(type, fields = {}, imageBytes = null, again = true) {
  const s = await session(), signedAt = Date.now();
  const signed = { type, account: s.account, signedAt, ...fields };
  const image = imageBytes ? bytesToHex(sha256(imageBytes)) : '';
  const sig = await secp.signAsync(prefixed(actionMessage({ ...signed, image })), hexToBytes(s.priv));
  const res = await fetch(API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ ...signed, ...(imageBytes && { image: base64(imageBytes) }), key: s.key, expires: s.expires, auth: s.auth,
      sig: '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16) }),
  });
  if (res.status === 401 && again) { store.set(sessionKey(s.account), null); return act(type, fields, imageBytes, false); }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Try again.');
}
// run one action, saying what went wrong
async function run(work) {
  if (busy) return false;
  if (!W.account) { await connect(); if (!W.account) return false; }
  busy = true; compose();
  try { await work(); say(); refresh(); return true; }
  catch (err) { say(err instanceof UserStopped ? 'Signature canceled.' : err.message || 'That did not work.', true); return false; }
  finally { busy = false; compose(); }
}
const react = (post, emoji) => run(() => act('react', { id: post.at, emoji, on: !post.re?.[emoji]?.includes(me()) }));
const remove = (post) => { if (confirm('Delete your post?')) run(() => act('delete', { id: post.at })); };
const moderate = (action, target) => run(async () => {
  const request = { action, target, signedAt: Date.now() };
  say('Confirm in your wallet.');
  const signature = await wallet.signMessage(modMessage(request), W.account);
  const res = await fetch(API + '/mod', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request, signature }), signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Try again.');
});

// ---- the messages ----

function dialog(className, label) {
  const d = el('dialog', className);
  d.setAttribute('aria-label', label);
  d.onclick = (e) => { if (e.target === d) d.close(); };
  d.onclose = () => d.remove();
  document.body.append(d);
  return d;
}
function profile(account) {
  const d = dialog('profile', 'Wallet'), address = el('p', 'full', account);
  const copy = button('btn ghost', 'Copy address', () => navigator.clipboard?.writeText(account).then(() => { copy.textContent = 'Copied'; }, () => {}));
  const scan = el('a', 'btn ghost', 'Etherscan');
  scan.href = 'https://etherscan.io/address/' + account; scan.target = '_blank'; scan.rel = 'noopener noreferrer';
  const who = el('h2');
  who.append(nameEl(account));
  d.append(face(account), who, address, copy, scan, button('btn', 'Mention', () => { d.close(); insert('@' + (weiName(account) || account) + ' '); }));
  if (account === me() && !weiName(account)) {
    const get = el('a', 'btn ghost', 'Set a .wei name');
    get.href = 'https://wei.domains'; get.target = '_blank'; get.rel = 'noopener noreferrer';
    d.append(get);
  }
  if (account === me()) d.append(button('btn ghost', 'Change picture', () => { d.close(); changePicture(); }), button('btn ghost', 'End chat sign-ins', () => { d.close(); endSessions(); }, 'End chat sign-ins on every device'));
  d.showModal();
}
const endSessions = () => run(async () => {
  const request = { account: me(), signedAt: Date.now() };
  say('Confirm in your wallet.');
  const signature = await wallet.signMessage(revokeMessage(request), W.account);
  const res = await fetch(API + '/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request, signature }), signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Try again.');
  store.set(sessionKey(request.account), null);
});
const changePicture = () => import('/pfp-ui.js?cb=12e7d9e2').then((m) => m.openPicker({ W, wallet, onDone: () => draw(true) })).catch(() => say('The picture picker could not open. Try again.', true));
function mention(word) {
  const bare = word.replace(/^@/, '');
  if (bare.startsWith('0x')) {
    const b = button('mention', '', () => profile(bare.toLowerCase()));
    b.append(nameEl(bare.toLowerCase()));
    if (bare.toLowerCase() === me()) b.classList.add('mine');
    return b;
  }
  // a name is opened when it is one of the room's own; otherwise it only stands out
  const known = posts.find((p) => weiName(p.account) === bare.toLowerCase())?.account;
  const m = known ? button('mention', word, () => profile(known)) : el('span', 'mention', word);
  if (me() && bare.toLowerCase() === weiName(me())) m.classList.add('mine');
  return m;
}
const snippet = (p) => (p.text || 'Picture').replaceAll('\n', ' ').slice(0, 90);
function jump(at) {
  const node = log.querySelector(`[data-id="${at}"]`);
  if (!node) return;
  node.scrollIntoView({ block: 'center' });
  node.classList.add('flash');
  setTimeout(() => node.classList.remove('flash'), 1200);
}
function row(post, previous) {
  const { account, text, at } = post;
  const date = new Date(at), day = date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const parent = post.reply != null ? posts.find((p) => p.at === post.reply) : null;
  const follows = previous && previous.account === account && at - previous.at < 300000 && post.reply == null
    && new Date(previous.at).toDateString() === date.toDateString();
  const article = el('article', (follows ? 'follows' : '') + (account === me() ? ' own' : ''));
  article.style.setProperty('--h', parseInt(account.slice(2, 6), 16) % 360);   // the hue of the wallet's pattern, for its name
  article.dataset.id = String(at);
  if (!previous || new Date(previous.at).toDateString() !== date.toDateString()) article.append(el('div', 'day', day));
  const side = el('div', 'side'), content = el('div', 'content');
  const time = el('time', '', date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  time.dateTime = date.toISOString(); time.title = date.toLocaleString();
  if (follows) { time.textContent = time.textContent.replace(/\s?[AP]\.?M\.?$/i, ''); side.append(time); }   // the narrow column under a face
  else {
    const open = button('who', '', () => profile(account), 'Wallet ' + account);
    open.append(face(account));
    side.append(open);
    const meta = el('div', 'meta'), author = button('author', '', () => profile(account));
    author.title = account; author.append(nameEl(account));
    meta.append(author);
    if (account === CHAT_MODERATOR) meta.append(el('span', 'badge', 'mod'));
    meta.append(time);
    content.append(meta);
  }
  const bubble = el('div', 'bubble');
  if (post.reply != null) {
    const quote = button('quote', '', () => jump(post.reply));
    if (parent) quote.append(nameEl(parent.account), el('span', '', snippet(parent)));
    else quote.append(el('span', '', 'A post that is gone'));
    bubble.append(quote);
  }
  if (text) {
    const p = el('p');
    p.dir = 'auto';
    p.append(...richText(text, { mention }));
    if (/^(?:\p{RGI_Emoji}){1,3}$/v.test(text)) p.classList.add('big');
    if (p.classList.contains('big') && post.reply == null && !post.img) bubble.classList.add('bare');
    bubble.append(p);
  }
  if (post.img && /^[0-9a-f]{64}$/.test(post.img.id)) {
    const src = API + '/img/' + post.img.id;
    const shot = button('shot', '', () => { const d = dialog('lightbox', 'Picture'), big = el('img'); big.src = src; big.alt = ''; big.onclick = () => d.close(); d.append(big); d.showModal(); }, 'Open picture');
    const img = el('img');
    img.src = src; img.alt = 'Picture from ' + (weiName(account) || short(account)); img.loading = 'lazy'; img.decoding = 'async';
    img.onload = () => { if (following) latest(); };
    shot.append(img);
    bubble.classList.add('picture');
    bubble.append(shot);
  }
  content.append(bubble);
  const reactions = Object.entries(post.re || {});
  if (reactions.length) {
    const bar = el('div', 'reactions');
    for (const [emoji, who] of reactions) {
      const chip = button('chip-r' + (who.includes(me()) ? ' on' : ''), `${emoji} ${who.length}`, () => react(post, emoji));
      chip.title = who.map((a) => weiName(a) || short(a)).join(', ');
      bar.append(chip);
    }
    content.append(bar);
  }
  const tools = el('div', 'tools');
  for (const emoji of QUICK.slice(0, 3)) tools.append(button('', emoji, () => react(post, emoji), 'React ' + emoji));
  const more = button('', '＋', () => openEmoji(more, (e) => react(post, e)), 'React with another emoji');
  tools.append(more, button('', '↩', () => answer(post), 'Reply'));
  if (account === me()) tools.append(button('', '🗑', () => remove(post), 'Delete your post'));
  else if (isMod()) tools.append(button('', 'Remove', () => moderate('remove', String(at))), button('', 'Block', () => moderate('block', account), 'Block this wallet'));
  content.append(tools);
  article.append(side, content);
  article.onclick = (e) => { if (!e.target.closest('a,button')) article.classList.toggle('open'); };
  return article;
}

let following = true;
const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 48;
const latest = () => { log.scrollTop = log.scrollHeight; following = true; unread = 0; $('latest').hidden = true; title(); };
const title = () => {
  document.title = unread ? `(${unread}) tacit chat` : 'tacit chat';
  $('latest').textContent = unread ? `${unread} new ↓` : 'Latest ↓';
};
$('latest').onclick = latest;
log.onscroll = () => { following = atEnd(); if (following && !document.hidden) latest(); else $('latest').hidden = following; };

// Redraw only the rows that changed, so pictures and the place being read stay put.
function draw(all = false) {
  const follow = atEnd();
  const old = new Map([...log.children].map((n) => [n.dataset.id, n]));
  let previous = null, place = log.firstChild;
  for (const post of posts) {
    const parent = post.reply != null ? posts.find((p) => p.at === post.reply) : null;
    const sig = JSON.stringify([post, previous?.account, previous?.at, !!parent]);
    let node = old.get(String(post.at));
    if (!node || all || node.dataset.sig !== sig) {
      const fresh = row(post, previous);
      fresh.dataset.sig = sig;
      if (node) { if (node.classList.contains('open')) fresh.classList.add('open'); if (place === node) place = fresh; node.replaceWith(fresh); }
      node = fresh;
    }
    old.delete(String(post.at));
    if (node === place) place = node.nextSibling;
    else log.insertBefore(node, place);
    previous = post;
  }
  for (const node of old.values()) node.remove();
  $('empty').hidden = posts.length > 0;
  $('blocked').hidden = !isMod() || !blocked.length;
  $('blocked').replaceChildren(...blocked.map((a) => button('', 'Unblock ' + short(a), () => moderate('unblock', a))));
  ensureWeiNames([...posts.map((p) => p.account), ...(W.account ? [me()] : [])]);
  if (follow) latest();
}

// Cancel a stale read after posting, and leave the last good snapshot visible if the API goes away. A hidden tab reads slowly, to count what is new.
async function refresh() {
  clearTimeout(timer);
  poll?.abort();
  const current = poll = new AbortController();
  // every few seconds while the room is busy, less often once it has been quiet a while
  const quiet = Date.now() - stirred;
  let delay = document.hidden ? 30000 : quiet > 600000 ? 10000 : quiet > 120000 ? 6000 : 3000;
  try {
    const res = await fetch(API + '?v=' + version, { signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]) });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (current.signal.aborted) return;
    if (data.posts) {
      const seen = posts.at(-1)?.at;
      if (seen && (document.hidden || !atEnd())) unread += data.posts.filter((p) => p.at > seen && p.account !== me()).length;
      posts = data.posts; blocked = data.blocked || [];
      stirred = Date.now();
      draw();
      title();
    }
    version = data.version;
    $('state').textContent = 'Live';
    $('state').classList.add('live');
  } catch {
    if (current.signal.aborted) return;
    $('state').textContent = 'Retrying…';
    $('state').classList.remove('live');
    delay = 10000;
  } finally {
    if (!current.signal.aborted) timer = setTimeout(refresh, delay);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { stirred = Date.now(); if (following) latest(); } refresh(); });

// ---- writing ----

const base64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };

// A still picture is drawn again (smaller, and without the camera's notes, such as where it was taken); a GIF is sent as it is, to keep it moving.
async function prepare(file) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, GIF or WebP picture.');
  if (file.type === 'image/gif') {
    if (file.size > CHAT_IMAGE_MAX) throw new Error('That GIF is over 1 MB.');
    return new Uint8Array(await file.arrayBuffer());
  }
  const bitmap = await createImageBitmap(file);
  for (let side = 1600, quality = .86; side >= 500; side = Math.round(side * .75), quality -= .08) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = 'image/webp';
    let blob = await new Promise((r) => canvas.toBlob(r, type, quality));
    if (blob?.type !== type) blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));   // a browser that cannot write WebP
    if (blob && blob.size <= CHAT_IMAGE_MAX) return new Uint8Array(await blob.arrayBuffer());
  }
  throw new Error('That picture is too large.');
}
function attach(bytes) {
  picture = bytes;
  const tray = $('tray');
  if (tray.firstChild) URL.revokeObjectURL(tray.querySelector('img').src);
  tray.hidden = !bytes;
  if (!bytes) tray.replaceChildren();
  else {
    const img = el('img');
    img.alt = 'Picture to send'; img.src = URL.createObjectURL(new Blob([bytes]));
    tray.replaceChildren(img, button('linkbtn', 'Remove picture', () => attach(null)));
  }
  compose();
}
const take = async (file) => { if (!file) return; try { attach(await prepare(file)); say(); } catch (e) { say(e.message || 'That picture could not be read.', true); } };
$('attach').onclick = () => $('file').click();
$('file').onchange = () => { take($('file').files[0]); $('file').value = ''; };
draft.onpaste = (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); take(f); } };
const room = document.querySelector('.room');
room.ondragover = (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
room.ondrop = (e) => { const f = e.dataTransfer?.files[0]; if (f) { e.preventDefault(); take(f); } };

function answer(post) {
  replyTo = post ? post.at : null;
  $('replying').hidden = !post;
  if (post) {
    $('replying').replaceChildren(el('span', '', 'Replying to '), nameEl(post.account), el('span', 'what', snippet(post)), button('linkbtn', 'Cancel', () => answer(null)));
    ensureWeiNames([post.account]);
    draft.focus();
  }
}
function insert(text) {
  draft.setRangeText(text, draft.selectionStart, draft.selectionEnd, 'end');
  draft.focus();
  draft.oninput();
}
const emojiButton = $('emoji');
emojiButton.onclick = () => openEmoji(emojiButton, insert, { keep: true });

// ":fir" offers emoji, "@ro" offers the people in the room
let choices = [], chosen = 0;
function suggest() {
  const before = draft.value.slice(0, draft.selectionStart);
  const m = /(?:^|\s)([:@])([\w.-]{1,30})$/.exec(before);
  choices = [];
  if (m?.[1] === ':' && m[2].length > 1) choices = findEmoji(m[2].toLowerCase()).map((e) => ({ label: `${e.glyph} :${e.names[0]}:`, put: e.glyph + ' ', from: before.length - m[2].length - 1 }));
  if (m?.[1] === '@') {
    const people = [...new Set(posts.map((p) => p.account))].filter((a) => a !== me());
    choices = people.map((a) => weiName(a) || a).filter((n) => n.startsWith(m[2].toLowerCase())).slice(0, 6).map((n) => ({ label: n.startsWith('0x') ? short(n) : n, put: '@' + n + ' ', from: before.length - m[2].length - 1 }));
  }
  chosen = 0;
  drawChoices();
}
function drawChoices() {
  $('suggest').hidden = !choices.length;
  $('suggest').replaceChildren(...choices.map((c, i) => button(i === chosen ? 'on' : '', c.label, () => choose(c))));
}
function choose(c) {
  draft.setRangeText(c.put, c.from, draft.selectionStart, 'end');
  choices = []; drawChoices();
  draft.focus(); draft.oninput();
}

// the box is as tall as what is written in it, up to its limit
function grow() {
  draft.style.height = '42px';
  if (draft.value) draft.style.height = Math.min(160, draft.scrollHeight) + 'px';
}
function compose() {
  send.textContent = busy ? 'Waiting…' : W.account ? 'Send' : 'Connect wallet to chat';   // the first post asks for the sign-in, and says so
  const go = !!W.account;
  send.classList.toggle('go', go);
  if (go) send.setAttribute('aria-label', 'Send'); else send.removeAttribute('aria-label');
  send.form.classList.toggle('out', !W.account);
  send.disabled = busy || (!!W.account && !draft.value.trim() && !picture);
  grow();
  $('count').textContent = draft.value.length > CHAT_LIMIT * .8 ? draft.value.length + '/' + CHAT_LIMIT : '';
  draft.readOnly = busy;
}
draft.maxLength = CHAT_LIMIT;
draft.value = store.get('tacit-chat-draft') || '';
draft.oninput = () => { stirred = Date.now(); store.set('tacit-chat-draft', draft.value || null); suggest(); compose(); };
draft.onkeydown = (e) => {
  if (choices.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); chosen = (chosen + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length; return drawChoices(); }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return choose(choices[chosen]); }
    if (e.key === 'Escape') { choices = []; return drawChoices(); }
  }
  if (e.key === 'Escape' && replyTo != null) return answer(null);
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    draft.form.requestSubmit();
  }
};
draft.form.onsubmit = async (e) => {
  e.preventDefault();
  if (busy) return;
  if (!W.account) { await connect(); return; }
  const text = draft.value.trim(), image = picture;
  if (!validPost(text, !!image)) return say('Use plain text, up to twelve lines.', true);
  if (await run(() => act('post', { text, reply: replyTo }, image))) {
    draft.value = ''; store.set('tacit-chat-draft', null);
    attach(null); answer(null);
    latest();
  }
};

watchWeiNames();
watchPfps();
onPfp(() => { if (following) latest(); });
compose();
refresh();
