(() => {
  for (const m of document.querySelectorAll('.sm, .sn-earn')) {
    let closeTimer;
    const shut = () => { clearTimeout(closeTimer); m.open = false; };
    if (m.classList.contains('sn-earn')) {
      m.addEventListener('pointerenter', e => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(closeTimer);
        for (const other of document.querySelectorAll('.sn-earn[open]')) {
          if (other !== m) other.open = false;
        }
        m.open = true;
      });
      m.addEventListener('pointerleave', e => {
        if (e.pointerType !== 'mouse') return;
        closeTimer = setTimeout(() => {
          if (!m.querySelector(':focus-visible')) shut();
        }, 150);
      });
      m.querySelector('summary').addEventListener('click', e => {
        if (e.pointerType === 'mouse' && m.open) {
          e.preventDefault();
          if (m.classList.contains('sn-pay')) m.querySelector('a').click();
        }
      });
    }
    document.addEventListener('click', (e) => { if (m.open && !m.contains(e.target)) shut(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && m.open) { shut(); m.querySelector('summary').focus(); } });
    m.addEventListener('focusout', (e) => { if (e.relatedTarget && !m.contains(e.relatedTarget)) shut(); });
    m.addEventListener('click', (e) => { if (e.target.closest('a')) shut(); });
  }
})();

(() => {
  const m = document.querySelector('.sm');
  if (!m) return;
  const OUT = 'tacit-crossout-bridge-v1:mainnet:', IN = 'tacit-burndep-bridge-v1:mainnet:';
  // the dot goes on the Bridge section's entry in the header (the menu's More where a page has no such entry); a menu that still lists /bridge/ also says the count there
  const link = m.querySelector('.sm-p a[href="/bridge/"]'), summary = document.querySelector('.sn > a[href="/#/chains"]') || m.querySelector('summary');
  if (!summary) return;
  const mark = () => { const d = document.createElement('i'); d.className = 'bd'; d.setAttribute('aria-hidden', 'true'); d.hidden = true; return d; };
  const dot = mark(), tag = document.createElement('span');
  tag.style.cssText = 'margin-left:auto;font-size:12px;color:var(--orange,#c2410c)';
  tag.hidden = true;
  summary.append(dot);
  if (link) link.append(tag);
  const label = summary.getAttribute('aria-label') || summary.getAttribute('title') || 'More pages';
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
    "tac": ["$TAC", "Everything TAC in one place: its price, buying and selling, shielding, staking, bridging and your notes.", [
      ["price", "Price", "/trade/tac/", "TAC's price and chart, and where it trades: Ethereum pools and the Bitcoin order book."],
      ["shield", "Shield", "/#/tac/shield", "Make your TAC private, or take it back out. ↕ flips to unshield."],
      ["stake", "Stake", "/tac/?v=stake&in=tac#private", "Stake TAC on the Tacit chain: it earns a share of every payment, with no lock."],
      ["bridge", "Bridge", "/#/tac/bridge", "TAC between Bitcoin and Ethereum, either way, with the steps, fee and time up front."],
      ["fast", "Fast bridge", "/fast/?in=tac", "TAC from Bitcoin in minutes, paid out by a provider for a fee; or be a provider."],
      ["notes", "Manage", "/tac/?v=notes&in=tac#bridge", "Your TAC notes on Bitcoin: merge, split, bridge them all; and everything getting ready or on the way."],
      ["vote", "Vote", "/govern/?in=tac", "Vote on proposals with your TAC, from Bitcoin, Ethereum or the Tacit chain. A vote moves nothing."]]],
    "defi": ["Earn", "", [
      ["farm", "Farm", "/farm/", "Deposit ETH into a liquidity pool and earn TAC."],
      ["stake", "Stake", "/tac/?v=stake#private", "Stake TAC to earn a share of payment fees on the Tacit chain. Unstake anytime."]]],
    "payments": ["Pay", "Send to anyone, ask to be paid, or leave TAC for someone with no wallet yet.", [
      ["send", "Send", "/#/payments/send", ""],
      ["request", "Request", "/#/payments/request", ""],
      ["links", "Send via link", "/tac/?v=links#pool/send", ""]]],
    "chains": ["Bridge", "Move money between Bitcoin and Ethereum.", [
      ["overview", "Overview", "/#/chains/overview", "Pick what you have and where it should go. Each route shows its time and fee."],
      ["bridge", "Bitcoin ⇄ Ethereum", "/#/chains/bridge", "TAC, tETH, cBTC, cUSD or USDT between the chains, both ways, with no provider fee. TAC and tETH from Bitcoin can also go fast."],
      ["btc", "BTC ⇄ ETH swap", "/btc/", "Swap Bitcoin for ETH or back, with a provider. Your ETH arrives private."],
      ["notes", "Bitcoin notes", "/tac/?v=notes#bridge", "Your TAC on Bitcoin, note by note: bring it over, merge or split it, or follow notes still moving."],
      ["fast", "Fast TAC", "/fast/", "TAC from Bitcoin in minutes, through a provider, for a quoted fee.", "bridge"],
      ["providers", "Providers", "/providers/", "Everyone who swaps across the chains for a fee: each pair’s providers, their fees and room, and how to run one."]]],
    "borrow": ["Borrow", "Borrow without selling your BTC or TAC.", [
      ["btc", "Against BTC", "/vault/#btc", "Lock BTC (you keep the key), mint cBTC, borrow cUSD."],
      ["tac", "Against TAC", "/vault/", "Keep your TAC, borrow TACD or TACE. No interest; one fee when you borrow."]]],
    "rewards": ["Rewards", "Your airdrop, your points and the leaderboard.", []]
  };
  // the More page's line for each page of the menu
  const ABOUT = { '/request': 'Ask someone to pay you', '/link': 'Create a claim link for shielded TAC on Bitcoin', '/farm/': 'Farm or stake TAC', '/#/chains': 'between Bitcoin and Ethereum: bridge TAC and more, swap BTC and ETH', '/vault/': 'against BTC or TAC', '/rewards/': 'airdrop, points, leaderboard',
    '/assets/': 'TAC, tETH, cBTC, cUSD and how each is backed', '/tac/': 'the Tacit chain: how it works, what it rests on', '/trade/tac/?src=menu': 'TAC: price, buy and sell, shield, stake, bridge', '/pay/': 'BTC, TAC and ETH paid privately from one key', '/bridge/': 'every way between Bitcoin and Ethereum', '/btc/': 'swap Bitcoin and ETH directly, either way',
    '/etch/': 'issue your own asset', '/shop/': 'addresses that start with zeros, for TAC', '/prove/': 'run a prover, send waiting settles', '/tasks/': 'small jobs paid in TAC', '/face/': 'buy TAC: the biggest buyer wins the address', '/praxis/': 'help build the key for smart contracts on Bitcoin', '/govern/': 'TAC holders signal on proposals, voting from Bitcoin or Ethereum', '/crowd/': 'everyone building and backing Tacit' };
  // the mock-up's addresses for what is a page, a sheet or another address here
  const ELSE = {
    '#/defi': '/swap', '#/defi/swap': '/swap',
    '#/payments': '/send', '#/payments/send': '/send',
    '#/payments/request': '/request', '#/payments/links': '/link',
    '#/portfolio': '/#portfolio', '#/defi/earn': '/#card=earn', '#/borrow': '/vault/', '#/borrow/btc': '/vault/#btc', '#/borrow/tac': '/vault/', '#/rewards': '/rewards/', '#/more': '/#/menu', '#/activity': '/#activity',
    '#/account': '/#wallet', '#/account/wallet': '/#wallet', '#/account/addresses': '/#bitcoin/receive', '#/account/proofs': '/#prove-self' };
  const TAC_VIEW = { links: 'payments', stake: 'defi', notes: 'chains' };
  // Staking, the fast bridge and the notes are each one page in two sections: DeFi's or Chains' as it always was, and TAC's when its address says so
  // (?in=tac, which TAC's own tabs carry), so the head over the page is the section the holder came through. Govern is the menu's page as it
  // always was, and TAC's Vote tab by the same mark: opened from the menu it has no section over it.
  const inTac = (view) => new URLSearchParams(location.search).get('in') === 'tac' && SEC.tac[2].some((v) => v[0] === view);
  const HREF = { portfolio: '/#portfolio', payments: '/send', defi: '/farm/', tac: '/trade/tac/?src=menu', chains: '/#/chains', borrow: '/vault/', rewards: '/rewards/', menu: '/#/menu' };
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
    if (p.startsWith('/btc/')) return ['chains', 'btc'];
    if (p.startsWith('/providers/')) return ['chains', 'providers'];
    if (p.startsWith('/govern/')) return inTac('vote') ? ['tac', 'vote'] : null;
    if (h === '#pools') whole = true; else if (h === '#btc') whole = false;      // (the page takes #pools off the address once it has shown them: they stay the whole page's until a side is asked for)
    if (p.startsWith('/vault/')) return whole ? null : ['borrow', h === '#btc' ? 'btc' : 'tac'];      // where TACD sells (linked from other pages) is the whole page's: the view of TAC's side leaves it out
    if (p.startsWith('/rewards/')) return ['rewards', ''];
    return null;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const forward = target => {
    const next = new URL(target, location.origin);
    const fixed = new Set(next.searchParams.keys());
    for (const [key, value] of new URLSearchParams(location.search)) {
      if (!fixed.has(key)) next.searchParams.append(key, value);
    }
    location.replace(next.href);
  };
  const home = (a, nav) => {
    // TAC's page cut to a view reads its form from the address's part after #: one that came without it (a bookmark of the address the page had
    // rewritten, back or forward to it) gets the view's own, before the page reads it. Only on arriving: the page's own changes of address are its own.
    if (nav && a && !front() && !location.hash && /^\/tac\/?$/.test(location.pathname)) {
      const own = new URL(SEC[a[0]][2].find((v) => v[0] === a[1])[2], location.href).hash;
      if (own) history.replaceState(history.state, '', location.pathname + location.search + own);
    }
    if (!a || a[0] === 'menu' || !front()) return true;
    const href = SEC[a[0]][2].find((v) => v[0] === a[1])[2], u = new URL(href, location.href), v = u.searchParams.get('v');
    if (u.pathname !== '/' || (v && new URLSearchParams(location.search).get('v') !== v)) { forward(href); return false; }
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
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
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
    const alias = front() && ELSE[location.hash.replace(/\/$/, '')];
    if (alias) return forward(alias);
    const a = at();
    if (!home(a, nav)) return;
    if (!/^\/(shield|swap|cross|send|link|request)\/?$/.test(location.pathname)) {
      const href = a?.[0] === 'defi' ? SEC.defi[2].find(([id]) => id === a[1])?.[2] : null;
      document.querySelector('.sn-earn summary')?.classList.toggle('here', !!href);
      for (const link of document.querySelectorAll('.sn-earn:not(.sn-pay) a')) {
        if (link.getAttribute('href') === href) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    }
    const key = a ? a.join('/') : '';
    if (key === shown) return;
    shown = key;
    if (!first && a && scrollY > 0) scrollTo(0, 0);      // another view starts at its head
    const root = document.documentElement;
    if (a) root.dataset.sec = key; else delete root.dataset.sec;
    document.dispatchEvent(new CustomEvent('tacit:sec', { detail: key }));
    folds(key);
    // the section's entry, in the header and in the bar; a page that is not a view of one keeps what the build marked
    if (a || document.querySelector('.sn > a[data-sec-on], .bn a[data-sec-on]')) for (const l of document.querySelectorAll('.sn > a, .bn a')) {
      // (a section the phone's bar has no room for is reached through More there, so More is its entry in the bar)
      const mine = a ? HREF[a[0] === 'menu' ? 'menu' : a[0]] : '', href = l.getAttribute('href');
      const on = !!a && (href === mine || (href === HREF.menu && !!l.closest('.bn') && !document.querySelector(`.bn a[href="${mine}"]`)));
      if (on) { l.setAttribute('aria-current', 'page'); l.dataset.secOn = '1'; } else if (l.dataset.secOn) { l.removeAttribute('aria-current'); delete l.dataset.secOn; }
    }
    // a page that is in two sections was marked by the build as its first: come through the other, that mark goes (the header's, the menu's, and
    // the bar's More when the section it is in now has a place in the bar)
    if (a && a[0] !== 'menu') {
      const mine = HREF[a[0]], secs = new Set(Object.values(HREF)), inBar = !!document.querySelector(`.bn a[href="${mine}"]`);
      for (const l of document.querySelectorAll('.sn > a[aria-current], .bn a[aria-current], .sm-p a.pr[aria-current]')) {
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
      const rest = [...document.querySelectorAll('.sm-p a:not(.pr)')].map((l) => row(l.getAttribute('href'), [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(), ABOUT[l.getAttribute('href')] || ''));      // the name, not a count appended to it
      // the sections a phone's bar has no room for come first: the menu's own first entries (.pr), which the build makes from the same list as the bar
      const over = [...document.querySelectorAll('.sm-p a.pr')].map((l) => row(l.getAttribute('href'), l.textContent.trim(), ABOUT[l.getAttribute('href')] || ''));
      head.innerHTML = `<h1 tabindex="-1">More</h1><ul class="sh-more">${over.join('')}${rest.join('')}</ul>`;
      head.dataset.of = 'menu';
    } else {
      // a view with a fifth entry has no tab of its own (/fast/ is a way of the bridge): it lights the tab it names
      const [name, line, views] = SEC[a[0]], active = views.find((v) => v[0] === a[1]), earn = a[0] === 'defi', note = earn ? '' : active?.[3] || '', lit = active?.[4] || a[1], tabs = views.filter((v) => !v[4]);
      if (head.dataset.of === a[0] && head.isConnected) {
        // another view of the same section, in the same document (or the head the build stamped): the head stays, so the tab pressed keeps focus
        // and nothing under it moves; only what differs changes
        for (const l of head.querySelectorAll('.sh-t a')) { if (l.dataset.v === lit) l.setAttribute('aria-current', 'page'); else l.removeAttribute('aria-current'); }
        place(!first); slid = true;
        if (pressed && !head.contains(document.activeElement)) head.querySelector('.sh-t a[aria-current="page"]')?.focus({ preventScroll: true });      // the page it opened took focus for its own heading: the tab pressed keeps it
        const n = head.querySelector('.sh-n');
        if (n && n.textContent !== note) { n.textContent = note; if (!first && !calm()) n.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease' }); }
      } else {
        // (the vault's two views are its two sides: a tab marked data-side is turned by the page's own switch, vault/app.js, with no reload)
        head.innerHTML = `<h1 tabindex="-1">${esc(earn ? active[1] : name)}</h1><p>${esc(earn ? active[3] : line)}</p>${tabs.length > 1 ? `<nav class="sh-t" aria-label="${esc(name)}"><i class="sh-i" aria-hidden="true"></i>${tabs.map(([k, label, href]) => `<a href="${esc(href)}" data-v="${k}"${a[0] === 'borrow' ? ` data-side="${k}"` : ''}${k === lit ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>` : ''}${!earn && views.length ? `<p class="sh-n">${esc(note)}</p>` : ''}`;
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
})();

// The glyph layer (glyphs.js), drawn once the page is idle. A page works the same without it, and a failure to load it is ignored.
(() => {
  const draw = () => (window.requestIdleCallback || setTimeout)(() => import('/glyphs.js').then((g) => g.start(), () => {}));
  // The front page's field is part of its first look, so it starts as soon as the page is idle; on every other page it starts a moment after the page has loaded, so that
  // setting it up (about 140 ms on the main thread) is not spent while the page's own content is arriving.
  if (location.pathname === '/' || location.pathname === '/index.html') draw();
  else if (document.readyState === 'complete') setTimeout(draw, 800);
  else addEventListener('load', () => setTimeout(draw, 800), { once: true });
})();
