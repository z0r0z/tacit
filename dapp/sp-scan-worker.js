// A worker of the silent-payment scan (tacit.js makeSpScreener): handed the scan keys and spend public keys once (neither can spend), then index entries in batches;
// answers with the positions of the entries that look like a payment. The page matches those again before it records anything.
import { makeSpScreen } from './sp-fast.js';

let screen = null;
self.onmessage = ({ data }) => {
  if (data.keys) { screen = makeSpScreen(data.keys); return; }
  const hits = [];
  (data.entries || []).forEach((e, i) => { try { if (screen(e)) hits.push(i); } catch { /* an entry that cannot be read is not a payment */ } });
  self.postMessage({ id: data.id, hits });
};
