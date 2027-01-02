import { renderDemos, mountPool, mountDecoder, mountLife, mountTabs, mountDeep, mountLanding, mountCommands, mountQuickstart, showSources, el } from '/taxis/ui.js?cb=d236ae6e';
import { mountTxbtc } from '/taxis/txbtc.js?cb=d5c8b13c';
import { makeRpc, makeBtc, readPool } from '/taxis/tracker.js?cb=29bdf8af';

// The page wires real dependencies only: the data file and the Ethereum reader (the site's wallet route). What each part draws and how it behaves is in ui.js and
// tracker.js, which the page's tests run without a network.
const $ = (id) => document.getElementById(id);
// the pool line still reads the right account if the data file's own entry is missing or malformed
const RULE = { chainId: 1, address: '0x000000000000001a8f86d612db457d7c0252a282', refreshSeconds: 45 };

async function loadData() {
  const r = await fetch('/taxis/demos.json', { cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`demos.json ${r.status}`);
  const d = await r.json();
  if (!d || !Array.isArray(d.demos)) throw new Error('demos.json is not what the page expects');
  return d;
}

// Ethereum: one reader for the page, made when first asked for
let rpc = null, btc = null;
const eth = async () => (rpc ||= await makeRpc());
const bitcoin = async () => (btc ||= await makeBtc());
// the site's curve and hash library, loaded only when a redeemed lock is there to check
const keys = () => import('/vendor/tacit-deps.min.js');
const readEth = (address) => async () => readPool(await eth(), address);

function main() {
  mountDeep(document);
  mountTabs($('lab-tabs').parentElement);
  mountCommands({ root: $('cmds') });
  mountDecoder({ root: document });
  showSources(document);
  mountQuickstart(document);
  // a link to a part of the page is followed now for what is already there and again once the demo list is in (it is drawn from data and moves what is below it), unless the
  // reader has moved by then (ui.js, landOn)
  const land = mountLanding(document);
  let moved = false;
  for (const ev of ['wheel', 'touchmove', 'keydown', 'mousedown']) addEventListener(ev, () => { moved = true; }, { once: true, passive: true });
  land();

  loadData().catch((e) => ({ error: e })).then((data) => {
    if (data.error) {
      const why = el(document, 'p', { class: 'mute' }, 'The demo list could not be loaded just now. It is one file, ', el(document, 'a', { href: '/taxis/demos.json' }, 'demos.json'), '; reload to try again.');
      $('demo-list').replaceChildren(el(document, 'div', { class: 'panel' }, why));
      $('life').replaceChildren(el(document, 'p', { class: 'mute' }, 'The run data could not be loaded just now; reload to try again.'));
      $('txbtc-list').replaceChildren(el(document, 'p', { class: 'mute' }, 'The lock list could not be loaded just now; reload to try again.'));
      land({ moved: () => moved });
      return;
    }
    const handles = renderDemos($('demo-list'), data);
    land({ moved: () => moved });
    const rule = { ...RULE, ...(data.tracker || {}) };
    const address = /^0x[0-9a-fA-F]{40}$/.test(String(rule.address)) ? rule.address : RULE.address;
    const every = Math.max(20, Math.min(300, Number(rule.refreshSeconds) || RULE.refreshSeconds));
    for (const h of Object.values(handles)) if (h.pool) mountPool({ box: h.pool, read: readEth(address), every }).start();
    mountLife({ root: $('life'), runs: data.life?.runs });
    mountTxbtc({ root: $('txbtc-list'), locks: data.txbtc, links: data.links, rpc: eth, btc: bitcoin, keys, every, drawn: () => land({ moved: () => moved }) }).start();
  });
}
main();
