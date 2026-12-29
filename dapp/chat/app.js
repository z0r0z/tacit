import { makeConnect, UserStopped } from '/trade/connect.js?cb=80d09761';
import { CHAT_LIMIT, chatMessage, validPost } from '/chat/message.js?cb=e864e5c6';

const API = 'https://api.tacit.finance/chat';
const $ = id => document.getElementById(id);
const draft = $('draft'), send = $('send'), log = $('posts');
let busy = false, version = '', timer, poll;
const { wallet, W, connect } = makeConnect({
  name: 'tacit chat', describe: 'Post to the public Tacit chat', rewards: false,
  busy: () => busy, say, onChange: () => { say(); compose(); },
});

function say(message = 'No gas fees.', bad = false) {
  $('say').textContent = message;
  $('say').classList.toggle('err', bad);
}
function compose() {
  send.textContent = busy ? 'Waiting…' : W.account ? 'Sign & post' : 'Connect wallet';
  send.disabled = busy || (!!W.account && !draft.value.trim());
  $('count').textContent = draft.value ? draft.value.length + '/' + CHAT_LIMIT : '';
  draft.readOnly = busy;
}
draft.maxLength = CHAT_LIMIT;
draft.oninput = compose;
compose();

$('share').onclick = async () => {
  try {
    await navigator.clipboard.writeText(new URL('/chat/', location.origin).href);
    say('Room link copied.');
  } catch { say('Copy the address from your browser.', true); }
};

// A small, local identicon. No outside images or links in the room.
function avatar(account) {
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
  return icon;
}
function row({ account, text, at }) {
  const article = document.createElement('article');
  article.dataset.at = String(at);
  const content = document.createElement('div'), meta = document.createElement('div');
  meta.className = 'meta';
  const author = document.createElement('button'), time = document.createElement('time');
  const short = account.slice(0, 8) + '…' + account.slice(-6);
  author.className = 'author';
  author.title = account;
  author.textContent = short;
  author.onclick = () => { author.textContent = author.textContent === short ? account : short; };
  const date = new Date(at);
  time.dateTime = date.toISOString();
  time.title = date.toLocaleString();
  time.textContent = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  meta.append(author, time);
  const body = document.createElement('p');
  body.dir = 'auto';
  body.textContent = text;
  content.append(meta, body);
  article.append(avatar(account), content);
  return article;
}
const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 32;
const latest = () => { log.scrollTop = log.scrollHeight; $('latest').hidden = true; };
$('latest').onclick = latest;
log.onscroll = () => { $('latest').hidden = atEnd(); };
function render(posts) {
  const following = atEnd();
  const first = posts[0]?.at;
  while (log.firstChild && (!first || Number(log.firstChild.dataset.at) < first)) log.firstChild.remove();
  const last = Number(log.lastChild?.dataset.at || 0);
  for (const post of posts) if (post.at > last) log.append(row(post));
  $('empty').hidden = posts.length > 0;
  if (following) latest();
}

// Cancel a stale read after posting, and leave the last good snapshot visible if the API goes away.
async function refresh() {
  clearTimeout(timer);
  poll?.abort();
  if (document.hidden) return;
  const current = poll = new AbortController();
  let delay = 3000;
  try {
    const res = await fetch(API + '?v=' + version, { signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]) });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (current.signal.aborted) return;
    if (data.posts) render(data.posts);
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
document.addEventListener('visibilitychange', refresh);
refresh();

draft.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    draft.form.requestSubmit();
  }
};
draft.form.onsubmit = async e => {
  e.preventDefault();
  if (busy) return;
  if (!W.account) { await connect(); return; }
  const text = draft.value.trim();
  if (!validPost(text)) return say('Use plain text, up to six lines.', true);
  const from = W.account, post = { account: from.toLowerCase(), text, signedAt: Date.now() };
  busy = true;
  compose();
  try {
    say('Confirm the public post in your wallet.');
    const signature = await wallet.signMessage(chatMessage(post), from);
    say('Posting…');
    const res = await fetch(API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...post, signature }), signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      return say(data?.error || 'Could not post. Try again.', true);
    }
    draft.value = '';
    say('Posted.');
    latest();
    refresh();
  } catch (err) {
    say(err instanceof UserStopped ? 'Signature canceled.' : err.message || 'Could not post.', true);
  } finally {
    busy = false;
    compose();
  }
};
