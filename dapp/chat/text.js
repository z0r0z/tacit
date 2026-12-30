// A post's text as DOM nodes. Nothing here is parsed as HTML. A link reads as the address it goes to, so it cannot be dressed up as another.
const TOKENS = /(https?:\/\/[^\s<>"'\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+)|(`[^`\n]+`)|\b(0x[0-9a-fA-F]{64})\b|\b(0x[0-9a-fA-F]{40})\b|(@?(?<![\w.-])(?:[a-z0-9-]+\.)+g?wei(?![\w-]))|(\$TAC\b)|(?<![\w./:-])(\/[a-z][a-z0-9-]*(?:\/[a-z0-9-]+)*\/?)(?![\w-])|(:tac:)/gi;
// the parts of the site that "/swap" and the like link to (a path not listed stays plain text)
export const SECTIONS = { swap: 'Swap', shop: 'NFT shop', trade: 'Trade', farm: 'Pools', rewards: 'Rewards', starfish: 'Starfish', pay: 'Pay', bridge: 'Bridge', portfolio: 'Portfolio',
  govern: 'Govern', crowd: 'Crowd', face: 'FACE', tasks: 'Tasks', prove: 'Prove', etch: 'Etch', assets: 'Assets', tac: 'Tacit chain', taxis: 'Taxis', praxis: 'Praxis', chat: 'Chat',
  help: 'Help', nodes: 'Nodes', vault: 'Borrow', stats: 'Stats', build: 'Build', spx: 'SPX', zombi: 'Zombi', pq: 'Q-Day' };
const HASH = { bridge: '/#/chains', portfolio: '/#portfolio' };
// The shop's collections by the word used for them, and those with a vault: "/vault/zombi" is a vault, "/zombi/884" one NFT.
export const NAMES = { zombi: 'Zombi', zorgz: 'zOrgz', milady: 'Milady', aeon: 'AEON', face: 'FACE', habit: 'Bad Habits', normies: 'Normies' };
export const VAULT_NAMES = ['zombi', 'zorgz', 'milady', 'aeon', 'habit'];
export const shopHref = (e) => (e.type === 'x' ? 'https://x.com/i/status/' + e.id : e.type === 'gif' ? 'https://' + (e.id[0] === 'g' ? 'giphy.com/gifs/' + e.id.slice(2) : 'media.tenor.com/' + e.id.slice(2)) : e.type === 'tac' ? '/trade/tac/' : e.type === 'vault' ? `/shop/#${e.kind}/vault` : `/shop/#${e.kind}/${e.id}`);
function shopPath(path) {
  let m = /^\/vault\/([a-z]+)$/.exec(path);
  if (m) return VAULT_NAMES.includes(m[1]) ? { type: 'vault', kind: m[1] } : null;
  m = /^\/([a-z]+)\/(\d{1,9})$/.exec(path);
  return m && Object.hasOwn(NAMES, m[1]) ? { type: 'nft', kind: m[1], id: m[2] } : null;
}
// what a shop address opens, when it is a vault or an NFT and nothing else is asked of the page
export function shopLink(u) {
  if (!(u.hostname === 'tacit.finance') || u.protocol !== 'https:' || u.username || u.password || u.port || u.search || !/^\/shop\/?$/.test(u.pathname)) return null;
  const m = /^#([a-z]+)\/(vault|\d{1,9})$/.exec(u.hash);
  return m ? shopPath(m[2] === 'vault' ? '/vault/' + m[1] : `/${m[1]}/${m[2]}`) : null;
}
export function sectionHref(word) {
  const path = word.toLowerCase().replace(/\/$/, ''), [, first, ...rest] = path.split('/'), shop = shopPath(path);
  if (shop) return shopHref(shop);
  if (!Object.hasOwn(SECTIONS, first)) return '';
  if (HASH[first]) return rest.length ? '' : HASH[first];
  return path + '/';
}
// a link to one post on X: its number, or ''
const xId = (u) => (/^(www\.|mobile\.)?(x|twitter)\.com$/.test(u.hostname) && /^\/(?:[A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status\/([0-9]{5,25})(?:\/|$)/.exec(u.pathname)?.[1]) || '';
// a link to a GIF on Giphy or Tenor: which one, or null. Our server fetches it, so the site it is on sees no reader.
export function gifOf(u) {
  const host = u.hostname.replace(/^www\./, ''), path = u.pathname;
  let m = null;
  if (host === 'giphy.com') m = /^\/(?:gifs|stickers|clips)\/(?:[\w-]*-)?([A-Za-z0-9]{5,40})\/?$/.exec(path) || /^\/media\/([A-Za-z0-9]{5,40})\//.exec(path);
  else if (/^(media\d?|i)\.giphy\.com$/.test(host)) m = /^\/media\/(?:v1\.[\w-]+\/)?([A-Za-z0-9]{5,40})\//.exec(path) || /^\/([A-Za-z0-9]{5,40})\.(?:gif|webp)$/.exec(path);
  if (m) return { type: 'gif', id: 'g/' + m[1] };
  m = /^(media|c)\.tenor\.com$/.test(host) && /^\/(?:m\/)?([\w-]{6,40})\/([\w%.-]{1,80}\.gif)$/.exec(path);
  return m ? { type: 'gif', id: `t/${m[1]}/${m[2]}` } : null;
}
// the vaults, NFTs, TAC price, X posts and GIFs a post links to, each once, two at most. TAC's price shows for a link to its page, or a post that is just "$TAC".
export function embedsOf(text) {
  const out = new Map(), tac = { type: 'tac' };
  if (/^\$tac$/i.test(text.trim())) return [tac];
  for (const [kind, v] of tokens(text)) {
    let e = null;
    if (kind === 'path') e = /^\/trade\/tac\/?$/i.test(v) ? tac : shopPath(v.toLowerCase().replace(/\/$/, ''));
    else if (kind === 'url') { try { const u = new URL(v); e = /^https:\/\/tacit\.finance\/trade\/tac\/?$/.test(u.href) ? tac : xId(u) ? { type: 'x', id: xId(u) } : gifOf(u) || shopLink(u); } catch { e = null; } }
    if (e && out.size < 2) out.set(shopHref(e), e);
  }
  return [...out.values()];
}

export function tokens(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKENS)) {
    let [whole, url, code, tx, address, name, tac, path, mark] = m;
    if (path && !sectionHref(path)) continue;
    if (url) whole = url = url.replace(/[.,;:!?)\]}]+$/, '');
    if (m.index > last) out.push(['text', text.slice(last, m.index)]);
    out.push(url ? ['url', whole] : code ? ['code', whole.slice(1, -1)] : tx ? ['tx', tx] : address ? ['address', address] : name ? ['name', whole] : path ? ['path', path] : mark ? ['mark', ':tac:'] : ['tac', tac]);
    last = m.index + whole.length;
  }
  if (last < text.length) out.push(['text', text.slice(last)]);
  return out;
}
const ours = (host) => host === 'tacit.finance' || host.endsWith('.tacit.finance');
function link(href, label) {
  const a = document.createElement('a');
  a.href = href; a.textContent = label;
  if (!ours(new URL(href, location.href).hostname)) { a.target = '_blank'; a.rel = 'noopener noreferrer nofollow'; }
  return a;
}

// deps: mention(name) -> element for a .wei or .gwei name, or an address
export function richText(text, opts) {
  if (!/^>/m.test(text)) return inline(text, opts);
  return quoted(text).map(([said, part]) => {
    if (!said) return inline(part, opts);
    const q = document.createElement('span');
    q.className = 'said';
    q.append(...inline(part, opts));
    return [q];
  }).flat();
}
// lines that begin with ">" are words being quoted: [[quoted, those lines without the mark], …] in order
export function quoted(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const said = line.startsWith('>'), words = said ? line.replace(/^> ?/, '') : line, last = out.at(-1);
    if (last && last[0] === said) last[1] += '\n' + words; else out.push([said, words]);
  }
  return out;
}
function inline(text, { mention, glyph }) {
  return tokens(text).map(([kind, v]) => {
    if (kind === 'url') {
      let u;
      try { u = new URL(v); } catch { return document.createTextNode(v); }
      if (u.username || u.password) return document.createTextNode(v);
      // a link to an X post is shown and opened without its tracking tail
      if (xId(u)) { u.search = ''; u.hash = ''; }
      const a = link(u.href, xId(u) ? u.host.replace(/^www\./, '') + u.pathname : u.href);
      // asked on any press that opens it: another site, or a tacit.finance address that carries an instruction after ? or #
      const ask = shopLink(u) ? '' : !ours(u.hostname) ? 'This link leaves tacit.finance for ' + u.host + '. Never enter a key or seed phrase there. Open it?'
        : u.hash || u.search ? 'Someone in chat posted this link, and it asks the page to do something: ' + (u.search + u.hash).slice(0, 80) + '. Open it?' : '';
      if (ask) {
        a.onclick = (e) => { if (!confirm(ask)) e.preventDefault(); };
        a.onauxclick = (e) => { if (e.button === 1) a.onclick(e); };   // the middle button opens it too; the right one only shows the menu
      }
      return a;
    }
    if (kind === 'code') { const c = document.createElement('code'); c.textContent = v; return c; }
    if (kind === 'tx') return link('https://etherscan.io/tx/' + v, v.slice(0, 10) + '…' + v.slice(-6));
    if (kind === 'address' || kind === 'name') return mention(v);
    if (kind === 'tac') return link('/trade/tac/', v);
    if (kind === 'mark') return glyph ? glyph(v) : document.createTextNode(v);
    if (kind === 'path') { const a = link(sectionHref(v), v); a.target = '_blank'; a.rel = 'noopener'; return a; }   // in a new tab, so the room stays open
    return document.createTextNode(v);
  });
}
