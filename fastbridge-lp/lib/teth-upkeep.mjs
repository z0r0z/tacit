// A tETH provider's upkeep, so it runs with no one at it (its takes go back to the pool by lib/teth-recycle.mjs). It spends only from the provider's own
// key and pays only to it.
//
//   the public ETH of the pool account is shielded into private notes   lib/shield.mjs: FB_LP_AUTO_SHIELD=on and its FB_LP_SHIELD_* settings
//   small private notes are merged into one, so one lock can draw them  lib/notes.mjs, only while no swap is under way and only as a free relayed settle:
//                                                                      a merge that would cost anything is not made (FB_LP_NOTES_MERGE=off stops it)
//   the operator is told when the provider needs funds                  lib/refill-watch.mjs, through the alert; the same facts are in /info under `refill`
//   no new quote while the relay is not sending settles                 the provider would pay each settle's gas itself, and the user's claim would wait;
//                                                                      a swap already quoted or locked is served as before

import { resolve } from 'node:path';
import { makeFileStore } from './store.mjs';
import { notesConfig, planMerge } from './notes.mjs';
import { shieldConfig, makeShield } from './shield.mjs';
import { watchConfig, makeRefillWatch } from './refill-watch.mjs';

const TERMINAL = new Set(['done', 'refunded', 'rejected', 'aborted', 'lost']);
const DAY = 86400;
const err = (e) => String((e && e.message) || e).slice(0, 200);

export function makeTethUpkeep({ C = {}, key, ux, btc, service, swapStore, asset, poolTurn = (fn) => fn(), turn = (fn) => fn(), data, store = null,
  log = () => {}, alert = () => {}, env = process.env, now = () => Math.floor(Date.now() / 1000), shieldDeps = {} }) {
  const kv = store || makeFileStore(resolve(data, 'upkeep'));
  const ncfg = notesConfig(C, env), scfg = shieldConfig(env);
  const address = ux.account(key).address;
  const bare = String(asset).toLowerCase().replace(/^0x/, '');

  const notes = async () => {
    const { byAsset } = await ux.balance(key, { bridge: false, cbtc: false });
    return (((byAsset[`0x${bare}`] || byAsset[bare]) || {}).notes || []).filter((n) => BigInt(n.value) > 0n);
  };
  // nothing under way: no swap open, no hold, nothing promised, so what is sent now spends no note a lock waits on
  const quiet = async () => {
    for (const r of await swapStore.list()) if (!TERMINAL.has(r.phase)) return false;
    if (service.reservations && [...service.reservations.values()].some((r) => r.until > now())) return false;
    return (await service.held()) === 0n;
  };

  const shield = makeShield({ cfg: scfg, ux, key, address, quiet, turn, load: () => kv.get('shield'), save: (r) => kv.put(r), now, log, alert, ...shieldDeps });

  let mergeAt = -Infinity, merging = false;
  async function merge() {
    if (!ncfg.enabled) return { did: 'off' };
    if (merging || now() - mergeAt < ncfg.everySecs) return { did: 'wait' };
    merging = true;
    try {
      mergeAt = now();
      const day = Math.floor(now() / DAY);
      const kept = (await kv.get('merge')) || {};
      const count = kept.day === day ? kept.count : 0;
      if (count >= ncfg.maxPerDay) return { did: 'enough' };
      const state = await ux.relay.state().then((s) => s && s.state, () => null);
      if (state !== 'ok') return { did: 'relay' };
      return await poolTurn(async () => {
        if (!(await quiet())) return { did: 'quiet' };
        const plan = planMerge(await notes(), { fee: 0n, cfg: ncfg });
        if (plan.skip) return { did: 'none' };
        await kv.put({ id: 'merge', day, count: count + 1 });
        const r = await ux.transfer({ walletPriv: key, notes: plan.notes, recipientPubHex: ux.identity(key).pubHex, amount: plan.sum, fee: 0n });
        log({ level: 'info', msg: 'notes: small ETH notes merged', notes: plan.notes.length, sum: String(plan.sum), tx: (r && r.txHash) || null });
        return { did: 'merged', notes: plan.notes.length, sum: plan.sum };
      });
    } catch (e) {
      log({ level: 'warn', msg: 'notes: a merge was not made', error: err(e) });
      return { did: 'failed' };
    } finally { merging = false; }
  }

  const watch = makeRefillWatch({
    cfg: watchConfig(env), shield: scfg, shieldInfo: () => shield.info(), autoShield: scfg.enabled, freeEth: () => service.free(),
    sats: async () => (await btc.satsUtxos()).reduce((t, c) => t + BigInt(c.value), 0n), poolAccount: address, btcAddresses: [btc.address],
    publicEth: async () => BigInt(await ux.rpc('eth_getBalance', [address, 'latest'])), now, alert,
  });

  // an unreadable relay state stops nothing
  const paused = async () => ['held', 'paused', 'down'].includes(await ux.relay.state().then((s) => s && s.state, () => null));

  // /info carries what the provider needs (and nothing available while paused); the terms alone still answer when that cannot be built
  const wrap = (handle) => async (req) => {
    if (req && req.method === 'POST' && req.path === '/quote' && await paused()) {
      return { status: 503, body: { error: 'the provider is not taking new bridges while the relay is not sending settles', retry: true } };
    }
    const r = await handle(req);
    if (!(req && req.method === 'GET' && req.path === '/info' && r && r.status === 200 && r.body && typeof r.body === 'object')) return r;
    try { return { ...r, body: { ...r.body, ...(await paused() ? { available: '0' } : {}), refill: watch.info() } }; }
    catch (e) { log({ level: 'error', msg: '/info: the upkeep part could not be read', error: err(e) }); return r; }
  };

  function start({ shieldSecs = 60, lookSecs = 120 } = {}) {
    let sbusy = false, wbusy = false;
    if (scfg.enabled) setInterval(() => { if (sbusy) return; sbusy = true; shield.step().catch(() => {}).finally(() => { sbusy = false; }); }, shieldSecs * 1000).unref();
    const look = async () => {
      if (wbusy) return;
      wbusy = true;
      try { await merge(); await watch.check(); } catch (e) { log({ level: 'error', msg: 'upkeep: a look failed', error: err(e) }); } finally { wbusy = false; }
    };
    setTimeout(look, 20000).unref();
    setInterval(look, lookSecs * 1000).unref();
    log({ level: 'info', msg: 'upkeep is on', autoShield: scfg.enabled, notesMerge: ncfg.enabled, poolAccount: address });
  }

  return { shield, watch, merge, quiet, wrap, start };
}
