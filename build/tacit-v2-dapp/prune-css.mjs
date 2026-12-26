// Drops, from esbuild-minified CSS, the selectors whose class, id or attribute names appear nowhere in the page's HTML or script. A name counts as present when it
// occurs anywhere in that text, even inside a longer word, so a name the script builds from two pieces is kept only if the whole name is written out somewhere:
// the build prints what it drops (CSS_DROPPED=1) so that can be read. A data- attribute also counts when the script sets it through `dataset` (dataset.outOn is
// data-out-on), and keyframes stay when an animation in the style sheet names them.
// pruneCss(css, haystack) -> { css, dropped: [selector, ...] }
const names = (sel) => {
  const out = [];
  const bare = sel.replace(/"[^"]*"|'[^']*'/g, '""');
  for (const m of bare.matchAll(/[.#](-?[A-Za-z_][\w-]*)/g)) out.push(m[1]);
  for (const m of bare.matchAll(/\[\s*([A-Za-z_][\w-]*)/g)) out.push(m[1]);
  return out;
};
function splitTop(s, sep) {
  const parts = []; let depth = 0, from = 0, q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") q = c; else if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
    else if (c === sep && !depth) { parts.push(s.slice(from, i)); from = i + 1; }
  }
  parts.push(s.slice(from));
  return parts;
}
function blocks(css) {   // [{ head, body }] at one level (a declaration list has no blocks and comes back as one unit with body null)
  const out = []; let i = 0;
  while (i < css.length) {
    let j = i, q = '', depth = 0, open = -1;
    for (; j < css.length; j++) {
      const c = css[j];
      if (q) { if (c === q) q = ''; continue; }
      if (c === '"' || c === "'") q = c; else if (c === '{') { open = j; break; } else if (c === ';' && !depth) break;
    }
    if (open < 0) { out.push({ head: css.slice(i, j + 1), body: null }); i = j + 1; continue; }
    depth = 1; let k = open + 1; q = '';
    for (; k < css.length && depth; k++) {
      const c = css[k];
      if (q) { if (c === q) q = ''; continue; }
      if (c === '"' || c === "'") q = c; else if (c === '{') depth++; else if (c === '}') depth--;
    }
    out.push({ head: css.slice(i, open), body: css.slice(open + 1, k - 1) });
    i = k;
  }
  return out;
}
export function pruneCss(css, haystack) {
  const dropped = [];
  const camel = (n) => n.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const held = (n) => haystack.includes(n) || (/^data-[a-z]/.test(n) && new RegExp(`dataset(?:\\.|\\[["'\`])${camel(n)}(?![\\w$])`).test(haystack));
  const animates = (n) => new RegExp(`animation(?:-name)?\\s*:[^;{}]*(?<![\\w-])${n}(?![\\w-])`).test(css);
  const run = (text) => blocks(text).map(({ head, body }) => {
    if (body == null) return head;
    if (head.startsWith('@')) {
      if (/^@(media|supports|container|layer)/.test(head)) { const inner = run(body); return inner ? `${head}{${inner}}` : ''; }
      if (/^@(-webkit-)?keyframes\s+/.test(head)) { const n = head.replace(/^@(-webkit-)?keyframes\s+/, '').trim(); if (!held(n) && !animates(n)) { dropped.push(head); return ''; } }
      return `${head}{${body}}`;
    }
    const keep = splitTop(head, ',').filter((s) => { const ok = names(s).every(held); if (!ok) dropped.push(s); return ok; });
    return keep.length ? `${keep.join(',')}{${body}}` : '';
  }).join('');
  return { css: run(css), dropped };
}
