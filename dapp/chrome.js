(() => {
  const m = document.querySelector('.sm');
  if (!m) return;
  const shut = () => { m.open = false; };
  document.addEventListener('click', (e) => { if (m.open && !m.contains(e.target)) shut(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && m.open) { shut(); m.querySelector('summary').focus(); } });
  m.addEventListener('focusout', (e) => { if (e.relatedTarget && !m.contains(e.relatedTarget)) shut(); });
  m.addEventListener('click', (e) => { if (e.target.closest('.sm-p a')) shut(); });
})();

(() => {
  const m = document.querySelector('.sm');
  if (!m) return;
  const OUT = 'tacit-crossout-bridge-v1:mainnet:', IN = 'tacit-burndep-bridge-v1:mainnet:';
  // the dot goes on the Bridge section's entry under the header's DeFi (the menu's More where a page has no such entry); a menu that still lists /bridge/ also says the count there
  const link = m.querySelector('.sm-p a[href="/bridge/"]'), summary = document.querySelector('.sn-d a[href="/#/chains"]') || m.querySelector('summary');
  if (!summary) return;
  const mark = () => { const d = document.createElement('i'); d.className = 'bd'; d.setAttribute('aria-hidden', 'true'); d.hidden = true; return d; };
  const dot = mark(), tag = document.createElement('span');
  tag.style.cssText = 'margin-left:auto;font-size:12px;color:var(--orange,#c2410c)';
  tag.hidden = true;
  summary.append(dot);
  if (link) link.append(tag);
  const label = summary.getAttribute('aria-label') || summary.textContent.trim() || 'More pages';
  const MINER_WAIT = 12 * 3600e3, PLANS = 'tacit-lite-bridge-plan-v1', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
  const tac = (r) => { const a = r.source || {}; return String(a.assetId || '').replace(/^0x/i, '').toLowerCase() === TAC || a.ticker === 'TAC'; };
  const waits = (out, r, plan, now) => {
    const s = r.stage, err = r.lastError, tries = r.errorCount || 0;
    if (out) return s === 'covered' || s === 'mint-rejected' || (s === 'settled' && !!r.settle && r.settle.claimIdVerified === false)
      || ((s === 'mint-signed' || s === 'mint-submitted') && !!err && tries >= 6 && !r.feeWait);
    if (s === 'traced') return !(((plan && plan.burn) || (r.checkWait && r.checkWait.go)) && !err && !r.feeWait);
    if (s === 'folded' || s === 'rfolded') return !(err && (Number(err.until) > now || err.relay)) && (!(r.arm && r.arm.ok) || (!!err && tries >= 4));      // (armed: the relay's, until the page's own four tries have run out; bridge/track.js MINT_TRIES)
    if (s === 'stopped') return true;
    if (s === 'reclaim-sent') return !!err && tries >= 3;      // a move back Bitcoin has not taken: Move it back again
    if (s === 'burn-submitted') return now - Number(r.submittedAt || r.updatedAt || now) > MINER_WAIT;
    if (s === 'not-recorded') return r.path === 'reflected' && !(r.source && r.source.p2tr) && tac(r);
    return !!err && tries >= 3 && ['burn-signed', 'migrate-confirmed', 'rburn-signed', 'rburn-sent', 'migrate-signed', 'migrate-sent', 'reclaim-sent'].includes(s);
  };
  const count = () => {
    let under = 0, needs = 0;
    try {
      const now = Date.now();
      let plans = {}; try { plans = JSON.parse(localStorage.getItem(PLANS) || 'null') || {}; } catch {}
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i), out = k.startsWith(OUT);
        if (!out && !k.startsWith(IN)) continue;
        let list = null; try { list = JSON.parse(localStorage.getItem(k)); } catch {}
        if (!Array.isArray(list)) continue;
        const own = (!out && plans[k.slice(IN.length)]) || {};
        for (const r of list) {
          const s = r && r.stage;
          if (!s || (out ? s === 'minted' : s === 'minted' || s === 'reclaimed' || s === 'recovered')) continue;
          under++;
          if (waits(out, r, own[r.id], now)) needs++;
        }
      }
    } catch {}
    return { under, needs };
  };
  window.tacitBridges = count;
  const paint = () => {
    const { under, needs } = count();
    dot.hidden = tag.hidden = !under;
    tag.textContent = under ? (needs ? `${needs} needs you` : `${under} under way`) : '';
    const says = under ? `, ${under} bridge${under === 1 ? '' : 's'} under way${needs ? `, ${needs} needs you` : ''}` : '';
    summary.setAttribute('aria-label', label + says);
  };
  paint();
  addEventListener('storage', (e) => { if (!e.key || e.key.startsWith(OUT) || e.key.startsWith(IN) || e.key === PLANS) paint(); });
  addEventListener('focus', paint);
  setInterval(() => { if (!document.hidden) paint(); }, 30e3);
})();

// A vote that is open and that this browser has not shown yet: a dot on $TAC's entry (the header's, and the bar's on a phone) and on its Vote tab.
// Nothing is asked for here. The pages that read proposals anyway keep what is open in the browser (GOV_OPEN: the Govern page, and the front
// page once in a while), and the Govern page keeps the ones it has listed (GOV_SEEN), so the dot is for a vote the holder has not looked at.
(() => {
  const OPEN = 'tacit-gov-open-v1', SEEN = 'tacit-gov-seen-v1', TAC_HREF = '/trade/tac/?src=menu';
  const entries = [...document.querySelectorAll(`.sn > a[href="${TAC_HREF}"], .bn a[href="${TAC_HREF}"]`)];
  if (!entries.length) return;
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const unseen = () => {
    const open = read(OPEN)?.open, seen = read(SEEN), now = Date.now() / 1000;
    if (!Array.isArray(open)) return 0;
    const had = new Set(Array.isArray(seen) ? seen : []);
    return open.filter((p) => p && typeof p.id === 'string' && Number(p.ends) > now && !had.has(p.id)).length;
  };
  window.tacitVotes = unseen;
  const mark = () => { const d = document.createElement('i'); d.className = 'bd'; d.setAttribute('aria-hidden', 'true'); return d; };
  const says = (n) => (n ? `, ${n} vote${n === 1 ? '' : 's'} open` : '');
  const put = (l, n, name) => {
    let d = l.querySelector(':scope > .bd');
    if (n && !d) l.append(mark()); else if (!n && d) d.remove();
    if (n) l.setAttribute('aria-label', name + says(n)); else l.removeAttribute('aria-label');
  };
  const paint = () => {
    const n = unseen();
    for (const l of entries) put(l, n, '$TAC');
    const tab = document.querySelector('#sec-head[data-of="tac"] .sh-t a[data-v="vote"]');
    if (tab) { const had = !!tab.querySelector(':scope > .bd'); put(tab, n, 'Vote'); if (had !== !!n) dispatchEvent(new Event('resize')); }      // (the pill under the current tab is placed again: the dot changed this tab's width)
  };
  paint();
  addEventListener('storage', (e) => { if (!e.key || e.key === OPEN || e.key === SEEN) paint(); });
  document.addEventListener('tacit:sec', () => queueMicrotask(paint));      // the section's tabs were drawn again
  document.addEventListener('tacit:votes', paint);                           // this page wrote one of the two lists
  addEventListener('focus', paint);
  addEventListener('pageshow', paint);                                       // back to a page kept whole: it heard nothing while it was away
  setInterval(() => { if (!document.hidden) paint(); }, 60e3);
})();

(() => {
  const nav = document.querySelector('.sn');
  if (!nav || document.getElementById('act')) return;
  // the URL a page preloads it by, when it does: one fetch and one run, not a second under the bare path
  const at = document.querySelector('link[rel="modulepreload"][href^="/activity.js?"]')?.getAttribute('href') || '/activity.js';
  const start = () => import(at).then(({ activityCount, onActivity }) => {
    const a = document.createElement('a'), n = document.createElement('b');
    a.className = 'sa'; a.href = '/#activity'; a.hidden = true;
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>';
    n.className = 'n'; n.hidden = true; a.append(n);
    nav.insertBefore(a, nav.querySelector('.sm'));
    const paint = () => {
      const { total, live } = activityCount();
      a.hidden = !total; n.hidden = !live; n.textContent = live ? String(live) : '';
      a.title = live ? `Activity, ${live} in progress` : 'Activity'; a.setAttribute('aria-label', a.title);
    };
    paint();
    onActivity(paint);
    addEventListener('focus', paint);
    setInterval(() => { if (!document.hidden) paint(); }, 30e3);
  }).catch(() => {});
  // The module (28 KB) is fetched only once there is something for the link to show: a visitor with no activity never needs it. Until then the stored activity is looked at
  // cheaply (a key read) every few seconds and when the tab is focused or another tab writes, so the link still appears when this page itself starts something.
  const KEY = 'tacit-lite-activity-v1';
  const has = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return !!(v && Array.isArray(v.items) && v.items.length); } catch { return false; } };
  let started = false;
  const go = () => { if (started || !has()) return false; started = true; start(); return true; };
  const idle = () => {
    if (go()) return;
    const t = setInterval(() => { if (go()) clearInterval(t); }, 3000);
    addEventListener('focus', go); addEventListener('storage', (e) => { if (!e.key || e.key === KEY) go(); });
  };
  if ('requestIdleCallback' in window) requestIdleCallback(idle, { timeout: 2000 });
  else if (document.readyState === 'complete') setTimeout(idle, 0);
  else addEventListener('load', () => setTimeout(idle, 0), { once: true });
})();

(() => {
  const LIVE = true;
  let on = LIVE;
  try { const v = localStorage.getItem('tacit.help'); on = v === 'on' || (LIVE && v !== 'off'); } catch { }
  if (!on || window.top !== window.self || location.pathname.startsWith('/help')) return;
  const start = () => import('/help/widget.js').catch(() => {});
  if ('requestIdleCallback' in window) requestIdleCallback(start, { timeout: 2500 });
  else if (document.readyState === 'complete') setTimeout(start, 250);
  else addEventListener('load', () => setTimeout(start, 250), { once: true });
})();

(() => {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  if (navigator.webdriver && !window.__tacitSw) return;
  const register = () => setTimeout(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}), 1500);
  if (document.readyState === 'complete') register(); else addEventListener('load', register, { once: true });
})();

(() => {
  if (!/^https?:$/.test(location.protocol) || typeof fetch !== 'function') return;
  if (navigator.webdriver && !window.__tacitUpd) return;
  const EVERY = 10 * 60e3;
  let mine = null, at = 0, said = false;
  const tag = () => fetch(location.pathname, { method: 'HEAD', cache: 'no-store' }).then((r) => (r.ok ? (r.headers.get('etag') || '').replace(/^W\//, '') || null : null), () => null);
  const say = () => {
    said = true;
    const bar = document.createElement('div'), go = document.createElement('button');
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:60;display:flex;gap:12px;align-items:center;'
      + 'max-width:calc(100% - 32px);box-sizing:border-box;padding:10px 14px;border:1px solid var(--hair,#ddd);border-radius:12px;'
      + 'background:var(--card,#fff);color:var(--ink,#111);font:500 12.5px/1.3 var(--mono,monospace);box-shadow:0 6px 24px rgba(0,0,0,.14)';
    bar.textContent = 'This page has been updated.';
    go.type = 'button';
    go.textContent = 'Reload';
    go.style.cssText = 'flex:none;border:0;background:none;padding:0;color:var(--orange,#c2410c);font:inherit;cursor:pointer';
    go.addEventListener('click', () => location.reload());
    bar.append(go);
    document.body.append(bar);
  };
  const check = async () => {
    if (said || document.hidden || !mine || Date.now() - at < EVERY) return;
    at = Date.now();
    const now = await tag();
    if (now && now !== mine) say();
  };
  const start = () => tag().then((t) => { mine = t; at = Date.now(); });
  if (document.readyState === 'complete') start(); else addEventListener('load', start, { once: true });
  document.addEventListener('visibilitychange', check);
  setInterval(check, 60e3);
})();

// Reuse the stamped header's labels and glyphs, and the section tabs' routes.
export function Sidebar({ brand, source, sections, hrefs }) {
  const el = (tag, props) => Object.assign(source.ownerDocument.createElement(tag), props);
  const panel = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM9 4v16"/></svg>';
  const sidebar = el('aside', { id: 'tacit-sidebar' });
  sidebar.innerHTML = `<div class="ts-head"><button type="button" aria-controls="tacit-sidebar">${panel}</button></div>
    <nav aria-label="Sections"></nav>`;
  const logo = brand.cloneNode(true);
  logo.querySelector('i')?.remove();
  logo.setAttribute('aria-label', 'Tacit home');
  sidebar.firstElementChild.prepend(logo);
  const toggle = sidebar.querySelector('button');
  const mark = logo.querySelector('svg')?.cloneNode(true);
  if (mark) {
    mark.classList.add('ts-mark');
    mark.setAttribute('aria-hidden', 'true');
    toggle.append(mark);
  }
  const nav = sidebar.querySelector('nav');
  const links = new Map();
  function add(into, key, title, bare) {
    const [area, view] = key.split('/');
    const route = sections[area]?.[2].find(([id]) => id === view);
    const href = route ? route[2] : hrefs[key] || key;
    const original = source.querySelector(`a[href="${href}"]`);
    const name = title || route?.[1] || original.title || original.textContent.trim();
    const link = el('a', { href });
    if (!bare) link.append(original.querySelector('svg').cloneNode(true));
    link.append(el('span', { textContent: name }));
    into.append(link);
    links.set(key, { link, original, name });
    return name;
  }
  // a row, or a section with what it holds under it: [key, [[key, name?], …]]
  function group(rows) {
    const section = el('div', { className: 'ts-group' });
    for (const [key, subs] of rows) {
      const name = add(section, key);
      if (!subs) continue;
      const under = el('div', { className: 'ts-sub' }), list = el('div', {});
      under.setAttribute('role', 'group'); under.setAttribute('aria-label', name);
      for (const [k, title] of subs) add(list, k, title, true);
      under.append(list); section.append(under);
    }
    nav.append(section);
  }
  // the header's own, and what DeFi and Pay hold (Starfish, its last, has the tile at the foot)
  group([
    ['/'], ['portfolio'], ['tac'],
    ['defi', [['defi/swap'], ['defi/farm'], ['chains', 'Bridge'], ['borrow', 'Borrow']]],
    ['payments', [['payments/send'], ['payments/request'], ['payments/links', 'Send via link']]],
    ['rewards'],
  ]);
  const last = el('div', { className: 'ts-group' }), more = el('a', { href: hrefs.menu });
  more.append(source.querySelector('.sm > summary svg').cloneNode(true), el('span', { textContent: 'More' }));
  last.append(more); links.set('menu', { link: more, original: null, name: 'More' });
  add(last, '/starfish/');
  nav.append(last);
  const promo = links.get('/starfish/').link.cloneNode(true);
  promo.className = 'ts-starfish';
  promo.querySelector('span').outerHTML = '<b>Starfish</b><span>Private money, never idle.</span><svg class="ts-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8.5 7H17v8.5"/></svg>';
  sidebar.append(promo);
  return { sidebar, toggle, nav, links, promo };
}

// The sections' heads. A page that is a view of a section (the front page's card held to one thing, a part of TAC's page, the farm, the fast bridge,
// borrowing, rewards) gets the section's name and line over it, and the section's views as tabs, so the seven sections of the header each read as
// one place however many pages they are made of. Which view a page is, is read from its address alone: the front page's #/section/view, TAC's page's
// ?v=, and a page's own path. <html data-sec="section/view"> says it to the stylesheets, which put each page's own heading out of the way, and the
// header's and the bar's entry for the section is marked. /#/menu is the More page: the sections a phone's bar has no room for, and the menu's pages.
// This is the one place the address is read for a section: the front page holds its card to the view it finds on <html data-sec> (and is told of a
// change by a `tacit:sec` event on the document), so the two cannot disagree. Each view lives at one address (its href in SEC): an address on the
// front page that names a view another page shows goes there, and one that names a view the section does not have is put right, to its first view.
(() => {
  // (written as JSON: build/chrome.mjs reads this table to stamp the head into the pages that are a view by their path)
  const SEC = {
    "tac": ["$TAC", "Everything TAC in one place: its price, buying and selling, shielding it in Starfish, bridging and your notes.", [
      ["price", "Price", "/trade/tac/", "TAC's price and chart, and where it trades: Ethereum pools and the Bitcoin order book."],
      ["orders", "Orders", "/trade/tac/orders/", "Fixed prices, falling prices and private offers for TAC, drawn against the pool price. Take the best price across them."],
      ["shield", "Shield", "/starfish/?asset=tac", "Shield TAC in Starfish beta: private, and earning from every spend on the chain."],
      ["bridge", "Bridge", "/#/tac/bridge", "TAC between Bitcoin and Ethereum, either way, with the steps, fee and time up front."],
      ["fast", "Fast bridge", "/fast/?in=tac", "TAC from Bitcoin in minutes, paid out by a provider for a fee; or be a provider."],
      ["notes", "Manage", "/tac/?v=notes&in=tac#bridge", "Your TAC notes on Bitcoin: merge, split, bridge them all; and everything getting ready or on the way."],
      ["vote", "Vote", "/govern/?in=tac", "Vote on proposals with your TAC, from Bitcoin, Ethereum or the Tacit chain. A vote moves nothing."]]],
    "defi": ["DeFi", "Swap and farm, privately when you want.", [
      ["swap", "Swap", "/#/defi/swap", ""],
      ["farm", "Pools", "/farm/", "Explore liquidity and earn fees."]]],
    "payments": ["Pay", "Send to anyone, ask to be paid, or leave TAC for someone with no wallet yet.", [
      ["send", "Send", "/#/payments/send", ""],
      ["request", "Request", "/#/payments/request", ""],
      ["links", "Claim links", "/tac/?v=links#pool/send", ""]]],
    "chains": ["Bridge", "Move money between Bitcoin and Ethereum.", [
      ["overview", "Overview", "/#/chains/overview", "Pick what you have and where it should go. Each route shows its time and fee."],
      ["bridge", "Bitcoin ⇄ Ethereum", "/#/chains/bridge", "TAC, tETH, cBTC, cUSD or USDT between the chains, both ways, with no provider fee. TAC and tETH from Bitcoin can also go fast."],
      ["btc", "BTC ⇄ ETH swap", "/btc/", "Swap Bitcoin for ETH or back, with a provider. Your ETH arrives private."],
      ["notes", "Bitcoin notes", "/tac/?v=notes#bridge", "Your TAC on Bitcoin, note by note: bring it over, merge or split it, or follow notes still moving."],
      ["fast", "Fast TAC", "/fast/", "TAC from Bitcoin in minutes, through a provider, for a quoted fee.", "bridge"],
      ["providers", "Providers", "/providers/", "Everyone who swaps across the chains for a fee: each pair’s providers, their fees and room, and how to run one."]]],
    "borrow": ["Borrow", "Borrow without selling your BTC.", [
      ["btc", "Against BTC", "/vault/#btc", "Lock BTC (you keep the key), mint cBTC, borrow cUSD."],
      ["tac", "Against TAC", "/vault/", "Paused: repay, add TAC or withdraw only."]]],
    "rewards": ["Rewards", "Your airdrop, your points and the leaderboard.", []]
  };
  // the More page's line for each page of the menu
  const ABOUT = { '/#/chains': 'Move money between Bitcoin and Ethereum', '/vault/': 'Borrow against BTC; TAC vaults paused', '/rewards/': 'Airdrop, points and the leaderboard',
    '/assets/': 'The assets and how each is backed', '/tac/': 'How the Tacit chain works', '/starfish/': 'Private DeFi on Ethereum that earns', '/trade/tac/?src=menu': 'Price, buy and sell, shield, bridge',
    '/pay/': 'Pay BTC, TAC and ETH privately from one key', '/bridge/': 'Every way between Bitcoin and Ethereum', '/btc/': 'Swap Bitcoin and ETH directly', '/trade/tac/orders/': 'Fixed, falling and private offers for TAC',
    '/etch/': 'Issue your own asset', '/shop/': 'Addresses that start with zeros, for TAC', '/face/': 'The biggest TAC buyer wins the address', '/taxis/': 'Bitcoin locks that open on a proof, and a community guide', '/prove/': 'Run a prover and send waiting settles', '/tasks/': 'Small jobs paid in TAC',
    '/praxis/': 'Help build the key for smart contracts on Bitcoin', '/govern/': 'Signal on proposals with your TAC', '/crowd/': 'Everyone building and backing Tacit', '/pq/#qday': 'Post-quantum backup for your account' };
  // the mock-up's addresses for what is a page, a sheet or another address here
  const ELSE = { '#/portfolio': '/#portfolio', '#/defi/earn': '/#card=earn', '#/borrow': '/vault/', '#/borrow/btc': '/vault/#btc', '#/borrow/tac': '/vault/', '#/rewards': '/rewards/', '#/more': '/#/menu', '#/activity': '/#activity',
    '#/account': '/#wallet', '#/account/wallet': '/#wallet', '#/account/addresses': '/#bitcoin/receive', '#/account/proofs': '/#prove-self' };
  const TAC_VIEW = { links: 'payments', notes: 'chains' };
  // The fast bridge and the notes are each one page in two sections: Chains' as it always was, and TAC's when its address says so
  // (?in=tac, which TAC's own tabs carry), so the head over the page is the section the holder came through. Govern is the menu's page as it
  // always was, and TAC's Vote tab by the same mark: opened from the menu it has no section over it.
  const inTac = (view) => new URLSearchParams(location.search).get('in') === 'tac' && SEC.tac[2].some((v) => v[0] === view);
  const HREF = { portfolio: '/#portfolio', payments: '/#/payments', defi: '/#/defi', tac: '/trade/tac/?src=menu', chains: '/#/chains', borrow: '/vault/', rewards: '/rewards/', menu: '/#/menu' };
  const main = document.querySelector('main');
  if (!main || !document.querySelector('.sn')) return;
  const front = () => location.pathname === '/' || location.pathname === '/index.html';
  let whole = false;
  const at = () => {
    const p = location.pathname, h = location.hash;
    if (front()) { const m = /^#\/(payments|defi|tac|chains)(?:\/([a-z]*))?$/.exec(h); return m ? [m[1], SEC[m[1]][2].some((v) => v[0] === m[2]) ? m[2] : SEC[m[1]][2][0][0]] : h === '#/menu' ? ['menu', ''] : null; }
    if (/^\/tac\/?$/.test(p)) { const v = new URLSearchParams(location.search).get('v'); return v && Object.hasOwn(TAC_VIEW, v) ? [inTac(v) ? 'tac' : TAC_VIEW[v], v] : null; }
    if (p.startsWith('/farm/')) return ['defi', 'farm'];
    if (p.startsWith('/fast/')) return [inTac('fast') ? 'tac' : 'chains', 'fast'];
    if (/^\/trade\/(?:tac\/)?(?:index\.html)?$/.test(p)) return ['tac', 'price'];
    if (/^\/trade\/tac\/orders\/?(?:index\.html)?$/.test(p)) return ['tac', 'orders'];
    if (p.startsWith('/btc/')) return ['chains', 'btc'];
    if (p.startsWith('/providers/')) return ['chains', 'providers'];
    if (p.startsWith('/govern/')) return inTac('vote') ? ['tac', 'vote'] : null;
    if (h === '#pools') whole = true; else if (h === '#btc') whole = false;      // (the page takes #pools off the address once it has shown them: they stay the whole page's until a side is asked for)
    if (p.startsWith('/vault/')) return whole ? null : ['borrow', h === '#btc' ? 'btc' : 'tac'];      // where TACD sells (linked from other pages) is the whole page's: the view of TAC's side leaves it out
    if (p.startsWith('/rewards/')) return ['rewards', ''];
    return null;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  // the view's own address: false when it is another page's (that page is loading in this one's place), and the address made the view's own when
  // it named a view the section lacks or none (/#/defi is /#/defi/swap), without a step in the history
  const home = (a, nav) => {
    // TAC's page cut to a view reads its form from the address's part after #: one that came without it (a bookmark of the address the page had
    // rewritten, back or forward to it) gets the view's own, before the page reads it. Only on arriving: the page's own changes of address are its own.
    if (nav && a && !front() && !location.hash && /^\/tac\/?$/.test(location.pathname)) {
      const own = new URL(SEC[a[0]][2].find((v) => v[0] === a[1])[2], location.href).hash;
      if (own) history.replaceState(history.state, '', location.pathname + location.search + own);
    }
    if (!a || a[0] === 'menu' || !front()) return true;
    const href = SEC[a[0]][2].find((v) => v[0] === a[1])[2], u = new URL(href, location.href), v = u.searchParams.get('v');
    if (u.pathname !== '/' || (v && new URLSearchParams(location.search).get('v') !== v)) { location.replace(href); return false; }
    if (u.hash !== location.hash) history.replaceState(history.state, '', location.pathname + location.search + u.hash);
    return true;
  };
  // A view opens the folds its page keeps shut that the view is for: the fast bridge's provider panel. At once, so it is open at the first paint;
  // once only, so a fold the holder shuts stays shut. The page's script fills a fold when it is told it opened, and may not have been listening
  // yet: once the page has loaded it is told again (each filler leaves a fold it has filled alone).
  const FOLDS = {};
  const folds = (key) => {
    const mine = [];
    for (const id of FOLDS[key] || []) { const d = document.getElementById(id); if (d && !d.dataset.secOpen) { d.dataset.secOpen = '1'; if (!d.open) { d.open = true; mine.push(d); } } }
    const tell = () => { for (const d of mine) if (d.open) d.dispatchEvent(new Event('toggle')); };
    if (mine.length && document.readyState !== 'complete') addEventListener('load', tell, { once: true });
  };
  let head = document.getElementById('sec-head'), shown = null, first = true;      // (the head the build stamped into a page that is a view by its path)
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  // the pill under the current tab: put there at once, or slid there when the tabs were already on screen
  const place = (slide) => {
    const nav = head?.querySelector('.sh-t'), on = nav?.querySelector('a[aria-current="page"]'), ind = nav?.querySelector('.sh-i');
    if (!on || !ind || !on.offsetWidth) return;
    if (!slide) ind.style.transition = 'none';
    // (the tabs may sit in more than one row, as $TAC's seven do on a phone: the pill is the current tab's own box, in its row)
    ind.style.top = '0'; ind.style.bottom = 'auto'; ind.style.height = on.offsetHeight + 'px';
    ind.style.width = on.offsetWidth + 'px'; ind.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    nav.classList.add('pill');
    // a row that scrolls (Bridge's, on a phone) keeps the current tab in sight
    if (nav.scrollWidth > nav.clientWidth) { const l = on.offsetLeft, r = l + on.offsetWidth; if (l < nav.scrollLeft || r > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = Math.max(0, l - 16); }
    if (!slide) { ind.offsetWidth; ind.style.transition = ''; }
  };
  addEventListener('resize', () => place(false));
  let pressed = false;      // a tab of the head was just pressed (so focus stays on the tabs through the change of view)
  document.addEventListener('click', (e) => { if (e.target.closest?.('#sec-head .sh-t a')) { pressed = true; setTimeout(() => { pressed = false; }, 400); } }, true);
  document.fonts?.ready.then(() => place(false));
  const sync = (nav = false) => {
    if (front() && ELSE[location.hash]) { location.replace(ELSE[location.hash]); return; }
    const a = at();
    if (!home(a, nav)) return;
    const key = a ? a.join('/') : '';
    if (key === shown) return;
    shown = key;
    if (!first && a && scrollY > 0) scrollTo(0, 0);      // another view starts at its head
    const root = document.documentElement;
    if (a) root.dataset.sec = key; else delete root.dataset.sec;
    document.dispatchEvent(new CustomEvent('tacit:sec', { detail: key }));
    folds(key);
    // the section's entry, in the header and in the bar; a page that is not a view of one keeps what the build marked
    if (a || document.querySelector('.sn > a[data-sec-on], .bn a[data-sec-on]')) for (const l of document.querySelectorAll('.sn > a, .sn-d a, .bn a')) {
      // (a section the phone's bar has no room for is reached through More there, so More is its entry in the bar)
      const mine = a ? HREF[a[0] === 'menu' ? 'menu' : a[0]] : '', href = l.getAttribute('href');
      const on = !!a && (href === mine || (href === HREF.menu && !!l.closest('.bn') && !document.querySelector(`.bn a[href="${mine}"]`)));
      if (on) { l.setAttribute('aria-current', 'page'); l.dataset.secOn = '1'; } else if (l.dataset.secOn) { l.removeAttribute('aria-current'); delete l.dataset.secOn; }
    }
    // a page that is in two sections was marked by the build as its first: come through the other, that mark goes (the header's, the menu's, and
    // the bar's More when the section it is in now has a place in the bar)
    if (a && a[0] !== 'menu') {
      const mine = HREF[a[0]], secs = new Set(Object.values(HREF)), inBar = !!document.querySelector(`.bn a[href="${mine}"]`);
      for (const l of document.querySelectorAll('.sn > a[aria-current], .sn-d a[aria-current], .bn a[aria-current], .sm-p a.pr[aria-current]')) {
        const href = l.getAttribute('href');
        if (href !== mine && (href === HREF.menu ? inBar : secs.has(href))) l.removeAttribute('aria-current');
      }
    }
    if (!a) { head?.remove(); head = null; return; }
    if (!head) { head = document.createElement('div'); head.className = 'sh'; head.id = 'sec-head'; }
    head.classList.toggle('sh-l', a[0] === 'menu');
    let slid = false;
    if (a[0] === 'menu') {
      const glyph = (href) => document.querySelector(`.sm-p a[href="${href}"] svg`)?.outerHTML || '<svg viewBox="0 0 24 24" aria-hidden="true"></svg>';
      const row = (href, name, line) => `<li><a href="${esc(href)}">${glyph(href)}<b>${esc(name)}</b>${line ? `<small>${esc(line)}</small>` : ''}<i aria-hidden="true">→</i></a></li>`;
      // the menu's own groups, each under its name as the sidebar's are: the sections a phone's bar has no room for first (.pr, which the build makes from the
      // same list as the bar), then the menu's named groups. The name of a page, not a count appended to it.
      const nameOf = (l) => [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
      const label = (t) => `<li class="sh-g">${esc(t)}</li>`;
      const items = []; let first = true;
      for (const el of document.querySelector('.sm-p')?.children || []) {
        if (el.matches('p.smg')) { items.push(label(el.textContent.trim())); first = false; }
        else if (el.matches('a')) { if (first && el.matches('.pr') && !items.length) items.push(label('Sections')); items.push(row(el.getAttribute('href'), nameOf(el), ABOUT[el.getAttribute('href')] || '')); }
      }
      head.innerHTML = `<h1 tabindex="-1">More</h1><ul class="sh-more">${items.join('')}</ul>`;
      head.dataset.of = 'menu';
    } else {
      // a view with a fifth entry has no tab of its own (/fast/ is a way of the bridge): it lights the tab it names
      const [name, line, views] = SEC[a[0]], note = views.find((v) => v[0] === a[1])?.[3] || '', lit = views.find((v) => v[0] === a[1])?.[4] || a[1], tabs = views.filter((v) => !v[4]);
      if (head.dataset.of === a[0] && head.isConnected) {
        // another view of the same section, in the same document (or the head the build stamped): the head stays, so the tab pressed keeps focus
        // and nothing under it moves; only what differs changes
        for (const l of head.querySelectorAll('.sh-t a')) { if (l.dataset.v === lit) l.setAttribute('aria-current', 'page'); else l.removeAttribute('aria-current'); }
        place(!first); slid = true;
        if (pressed && !head.contains(document.activeElement)) head.querySelector('.sh-t a[aria-current="page"]')?.focus({ preventScroll: true });      // the page it opened took focus for its own heading: the tab pressed keeps it
        const n = head.querySelector('.sh-n');
        if (n && n.textContent !== note) { n.textContent = note; if (!first && !reduceMotion.matches) n.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease' }); }
      } else {
        // (the vault's two views are its two sides: a tab marked data-side is turned by the page's own switch, vault/app.js, with no reload)
        head.innerHTML = `<h1 tabindex="-1">${esc(name)}</h1><p>${esc(line)}</p>${tabs.length > 1 ? `<nav class="sh-t" aria-label="${esc(name)}"><i class="sh-i" aria-hidden="true"></i>${tabs.map(([k, label, href]) => `<a href="${esc(href)}" data-v="${k}"${a[0] === 'borrow' ? ` data-side="${k}"` : ''}${k === lit ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>` : ''}${views.length ? `<p class="sh-n">${esc(note)}</p>` : ''}`;
        head.dataset.of = a[0];
      }
    }
    if (head.parentNode !== main || main.firstElementChild !== head) main.prepend(head);
    if (!slid) place(false);
  };
  sync(true); first = false;
  addEventListener('hashchange', () => sync(true)); addEventListener('popstate', () => sync(true));
  // the front page and TAC's page change the address without leaving the document
  for (const k of ['pushState', 'replaceState']) { const was = history[k]; history[k] = function (...args) { const r = was.apply(this, args); queueMicrotask(sync); return r; }; }

  // The stylesheet's media query is the single breakpoint for desktop navigation.
  const header = document.querySelector('header.top');
  const source = header?.querySelector('.sn');
  const brand = header?.querySelector('.brand');
  const styles = document.querySelector('link[href^="/sidebar.css?"]');
  if (!source || !brand || !styles) return;
  const desktop = matchMedia(styles.media);
  let unmount;
  function syncLayout() {
    if (!desktop.matches) {
      unmount?.();
      unmount = null;
      return;
    }
    if (styles.rel === 'preload') styles.rel = 'stylesheet';
    if (!unmount && styles.sheet) unmount = mountSidebar({ main, brand, source, sections: SEC, hrefs: HREF, reduceMotion });
  }
  styles.addEventListener('load', syncLayout);
  desktop.addEventListener('change', syncLayout);
  syncLayout();
})();

function mountSidebar({ main, brand, source, sections, hrefs, reduceMotion }) {
  const root = document.documentElement;
  // A failed request can still produce an empty sheet. Keep the original header in that case.
  if (!getComputedStyle(root).getPropertyValue('--ts-expanded')) return;
  const { sidebar, toggle, nav, links, promo } = Sidebar({ brand, source, sections, hrefs });
  const controller = new AbortController();
  const { signal } = controller;
  const skip = document.querySelector('a[href="#main"]');
  if (skip) skip.after(sidebar); else document.body.prepend(sidebar);

  // The tile's starfish is the one of the Starfish page. It swims about the tile, never the same way twice, and comes to the pointer.
  let clock = Math.random() * 500, eager = false, then = 0, aim = null;
  const swim = { x: 480, y: 220, vx: 0, vy: 0, turn: Math.random() * 6 }, low = matchMedia('(max-height:820px)');
  for (const [on, kinds] of [[true, ['pointerenter', 'focus']], [false, ['pointerleave', 'blur']]]) for (const k of kinds) promo.addEventListener(k, () => { eager = on; if (!on) aim = null; paint(); }, { signal });
  promo.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; const r = promo.getBoundingClientRect(); aim = [257 + (e.clientX - r.left) * 446 / r.width, 70 + (e.clientY - r.top) * 446 / r.width]; }, { signal });
  let drawArt, timer, visible, loading;
  async function createArt() {
    const [{ createStage }, { createStarfish, starView }] = await Promise.all([import('/starfish/glyph/engine.js?cb=ab298180'), import('/starfish/glyph/starfish.js?cb=29820fb3')]);
    if (signal.aborted) return;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    promo.prepend(canvas);
    const stage = createStage(canvas, { crop: [257, 70, 446, 400], clear: true, grid: 1.5 });      // the tile, 196 x 176
    stage.fit(196, devicePixelRatio);
    const star = createStarfish(stage, '155,208,176');
    const scene = {
      T: 1e9,
      draw(frame, t) {
        frame.fieldLevel = 0;
        const speed = Math.min(1, Math.hypot(swim.vx, swim.vy) / 90), size = low.matches ? .33 : .52;
        star.set({ tone: [.85, .85, .85, .85, .85], wave: t / 3.2, swell: 1 + .04 * Math.sin(t * 1.3), curl: 1.5 + speed });
        const view = starView(swim.x, swim.y, size, { spin: swim.turn, tip: -.4 - .2 * Math.sin(t * .5), sway: Math.max(-.5, Math.min(.5, swim.vx / 160)) });
        frame.solid({ sdf: star.sdf, shade: star.shade, hull: star.hull(view), view, gain: 1.25, bound: 238, fade: 1 });
      },
    };
    drawArt = () => {
      const now = performance.now() / 1000, dt = Math.min(.1, now - then); then = now;
      clock += dt;
      // where it is headed: a slow wander of three waves that never line up, or the pointer
      const c = clock, wide = low.matches ? [556, 84, 136, 22] : [480, 125, 200, 52];
      const wander = (a, b, d) => (Math.sin(c * a) + Math.sin(c * b + 1.7) * .8 + Math.sin(c * d + 4.1) * .5) / 1.7;
      const tx = eager && aim ? aim[0] : wide[0] + wander(.41, .67, 1.09) * wide[1], ty = eager && aim ? Math.min(aim[1], low.matches ? 190 : 300) : wide[2] + wander(.53, .37, .97) * wide[3];
      const pull = eager && aim ? 9 : 3;
      swim.vx += ((tx - swim.x) * pull - swim.vx * 4) * dt; swim.vy += ((ty - swim.y) * pull - swim.vy * 4) * dt;
      swim.x += swim.vx * dt; swim.y += swim.vy * dt; swim.turn += (.12 + swim.vx * .006) * dt;
      stage.render(scene, reduceMotion.matches ? 2 : clock);
    };
    canvas.classList.add('on');
    paint();
  }
  function paint() {
    clearTimeout(timer);
    if (signal.aborted || !visible || document.hidden || root.dataset.sidebar === 'icon') return;
    if (!drawArt) {
      loading ??= createArt().catch(() => {}); // The card still links without canvas.
      return;
    }
    drawArt();
    if (!reduceMotion.matches) timer = setTimeout(paint, eager ? 25 : 40);
  }
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    paint();
  });
  visibility.observe(promo);
  document.addEventListener('visibilitychange', paint, { signal });
  reduceMotion.addEventListener('change', paint, { signal });

  // The mark beside the page you are on: a short tick that moves to it. On the narrow rail a page DeFi or Pay holds is marked at its section.
  const tick = document.createElement('i');
  tick.className = 'ts-tick'; tick.setAttribute('aria-hidden', 'true');
  nav.prepend(tick);
  function place(move) {
    let at = nav.querySelector('a[aria-current]');
    const sub = at?.closest('.ts-sub'), inside = sub && root.dataset.sidebar !== 'icon';
    if (sub && !inside) at = sub.previousElementSibling;
    tick.hidden = !at?.offsetHeight;
    if (tick.hidden) return;
    const row = at.getBoundingClientRect(), box = nav.getBoundingClientRect();
    tick.classList.toggle('go', !!move);
    tick.style.transform = `translate(${inside ? 31 : 13}px, ${Math.round(row.top + row.height / 2 - box.top + nav.scrollTop - 7)}px)`;
  }
  const rows = new ResizeObserver(() => place(false));
  for (const el of [nav, ...nav.querySelectorAll('.ts-sub')]) rows.observe(el);

  let collapsed = false;
  try { collapsed = localStorage.getItem(sidebar.id) === 'icon'; } catch {}

  // The first pointer hover waits. Moving within the rail and keyboard focus are instant.
  document.body.insertAdjacentHTML('beforeend', '<div id="ts-tip" hidden aria-hidden="true"></div>');
  const tip = document.getElementById('ts-tip');
  const finePointer = matchMedia('(hover:hover) and (pointer:fine)');
  let tipTimer, firstHover, warmed = false;
  function hideTip() {
    clearTimeout(tipTimer);
    tip.hidden = true;
  }
  function resetTip() {
    hideTip();
    warmed = false;
  }
  function showTip(item, keyboard = false) {
    hideTip();
    if (!item || root.dataset.sidebar !== 'icon') return;
    const instant = keyboard || warmed;
    function reveal() {
      const rect = item.getBoundingClientRect();
      tip.textContent = item.getAttribute('aria-label');
      tip.style.top = Math.max(18, Math.min(innerHeight - 18, rect.top + rect.height / 2)) + 'px';
      tip.toggleAttribute('data-enter', !instant);
      tip.hidden = false;
      warmed = true;
    }
    if (instant) reveal();
    else tipTimer = setTimeout(reveal, 300);
  }
  sidebar.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || !finePointer.matches) return;
    const item = e.target.closest('.ts-group a, .ts-head button');
    if (item?.contains(e.relatedTarget)) return;
    if (!firstHover && item?.matches('a')) {
      firstHover = item;
      item.classList.add('ts-enter');
    } else firstHover?.classList.remove('ts-enter');
    showTip(item);
  });
  sidebar.addEventListener('pointerleave', () => {
    firstHover?.classList.remove('ts-enter');
    firstHover = null;
    resetTip();
  });
  sidebar.addEventListener('focusin', e => {
    if (e.target.matches(':focus-visible')) showTip(e.target, true);
  });
  sidebar.addEventListener('focusout', resetTip);
  sidebar.addEventListener('pointerdown', resetTip);
  nav.addEventListener('scroll', hideTip);
  addEventListener('resize', resetTip, { signal });
  addEventListener('blur', resetTip, { signal });
  function render() {
    resetTip();
    root.dataset.sidebar = collapsed ? 'icon' : 'expanded';
    toggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    paint();
    place(false);
  }
  let contentSlide;
  function change(event) {
    const animate = event.detail > 0 && !reduceMotion.matches;
    // Lay out once at the new width. Retarget from the visible position on reversal.
    const center = () => {
      const box = main.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    const slide = animate && main.animate;
    const from = slide && center();
    contentSlide?.cancel();
    root.toggleAttribute('data-sidebar-motion', animate);
    collapsed = !collapsed;
    render();
    if (slide) {
      const dx = from - center();
      if (dx) contentSlide = main.animate([
        { transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' },
      ], { duration: collapsed ? 180 : 220, easing: 'cubic-bezier(.22,.8,.24,1)' });
    }
    try { localStorage.setItem(sidebar.id, root.dataset.sidebar); } catch {}
  }
  toggle.onclick = change;
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') resetTip();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b' && !e.repeat &&
        !e.target.closest('input,textarea,[contenteditable]') && !document.querySelector('dialog:modal')) {
      e.preventDefault();
      change(e);
    }
  }, { signal });
  render();
  function syncSidebar() {
    const section = root.dataset.sec;
    const current = source.querySelector(':scope > a[aria-current], .sn-d a[aria-current], .sm-p a:not(.pr)[aria-current]');
    const path = location.pathname === '/' ? '/' + location.hash : location.pathname;
    const active = [section, path, section?.split('/')[0]].find(key => links.has(key))
      || (current && ([...links].find(([, item]) => item.original === current)?.[0] || 'menu'));
    for (const [key, {link, original, name}] of links) {
      if (key === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
      link.setAttribute('aria-label', original?.getAttribute('aria-label') || name);
      link.classList.toggle('ts-dot', !!original?.querySelector('.bd:not([hidden])'));
    }
    for (const sub of nav.querySelectorAll('.ts-sub')) {
      const over = sub.previousElementSibling;
      over.classList.toggle('ts-in', !!sub.querySelector('[aria-current]'));
      over.classList.toggle('ts-dot-in', !!sub.querySelector('.ts-dot'));
    }
    place(true);
  }
  const badges = new MutationObserver(syncSidebar);
  badges.observe(source, {subtree:true, childList:true, attributes:true, attributeFilter:['aria-current','hidden','aria-label']});
  addEventListener('hashchange', syncSidebar, { signal });
  document.addEventListener('tacit:sec', syncSidebar, { signal });
  syncSidebar();

  return () => {
    controller.abort();
    badges.disconnect();
    rows.disconnect();
    visibility.disconnect();
    contentSlide?.cancel();
    clearTimeout(timer);
    hideTip();
    tip.remove();
    sidebar.remove();
    root.removeAttribute('data-sidebar');
    root.removeAttribute('data-sidebar-motion');
  };
}

// The glyph layer (glyphs.js), drawn once the page is idle. A page works the same without it, and a failure to load it is ignored.
(() => {
  const draw = () => (window.requestIdleCallback || setTimeout)(() => import('/glyphs.js').then((g) => g.start(), () => {}));
  // The front page's field is part of its first look, so it starts as soon as the page is idle; on every other page it starts a moment after the page has loaded, so that
  // setting it up (about 140 ms on the main thread) is not spent while the page's own content is arriving.
  if (location.pathname === '/' || location.pathname === '/index.html') draw();
  else if (document.readyState === 'complete') setTimeout(draw, 800);
  else addEventListener('load', () => setTimeout(draw, 800), { once: true });
})();
