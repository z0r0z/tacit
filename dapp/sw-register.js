// Registers the service worker (dapp/sw.js) for a page that does not load chrome.js. The pages that hold keys (Starfish, Tornado) take no shared header script, and this is the one
// line they take instead: chrome.js registers the worker with the same call and the same guards, so a visitor who went straight to one of these pages gets what a visitor
// who opened any other page first already has, and a repeat visit asks the server for the page and nothing else.
//
// It imports nothing, reads nothing from the page, keeps nothing of its own and sends nothing. The worker it registers answers only versioned script and style files (their bytes
// checked against the token in the URL), a few fixed static paths, confirmed-transaction bodies and hash-verified IPFS objects; every other request, each page, each POST and each
// read to a node or a relay, goes to the network as if there were no worker. A browser with no workers, or a page that is not http(s), does nothing; an automated browser registers
// none unless a test sets window.__tacitSw.
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && !(navigator.webdriver && !window.__tacitSw)) {
  const register = () => setTimeout(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}), 1500);
  if (document.readyState === 'complete') register(); else addEventListener('load', register, { once: true });
}
