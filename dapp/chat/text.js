// A post's text as DOM nodes. Nothing here is parsed as HTML. A link reads as the address it goes to, so it cannot be dressed up as another.
const TOKENS = /(https?:\/\/[^\s<>"'\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+)|(`[^`\n]+`)|\b(0x[0-9a-fA-F]{64})\b|\b(0x[0-9a-fA-F]{40})\b|(@?(?<![\w.-])(?:[a-z0-9-]+\.)+wei(?![\w-]))|(\$TAC\b)|(?<![\w./:-])(\/[a-z][a-z0-9-]*(?:\/[a-z0-9-]+)*\/?)(?![\w-])/gi;
// the parts of the site that "/swap" and the like link to (a path not listed stays plain text)
export const SECTIONS = { swap: 'Swap', shop: 'NFT shop', trade: 'Trade', farm: 'Pools', rewards: 'Rewards', starfish: 'Starfish', pay: 'Pay', bridge: 'Bridge', portfolio: 'Portfolio',
  govern: 'Govern', crowd: 'Crowd', face: 'FACE', tasks: 'Tasks', prove: 'Prove', etch: 'Etch', assets: 'Assets', tac: 'Tacit chain', taxis: 'Taxis', praxis: 'Praxis', chat: 'Chat',
  help: 'Help', nodes: 'Nodes', vault: 'Borrow', stats: 'Stats', build: 'Build', spx: 'SPX', zombi: 'Zombi', pq: 'Q-Day' };
const HASH = { bridge: '/#/chains', portfolio: '/#portfolio' };
export function sectionHref(word) {
  const path = word.toLowerCase().replace(/\/$/, ''), [, first, ...rest] = path.split('/');
  if (!Object.hasOwn(SECTIONS, first)) return '';
  if (HASH[first]) return rest.length ? '' : HASH[first];
  return path + '/';
}

export function tokens(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKENS)) {
    let [whole, url, code, tx, address, name, tac, path] = m;
    if (path && !sectionHref(path)) continue;
    if (url) whole = url = url.replace(/[.,;:!?)\]}]+$/, '');
    if (m.index > last) out.push(['text', text.slice(last, m.index)]);
    out.push(url ? ['url', whole] : code ? ['code', whole.slice(1, -1)] : tx ? ['tx', tx] : address ? ['address', address] : name ? ['name', whole] : path ? ['path', path] : ['tac', tac]);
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

// deps: mention(name) -> element for a .wei name or an address
export function richText(text, { mention }) {
  return tokens(text).map(([kind, v]) => {
    if (kind === 'url') {
      let u;
      try { u = new URL(v); } catch { return document.createTextNode(v); }
      if (u.username || u.password) return document.createTextNode(v);
      const a = link(u.href, u.href);
      // asked on any press that opens it: another site, or a tacit.finance address that carries an instruction after ? or #
      const ask = !ours(u.hostname) ? 'This link leaves tacit.finance for ' + u.host + '. Never enter a key or seed phrase there. Open it?'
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
    if (kind === 'path') { const a = link(sectionHref(v), v); a.target = '_blank'; a.rel = 'noopener'; return a; }   // in a new tab, so the room stays open
    return document.createTextNode(v);
  });
}
