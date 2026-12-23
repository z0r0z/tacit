// /spx/: the hero shows one Project Aeon piece pulled at random. The pool is the token ids in #aeon-stage's data-aeon-pool (/spx/aeon-<id>.webp), or,
// once the stage names a same-origin gallery manifest in data-aeon-manifest (a list of ids, or of { id, src }), that gallery. Nothing is asked of
// another site. The same piece, blurred, is the page's ground (--aeon-bg in spx.css); a widget that animates the piece listens for 'aeon:pick'.
const stage = document.getElementById('aeon-stage');
const SAME = (u) => typeof u === 'string' && u.startsWith('/') && !u.startsWith('//');
async function pool() {
  const own = (stage.dataset.aeonPool || '').split(/\s+/).filter((x) => /^\d+$/.test(x)).map((id) => ({ id, src: `/spx/aeon-${id}.webp` }));
  const m = stage.dataset.aeonManifest;
  if (!SAME(m)) return own;
  try {
    const j = await (await fetch(m, { credentials: 'omit' })).json(), base = m.slice(0, m.lastIndexOf('/') + 1);
    const list = (Array.isArray(j) ? j : j.pieces || j.items || j.tokens || []).map((x) => {
      const id = String(typeof x === 'object' && x ? (x.id ?? x.tokenId) : x);
      return { id, src: typeof x === 'object' && x && SAME(x.src) ? x.src : `${base}${id}.webp` };
    }).filter((x) => /^\d+$/.test(x.id) && SAME(x.src));
    return list.length ? list : own;
  } catch { return own; }
}
if (stage) pool().then((l) => {
  if (!l.length) return;
  const p = l[Math.floor(Math.random() * l.length)], img = stage.querySelector('img'), name = document.getElementById('aeon-name');
  if (img && img.getAttribute('src') !== p.src) { img.src = p.src; img.alt = `Project Aeon #${p.id}, a pixel-mosaic portrait`; }
  if (name) name.textContent = `AEON #${p.id}`;
  stage.dataset.aeonId = p.id;
  document.documentElement.style.setProperty('--aeon-bg', `url("${p.src}")`);
  stage.dispatchEvent(new CustomEvent('aeon:pick', { bubbles: true, detail: { id: p.id, src: p.src } }));
}).catch(() => {});
