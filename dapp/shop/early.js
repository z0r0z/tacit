// Which view of the shop the address names, said on <html data-shop> before the first paint: the page is laid out for the NFTs for sale, and a link to a vault or to what happened would
// otherwise be seen to lose its figures, its tools and its cards once the code came. shop/cards-app.js keeps it true after that.
(function () {
  var p = location.hash.slice(1).split('/'), v = p[0] === 'vaults' ? 'vaults' : p[1], own = /^(habit|zombi|milady|aeon|zorgz)$/.test(p[0]);
  // (a collection with a vault has its bar over the cards, every other one nothing there)
  if (p[0] && !/^(vaults|all|cards)$/.test(p[0])) document.documentElement.setAttribute('data-shop-of', own ? 'vault' : 'none');
  if (/^(vault|vaults|activity|book)$/.test(v || '')) document.documentElement.setAttribute('data-shop', v);
  // What a vault's page is made of and reads first, asked for while the page's own code is still arriving: the very addresses shop/cards-app.js (keptVaults, readVaultActs) and shop/vault.js use.
  function get(href, read) { var l = document.createElement('link'); l.rel = read ? 'preload' : 'modulepreload'; if (read) { l.as = 'fetch'; l.crossOrigin = 'anonymous'; } l.href = href; document.head.appendChild(l); }
  var api = 'https://api.tacit.finance/shop/';
  if (v === 'vault' && own) {
    get(api + 'vaults?v=' + p[0], true); get(api + 'vault/activity?v=' + p[0], true);
    get('/shop/vault.js?cb=dbc0dfad'); get('/shop/vault-core.js?cb=19adf66c'); get('/trade/tape.js?cb=337da1f0'); get('/trade/chart.js?cb=e5459ce5');
  } else if (v === 'vaults') { get(api + 'vaults', true); get(api + 'vault/activity', true); }
  else if (own || !p[0]) get(api + 'vaults', true);
})();
