// The front page's first styles: the part of its stylesheet (dapp/front/page.css) that the plain address shows, written into the page's head by the build. The sheet dresses every
// view the document holds (TAC's page, the portfolio, the bridges, each sheet), and a visitor who opens the front page sees none of them: with the whole of it inline, the first
// paint waited for all of it.
//
// What is written inline is a copy. The sheet itself follows it in the document, whole and in its own order (front-route.js lets it in once the page is painted), so the page ends
// with the same rules, in the same order, as if the sheet had been there from the start. A rule left out of the copy is late, never lost.
//
// A rule is copied when one of its selectors could match the page as it first stands: every class, id and attribute the selector asks for is in the page's markup (less the insides
// of LATER, which are other views) or is a word of a script that runs before the sheet is in (EARLY). What a selector only excludes, in :not(), is not asked for.

/** The views the plain address does not show: the element stays (the rule that hides it is needed), what is inside it does not count. Every <dialog> is one too. */
export const LATER = ['sheet-tac', 'page-portfolio', 'page-chains'];
/** The scripts that draw or mark something before the sheet is in. */
export const EARLY = ['front-route.js', 'front-guard.js', 'px-strip.js', 'front/tile.js', 'front/menu.js', 'front/coins.js', 'front/foot.js', 'lander/lander.js', 'chrome.js'];

const GROUP = /^@(media|supports|container|layer|scope)\b/i, FRAMES = /^@(?:-webkit-)?keyframes\s+([\w-]+)/i, PROPERTY = /^@property\s+(--[\w-]+)/i;
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** A stylesheet as its rules, in order: { type: 'rule' | 'group' | 'at' | 'stmt', head, body, rules? }. Comments are left out. */
export function readCss(css) {
  css = noComments(css);
  const out = [], n = css.length;
  let i = 0;
  const string = (q) => { for (i++; i < n && css[i] !== q; i++) if (css[i] === '\\') i++; i++; };
  const url = () => { if (!/^url\(\s*[^"'\s]/i.test(css.slice(i, i + 8))) return false; i = css.indexOf(')', i) + 1; return true; };
  while (i < n) {
    if (/\s/.test(css[i])) { i++; continue; }
    const start = i;
    for (let paren = 0; i < n; i++) {
      if (css[i] === '"' || css[i] === "'") { string(css[i]); i--; } else if (css[i] === '(') paren++; else if (css[i] === ')') paren--; else if (!paren && (css[i] === '{' || css[i] === ';')) break;
    }
    const head = css.slice(start, i).trim();
    if (i >= n) { if (head) throw new Error(`front/page.css ends inside "${head.slice(0, 60)}"`); break; }
    if (css[i] === ';') { i++; out.push({ type: 'stmt', head }); continue; }
    const open = ++i;
    for (let deep = 1; ;) {
      if (i >= n) throw new Error(`front/page.css never closes "${head.slice(0, 60)}"`);
      if (css[i] === '"' || css[i] === "'") { string(css[i]); continue; }
      if (css[i] === 'u' && url()) continue;
      if (css[i] === '{') deep++; else if (css[i] === '}' && !--deep) break;
      i++;
    }
    const body = css.slice(open, i++);
    out.push(GROUP.test(head) ? { type: 'group', head, body, rules: readCss(body) } : { type: head[0] === '@' ? 'at' : 'rule', head, body });
  }
  return out;
}
export const writeCss = (rules) => rules.map((r) => (r.type === 'stmt' ? `${r.head};` : r.type === 'group' ? `${r.head} {\n${writeCss(r.rules)}\n}` : `${r.head} {${r.body}}`)).join('\n');

// `a, b(c, d)` at its own commas
function parts(list) {
  const out = [];
  let deep = 0, from = 0;
  for (let i = 0; i <= list.length; i++) {
    const c = list[i];
    if (c === '"' || c === "'") { while (++i < list.length && list[i] !== c); continue; }
    if (c === '(' || c === '[') deep++; else if (c === ')' || c === ']') deep--;
    else if (i === list.length || (c === ',' && !deep)) { out.push(list.slice(from, i).trim()); from = i + 1; }
  }
  return out.filter(Boolean);
}
/** Could this selector match something of the page `has` describes ({ word(name), attr(name, value) })? Said yes to when in doubt. */
export function couldMatch(selector, has) {
  for (let i = 0; i < selector.length;) {
    const rest = selector.slice(i), name = /^[.#]((?:[\w-]|\\.|[^\x00-\x7f])+)/.exec(rest);
    if (name) { if (!has.word(name[1].replace(/\\/g, ''))) return false; i += name[0].length; continue; }
    const attr = /^\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*[is]?\s*)?\]/.exec(rest);
    if (attr) { if (!has.attr(attr[1], attr[2] === '=' ? attr[3] ?? attr[4] ?? attr[5] : null)) return false; i += attr[0].length; continue; }
    const call = /^::?([\w-]+)\(/.exec(rest);
    if (call) {
      let deep = 1, at = i + call[0].length;
      const from = at;
      for (; at < selector.length && deep; at++) { if (selector[at] === '(') deep++; else if (selector[at] === ')') deep--; }
      if (/^(is|where|has|-webkit-any|matches)$/.test(call[1]) && !parts(selector.slice(from, at - 1)).some((s) => couldMatch(s, has))) return false;
      i = at;
      continue;
    }
    i++;
  }
  return true;
}

// the element with this id and what is in it, as [start of its insides, end of them]
function insides(html, id) {
  const open = new RegExp(`<([a-z]+)\\b[^>]*\\bid="${id}"[^>]*>`).exec(html);
  if (!open) throw new Error(`index.html has no #${id}: update LATER in build/first-styles.mjs`);
  const from = open.index + open[0].length, tag = new RegExp(`<(/?)${open[1]}\\b`, 'g');
  tag.lastIndex = from;
  for (let deep = 1, m; (m = tag.exec(html));) if (!(deep += m[1] ? -1 : 1)) return [from, m.index];
  throw new Error(`#${id} in index.html is never closed`);
}
/** What the page holds as it first stands, for couldMatch: `html` is the page, `scripts` the text of EARLY. */
export function pageHolds(html, scripts) {
  let body = html.slice(html.indexOf('<body'));
  for (const id of LATER) { const [a, b] = insides(body, id); body = body.slice(0, a) + body.slice(b); }
  body = body.replace(/(<dialog\b[^>]*>)[\s\S]*?<\/dialog>/g, '$1</dialog>').replace(/<!--[\s\S]*?-->/g, '');
  const words = new Set(), attrs = new Map();
  const note = (k, v) => { if (!attrs.has(k)) attrs.set(k, new Set()); attrs.get(k).add(v); };
  for (const [, inside] of `${/<html\b[^>]*>/.exec(html)[0]}${body}`.matchAll(/<[a-z][\w-]*((?:\s+[^\s=>/]+(?:="[^"]*")?|\s*\/)*)\s*>/gi)) {
    for (const [, k, v = ''] of inside.matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) { note(k, v); if (k === 'class') for (const c of v.split(/\s+/)) words.add(c); else if (k === 'id') words.add(v); }
  }
  const code = scripts.join('\n'), said = new Set(code.match(/[A-Za-z_][\w-]*/g));
  for (const [, k] of code.matchAll(/\bdataset\.(\w+)/g)) said.add(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
  // an attribute the browser or the page sets as it is used (open, aria-pressed, disabled) is there whenever its element is
  const live = /^(aria-[\w-]+|open|hidden|disabled|inert|checked|type|href|src|role|tabindex|title)$/;
  return {
    word: (w) => words.has(w) || said.has(w),
    attr: (k, v) => live.test(k) || said.has(k) ? v == null || !attrs.get(k)?.size || attrs.get(k).has(v) || said.has(v) || live.test(k) : attrs.has(k) && (v == null || attrs.get(k).has(v)),
  };
}
/** The rules of `css` that the page needs first, as text. */
export function firstStyles(css, html, scripts) {
  const has = pageHolds(html, scripts), rules = readCss(css);
  const take = (list) => list.flatMap((r) => {
    if (r.type === 'group') { const inner = take(r.rules); return inner.length ? [{ ...r, rules: inner }] : []; }
    return r.type !== 'rule' || parts(r.head).some((s) => couldMatch(s, has)) ? [r] : [];
  });
  // keyframes and registered properties are kept only where a rule that is kept names them
  const kept = take(rules), said = writeCss(kept.filter((r) => !FRAMES.test(r.head) && !PROPERTY.test(r.head)));
  const named = (r) => { const m = FRAMES.exec(r.head) || PROPERTY.exec(r.head); return !m || new RegExp(`(?<![\\w-])${m[1]}(?![\\w-])`).test(said); };
  return writeCss(kept.filter(named));
}
