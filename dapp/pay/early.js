// Pay opens on ETH, which has an address of its own, and links made while the two were one page go on there too. The address alone settles it, so it is settled in
// the page's <head>, before this page loads its modules or is drawn. Not deferred. `payElsewhere(hash)` is the same rule for a hash the open page is given.
(function () {
  function go(to) { document.documentElement.style.display = 'none'; location.replace(to); return true; }
  window.payElsewhere = function (h) {
    if (/^#(btc|tac)([&/]|$)/.test(h)) return false;
    var eth = /^#eth(?:\/(.*))?$/.exec(h);
    if (eth) return go('/pay/eth/' + (eth[1] ? '#' + eth[1] : ''));
    var words = h.slice(1).split(/[&,]/).filter(function (w) { return w && w.indexOf('=') < 0; });
    if (!/(^#|&)(gift|proof|pay|chain|tab)=/.test(h) && !words.some(function (w) { return /^(deposit|send|withdraw|receive|link|ethereum|base|robinhood)$/i.test(w); })) return false;
    return go('/pay/eth/' + h);
  };
  window.payLeaving = window.payElsewhere(location.hash) || (!location.hash.slice(1) && !location.search && go('/pay/eth/'));
})();
