// The side menu's place on a wide screen, said before the first paint. chrome.js draws the menu a moment after the page: until then the page stood at the
// window's edge under the top bar's links, and jumped right (and, on a page with no button in its header, up) when the menu came. This names the width the
// menu will have, the reader's own (chrome.js keeps it), on <html data-room>; chrome.css keeps that room and lays the header out as the menu leaves it, and
// the menu's own sheet takes over once it is there (<html data-sidebar>). (Not data-side: the vault names its two sides that way.)
// Loaded in the page's <head>, not deferred: build/chrome.mjs stamps it into every page that wears the header and does not say it some other way (the front
// page and the pages made from it say it in front-route.js; /rewards/ keeps the place with a line of its own).
(function () {
  var d = document.documentElement, rail = false;
  try {
    if (!window.matchMedia('(min-width: 960px)').matches) return;
    try { rail = localStorage.getItem('tacit-sidebar') === 'icon'; } catch (e) { }
    d.setAttribute('data-room', rail ? 'icon' : 'expanded');
    // the menu never came (its script or its sheet did not load): the top bar's links come back
    var letGo = function () { setTimeout(function () { if (!d.hasAttribute('data-sidebar')) d.removeAttribute('data-room'); }, 5000); };
    if (document.readyState === 'complete') letGo(); else window.addEventListener('load', letGo, { once: true });
  } catch (e) { }
})();
