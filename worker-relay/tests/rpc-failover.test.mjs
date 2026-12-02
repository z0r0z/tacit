// lib/rpc-failover.js: the relay's read endpoints as one transport that remembers which are failing.
//   node worker-relay/tests/rpc-failover.test.mjs
import { makeFailover, isQuota, isVerdict, serverFault, limitedRequest, hostOf } from '../src/lib/rpc-failover.js';

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ok -', m); else { fails++; console.log('  FAIL -', m); } };
const err = (name, message, extra = {}) => Object.assign(new Error(message), { name, ...extra });

// what the relay's providers actually answered on 2026-11-28
const quotaErr = () => err('HttpRequestError', 'HTTP request failed.', { status: 403, details: "You've reached the quota limit for your current plan" });
const rateErr = () => err('HttpRequestError', 'HTTP request failed.', { status: 429, details: 'Your app has exceeded its compute units per second capacity' });
const publicLimit = () => err('RpcRequestError', 'RPC Request failed.', { details: 'You reached Public endpoint rate limit, please upgrade to paid plan' });
const resetErr = () => err('HttpRequestError', 'HTTP request failed.', { cause: err('TypeError', 'fetch failed') });
const rangeErr = () => err('HttpRequestError', 'HTTP request failed.', { status: 400, details: 'ranges over 10000 blocks are not supported on free plan' });
const archiveErr = () => err('HttpRequestError', 'HTTP request failed.', { status: 403, details: 'Archive requests require a personal token' });
const revertErr = () => err('RpcRequestError', 'RPC Request failed.', { code: 3, details: 'execution reverted' });

// classification
ok(isQuota(quotaErr()) && !isQuota(rateErr()), 'a 403 saying the quota is used up is a quota; a 429 is not');
ok(serverFault(resetErr()) && serverFault(err('TimeoutError', 'The request took too long to respond.')), 'a dropped connection and a timeout are server faults');
ok(!serverFault(rangeErr()) && limitedRequest(rangeErr()) && limitedRequest(archiveErr()), 'a log range or an archive request it does not serve is a limit of the request, not of the host');
ok(isVerdict(revertErr()) && !isVerdict(resetErr()) && !isVerdict(quotaErr()), 'a revert is a verdict; an outage and a quota are not');
ok(hostOf('https://mainnet.gateway.tenderly.co/SECRETKEY123') === 'mainnet.gateway.tenderly.co', 'only the host is named');

// a clock and endpoints that count their calls
function rig(behaviours, opts = {}) {
  let t = 1_000_000; const calls = []; const lines = [];
  const eps = behaviours.map(([name, fn]) => ({ url: `https://${name}.example/key-${name}`, request: async (a) => { calls.push(name); return fn(a); } }));
  const f = makeFailover(eps, { now: () => t, log: (l) => lines.push(l), ...opts });
  return { f, calls, lines, tick: (ms) => { t += ms; }, eps };
}
const req = { method: 'eth_blockNumber', params: [] };

{ // a quota'd primary is asked once, then skipped
  const r = rig([['tenderly', () => { throw quotaErr(); }], ['publicnode', () => '0x10']]);
  ok(await r.f.request(req) === '0x10' && r.calls.join() === 'tenderly,publicnode', 'the first call tries the primary, then the next');
  r.calls.length = 0;
  ok(await r.f.request(req) === '0x10' && r.calls.join() === 'publicnode', 'the next call goes straight to the endpoint that answers');
  r.tick(9 * 60_000);
  r.calls.length = 0; await r.f.request(req);
  ok(r.calls.join() === 'publicnode', 'a quota stays aside for ten minutes (not asked at nine)');
  r.tick(2 * 60_000);
  r.calls.length = 0; await r.f.request(req);
  ok(r.calls.join() === 'tenderly,publicnode', 'and is asked again after that');
  ok(r.lines.length === 2 && /tenderly\.example put aside for 600s: over its quota/.test(r.lines[0]) && !/key-tenderly|SECRET/.test(r.lines.join('')), 'the log says which host and why (once per minute at most, so twice over eleven minutes), and never the URL');
}
{ // a rate limit is short, and an endpoint that recovers is welcomed back in the log
  let limited = true;
  const r = rig([['mevblocker', () => { if (limited) throw rateErr(); return '0x20'; }], ['drpc', () => '0x20']]);
  await r.f.request(req); r.calls.length = 0;
  await r.f.request(req);
  ok(r.calls.join() === 'drpc', 'a rate-limited endpoint is skipped');
  limited = false; r.tick(46_000); r.calls.length = 0;
  await r.f.request(req);
  ok(r.calls[0] === 'mevblocker' && r.lines.some((l) => /mevblocker\.example answered again/.test(l)), 'after 45 s it is first again, and its recovery is logged');
}
{ // an endpoint that cannot serve this request is passed over for it only
  const r = rig([['drpc', ({ method }) => { if (method === 'eth_getLogs') throw rangeErr(); return '0x30'; }], ['publicnode', () => 'logs']]);
  ok(await r.f.request({ method: 'eth_getLogs', params: [] }) === 'logs', 'a log range it does not serve goes on to the next endpoint');
  r.calls.length = 0;
  ok(await r.f.request(req) === '0x30' && r.calls.join() === 'drpc', 'but it is still first for what it does serve (not put aside)');
}
{ // a verdict is not retried elsewhere and does not put anything aside
  const r = rig([['a', ({ method }) => { if (method === 'eth_call') throw revertErr(); return '0x1'; }], ['b', () => '0x1']]);
  let thrown = null; try { await r.f.request({ method: 'eth_call', params: [] }); } catch (e) { thrown = e; }
  ok(thrown && /execution reverted/.test(thrown.details) && r.calls.join() === 'a', 'a revert is thrown at once and no other endpoint is asked');
  r.calls.length = 0; await r.f.request(req);
  ok(r.calls[0] === 'a', 'and the endpoint is not put aside for it');
}
{ // every endpoint failing: all are asked, the last error is the one thrown, and a list that is all aside is still asked
  const r = rig([['a', () => { throw resetErr(); }], ['b', () => { throw rateErr(); }], ['c', () => { throw publicLimit(); }]]);
  let thrown = null; try { await r.f.request(req); } catch (e) { thrown = e; }
  ok(thrown && /Public endpoint rate limit/.test(thrown.details) && r.calls.join() === 'a,b,c', 'when all fail every one is asked and the last error is thrown');
  r.calls.length = 0; thrown = null; try { await r.f.request(req); } catch (e) { thrown = e; }
  ok(r.calls.join() === 'a,b,c' && thrown, 'with all aside they are all asked again anyway, in order');
  ok(r.f.state().every((s) => s.asideForMs > 0), 'the state shows each of them aside');
}
{ // one that was aside and is the only one working is still used
  let up = false;
  const r = rig([['a', () => { throw resetErr(); }], ['b', () => { if (!up) throw resetErr(); return '0x9'; }]]);
  try { await r.f.request(req); } catch {}
  up = true; r.calls.length = 0;
  ok(await r.f.request(req) === '0x9' && r.calls.join() === 'a,b', 'an endpoint that is aside is still tried when nothing else is left');
}

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
