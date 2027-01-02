// A press on a button of the form before the page's script (app.js) is there to answer it: kept here, and pressed by app.js once it is, which ends this with null.
// (Sign in is kept by /side-early.js, as on every page.)
// Written by the build into the page's one inline script (the `pinned` mark of its head block, build/chrome.mjs), so nothing is fetched for it.
addEventListener('click', (e) => {
  const b = e.target.closest('#farm-host button');
  if (b && window.early !== null) window.early = b;
});
