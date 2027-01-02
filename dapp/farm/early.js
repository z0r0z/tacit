// A press on Sign in or on a button of the form before the page's script (app.js) is there to answer it: kept here, and pressed by app.js once it is, which ends this with null.
// Written by the build into the page's one inline script (the `pinned` mark of its head block, build/chrome.mjs), so nothing is fetched for it.
addEventListener('click', (e) => {
  const b = e.target.closest('#wallet-chip, #farm-host button');
  if (b && window.early !== null) window.early = b;
});
