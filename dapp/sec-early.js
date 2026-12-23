// A page that is a section's view only when its address says so (Govern is the menu's page, and $TAC's Vote tab at /govern/?in=tac) carries the
// section's head already, hidden, and its own heading shown. Which of the two is on show has to be settled before the first paint, or the page
// jumps when chrome.js settles it: this says it, from the address alone, as chrome.js will (its at()). Loaded in the page's <head>, not deferred.
(function () {
  try {
    if (/^\/govern\/(?:index\.html)?$/.test(location.pathname) && new URLSearchParams(location.search).get('in') === 'tac') document.documentElement.setAttribute('data-sec', 'tac/vote');
  } catch (e) { }
})();
