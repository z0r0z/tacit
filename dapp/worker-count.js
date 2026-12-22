// How many workers one pool of a scan may have. Each kind of scan keeps a pool of its own (memos, the tree, the bridge walk and so on) and an
// opened wallet runs several of them at once, each worker with its own copy of the curve and hash code. On a phone that is enough memory for the
// browser to end the page, so a phone, a tablet or a machine that says it has little memory gets one worker a pool: still off the page's thread.

export function smallDevice(nav = globalThis.navigator) {
  if (!nav) return false;
  if (nav.deviceMemory && nav.deviceMemory <= 4) return true;
  const ua = String(nav.userAgent || '');
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return true;
  return /Macintosh/.test(ua) && nav.maxTouchPoints > 1;      // an iPad, which says it is a Mac
}

// `max`: the most the scan can use. Two cores are left for the page and the browser.
export function workerCount(max, nav = globalThis.navigator) {
  if (smallDevice(nav)) return 1;
  return Math.min(max, Math.max(1, ((nav && nav.hardwareConcurrency) || 2) - 2));
}
