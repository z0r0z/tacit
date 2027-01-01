// Which view of the shop the address names, said on <html data-shop> before the first paint: the page is laid out for the NFTs for sale, and a link to a vault or to what happened would
// otherwise be seen to lose its figures, its tools and its cards once the code came. shop/cards-app.js keeps it true after that.
(function () {
  var p = location.hash.slice(1).split('/'), v = p[0] === 'vaults' ? 'vaults' : p[1];
  // (a collection with a vault has its bar over the cards, every other one nothing there)
  if (p[0] && !/^(vaults|all|cards)$/.test(p[0])) document.documentElement.setAttribute('data-shop-of', /^(habit|zombi|milady|aeon|zorgz)$/.test(p[0]) ? 'vault' : 'none');
  if (/^(vault|vaults|activity|book)$/.test(v || '')) document.documentElement.setAttribute('data-shop', v);
})();
