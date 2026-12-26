// /spx/: the hero shows the Project Aeon pieces one after another. The pool is the same-origin gallery named by #aeon-stage's data-aeon-manifest (a list
// of ids, or of { id, src }), or else the ids in its data-aeon-pool (/spx/aeon-<id>.webp). It opens on the piece in the page, then fades to the next, in a
// shuffled order, every few seconds. A pointer over it or focus on it holds it, and so do a hidden tab, a piece that is off the screen (none is fetched for nobody) and a reader who asks for less motion. The stage is a
// link: it opens the piece shown on OpenSea. Nothing is asked of another site.
const stage = document.getElementById('aeon-stage');
const AEON = '0xc374a204334d4edd4c6a62f0867c752d65e9579c', EVERY = 4500, FADE = 700;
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
const shuffle = (l) => { for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; };
if (stage) pool().then((l) => {
  const first = stage.querySelector('img'), name = document.getElementById('aeon-name'), id0 = (stage.href.match(/\/(\d+)$/) || [])[1];
  if (!first) return;
  const list = [...(id0 ? [{ id: id0, src: first.getAttribute('src') }] : []), ...shuffle(l.filter((p) => p.id !== id0))];
  if (list.length < 2) return;
  const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let shown = first, at = 0, held = false, busy = false, seen = true;
  if ('IntersectionObserver' in globalThis) new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; }).observe(stage);
  const label = (p) => {
    stage.href = `https://opensea.io/assets/ethereum/${AEON}/${p.id}`;
    stage.setAttribute('aria-label', `Project Aeon #${p.id} on OpenSea`);
    if (name) name.textContent = `AEON #${p.id}`;
  };
  // the next piece is loaded and decoded first, then laid over the one shown and faded in, so nothing blank is ever shown; one that does not load is passed over
  const put = (p) => {
    busy = true;
    const im = new Image();
    im.width = 480; im.height = 655; im.alt = `Project Aeon #${p.id}, a pixel-mosaic portrait`; im.className = 'aeon-next';
    im.src = p.src;
    im.decode().then(() => {
      stage.append(im);
      void im.offsetWidth;
      im.classList.add('aeon-on'); label(p);
      const old = shown; shown = im;
      setTimeout(() => { old.remove(); busy = false; }, FADE);
    }, () => { busy = false; });
  };
  const turn = () => { if (held || busy || !seen || document.hidden || still?.matches) return; at = (at + 1) % list.length; put(list[at]); };
  const hold = (h) => () => { held = h; };
  stage.addEventListener('pointerenter', hold(true)); stage.addEventListener('pointerleave', hold(false));
  stage.addEventListener('focus', hold(true)); stage.addEventListener('blur', hold(false));
  setInterval(turn, EVERY);
}).catch(() => {});
