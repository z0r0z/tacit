import { mountTracker, renderDemos, renderStrip, renderResult, mountDecoder, mountLife, mountTabs, mountCommands, showSources, el } from '/taxis/ui.js?cb=f3fdafdc';
import { makeRpc, readPool, ethToWei } from '/taxis/tracker.js?cb=fe8c3213';
import { checkWatch } from '/taxis/btc-live.js?cb=2c31bae8';

// The page wires real dependencies only: the data file, the Ethereum reader (the site's wallet route) and the Bitcoin reader (the site's esplora route). What each part draws and
// how it behaves is in ui.js, tracker.js and btc-live.js, which the page's tests run without a network.
const $ = (id) => document.getElementById(id);
// the tracker still works if the data file does not load: the rule it shows is this one
const RULE = { chainId: 1, address: '0x000000000000001a8f86d612db457d7c0252a282', thresholdEth: '75', refreshSeconds: 45 };
const LIVE_EVERY_MS = 60_000;

async function loadData() {
  const r = await fetch('/taxis/demos.json', { cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`demos.json ${r.status}`);
  const d = await r.json();
  if (!d || !Array.isArray(d.demos)) throw new Error('demos.json is not what the page expects');
  return d;
}

// Ethereum: one reader for the page, made when first asked for
let rpc = null;
const readEth = (address) => async () => readPool(rpc ||= await makeRpc(), address);

// Bitcoin: the site's esplora route (carried through a forwarder like every other Bitcoin read; it never goes straight to an explorer)
let btc = null;
async function btcGet() {
  btc ||= import('/esplora-route.js?cb=ae758e02');
  const m = await btc;
  return async (path) => {
    const r = await m.esploraGet(path);
    if (!r) throw new Error('the route does not reach this page');
    return r;
  };
}

function startLive(handles, demos) {
  const running = demos.filter((d) => d.watch && d.status !== 'done' && handles[d.id]?.hasLive);
  if (!running.length) return;
  const pass = async () => {
    if (document.hidden) return;
    let get;
    try { get = await btcGet(); } catch { for (const d of running) handles[d.id].setLiveDown(); return; }
    for (const d of running) {
      try { handles[d.id].setLive(await checkWatch(get, d.watch)); } catch { handles[d.id].setLiveDown(); }
    }
  };
  pass();
  setInterval(pass, LIVE_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pass(); });
}

function main() {
  mountTabs($('lab-tabs').parentElement);
  mountCommands({ root: $('cmds') });
  mountDecoder({ root: document });
  showSources(document);
  if (location.hash === '#lab' || /^#(decode|life|compare|verify)$/.test(location.hash)) $(`t-${location.hash.slice(1)}`)?.click();

  const dataP = loadData().catch((e) => ({ error: e }));
  dataP.then((data) => {
    const rule = { ...RULE, ...(data.tracker || {}) };
    const threshold = ethToWei(rule.thresholdEth) ?? ethToWei(RULE.thresholdEth);
    const tn = $('tk-name'); if (tn && rule.name) tn.textContent = rule.name;
    // once the lock is spent the data file carries its result: the panel then reports where the pool stands now
    const res = rule.result, spent = res?.status === 'done' && Array.isArray(res.steps) && res.steps.length > 0;
    const opened = spent ? { text: res.statusText || 'Opened', line: res.line || 'The lock has opened.' } : null;
    const t = mountTracker({ root: $('tk'), threshold, thresholdText: rule.thresholdEth, every: Math.max(20, Math.min(300, Number(rule.refreshSeconds) || 45)), read: readEth(rule.address), opened });
    t.start();
    if (data.error) {
      const why = el(document, 'p', { class: 'mute' }, 'The demo list could not be loaded just now. It is one file, ', el(document, 'a', { href: '/taxis/demos.json' }, 'demos.json'), '; reload to try again.');
      $('demo-list').replaceChildren(el(document, 'div', { class: 'panel' }, why));
      $('life').replaceChildren(el(document, 'p', { class: 'mute' }, 'The run data could not be loaded just now; reload to try again.'));
      return;
    }
    renderResult(document, $('tk-result'), rule.result, data.links);
    const handles = renderDemos($('demo-list'), data);
    renderStrip($('strip'), data);
    mountLife({ root: $('life'), runs: data.life?.runs });
    startLive(handles, data.demos);
  });
}
main();
