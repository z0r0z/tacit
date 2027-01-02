(function () {
  // the sheets the first paint does not wait for are asked for as print ones (index.html): each is the screen's as soon as it is here
  // Sign in, pressed before the page's module could answer: the button says so, and is answered when it is here (front/main.js)
  document.addEventListener('click', function (e) {
    var w = e.target.closest && e.target.closest('#wallet');
    if (w && !w.onclick) { window.__walletAsk = 1; document.getElementById('wallet-label').textContent = 'Opening…'; }
  }, true);
  // (the front page's own, #page-css, once something is painted: the styles in the page are the part of it that the plain page shows. `whole`: it is in already, see below)
  var whole = false;
  document.addEventListener('load', function (e) {
    var l = e.target, on = function () { if (l) l.media = 'all'; l = null; };
    if (!l || l.tagName !== 'LINK' || l.rel !== 'stylesheet' || l.media !== 'print') return;
    if (l.id !== 'page-css') return on();
    if (whole) return;
    try { new PerformanceObserver(function () { setTimeout(on, 0); }).observe({ type: 'paint', buffered: true }); } catch (err) { }
    setTimeout(on, 1000);      // a tab in the background paints nothing
  }, true);
  // the sidebar left as its narrow rail (chrome.js keeps it so): said before the first paint, for a page that keeps the sidebar's room until it is drawn (spx/spx.css)
  var rail = false;
  try { if (localStorage.getItem('tacit-sidebar') === 'icon') { rail = true; document.documentElement.dataset.rail = 'icon'; } } catch (e) {}
  // and the side menu's place on a wide screen, kept from the first paint as /side-early.js keeps it on every other page (chrome.css draws it). Only where the
  // side menu is certain: a page made from the front page, and the front page's own views (/#portfolio, /#/menu and the other sections), which jumped right
  // when the menu came. The front page itself wears the top menu at its top, and an address that opens a sheet over it (/#tac) is still the front page.
  try {
    if ((window.location.pathname !== '/' || /^#(?:portfolio$|\/)/.test(window.location.hash)) && window.matchMedia('(min-width: 960px)').matches) {
      var top = document.documentElement;
      top.setAttribute('data-room', rail ? 'icon' : 'expanded');
      var letGo = function () { setTimeout(function () { if (!top.hasAttribute('data-sidebar')) top.removeAttribute('data-room'); }, 5000); };
      if (document.readyState === 'complete') letGo(); else window.addEventListener('load', letGo, { once: true });
    }
  } catch (e) {}
  var CLASSIC = '/classic.html';
  var TABS = ['wallet', 'holdings', 'transfer', 'discover', 'market', 'pool', 'farms', 'etch', 'factory', 'drops', 'claim',
    'about', 'mixer', 'confidential-pool', 'otc', 'cdp', 'csend', 'cswap', 'earn', 'points'];
  var PAGES = ['sats', 'secret-sats', 'ceremony', 'tacit-v1', 'tac', 'trade', 'trade/tac', 'teth', 'cbtc', 'vault', 'pay', 'stats', 'weld/keeper', 'pay/eth', 'swap', 'assets', 'rewards', 'bridge', 'discord', 'farm', 'spx', 'pepe', 'bold', 'tac/tide',
    'govern', 'gov', 'etch', 'nodes', 'fast', 'btc', 'help', 'build', 'shop', 'vanity', 'face', 'tasks', 'relay', 'splitter', 'recover', 'prove', 'chain', 'praxis', 'praxis/signet', 'starfish', 'starfish/docs', 'starfish/wallet', 'starfish/app', 'tornado', 'zombi', 'docs/btc', 'docs/chain'];
  var CLASSIC_HASH = /^#(?:(?:tab|recv|claim|dclaim|gate|tacit-invoice|amm)=|amm-?ceremony$)/;
  var CLASSIC_QUERY = ['ceremony', 'coordinator', 'amm', 'ammceremony'];
  var VIEWS = ['lock', 'borrow', 'farm', 'leaderboard', 'bitcoin', 'private', 'device', 'buy', 'sell', 'activity', 'asset', 'airdrop'];
  var away = function (to) { window.__tacitAway = true; window.location.replace(to); };
  try {
    var loc = window.location, path = loc.pathname, q = loc.search, h = loc.hash;
    // /swap/ is this page made for the swap (build/build.mjs swapPage): what its address names is read here as the front page's own swap link.
    // #earn is the public farm, #bitcoin a swap between tETH and TAC on Bitcoin, #pool that pair's pool there.
    var el = document.documentElement, swapEntry = !!(el && el.getAttribute && el.getAttribute('data-entry') === 'swap');
    if (swapEntry) {
      if (h === '#earn') return away('/' + q + '#farm/public');
      var sq = new URLSearchParams(q);
      if (h === '#bitcoin' || h === '#pool') { sq.set('from', sq.get('from') || 'tETH'); sq.set('to', sq.get('to') || 'TAC'); sq.set('from-at', 'btc'); sq.set('to-at', 'btc'); if (h === '#pool') sq.set('pool', '1'); }
      q = sq.toString(); q = q ? '?' + q : ''; h = '#card=swap';
    }
    var pay = /^\/to\/([^/]+)(?:\/([^/]+))?\/?$/i.exec(path);
    if (pay) {
      var pq = new URLSearchParams(q), amt = pay[2] || pq.get('amt') || '', note = Array.from((pq.get('for') || '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')).slice(0, 80).join('');
      return away('/tac/#to=' + encodeURIComponent(decodeURIComponent(pay[1]).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').toLowerCase()) + (/^\d{1,12}(\.\d{1,8})?$/.test(amt) ? '&amt=' + amt : '')
        + (note ? '&for=' + encodeURIComponent(note) : ''));
    }
    var seg = ((path.match(/^\/([a-z0-9-]+(?:\/[a-z0-9-]+)?)\/?$/i) || [])[1] || '').toLowerCase();
    if (seg === 'airdrop' && !h) return away('/rewards/' + q);
    if (seg === 'trade') return away('/trade/tac/' + q + h);
    if (seg === 'trade/teth') return away('/teth/' + q + h);
    if (seg === 'trade/cbtc') return away('/cbtc/' + q + h);
    if (seg === 'weld/stats') return away('/stats/' + q + h);
    if (seg === 'mine') return away('/prove/' + q + h);
    if (seg === 'vault/tac') return away('/vault/' + q + h);
    if (seg === 'vault/btc') return away('/vault/' + q + (h && h !== '#' ? h : '#btc'));
    if (PAGES.indexOf(seg) !== -1 && !/\/$/.test(path) && !swapEntry) return away('/' + seg + '/' + q + h);
    if (seg === 'classic') return away(CLASSIC + q + h);
    if (seg === 'tac' || seg === 'tac/tide' || seg === 'spx' || seg === 'pepe' || seg === 'bold') return;
    if (TABS.indexOf(seg) !== -1) {
      if (h) return away(CLASSIC + q + h);
      var qs = new URLSearchParams(q), aid = qs.get('aid') || '', lane = qs.get('lane') || '', tab = '#tab=' + seg;
      qs.delete('aid'); qs.delete('lane');
      if (/^[0-9a-f]{64}$/i.test(aid)) tab += '&aid=' + aid.toLowerCase() + (lane === 'btc' || lane === 'eth' ? '&lane=' + lane : '');
      var rest = qs.toString();
      return away(CLASSIC + (rest ? '?' + rest : '') + tab);
    }
    var params = new URLSearchParams(q);
    if (CLASSIC_HASH.test(h) || CLASSIC_QUERY.some(function (k) { return params.has(k); })) return away(CLASSIC + q + h);
    if (/(^#|&)(gift|proof|pay)=/.test(h)) return away((/^#(btc|tac)&/i.test(h) ? '/pay/' : '/pay/eth/') + h);
    var parts = path.toLowerCase().replace(/^\/+|\/+$/g, '').split('/');
    var view = VIEWS.indexOf(parts[0]) !== -1 && parts.every(function (x) { return /^[a-z0-9-]+$/.test(x); });
    var front = '/' + q + (view && !h ? '#' + parts.join('/') : h);
    // the front page is cross-origin isolated (threaded proving) only when served at '/': from any other path it loads '/' itself
    if (path !== '/' && window.crossOriginIsolated === false) return away(front);
    if (path !== '/') window.history.replaceState(null, '', front);
    // The card on the plain address opens on Deposit (Starfish and the Tide Pool), which is taller than the card's skeleton: the height is held from the first
    // paint, so nothing under the card moves when it is drawn. The page's module lets it go once the card is drawn, or if it opens on something else.
    // New Bitcoin and ETH swaps wait for Tacit V2 (swap/atomic.js PAUSED), so the card no longer opens on that swap for a newcomer (front/main.js hxPromoStart);
    // only a test of the live lane, which sets __TACIT_PAIR_SWAPS__, still sees it and its held height.
    try {
      if (loc.pathname === '/' && !loc.hash && !/[?&](from|to|private)=/.test(loc.search)) {
        var card = JSON.parse(window.localStorage.getItem('tacit-hx-card-v1') || 'null');
        if (window.__TACIT_PAIR_SWAPS__ === 'on' && !window.localStorage.getItem('tacit-hx-promo-off-v1')) {
          if (!card || ['bridge', 'send', 'earn', 'borrow', 'private'].indexOf(card.tab) === -1) document.documentElement.setAttribute('data-hx-first', 'lane');
        // the card opens on Deposit unless it was left elsewhere, or on the V1 pool's shield this visit
        } else if ((!card || card.tab === 'starfish' || (card.tab === 'swap' && card.flow === 'shield')) && window.sessionStorage.getItem('tacit-hx-v1') !== '1') {
          document.documentElement.setAttribute('data-hx-first', 'starfish');
        }
      }
    } catch (e) { }
    // /swap/ on its plain address has its card in the page, as a visitor with nothing remembered finds it (build/swap-first.html): shown from the first paint to whoever the card
    // will open on that pair for, with no amount kept from before a reload. Anyone else sees the stand-in until their own card is drawn.
    try {
      if (swapEntry && !q) {
        var was = JSON.parse(window.localStorage.getItem('tacit-hx-card-v1') || 'null'), typed = JSON.parse(window.sessionStorage.getItem('tacit-hx-amt-v1') || 'null');
        if ((!was || !was.swq || was.swq === 'to=USDC') && !(typed && typed.amt)) document.documentElement.setAttribute('data-hx-first', 'swap');
      }
    } catch (e) { }
    // A link into the Earn card: its farms and figures arrive after the first paint, so on a phone the card is held tall enough that nothing under it is on screen
    // to be pushed down. The first touch or key lets it go.
    if (loc.pathname === '/' && /^#card=earn(:|&|$)/.test(loc.hash)) {
      var root = document.documentElement, free = function () { if (root.getAttribute('data-hx-first') === 'earn') root.removeAttribute('data-hx-first'); };
      root.setAttribute('data-hx-first', 'earn');
      ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, free, { once: true, capture: true }); });
    }
    // the front page keeps its card shut behind its buttons; a link to the card, or with a swap in it, opens it before the first paint
    if (loc.pathname === '/' && (/^#(?:card=|(?:shield|earn)\/)/.test(loc.hash) || /[?&](?:from|to|private|amt|amount)=/.test(loc.search) || (!loc.hash && history.state && history.state.hx))) document.documentElement.classList.add('hx-on');
    // A section's view of this page (/#/tac/bridge) is named before the first paint, so the landing is never drawn under it: as chrome.js names it, which reads the address again
    // and has the last word. What is under the header waits for the section's head (index.html, data-sec-wait). A view that is a page of its own is left to chrome.js, which goes there.
    var VIEWS_HERE = { payments: ['send', 'request'], defi: ['swap'], chains: ['overview', 'bridge'], tac: ['', 'bridge'] };
    var sv = loc.pathname === '/' && /^#\/(payments|defi|chains|tac)(?:\/([a-z]+))?$/.exec(loc.hash), named = sv ? sv[2] || VIEWS_HERE[sv[1]][0] : '';
    if (named && VIEWS_HERE[sv[1]].indexOf(named) !== -1) { document.documentElement.setAttribute('data-sec', sv[1] + '/' + named); document.documentElement.setAttribute('data-sec-wait', ''); }
    // any address but the plain one shows more than the styles in the page dress (a view of the app, the card open, a sheet): its first paint waits for the whole sheet
    if (loc.pathname === '/' && (loc.hash.length > 1 || document.documentElement.classList.contains('hx-on')) && document.querySelector && document.write) {
      var sheet = document.querySelector('link[rel="preload"][href^="/front/page.css"]');      // only the front page has it: the pages made from it carry the sheet whole
      if (sheet) { whole = true; document.write('<link rel="stylesheet" href="' + sheet.getAttribute('href') + '">'); }
    }
    // at its top the front page wears the top menu; scrolled, the side one (front/menu.js). Not on the app's own views, which are links with a hash
    if (loc.pathname === '/' && (!loc.hash || loc.hash === '#' || /^#(?:card=|(?:shield|earn)\/)/.test(loc.hash))) document.documentElement.setAttribute('data-menu', 'top');
    // its buttons open it at once, whatever has loaded; the page's module takes up what was asked when it is there
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('.hero-go [data-hx]');
      if (b) { window.__hxAsk = b.getAttribute('data-hx'); document.documentElement.classList.add('hx-on'); }
      else if (window.__hxAsk && e.target.closest && e.target.closest('#hero-x')) { window.__hxAsk = null; document.documentElement.classList.remove('hx-on'); }      // shut again before the module was here
    }, true);
    // a link that opens a sheet: the sheets' code is asked for now, beside the page's module, not once the module reaches the link (an amount handed to a Tide Pool page, #enter=, opens none)
    if (window.location.hash.length > 1 && !/^#enter=/.test(window.location.hash)) {
      var pre = document.createElement('link');
      pre.rel = 'modulepreload'; pre.href = '/front/sheets.js?cb=58c6b795';
      document.head.appendChild(pre);
      // and a link to TAC's page (its card, the bridge, a claim) the TAC page's code too
      if (/^#(?:tac|bridge)(?:\/|$)|^#tacclaim=/.test(window.location.hash)) {
        var tac = document.createElement('link');
        tac.rel = 'modulepreload'; tac.href = '/front/tac.js?cb=ee7a3f62';
        document.head.appendChild(tac);
      }
    }
    // and a link to the swap card the card's code, whose links wait in the page's #warm template until something reaches for it (front/main.js swcWarm)
    if (/^#(?:card=(?:swap|shield)|shield\/|\/defi\/swap)/.test(loc.hash) || /[?&](?:from|to|private|amt|amount)=/.test(loc.search)) {
      var warm = document.getElementById('warm');
      if (warm && warm.content) document.head.appendChild(warm.content);
    }
  } catch (e) { }
})();
