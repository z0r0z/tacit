import { makeConnect, UserStopped } from '/trade/connect.js?cb=d1a9b785';
import { CHAT_GIF_MAX, CHAT_IMAGE_MAX, CHAT_LIMIT, CHAT_MODERATOR, CHAT_SESSION_MS, actionMessage, modMessage, revokeMessage, sessionMessage, validPost } from '/chat/message.js?cb=b7ac00b8';
import { richText, SECTIONS, NAMES, VAULT_NAMES, embedsOf, sectionHref } from '/chat/text.js?cb=c1bd9980';
import { QUICK, TAC_EMOJI, glyphNode, findEmoji, openPicker as openEmoji } from '/chat/emoji.js?cb=16e6b41f';
import { t, zh, foreign, languageOf, myLanguage, other, onDevice, translate, onProgress, site } from '/chat/lang.js?cb=483db3c4';
import { fillTip } from '/chat/tip.js?cb=417a924f';
import { alsoGwei, watchWeiNames, weiName, ensureWeiNames } from '/wei-names.js?cb=d0bff2f7';
import { ownFetch } from '/own-reads.js?cb=6798f66a';
import { watchPfps, onPfp, ensurePfps, pfpChoice } from '/pfp.js?cb=3e26f779';
import { secp, keccak_256, bytesToHex, hexToBytes, concatBytes, sha256 } from '/vendor/tacit-deps.min.js';
alsoGwei();   // a wallet with no .wei name shows its .gwei one

const API = location.hostname === '127.0.0.1' ? '/chat' : 'https://api.tacit.finance/chat';
const $ = (id) => document.getElementById(id);
const draft = $('draft'), send = $('send'), log = $('posts');
let postedAt = 0, busy = false, version = '', stirred = Date.now(), timer, poll, posts = [], blocked = [], replyTo = null, picture = null, unread = 0;
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* a convenience */ } } };
const { wallet, W, connect } = makeConnect({
  name: 'tacit chat', describe: 'Post to the public Tacit chat', rewards: false,
  busy: () => busy, say, onChange: () => { waking = false; forget(); say(); compose(); draw(true); gate(); setup(); here(); readyNonce(); },
});
const me = () => (W.account ? W.account.toLowerCase() : null);
// a wallet connected before is being asked again: do not offer "connect" while it answers
let waking = !!store.get('tacit-trade-wallet');
setTimeout(() => { if (waking) { waking = false; compose(); } }, 2500);
// a wallet that is disconnected takes its chat key with it; one that only locked keeps it, so unlocking does not mean signing again
let held = null;
const forget = () => { const now = me(); if (held && !now && !store.get('tacit-trade-wallet')) store.set('tacit-chat-session:' + held, null); held = now; };
const isMod = () => me() === CHAT_MODERATOR;
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const el = (tag, className = '', text = '') => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };
const button = (className, label, onclick, title) => {
  const b = el('button', className, label);
  b.type = 'button'; b.onclick = onclick;
  if (title) { b.title = title; b.setAttribute('aria-label', title); }
  return b;
};

// Whatever is asked or sent that names the wallet goes by the private route alone (own-reads.js); a chat on this computer is asked as it is.
const mine = API === '/chat' ? (u, i) => fetch(u, i) : ownFetch;
// The route takes a request of about 2 MB, and a GIF, which cannot be made smaller, may be twice that: its poster is asked before it goes straight, and a "no" sends nothing.
const SEALED_MOST = 1_900_000;
function post(url, init) {
  if (API === '/chat' || init.body.length <= SEALED_MOST) return mine(url, init);
  if (!confirm(t('This picture is too big for the private route. Send it directly? The chat server will see your IP address.'))) throw new Error(t('Nothing was sent.'));
  return fetch(url, init);
}

// posting takes a holding: say so before anything is typed or signed
let gated = null, gateAt = 0;
async function gate(again = false) {
  const account = me();
  if (!again && gated === account) return;
  if (gated !== account) $('gate').hidden = true;
  gated = account;
  if (!account) return;
  gateAt = Date.now();
  try {
    const s = savedSession(account);
    const data = await (await mine(API + '/eligible' + (s ? '' : '?account=' + account), { signal: AbortSignal.timeout(20000),
      ...(s && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account, key: s.key, nonce: s.nonce, expires: s.expires, auth: s.auth }) }) })).json();
    if (me() !== account) return;
    $('gate').hidden = data.eligible !== false;
    $('prove-btc').href = '/classic.html#chatgate=' + account;
  } catch { /* the post itself is checked, and says so */ }
}
// a new face in the room: the picture and the name, offered until dismissed or done
async function setup() {
  const account = me(), box = $('setup');
  box.hidden = true;
  if (!account) return;
  // ask once; and someone who said yes but has no sign-in now is not listed until they sign in
  const dismissed = !!store.get('tacit-chat-setup:' + account), ask = store.get(onlineKey()) === null || (showMe() && !savedSession(account));
  if (dismissed && !ask) return;
  ensureWeiNames([account]);
  await ensurePfps([account], true);
  const picture = pfpChoice(account);
  await new Promise((r) => setTimeout(r, 900));   // the name has been read by then
  if (me() !== account) return;
  const named = !!weiName(account);
  const offers = dismissed ? [] : [...(picture ? [] : [button('pill', t('Picture'), changePicture, 'Choose a picture')]), ...(named ? [] : [button('pill', t('.wei name'), changeName, 'Set your .wei name')])];
  if (!offers.length && !ask) return;
  const show = () => { box.hidden = true; goOnline(); };
  box.replaceChildren(el('span', '', t(offers.length ? 'Make it yours' : 'Show others you are here?')), ...offers,
    ...(ask ? [button('pill', t(showMe() ? 'Sign in to go online' : 'Go online'), show, 'Show me as online')] : []),
    button('x', '×', () => { store.set('tacit-chat-setup:' + account, '1'); if (ask) store.set(onlineKey(), '0'); box.hidden = true; }, 'Not now'));
  box.hidden = false;
}
const changeName = () => import('/chat/name.js?cb=f5244f34').then((m) => m.openName({ W, wallet, onDone: () => { draw(true); setup(); } })).catch(() => say('That could not open. Try again.', true));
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
    return s && s.nonce && s.expires > Date.now() + 60000 ? s : null;
  } catch { return null; }
}
let spare = null;
async function fetchNonce() {
  const given = await fetch(API + '/nonce', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!given.ok) throw new Error('Sign-in is busy. Try again shortly.');
  return { ...await given.json(), got: Date.now() };
}
const readyNonce = () => {
  if (me() && !savedSession(me()) && !(spare && Date.now() - spare.got < 600000)) fetchNonce().then((n) => { spare = n; }, () => {});
};
async function session() {
  const account = me(), saved = savedSession(account);
  if (saved) return saved;
  say(t('Sign in once in your wallet. It is free and lasts a week.'));
  const { nonce, issuedAt } = spare && Date.now() - spare.got < 600000 ? spare : await fetchNonce();
  spare = null;
  const priv = secp.utils.randomPrivateKey(), key = addressOf(priv), expires = issuedAt + CHAT_SESSION_MS;
  const auth = await wallet.signMessage(sessionMessage({ account, key, nonce, issuedAt, expires }, keccak_256), W.account);
  const s = { account, key, nonce, expires, auth, priv: bytesToHex(priv) };
  store.set(sessionKey(account), JSON.stringify(s));
  setTimeout(() => { here().then((a) => { if (a) refresh(); }); setup(); }, 0);
  return s;
}
// one signed thing done: a post, a reaction or a delete
async function act(type, fields = {}, imageBytes = null, who = me(), again = true) {
  const s = await session(), signedAt = Date.now();
  // done by the wallet that asked for it, or not at all: the account can change while this waits
  if (me() !== who || s.account !== who) throw new Error('The wallet’s account changed. Nothing was sent.');
  const signed = { type, account: s.account, signedAt, ...fields };
  const image = imageBytes ? bytesToHex(sha256(imageBytes)) : '';
  const sig = await secp.signAsync(prefixed(actionMessage({ ...signed, image })), hexToBytes(s.priv));
  const res = await post(API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(image ? 90000 : 30000),
    body: JSON.stringify({ ...signed, ...(imageBytes && { image: base64(imageBytes) }), key: s.key, nonce: s.nonce, expires: s.expires, auth: s.auth,
      sig: '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16) }),
  });
  if (res.status === 401 && again) { store.set(sessionKey(s.account), null); return act(type, fields, imageBytes, who, false); }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Try again.');
  return res.json().catch(() => ({}));
}
// run one action, saying what went wrong
async function run(work) {
  if (busy) return false;
  if (!W.account) { await connect(); if (!W.account) return false; }
  busy = true; compose();
  try { await work(); say(); refresh(); return true; }
  catch (err) { say(err instanceof UserStopped ? t('Signature canceled.') : err.message || 'That did not work.', true); return false; }
  finally { busy = false; compose(); }
}
// a reaction shows at once, and is taken back if the room refuses it
function flip(at, emoji, who, on) {
  posts = posts.map((p) => {
    if (p.at !== at) return p;
    const list = (p.re?.[emoji] || []).filter((a) => a !== who), re = { ...p.re, [emoji]: on ? [...list, who] : list };
    if (!re[emoji].length) delete re[emoji];
    return { ...p, re };
  });
  draw();
}
const react = async (post, emoji) => {
  const who = me(), on = !post.re?.[emoji]?.includes(who), now = !!who && !busy && !!savedSession(who);
  if (now) flip(post.at, emoji, who, on);
  if (!await run(() => act('react', { id: post.at, emoji, on })) && now) flip(post.at, emoji, who, !on);
};
const remove = (post) => { if (confirm(t('Delete your post?'))) run(() => act('delete', { id: post.at })); };
const moderate = (action, target) => run(async () => {
  const request = { action, target, signedAt: Date.now() };
  say(t('Confirm in your wallet.'));
  const signature = await wallet.signMessage(modMessage(request), W.account);
  const res = await mine(API + '/mod', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request, signature }), signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Try again.');
});

// ---- who is here ----
// Only wallets that signed in to the chat are named, each proven by its chat key; anyone else looking is only counted.

const TAB = bytesToHex(crypto.getRandomValues(new Uint8Array(8)));
let online = [], watching = 0, shown = '';
// Off until the reader says yes: the list tells everyone which wallets are on the page right now.
const onlineKey = () => 'tacit-chat-online:' + me();
const showMe = () => !!me() && store.get(onlineKey()) === '1';
// -> the server's answer ({ listed }), or null when nothing was sent or it was refused
async function here(leaving = false) {
  const s = me() && !document.hidden && savedSession(me());
  if (!s || (!showMe() && leaving !== true)) return null;
  const signedAt = Date.now(), on = showMe();
  try {
    const sig = await secp.signAsync(prefixed(actionMessage({ type: 'here', account: s.account, signedAt, on })), hexToBytes(s.priv));
    const res = await mine(API + '/here', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ account: s.account, signedAt, on, key: s.key, nonce: s.nonce, expires: s.expires, auth: s.auth, sig: '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16) }) });
    if (res.status === 401) { store.set(sessionKey(s.account), null); setup(); }   // the sign-in ran out or was ended: offered again
    return res.ok ? await res.json() : null;
  } catch { return null; }   // shown again with the next one
}
// being listed takes the chat sign-in, so saying yes asks for it there and then
const goOnline = () => run(async () => {
  await session();
  store.set(onlineKey(), '1');
  const answer = await here();
  if (answer?.listed === false) throw new Error(t('Showing as online takes 1 TAC or an NFT from the shop.'));
  if (!answer && !document.hidden) throw new Error(t('Could not show you as online. It will try again.'));
}).then(() => setup());
function person(account, then) {
  const b = button('person', '', () => { then?.(); profile(account); });
  b.title = account;
  b.append(face(account), nameEl(account));
  if (account === CHAT_MODERATOR) b.append(el('span', 'badge', 'mod'));
  return b;
}
function roster(then) {
  const list = el('div', 'roster'), others = Math.max(0, watching - online.length);
  list.append(...online.map((a) => person(a, then)));
  if (!online.length) list.append(el('p', 'quiet', t('No one is showing as online.')));
  if (others) list.append(el('p', 'quiet', `+ ${others}${t(' watching')}`));
  return list;
}
function people() {
  const count = online.length || watching;
  $('online').hidden = !count;
  $('online').replaceChildren(...online.slice(0, 4).map(face), el('span', '', online.length ? online.length + t(' online') : watching + t(' watching')));
  $('people').replaceChildren(el('h2', '', online.length ? `${t('Online')} · ${online.length}` : t('Online')), roster());
  ensureWeiNames(online);
}
$('online').onclick = () => { const d = dialog('profile list', 'Online now'); d.append(el('h2', '', t('Online')), roster(() => d.close())); d.showModal(); };

// ---- a soft chime for what others say ----

const soundOn = () => store.get('tacit-chat-quiet') !== '1';
let audio = null, chimed = 0;
// a browser only lets a page make sound once it has been pressed or typed in
const unlock = () => { if (!soundOn()) return; try { audio ||= new AudioContext(); if (audio.state === 'suspended') audio.resume(); } catch { /* no sound here */ } };
addEventListener('pointerdown', unlock);
addEventListener('keydown', unlock);
function chime(toMe = false) {
  if (!soundOn() || audio?.state !== 'running' || Date.now() - chimed < 3000) return;
  chimed = Date.now();
  (toMe ? [880, 1320] : [660, 880]).forEach((hz, i) => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * .09;
    o.frequency.value = hz;
    g.gain.setValueAtTime(.0001, t);
    g.gain.exponentialRampToValueAtTime(toMe ? .07 : .035, t + .015);
    g.gain.exponentialRampToValueAtTime(.0001, t + .32);
    o.connect(g).connect(audio.destination);
    o.start(t); o.stop(t + .34);
  });
}
const forMe = (p) => !!me() && (postAt(p.reply)?.account === me()
  || p.text.toLowerCase().includes('@' + me()) || (!!weiName(me()) && p.text.toLowerCase().includes('@' + weiName(me()))));
function bell() {
  const on = soundOn(), b = $('bell');
  b.classList.toggle('off', !on);
  b.title = on ? 'Sound on' : 'Sound off';
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-pressed', String(on));
}
// (a browser with the help panel off, or not loaded yet, goes to the help page itself)
$('help').onclick = (e) => { if (window.tacitHelp && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); window.tacitHelp.open(); } };
$('bell').onclick = () => { store.set('tacit-chat-quiet', soundOn() ? '1' : null); bell(); unlock(); if (soundOn()) setTimeout(() => chime(), 80); };

// ---- who reacted ----

function reactors(post) {
  const d = dialog('profile list', 'Reactions');
  d.append(el('h2', '', t('Reactions')));
  for (const [emoji, who] of Object.entries(post.re || {})) {
    const group = el('div', 'roster');
    group.append(el('p', 'quiet', `${emoji} ${who.length}`), ...who.map((a) => person(a, () => d.close())));
    d.append(group);
  }
  d.showModal();
}
// what a wallet has said and been given, in what the room still holds
function tally(account) {
  const mine = posts.filter((p) => p.account === account), got = {};
  for (const p of mine) for (const [e, who] of Object.entries(p.re || {})) got[e] = (got[e] || 0) + who.length;
  const given = posts.reduce((n, p) => n + Object.values(p.re || {}).filter((who) => who.includes(account)).length, 0);
  const received = Object.entries(got).sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e} ${n}`).join('  ');
  const first = [`${mine.length} post${mine.length === 1 ? '' : 's'}`, given && `${given} reaction${given === 1 ? '' : 's'} given`].filter(Boolean).join(' · ');
  return received ? first + '\nreceived ' + received.replace(/(\S) (\d)/g, '$1\u00a0$2') : first;
}

// ---- between English and Chinese ----

const shownIn = new Map(), can = { en: '', zh: '' };   // post id -> its translation; and what this browser can do, by the language it reads from
const auto = () => store.get('tacit-chat-auto') === '1';
// A translation on its way. The browser's first one in a direction waits for a language pack, so say how far along
// that is and offer a site in the meantime.
const WAIT = '\0', fetched = { en: 0, zh: 0 };
let adding = '';   // the direction the draft is waiting on
const waitText = (from) => (can[from] !== 'downloadable' ? t('Translating…') : zh ? `首次使用需下载语言包，约几分钟 · ${fetched[from]}%` : `Downloading the language pack, first time only, a few minutes · ${fetched[from]}%`);
function waiting(text, from) {
  const words = el('span', 'waiting', waitText(from));
  words.dataset.from = from;
  if (can[from] !== 'downloadable') return [words];
  const a = el('a', 'tl', zh ? '先用必应翻译 ↗' : 'Use Google Translate now ↗');
  a.href = site(text, from); a.target = '_blank'; a.rel = 'noopener noreferrer';
  return [words, a];
}
onProgress((from, share) => {
  fetched[from] = Math.floor(share * 100);
  for (const n of document.querySelectorAll(`.waiting[data-from="${from}"]`)) n.textContent = waitText(from);
  if (adding === from) say(waitText(from));
});
// a browser that says it can translate and then cannot gets the link to a site from here on
function worked(from, ok) {
  can[from] = ok ? 'available' : '';
  if (!ok) { $('auto').hidden = !can[other(myLanguage)]; compose(); draw(true); }   // every post's button becomes the link
}
const BROKEN = () => (zh ? '本机翻译不可用，“翻译”将打开翻译网站。' : 'This browser could not translate. Translate now opens a website instead.');
async function engines() {
  [can.en, can.zh] = await Promise.all([onDevice('en'), onDevice('zh')]);
  const any = !!(can.en || can.zh);
  $('auto').hidden = !can[other(myLanguage)];
  $('tr').dataset.on = any ? '1' : '';
  autoButton(); compose();
  if (any) draw(true);
}
function autoButton() {
  const b = $('auto'), on = auto();
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  b.title = zh ? (on ? '自动翻译：开' : '自动翻译：关') : (on ? 'Auto-translate Chinese: on' : 'Auto-translate Chinese: off');
  b.setAttribute('aria-label', b.title);
}
async function showTranslation(post, loud = true) {
  const from = languageOf(post.text);
  shownIn.set(post.at, WAIT); draw();
  try {
    const out = await translate(post.text, from);
    worked(from, true);
    if (shownIn.get(post.at) === WAIT) shownIn.set(post.at, out);   // not hidden while it was on its way
  } catch { shownIn.delete(post.at); worked(from, false); if (loud) say(BROKEN(), true); }
  draw();
}
$('auto').onclick = () => {
  store.set('tacit-chat-auto', auto() ? null : '1'); autoButton();
  if (!auto()) { shownIn.clear(); draw(); return; }
  for (const p of posts) if (p.account !== me() && foreign(p.text) && !shownIn.has(p.at)) showTranslation(p, false);
};
const autoNew = (list) => { if (auto() && can[other(myLanguage)] === 'available') for (const p of list) if (p.account !== me() && foreign(p.text) && !shownIn.has(p.at)) showTranslation(p, false); };
// what goes under a post in the other language: the translation, or the way to one
function translation(post) {
  if (!post.text || post.pending || !foreign(post.text)) return null;
  const from = languageOf(post.text);
  if (!can[from]) {
    const a = el('a', 'tl', t('Translate'));
    a.href = site(post.text, from); a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.title = zh ? '在 Bing 翻译中打开' : 'Opens Google Translate';
    return a;
  }
  const open = shownIn.has(post.at);
  return button('tl', t(open ? 'Hide translation' : 'Translate'), () => { if (open) { shownIn.delete(post.at); draw(); } else showTranslation(post); });
}

// words highlighted in the room get a Translate button beside them
const pick = $('pick');
function highlighted() {
  const s = getSelection(), text = String(s || '').trim();
  const from = languageOf(text);
  if (!from || text.length > 2000 || !s.rangeCount || !log.contains(s.anchorNode)) return void (pick.hidden = true);
  const box = s.getRangeAt(0).getBoundingClientRect();
  pick.hidden = false;
  // where the browser cannot translate, the words go to the site named, so the button names it
  const away = can[from] ? '' : ' · ' + new URL(site('', from)).hostname.replace(/^(www|translate)\./, '') + ' ↗';
  pick.replaceChildren(button('', (from === 'zh' ? '译成英文 · To English' : 'To Chinese · 译成中文') + away, async () => {
    if (!can[from]) { open(site(text, from), '_blank', 'noopener,noreferrer'); pick.hidden = true; return; }
    const wait = el('p');
    wait.append(...waiting(text, from)); pick.replaceChildren(wait);
    let said;
    try { said = [el('p', '', await translate(text, from)), el('small', '', t('Translated on your device'))]; worked(from, true); }
    catch { said = [el('p', '', BROKEN())]; worked(from, false); }
    if (!wait.isConnected || pick.hidden) return;   // other words are highlighted by now
    pick.replaceChildren(...said);
    place(box);
  }));
  place(box);
}
function place(box) {
  pick.style.left = Math.max(8, Math.min(box.left, innerWidth - pick.offsetWidth - 8)) + 'px';
  pick.style.top = (box.bottom + pick.offsetHeight + 12 > innerHeight ? box.top - pick.offsetHeight - 8 : box.bottom + 8) + 'px';
}
let picking = null;
document.addEventListener('selectionchange', () => { clearTimeout(picking); picking = setTimeout(() => { if (!pick.contains(document.activeElement)) highlighted(); }, 250); });
pick.onpointerdown = (e) => e.preventDefault();   // pressing it keeps the words highlighted
log.addEventListener('scroll', () => { pick.hidden = true; }, { passive: true });

// what is being written can be sent in both languages
$('tr').onclick = async () => {
  const text = draft.value.trim(), from = languageOf(text);
  if (!from || !can[from]) return;
  adding = from; say(waitText(from));
  try {
    const both = text + '\n' + await translate(text, from);
    worked(from, true);
    if (draft.value.trim() !== text) return say();   // written on meanwhile
    if (!validPost(both)) return say(zh ? '加上译文后太长了。' : 'Too long with the translation added.', true);
    draft.value = both; draft.oninput(); say();
  } catch { worked(from, false); say(BROKEN(), true); }
  finally { adding = ''; }
};

// the page's own words, for a Chinese browser
function localize() {
  if (!zh) return;
  document.documentElement.lang = 'zh-CN';
  const text = (sel, english) => { const n = document.querySelector(sel); if (n) n.textContent = t(english); };
  $('state').textContent = t('Connecting…');
  document.querySelector('.bar h1').replaceChildren('Tacit ', el('em', '', '聊天'));
  text('.window', 'Posts last 24 hours'); text('#latest', 'Latest ↓');
  text('#gate span', 'Posting takes 1 TAC or an NFT from the shop.'); text('#gate a[href="/trade/tac/"]', 'Get TAC'); text('#gate a[href="/shop/"]', 'Shop'); text('#prove-btc', 'TAC on Bitcoin? Prove it once');
  draft.placeholder = t('Message…');
  const empty = $('empty').lastChild; empty.textContent = t('Start the conversation');
}

// ---- the messages ----

const ICONS = { block: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8', tip: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 9h7M12 9v7', people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M18 14a5 5 0 0 1 3 5', plus: 'M12 5v14M5 12h14', reply: 'M9 7l-5 5 5 5M4 12h10a6 6 0 0 1 6 6v1', trash: 'M5 7h14M10 11v6M14 11v6M9 7V4h6v3M7 7l1 13h8l1-13' };
function icon(name, onclick, title) {
  const b = button('', '', onclick, title), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  svg.append(path); b.append(svg);
  return b;
}

function dialog(className, label) {
  const d = el('dialog', className);
  d.setAttribute('aria-label', label);
  d.onclick = (e) => { if (e.target === d) d.close(); };
  d.onclose = () => d.remove();
  document.body.append(d);
  return d;
}
function tip(account) {
  const d = dialog('profile tip', 'Tip TAC');
  fillTip(d, { account, name: weiName(account) }, { el, button, zh, wallet, W, connect, tell: (words) => insert((draft.value && !/\s$/.test(draft.value) ? ' ' : '') + words) });
  d.showModal();
}
function profile(account) {
  const d = dialog('profile', 'Wallet'), address = el('p', 'full', account);
  const copy = button('btn ghost', t('Copy address'), () => navigator.clipboard?.writeText(account).then(() => { copy.textContent = t('Copied'); }, () => {}));
  const scan = el('a', 'btn ghost', 'Etherscan');
  scan.href = 'https://etherscan.io/address/' + account; scan.target = '_blank'; scan.rel = 'noopener noreferrer';
  const who = el('h2');
  who.append(nameEl(account));
  d.append(face(account), who, address, el('p', 'tally', tally(account)), copy, scan);
  if (account !== me()) d.append(button('btn', t('Tip TAC'), () => { d.close(); tip(account); }), button('btn ghost', t('Mention'), () => { d.close(); insert('@' + (weiName(account) || account) + ' '); }));
  if (account === me()) d.append(button('btn ghost', t('Change picture'), () => { d.close(); changePicture(); }), button('btn ghost', t(weiName(account).endsWith('.wei') ? 'Change .wei name' : 'Set your .wei name'), () => { d.close(); changeName(); }), button('btn ghost', t(showMe() && savedSession(account) ? 'Shown as online · hide me' : 'Hidden from online · show me'), () => { d.close(); if (showMe() && savedSession(account)) { store.set(onlineKey(), '0'); here(true).then(refresh); } else goOnline(); }), button('btn ghost', t('End chat sign-ins'), () => { d.close(); endSessions(); }, 'End chat sign-ins on every device'));
  d.showModal();
}
const endSessions = () => run(async () => {
  const request = { account: me(), signedAt: Date.now() };
  say('Confirm in your wallet.');
  const signature = await wallet.signMessage(revokeMessage(request), W.account);
  const res = await mine(API + '/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request, signature }), signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Try again.');
  store.set(sessionKey(request.account), null);
});
const changePicture = () => import('/pfp-ui.js?cb=ce1d9dd8').then((m) => m.openPicker({ W, wallet, onDone: () => { draw(true); setup(); } })).catch(() => say('The picture picker could not open. Try again.', true));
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
let cardsModule = null;
const cards = () => (cardsModule ||= import('/chat/embed.js?cb=df8eba1b').catch((e) => { cardsModule = null; throw e; }));
const grown = () => { if (following) latest(); };
// A preview is read only once it is near the reader's view, so a room full of links does not fetch them all at once; and it is kept, so a
// post drawn again (a reaction on it) keeps the preview it had.
const previews = new Map();
const near = new IntersectionObserver((entries) => {
  for (const x of entries) {
    if (!x.isIntersecting) continue;
    near.unobserve(x.target);
    cards().then((m) => { x.target.replaceChildren(m.card(x.target.embed, grown)); grown(); }, () => near.observe(x.target));
  }
}, { root: log, rootMargin: '1500px 0px' });
function preview(at, e) {
  const key = at + ':' + e.type + ':' + (e.kind || '') + ':' + (e.id || '');
  let holder = previews.get(key);
  if (!holder) {
    holder = el('div', 'embed-at ' + e.type);
    holder.embed = e;
    previews.set(key, holder);
    near.observe(holder);
  } else if (holder.firstChild) cards().then((m) => holder.replaceChildren(m.card(holder.embed, grown)), () => {});   // its figures read again if a minute old
  return holder;
}
const snippet = (p) => (p.text || t('Picture')).replaceAll('\n', ' ').slice(0, 90);
const postAt = (at) => posts.find((p) => p.at === at) || quoted.find((p) => p.at === at) || null;
async function jump(at) {
  let node = log.querySelector(`[data-id="${at}"]`);
  if (!node && postAt(at)) {   // further back than what is shown: fetch from there
    following = false; from = at; wantMore = true;   // with a page above it, so arriving does not set off another fetch
    await refresh();
    node = log.querySelector(`[data-id="${at}"]`);
  }
  if (!node) return;
  node.scrollIntoView({ block: 'center' });
  node.classList.add('flash');
  setTimeout(() => node.classList.remove('flash'), 1200);
}
function row(post, previous) {
  const { account, text, at } = post;
  const date = new Date(at), day = date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const parent = post.reply != null ? postAt(post.reply) : null;
  const follows = previous && previous.account === account && at - previous.at < 300000 && post.reply == null
    && new Date(previous.at).toDateString() === date.toDateString();
  const article = el('article', (follows ? 'follows' : '') + (account === me() ? ' own' : '') + (post.pending ? ' pending' : ''));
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
    else quote.append(el('span', '', t('A post that is gone')));
    bubble.append(quote);
  }
  if (text) {
    const p = el('p');
    p.dir = 'auto';
    if (languageOf(text) === 'zh') p.lang = 'zh-CN';   // Chinese letterforms, not Japanese ones
    p.append(...richText(text, { mention, glyph: glyphNode }));
    if (/^(?:\p{RGI_Emoji}){1,3}$/v.test(text)) p.classList.add('big');
    if (p.classList.contains('big') && post.reply == null && !post.img) bubble.classList.add('bare');
    bubble.append(p);
  }
  if (post.img && /^[0-9a-f]{64}$/.test(post.img.id)) {
    if (!text && post.reply == null) bubble.classList.add('bare');
    const src = post.local || API + '/img/' + post.img.id;
    const shot = button('shot', '', () => { const d = dialog('lightbox', 'Picture'), big = el('img'); big.src = src; big.alt = ''; big.onclick = () => d.close(); d.append(big); d.showModal(); }, 'Open picture');
    const img = el('img');
    img.src = src; img.alt = 'Picture from ' + (weiName(account) || short(account)); img.loading = 'lazy'; img.decoding = 'async';
    // its place is held at the size it will show at; an older post without a size holds a likely one until it loads
    const { w, h } = post.img, sized = w > 0 && h > 0 && w <= 6000 && h <= 6000;
    const scale = sized ? Math.min(1, 320 / w, 280 / h) : 1;
    img.style.width = (sized ? Math.max(1, Math.round(w * scale)) : 280) + 'px';
    img.style.aspectRatio = sized ? `${w} / ${h}` : '3 / 2';
    img.onload = () => { if (!sized) { img.style.width = ''; img.style.aspectRatio = ''; } if (following) latest(); };
    shot.append(img);
    bubble.classList.add('picture');
    bubble.append(shot);
  }
  // a linked vault or NFT, shown under the words
  for (const e of embedsOf(text)) {
    bubble.classList.add('wide');
    bubble.append(preview(at, e));
  }
  const translated = shownIn.get(at);
  if (translated === WAIT) { const tp = el('p', 'translated'); tp.append(...waiting(text, languageOf(text))); bubble.append(tp); }
  else if (translated) { const tp = el('p', 'translated', translated); tp.lang = other(languageOf(text) || 'zh') === 'zh' ? 'zh-CN' : 'en'; bubble.append(tp); }
  content.append(bubble);
  const link = translation(post);
  if (link) content.append(link);
  const reactions = Object.entries(post.re || {});
  if (reactions.length) {
    const bar = el('div', 'reactions');
    for (const [emoji, who] of reactions) {
      const chip = button('chip-r' + (who.includes(me()) ? ' on' : ''), '');
      chip.append(glyphNode(emoji), ' ' + who.length);
      chip.title = who.map((a) => weiName(a) || short(a)).join(', ');
      // held down (or the menu button of a mouse), it says who
      let hold = null, held = false;
      const list = () => { clearTimeout(hold); if (!document.querySelector('dialog[open]')) reactors(post); };
      chip.onpointerdown = () => { held = false; hold = setTimeout(() => { held = true; list(); }, 450); };
      chip.onpointerup = chip.onpointerleave = chip.onpointercancel = () => clearTimeout(hold);
      chip.oncontextmenu = (e) => { e.preventDefault(); held = true; list(); };
      chip.onclick = () => { if (held) held = false; else react(post, emoji); };
      bar.append(chip);
    }
    content.append(bar);
  }
  if (!post.pending) {
    const tools = el('div', 'tools');
    for (const emoji of [TAC_EMOJI, ...QUICK.slice(0, 3)]) {
      const b = button('', '', () => react(post, emoji), 'React ' + emoji);
      b.append(glyphNode(emoji));
      tools.append(b);
    }
    const more = icon('plus', () => openEmoji(more, (e) => react(post, e)), t('React with another emoji'));
    tools.append(more, icon('reply', () => answer(post), t('Reply')));
    if (reactions.length) tools.append(icon('people', () => reactors(post), t('Who reacted')));
    if (account !== me()) tools.append(icon('tip', () => tip(account), t('Tip TAC')));
    if (account === me()) tools.append(icon('trash', () => remove(post), t('Delete your post')));
    else if (isMod()) tools.append(icon('trash', () => moderate('remove', String(at)), 'Remove this post'), icon('block', () => moderate('block', account), 'Block this wallet'));
    content.append(tools);
  }
  article.append(side, content);
  article.onclick = (e) => {
    if (e.target.closest('a,button')) return;
    for (const other of log.querySelectorAll('article.open')) if (other !== article) other.classList.remove('open');
    article.classList.toggle('open');
  };
  return article;
}

let following = true, sending = null, newest = 0, primed = false;
// Reading back through the day: `from` is the oldest post held (0: only the newest page), `earlier` says more are kept,
// and `quoted` holds older posts that a shown one replies to.
let from = 0, earlier = false, wantMore = false, quoted = [];
// the room as last seen, drawn before the first answer arrives
try { posts = (JSON.parse(store.get('tacit-chat-room')) || []).filter((p) => Date.now() - p.at < 86400000); } catch { posts = []; }
const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 48;
const latest = () => { log.scrollTop = log.scrollHeight; following = true; unread = 0; $('latest').hidden = true; title(); };
const title = () => {
  document.title = unread ? `(${unread}) tacit chat` : 'tacit chat';
  $('latest').textContent = unread ? unread + t(' new ↓') : t('Latest ↓');
};
$('latest').onclick = latest;
new ResizeObserver(() => { if (following) log.scrollTop = log.scrollHeight; }).observe(log);
let lastTop = 0;
// Safari does not keep the reader's place by itself when something above the view grows, so it is done here for it
const heights = new WeakMap();
const anchors = !!globalThis.CSS?.supports('overflow-anchor', 'auto');
const sizes = new ResizeObserver((entries) => {
  if (following) { log.scrollTop = log.scrollHeight; return; }   // a row that grew late does not push the newest out of view
  if (anchors) return;
  for (const { target } of entries) {
    if (!target.isConnected) continue;   // redrawn or dropped: its height of 0 is no change to the view
    const h = target.offsetHeight, was = heights.get(target);
    heights.set(target, h);
    if (was !== undefined && h !== was && !following && target.getBoundingClientRect().top < log.getBoundingClientRect().top) log.scrollTop += h - was;
  }
});
log.onscroll = () => {
  // the newest post is followed from the end only: a first nudge upward lets go of it
  const gap = log.scrollHeight - log.scrollTop - log.clientHeight;
  // Only the reader moving up lets go of the newest. A scroll event that finds the room grown (a late picture, a name) is not that.
  if (gap < 4) following = true; else if (log.scrollTop < lastTop - 1) following = false; else if (atEnd()) following = true;
  lastTop = log.scrollTop;
  // away from the newest, what is held stays held; back there, the older pages are let go with the next change
  if (following) from = 0; else from ||= posts[0]?.at || 0;
  if (!following && log.scrollTop < 800 && earlier && !wantMore) { wantMore = true; refresh(); }
  if (following && !document.hidden) latest(); else $('latest').hidden = following; };

// Redraw only the rows that changed, so pictures and the place being read stay put.
function draw(all = false) {
  const follow = following;
  // reading further up: the post at the top of the view stays where it is, whatever is added, dropped or redrawn around it
  const top = log.getBoundingClientRect().top;
  const held = follow ? null : [...log.children].find((n) => n.getBoundingClientRect().bottom > top);
  const heldAt = held?.getBoundingClientRect().top;
  const old = new Map([...log.children].map((n) => [n.dataset.id, n]));
  let previous = null, place = log.firstChild;
  for (const post of sending ? [...posts, sending] : posts) {
    const parent = post.reply != null ? postAt(post.reply) : null;
    const sig = JSON.stringify([post, previous?.account, previous?.at, !!parent, shownIn.get(post.at)]);
    let node = old.get(String(post.at));
    if (!node || all || node.dataset.sig !== sig) {
      const fresh = row(post, previous);
      fresh.dataset.sig = sig;
      // (one's own already arrived as the faint copy)
      if (!node && primed && (post.pending || post.account !== me())) fresh.classList.add('fresh');
      if (node) { if (node.classList.contains('open')) fresh.classList.add('open'); if (place === node) place = fresh; node.replaceWith(fresh); }
      if (node) sizes.unobserve(node);   // the move a redraw causes is put right below, not by the watcher as well
      sizes.observe(fresh);
      node = fresh;
    }
    old.delete(String(post.at));
    if (node === place) place = node.nextSibling;
    else log.insertBefore(node, place);
    previous = post;
  }
  for (const node of old.values()) { sizes.unobserve(node); node.remove(); }
  for (const [key, holder] of previews) if (!holder.isConnected) { near.unobserve(holder); previews.delete(key); }
  $('empty').hidden = posts.length > 0 || !!sending;
  $('blocked').hidden = !isMod() || !blocked.length;
  $('blocked').replaceChildren(...blocked.map((a) => button('', 'Unblock ' + short(a), () => moderate('unblock', a))));
  ensureWeiNames([...posts.flatMap((p) => [p.account, ...Object.values(p.re || {}).flat()]), ...(W.account ? [me()] : [])]);
  if (follow) latest();
  else if (held) {
    const now = held.isConnected ? held : log.querySelector(`[data-id="${held.dataset.id}"]`);
    if (now) { const moved = now.getBoundingClientRect().top - heldAt; if (Math.abs(moved) > 1) log.scrollTop += moved; }
  }
  if (log.children.length) primed = true;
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
    const asked = wantMore;
    const res = await fetch(API + '?v=' + (asked ? '' : version) + '&c=' + TAB + (from ? '&from=' + from : '') + (asked ? '&more=1' : ''), { signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]) });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (current.signal.aborted) return;
    online = data.online || []; watching = data.watching || 0;
    const now = online.join() + '/' + watching;
    if (now !== shown) { shown = now; people(); }
    if (data.posts) {
      const others = version === '' ? [] : data.posts.filter((p) => p.at > newest && p.account !== me());
      newest = data.posts.at(-1)?.at || 0;
      const seen = posts.at(-1)?.at;
      if (seen && (document.hidden || !atEnd())) unread += data.posts.filter((p) => p.at > seen && p.account !== me()).length;
      const locals = new Map(posts.filter((p) => p.local).map((p) => [p.at, p.local]));
      posts = data.posts.map((p) => (locals.has(p.at) ? { ...p, local: locals.get(p.at) } : p)); blocked = data.blocked || [];
      quoted = data.quoted || []; earlier = !!data.earlier;
      if (asked) { wantMore = false; if (!following) from = posts[0]?.at || 0; }
      stirred = Date.now();
      store.set('tacit-chat-room', JSON.stringify(posts.slice(-100).map(({ local, ...p }) => p)));
      draw();
      title();
      if (others.length) { chime(others.some(forMe)); autoNew(others); }
    }
    version = data.version;
    $('state').textContent = t('Live');
    $('state').classList.add('live');
  } catch {
    if (current.signal.aborted) return;
    wantMore = false;
    $('state').textContent = t('Retrying…');
    $('state').classList.remove('live');
    delay = 10000;
  } finally {
    if (!current.signal.aborted) timer = setTimeout(refresh, delay);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { stirred = Date.now(); if (following) latest(); here(); } refresh(); });

// ---- writing ----

const base64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };

// A still picture is drawn again (smaller, and without the camera's notes, such as where it was taken); a GIF is sent as it is, to keep it moving.
async function prepare(file) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, GIF or WebP picture.');
  if (file.type === 'image/gif') {
    if (file.size > CHAT_GIF_MAX) throw new Error('That GIF is over 4 MB.');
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
    $('replying').replaceChildren(el('span', '', t('Replying to ')), nameEl(post.account), el('span', 'what', snippet(post)), button('linkbtn', t('Cancel'), () => answer(null)));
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
  if (m?.[1] === ':' && m[2].length > 1) choices = findEmoji(m[2].toLowerCase()).map((e) => ({ label: e.glyph === TAC_EMOJI ? e.glyph : `${e.glyph} :${e.names[0]}:`, put: e.glyph + ' ', from: before.length - m[2].length - 1 }));
  if (m?.[1] === '@') {
    const room = [...new Set([...online, ...posts.map((p) => p.account)])].filter((a) => a !== me());
    choices = room.map((a) => weiName(a) || a).filter((n) => n.startsWith(m[2].toLowerCase())).slice(0, 6).map((n) => ({ label: n.startsWith('0x') ? short(n) : n, put: '@' + n + ' ', from: before.length - m[2].length - 1 }));
  }
  // "/sh" offers the parts of the site
  const path = /(?:^|\s)\/([a-z0-9]{0,12}(?:\/[a-z0-9]{0,8})?)$/i.exec(before);
  if (path) {
    const typed = path[1].toLowerCase();
    const all = [...Object.entries(SECTIONS), ['trade/tac', 'TAC price'], ...VAULT_NAMES.map((k) => ['vault/' + k, NAMES[k] + ' vault'])];
    const found = all.filter(([k]) => k.startsWith(typed) && k !== typed);
    // a whole word already typed is left alone, unless there is more under it
    choices = (Object.hasOwn(SECTIONS, typed) && !found.some(([k]) => k.startsWith(typed + '/')) ? [] : found).slice(0, 8)
      .map(([k, name]) => ({ label: `/${k} · ${name}`, put: '/' + k + ' ', from: before.length - typed.length - 1 }));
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
  send.querySelector('span').textContent = t(W.account ? 'Send' : 'Connect wallet to chat');   // the first post asks for the sign-in, and says so
  const go = !!W.account || waking;
  send.classList.toggle('go', go);
  if (go) send.setAttribute('aria-label', 'Send'); else send.removeAttribute('aria-label');
  send.form.classList.toggle('out', !go);
  $('tr').hidden = !($('tr').dataset.on && can[languageOf(draft.value)]);
  send.disabled = waking || (!!W.account && (busy || (!draft.value.trim() && !picture)));
  grow();
  $('count').textContent = draft.value.length > CHAT_LIMIT * .8 ? draft.value.length + '/' + CHAT_LIMIT : '';
}
draft.maxLength = CHAT_LIMIT;
draft.value = store.get('tacit-chat-draft') || '';
// "Share in chat" on another page brings a link to write about. Only a vault or an NFT of ours is taken, it is only put in the box, and sending it is the reader's press.
{
  const share = new URLSearchParams(location.search).get('share') || '';
  if (/^\/(vault\/[a-z]+|[a-z]+\/\d{1,9})$/.test(share) && sectionHref(share).startsWith('/shop/#') && !draft.value.includes(share)) draft.value = (draft.value ? draft.value.trimEnd() + ' ' : '') + share + ' ';
  if (share) history.replaceState(null, '', location.pathname);
}
draft.oninput = () => { stirred = Date.now(); store.set('tacit-chat-draft', draft.value || null); suggest(); compose(); };
draft.onkeydown = (e) => {
  if (e.isComposing || e.keyCode === 229) return;   // choosing characters, not sending
  if (choices.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); chosen = (chosen + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length; return drawChoices(); }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return choose(choices[chosen]); }
    if (e.key === 'Escape') { choices = []; return drawChoices(); }
  }
  if (e.key === 'Escape' && replyTo != null) return answer(null);
  // On a phone there is no Shift+Enter: Enter starts a new line and the arrow sends.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(hover: none) and (pointer: coarse)').matches) {
    e.preventDefault();
    draft.form.requestSubmit();
  }
};
draft.form.onsubmit = async (e) => {
  e.preventDefault();
  if (busy || (waking && !W.account)) return;
  // one press: connect, and sign the week's sign-in straight after, if this wallet may post
  if (!W.account) {
    await connect();
    if (!me() || savedSession(me())) return;
    await gate(true);
    if ($('gate').hidden && await run(session)) here();
    return;
  }
  const text = draft.value.trim(), image = picture, reply = replyTo;
  if (!text && !image) return;
  if (!validPost(text, !!image)) return say('Use plain text, up to twelve lines.', true);
  const author = me();
  const sent = await run(async () => {
    await session();
    // shown at once, faint until the room has it
    const post = { account: me(), text, at: Date.now(), ...(reply != null && { reply }), ...(image && { img: { id: bytesToHex(sha256(image)) }, local: URL.createObjectURL(new Blob([image])) }) };
    sending = { ...post, pending: true };
    draft.value = ''; attach(null); answer(null);
    compose(); draw(); latest();
    try {
      const wait = postedAt + 2100 - Date.now();   // the room takes one post in two seconds
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const { at } = await act('post', { text, reply }, image, author);
      postedAt = Date.now();
      if (!draft.value) store.set('tacit-chat-draft', null);
      if (at && !posts.some((p) => p.at === at)) posts = [...posts, { ...post, at }];
    } catch (err) {
      // nothing is lost: what was written goes back in the box
      draft.value = draft.value ? text + '\n' + draft.value : text; store.set('tacit-chat-draft', draft.value);
      if (image) attach(image);
      if (reply != null) answer(posts.find((p) => p.at === reply) || null);
      throw err;
    } finally { sending = null; draw(); }
  });
  if (sent) here(); else if (me()) gate(true);   // a refusal for want of a holding shows how to get one
};
// the holding check is kept by the server for two minutes: asked again as writing starts, so the post itself does not wait on it
draft.addEventListener('focus', () => { readyNonce(); if (W.account && Date.now() - gateAt > 100000) gate(true); });

watchWeiNames();
watchPfps();
onPfp(() => { if (following) latest(); });
localize();
compose();
if (posts.length) { draw(); latest(); }
engines();
bell();
people();
refresh();
setInterval(() => here(), 25000);
