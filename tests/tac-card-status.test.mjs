// The line under the TAC card's button (how the last press ended) goes when the card moves to another tab or destination.
// Found on the live card: after a Shield, the Send tab said "Shielded. About 1.9859 TAC is on the Tacit chain." under "Send privately".
// The page's own tcardGo and tcardStatusClear are cut out of front/tac.js and run against stubs.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/tac.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = src.indexOf('function tcardGo('), z = src.indexOf('function tcardHead(', a), c = src.indexOf('const tcardStatusClear');
ok(a > 0 && z > a && c > 0, 'tcardGo and tcardStatusClear are found');
const clearFn = src.slice(c, src.indexOf('\n', c));

function rig({ busy = false } = {}) {
  const FLASH = { 'tcd-st': 'Shielded. About 1.9859 TAC is on the Tacit chain.', 'other-st': 'keep me' };
  const st = { textContent: 'Shielded. About 1.9859 TAC is on the Tacit chain.' };
  const ctx = { TCARD: { side: 'chain', tab: 'shield', dest: 'wallet' }, TACP: { act: null }, TPOOL: {} };
  const env = { FLASH, ctx, $: (q) => (q === '#tcd-st' ? st : null), tpgBusy: () => busy, tpgAct: () => {}, tacPoolOpen: () => {}, tcard: () => {}, syncLink: () => {}, TCD_FILL: { at: 1 } };
  const names = Object.keys(env);
  const go = new Function(...names, `${clearFn}\n${src.slice(a, z)}\nreturn tcardGo;`)(...names.map((n) => env[n]));
  return { go, FLASH, st, ctx };
}

{
  const r = rig();
  r.go('chain', 'send');
  ok(!('tcd-st' in r.FLASH) && r.st.textContent === '', 'moving from Shield to Send drops the Shield’s status, in the page’s memory and on screen');
  ok(r.FLASH['other-st'] === 'keep me', 'and only the card’s own line');
  ok(r.ctx.TCARD.tab === 'send', 'the tab changes');
  r.FLASH['tcd-st'] = 'Sent. 1 TAC on the Tacit chain.'; r.st.textContent = 'Sent. 1 TAC on the Tacit chain.';
  r.go('chain', 'send');
  ok(r.FLASH['tcd-st'] === 'Sent. 1 TAC on the Tacit chain.' && r.st.textContent !== '', 'pressing the tab already open leaves its own status alone');
  r.go('chain');
  ok(r.st.textContent !== '', 'so does a switch of side with no tab');
}
{
  const r = rig({ busy: true });
  const moved = r.go('chain', 'send');
  ok(moved === false && r.FLASH['tcd-st'] && r.st.textContent !== '' && r.ctx.TCARD.tab === 'shield', 'a press in flight keeps its status and its tab: the card does not move');
}
const dest = src.match(/if \(ctx\.TCARD\.dest !== (?:d\.tcdDest|n\.dataset\.tcdDest)\) tcardStatusClear\(\); ctx\.TCARD\.dest = /g) || [];
ok(dest.length === 2, 'a new destination on the Withdraw tab (by click and by keyboard) drops the status too');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
