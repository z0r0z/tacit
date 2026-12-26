// What a farm's pages leave a person with when something stops: the front page's farm paths (dapp/front/main.js), cut out and run with stand-ins, and farm/zap.js.
//   node --test tests/farm-ux-states.test.mjs
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const cut = (a, b) => { const s = main.indexOf(a), e = main.indexOf(b, s + a.length); assert.ok(s >= 0 && e > s, `the page has ${a}`); return main.slice(s, e); };
const make = (src, stubs, returns) => new Function(...Object.keys(stubs), `${src}\nreturn ${returns};`)(...Object.values(stubs));

test('a farm link to a stand-alone farm goes where its form is; the others still open the card', async () => {
  const src = cut('  const solo = h.match(', '\n  const card = h.match(');
  const program = { pools: [{ pid: 1000, pair: 'SPX/TAC' }, { pid: 1001, pair: 'SPX/cETH' }] };
  const go = async (h, { spx = false, prog = program } = {}) => {
    const log = [];
    new Function('h', 'openLink', 'history', 'location', 'loadProgram', 'SPXP', src)(h, (l) => log.push(`sheet ${l}`), { replaceState() {} }, { pathname: '/', search: '', assign: (u) => log.push(u) }, async () => prog, spx);
    await new Promise((r) => setTimeout(r, 0));
    return log[0] ?? null;
  };
  assert.equal(await go('card=earn:ether:p1000'), '/farm/#spx-tac');
  assert.equal(await go('card=earn:ether:p1001:private&back=teth-spx'), '/farm/#teth-spx');
  assert.equal(await go('card=earn:eth:p1001&amt=0.5'), '/spx/#card=earn:eth:p1001&amt=0.5', 'a private coin goes in on the SPX page');
  assert.equal(await go('card=earn:eth:p1001', { spx: true }), null, 'and there the card takes it');
  assert.equal(await go('card=earn:ether:p1000', { prog: null }), 'sheet farm/private-1000', 'with the program unread the farm sheet opens');
  for (const h of ['card=earn:ether:p0', 'card=earn:ether:public', 'card=earn:tac:p2&amt=5', 'card=swap:ether:tac', 'card=earn']) assert.equal(await go(h), null, h);
});

test('a zap that stops after the hand-off replaces its progress line; one still on its way keeps it', () => {
  const said = [];
  const stubs = { say: (el, v) => said.push(String(v)), html: (s, ...v) => s.reduce((a, x, i) => a + x + (v[i] ?? ''), ''), errText: (e) => e.message, relayCode: (e) => e.code, waitRanOut: (e) => !!e.ranOut };
  const f = make(cut('function zapStopped(', '\nasync function xtBondShare'), stubs, 'zapStopped');
  const st = { isConnected: true };
  f({ away: false }, st, new Error('x'));
  f({ away: true }, st, Object.assign(new Error('queued'), { ranOut: true }));
  f({ away: true }, st, Object.assign(new Error('held'), { code: 'open' }));
  f({ away: true }, { isConnected: false }, new Error('x'));
  assert.equal(said.length, 0);
  f({ away: true }, st, new Error('Your zap landed and its share is safe.'));
  assert.match(said[0], /share is safe/);
  assert.match(said[0], /data-act-open/);
});

test('a farm action that ends clears its own amount, not one typed on another tab since', () => {
  const src = cut('const hxTypedSince = ', '\nconst hxEarnAfter');
  const run = (HX) => { let typed = 0; const f = make(src, { HX, acked: {}, $: () => null, hxTyped: () => typed++ }, 'hxEarnClear'); f(); return { amt: HX.amt, typed }; };
  assert.deepEqual(run({ tab: 'earn', amt: '0.5', pressed: '0.5' }), { amt: '', typed: 1 });
  assert.deepEqual(run({ tab: 'send', amt: '0.5', pressed: '0.5' }), { amt: '', typed: 1 }, 'left as it was: the amount just farmed does not wait to be pressed again');
  assert.deepEqual(run({ tab: 'send', amt: '2', pressed: '0.5' }), { amt: '2', typed: 0 });
});

test('an automatic resend is not made from another tab, and says so', async () => {
  const log = [];
  const run = async (tab) => {
    log.length = 0;
    const f = make(cut('async function hxZapAgain(', '\nasync function hxEarnRun'), { HX: { tab, zs: {} }, $: () => ({ getAttribute: () => null }), sleep: async () => {}, hxZap: async () => log.push('sent'), say: () => log.push('said'),
      toast: () => log.push('toast'), html: () => '' }, 'hxZapAgain');
    await f({}, {});
    return log.join(',');
  };
  assert.equal(await run('earn'), 'sent');
  assert.equal(await run('send'), 'said,toast');
});

test('a points claim reuses an earlier confirmed one only for the same amount', () => {
  const page = readFileSync(new URL('../dapp/rewards/app.js', import.meta.url), 'utf8');
  const line = page.match(/const went = ([^\n]+);/)?.[1];
  assert.ok(line, 'the page decides whether the earlier claim is this press’s own');
  const went = (state, kind, wei, shown) => new Function('state', 'kind', 'earlier', 'btn', `return ${line};`)(state, kind, { wei }, { dataset: { wei: shown } });
  assert.equal(went('confirmed', 'points', '5', '5'), true);
  assert.equal(went('confirmed', 'points', '5', '9'), false, 'more has accrued: it is sent for, not reported as claimed');
  assert.equal(went('confirmed', 'points', undefined, '9'), false);
  assert.equal(went('confirmed', 'airdrop', undefined, '9'), true);
  assert.equal(went('gone', 'airdrop', '5', '5'), false);
});
