// A long list is a page of its own: opening its fold draws it here. Without this script, or if it cannot be read, the fold's link opens it.
// Each list's address carries its content's hash, so a copy the browser holds is the list; it is asked for as soon as a hand is near the fold.
const asked = new Map();
const read = (url) => {
  if (!asked.has(url)) {
    asked.set(url, fetch(url, { cache: 'force-cache' }).then((res) => { if (!res.ok) throw new Error(res.status); return res.text(); }));
    asked.get(url).catch(() => asked.delete(url));
  }
  return asked.get(url);
};
for (const fold of document.querySelectorAll('details[data-list]')) {
  const near = () => { read(fold.dataset.list).catch(() => {}); };
  for (const type of ['pointerenter', 'touchstart', 'focusin']) fold.addEventListener(type, near, { once: true, passive: true });
  fold.addEventListener('toggle', async () => {
    if (!fold.open || fold.dataset.read) return;
    fold.dataset.read = '1';
    const body = fold.querySelector('.fold-body'), link = body.firstElementChild;
    link.textContent = 'Reading…';
    try {
      const list = new DOMParser().parseFromString(await read(fold.dataset.list), 'text/html').querySelector('.list');
      body.replaceChildren(...list.childNodes);
    } catch {
      delete fold.dataset.read;
      link.textContent = 'Open the list';
    }
  });
}

// A live peek at today's Q-Day board (dapp/pq/), fetched fresh rather than held in the snapshot above: hidden unless someone has already played today.
fetch('https://api.tacit.finance/qday/top', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
  const top = j?.top?.[0];
  if (!top?.n || !(top.s > 0)) return;
  const el = document.getElementById('qday');
  if (!el) return;
  el.querySelector('#qday-score').textContent = top.s.toLocaleString('en-US');
  el.querySelector('#qday-line').textContent = `on today's Q-Day, led by ${top.n} — play →`;
  el.hidden = false;
}).catch(() => {});

// A long wall of names starts short, with a button for the rest (without this script it is all there).
for (const wall of document.querySelectorAll('.chips')) {
  if (wall.scrollHeight <= 340) continue;
  wall.classList.add('clamp');
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'more';
  more.textContent = `Show all ${wall.children.length}`;
  more.addEventListener('click', () => { wall.classList.remove('clamp'); more.remove(); });
  // a name reached by keyboard opens the wall, so focus is never on a hidden one
  wall.addEventListener('focusin', () => { if (wall.classList.contains('clamp')) more.click(); });
  wall.after(more);
}
