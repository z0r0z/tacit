// The Praxis key's makers on /quantum/: every contribution as its zOrgz mask, Succinct's 18 first, drawn the way /praxis/ draws them,
// and only once the panel comes near, so the page's first load carries none of it. The transcript is this site's copy (/praxis/).

const wall = document.getElementById('px-wall');
if (wall) {
  const io = new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) { io.disconnect(); draw(); } }, { rootMargin: '300px 0px' });
  io.observe(wall);
}

async function draw() {
  const [{ invaderSvg }, { SUCCINCT_LINKS, faceKey }] = await Promise.all([import('/prove/invader.js?cb=e8a5ec59'), import('/praxis/receipt.js?cb=f077a76a')]);
  let receipts = [];
  try { receipts = (await (await fetch('/praxis/transcript.json', { cache: 'force-cache' })).json()).receipts || []; } catch { /* Succinct's 18 still draw */ }
  const keys = [...SUCCINCT_LINKS.map((h) => [`0x${h}`, 'sg']), ...receipts.map((r) => [faceKey(r), 'ours'])];
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frag = document.createDocumentFragment();
  keys.forEach(([key, cls], i) => {
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.className = cls;
    img.style.setProperty('--i', String(i));
    try { img.src = `data:image/svg+xml;base64,${btoa(invaderSvg(key, 64))}`; } catch { /* a blank tile still counts */ }
    frag.append(img);
  });
  wall.replaceChildren(frag);
  wall.lastElementChild?.classList.add('last');
  const n = document.getElementById('px-n');
  if (n) n.textContent = String(keys.length);
  if (!still) { wall.classList.add('in'); setTimeout(() => wall.classList.remove('in'), 2600); }
}
