// Shields the public ETH of the provider's own address into private notes of its key, so ETH sent to its pool account is lent without anyone running
// tools/fastbridge-lp-shield.mjs. Off unless FB_LP_AUTO_SHIELD=on.
//
//   FB_LP_AUTO_SHIELD=on        start (off unless set)
//   FB_LP_SHIELD_RESERVE_ETH    the public ETH it never touches, for gas (0.02)
//   FB_LP_SHIELD_MIN_ETH        the smallest chunk it deposits (0.02)
//   FB_LP_SHIELD_EVERY_SECS     the least gap between deposits (600)
//   FB_LP_SHIELD_MAX_GWEI       no new deposit while the gas price is over this (unset: any price)
//
// One deposit at a time, and each is kept in `shield` (durable) from before it is sent: { nextIndex, pending: { index, amountWei, nonce, tx, phase } }.
// The key's next wrap index is kept there too; it is read from the pool's history (ux.nextWrapIndex, minutes) only when none is kept. A deposit that
// would revert (a used index shows as DepositExists) is not sent. Anything odd stops the step and is alerted; a pending deposit is settled after a
// restart, never sent again.
//
//   await s.step() -> { did }      s.info() -> what /info shows

import { checkDeposit, sendDeposit, waitMined, settleDeposit, GAS_KEPT } from './shield-core.mjs';
import { depositCode } from './settle-core.mjs';

const TICKER = 'cETH';
const UNIT = 10n ** 10n;                                          // wei in one pool unit
const DEPOSIT_GAS = 300000n, DEPOSIT_TIP = 1_500_000_000n;          // a deposit's gas limit (ux.routerWrap) and the tip it is priced with, at most
const DROP = 10n ** 16n;                                          // a fall of the public ETH this big with nothing of ours under way is not gas
const err = (e) => String((e && e.message) || e).slice(0, 200);
const eth = (wei) => (Number(BigInt(wei) / UNIT) / 1e8).toFixed(4);

export function shieldConfig(env = process.env) {
  const sw = env.FB_LP_AUTO_SHIELD != null ? String(env.FB_LP_AUTO_SHIELD).trim().toLowerCase() : '';
  if (sw && sw !== 'on' && sw !== 'off') throw new Error(`FB_LP_AUTO_SHIELD must be on or off (got "${env.FB_LP_AUTO_SHIELD}")`);
  const amt = (k, d) => {
    const t = String(env[k] ?? d).trim();
    if (!/^\d{1,6}(\.\d{1,8})?$/.test(t)) throw new Error(`${k} must be an amount of ETH (got "${env[k]}")`);
    const [w, f = ''] = t.split('.');
    return (BigInt(w) * 10n ** 8n + BigInt(f.padEnd(8, '0'))) * UNIT;
  };
  const secs = Number(env.FB_LP_SHIELD_EVERY_SECS ?? 600);
  if (!Number.isInteger(secs) || secs < 30 || secs > 86400) throw new Error(`FB_LP_SHIELD_EVERY_SECS must be a whole number from 30 to 86400 (got "${env.FB_LP_SHIELD_EVERY_SECS}")`);
  const c = { enabled: sw === 'on', reserveWei: amt('FB_LP_SHIELD_RESERVE_ETH', '0.02'), minWei: amt('FB_LP_SHIELD_MIN_ETH', '0.02'), everySecs: secs };
  if (c.reserveWei < GAS_KEPT) throw new Error('FB_LP_SHIELD_RESERVE_ETH must keep at least 0.0005 ETH for gas');
  if (c.minWei <= 0n) throw new Error('FB_LP_SHIELD_MIN_ETH must be more than 0');
  const cap = String(env.FB_LP_SHIELD_MAX_GWEI ?? '').trim();
  if (cap) {
    if (!/^\d{1,5}(\.\d{1,3})?$/.test(cap) || !(Number(cap) > 0)) throw new Error(`FB_LP_SHIELD_MAX_GWEI must be a gas price in gwei (got "${env.FB_LP_SHIELD_MAX_GWEI}")`);
    c.maxGasWei = BigInt(Math.round(Number(cap) * 1000)) * 10n ** 6n;
  }
  return c;
}

export function makeShield({ cfg, ux, key, address, quiet = async () => true, turn = (fn) => fn(), load, save, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {}, waitTries = 90, waitMs = 4000, sendFrom = null }) {
  // the most a deposit's gas can cost now: its limit at twice the base fee and the tip (what it is sent with); the floor GAS_KEPT when the price cannot be read
  const depositGas = async () => { try { return DEPOSIT_GAS * (BigInt(await ux.rpc('eth_gasPrice', [])) * 2n + DEPOSIT_TIP); } catch { return GAS_KEPT; } };
  let st = null, busy = false, halted = null, bal = null, nextAt = -Infinity, stuckSaid = -Infinity;
  const ethOf = async () => BigInt(await ux.rpc('eth_getBalance', [address, 'latest']));
  const keep = () => save({ id: 'shield', ...st });
  const stop = (why, o = {}) => { halted = why; alert({ level: 'error', msg: `auto-shield: stopped: ${why}`, ...o }); return { did: 'halted' }; };

  async function state() {
    if (st) return st;
    const kept = await load().catch(() => null);
    st = { nextIndex: null, pending: null, shielded: '0', count: 0, lastTx: null, lastAt: null, ...(kept && kept.v === 1 ? kept : {}), v: 1 };
    return st;
  }

  async function index() {
    if (Number.isInteger(st.nextIndex)) return st.nextIndex;
    log({ level: 'info', msg: 'auto-shield: reading the pool history for the key\'s next wrap index (once)' });
    const i = await ux.nextWrapIndex({ walletPriv: key, ticker: TICKER });
    if (!Number.isInteger(i) || i < 0) throw new Error('the next wrap index could not be read');
    st.nextIndex = i; await keep();
    return i;
  }

  // a deposit that is on the way or on the chain: waited for, then settled
  async function finish() {
    const p = st.pending, amountWei = BigInt(p.amountWei);
    if (!p.tx) {
      // killed between the record and the send: sent if the account's nonce moved
      const n = Number(BigInt(await ux.rpc('eth_getTransactionCount', [p.src || address, 'pending'])));
      if (n > p.nonce) return stop('a deposit may have been sent without its transaction being kept; check the address\'s transactions before setting FB_LP_AUTO_SHIELD again', { index: p.index });
      st.pending = null; await keep();
      return { did: 'cleared' };
    }
    let receipt = p.phase === 'mined' ? { status: '0x1' } : await waitMined(ux, p.tx, { tries: waitTries, delayMs: waitMs });
    if (!receipt) {
      if (now() - (p.at || 0) > 3600 && now() - stuckSaid > 21600) { stuckSaid = now(); alert({ level: 'warn', msg: 'auto-shield: a deposit has not been mined for over an hour', tx: p.tx, index: p.index }); }
      return { did: 'pending' };
    }
    if (receipt.status !== '0x1') { st.pending = null; st.nextIndex = null; await keep(); return stop('a deposit reverted', { tx: p.tx, index: p.index }); }
    if (p.phase !== 'mined') { p.phase = 'mined'; await keep(); }
    // A settle that did not go through is asked again, later each time (up to an hour apart): the deposit waits on the pool for it, and nothing new is sent while it
    // does. It is alerted the first time and again after six tries. (One that reverted while the relay was briefly not ok stopped the shield until a restart,
    // 2026-11-28; the restart settled it at once.)
    if (p.retryAt && now() < p.retryAt) return { did: 'wait' };
    // the deposit is rebuilt from its index: the same note, so the settle is the one the deposit asked for
    const built = await ux.buildRouterWrap({ walletPriv: key, amountWei, ticker: TICKER, index: p.index });
    // A deposit the pool shows as settled already (the settle was made some other way, by hand or by a retry that was answered late) is done: asked to settle again, the relay
    // or the pool would refuse it each time and the shield would stay on this record for good. Only the pool's own status says so; a status that cannot be read changes nothing.
    const done = async (how) => {
      st.pending = null; st.nextIndex = p.index + 1; st.shielded = String(BigInt(st.shielded) + amountWei); st.count += 1; st.lastTx = p.tx; st.lastAt = now();
      bal = null; nextAt = now() + cfg.everySecs;
      await keep();
      log({ level: 'info', msg: how === 'pool' ? 'auto-shield: shielded (the pool shows the deposit settled already)' : 'auto-shield: shielded', eth: eth(amountWei), index: p.index, tx: p.tx });
      if (how === 'pool' && p.settleFails) alert({ level: 'info', msg: 'auto-shield: the deposit that was waiting for its settle is settled in the pool; the shield goes on', tx: p.tx, index: p.index });
      return { did: 'shielded', amount: amountWei };
    };
    if (built.depositId && await depositCode(ux, built.depositId) === 2) return done('pool');
    try { await settleDeposit({ ux, key, address, sent: { ...built, from: p.src || address, txHash: p.tx }, turn }); }
    catch (e) {
      if (built.depositId && await depositCode(ux, built.depositId) === 2) return done('pool');     // the settle was taken all the same
      p.settleFails = (p.settleFails || 0) + 1; p.retryAt = now() + Math.min(3600, cfg.everySecs * p.settleFails); await keep();
      if (p.settleFails === 1 || p.settleFails === 6) alert({ level: p.settleFails === 1 ? 'warn' : 'error', msg: 'auto-shield: a deposit was made and its settle did not go through; the settle is asked again, the deposit is not repeated', tx: p.tx, index: p.index, tries: p.settleFails, error: err(e) });
      return { did: 'settle-retry' };
    }
    return done('settled');
  }

  async function step() {
    if (!cfg.enabled) return { did: 'off' };
    if (halted) return { did: 'halted' };
    if (busy) return { did: 'busy' };
    busy = true;
    try {
      await state();
      if (st.pending) return finish();
      if (now() < nextAt) return { did: 'wait' };
      if (!(await quiet())) return { did: 'quiet' };
      // a deposit waits for a price at or under the cap; one already sent is finished above whatever the price
      if (cfg.maxGasWei != null && BigInt(await ux.rpc('eth_gasPrice', [])) > cfg.maxGasWei) return { did: 'gas' };
      const have = await ethOf();
      if (bal != null && have + DROP < bal) { const was = bal; bal = have; alert({ level: 'warn', msg: 'auto-shield: the address\'s ETH fell without anything of the provider\'s under way; no deposit this time', was: eth(was), now: eth(have) }); return { did: 'dropped' }; }
      bal = have;
      // the deposit's own gas comes out of this address too: kept back with the reserve, so a deposit never leaves the address under it (it left it a few wei under, and the
      // gas alert, which fires under the reserve, stayed on after every deposit)
      const keepWei = cfg.reserveWei + await depositGas();
      const room = have > keepWei ? have - keepWei : 0n;
      const amountWei = room - (room % UNIT);
      if (amountWei < cfg.minWei) return { did: 'low' };
      const at = await index();
      try { await checkDeposit({ ux, key, address, amountWei, ticker: TICKER, index: at }); }
      catch (e) {
        if (e && e.duplicate) { st.nextIndex = null; await keep(); return stop(`wrap index ${at} is already used on the pool; restart to read the history again`, { index: at }); }
        alert({ level: 'warn', msg: 'auto-shield: the deposit would not go through, so nothing was sent', error: err(e) });
        nextAt = now() + cfg.everySecs;
        return { did: 'failed' };
      }
      // recorded before it is sent, so a restart finds it
      const nonce = Number(BigInt(await ux.rpc('eth_getTransactionCount', [address, 'pending'])));
      st.pending = { index: at, amountWei: String(amountWei), nonce, tx: null, phase: 'sent', at: now() };
      await keep();
      let sent;
      try { sent = await turn(() => sendDeposit({ ux, key, amountWei, ticker: TICKER, index: at })); }
      catch (e) { st.pending = null; await keep(); alert({ level: 'warn', msg: 'auto-shield: the deposit could not be sent', error: err(e) }); nextAt = now() + cfg.everySecs; return { did: 'failed' }; }
      st.pending.tx = sent.txHash; await keep();
      log({ level: 'info', msg: 'auto-shield: deposit sent', eth: eth(amountWei), index: at, tx: sent.txHash });
      return finish();
    } catch (e) {
      alert({ level: 'warn', msg: 'auto-shield: a step failed', error: err(e) });
      return { did: 'failed' };
    } finally { busy = false; }
  }

  // The ETH at another address of the provider's (a fresh one the rebalancing receives into) shielded into this key's notes through the same counter and the same pending record as the
  // address's own deposits, so the two never use one wrap index: the deposit is sent from that address (`sendFrom`), the note is the key's. -> { did }
  async function shieldFrom({ address: src, priv, reserveWei, minWei }) {
    if (!cfg.enabled) return { did: 'off' };
    if (halted) return { did: 'halted' };
    if (busy) return { did: 'busy' };
    if (typeof sendFrom !== 'function') return { did: 'no sender' };
    busy = true;
    try {
      await state();
      if (st.pending) return String(st.pending.src || address).toLowerCase() === String(src).toLowerCase() ? await finish() : { did: 'busy' };
      const have = BigInt(await ux.rpc('eth_getBalance', [src, 'latest'])), room = have > reserveWei ? have - reserveWei : 0n, amountWei = room - (room % UNIT);
      if (amountWei < minWei) return { did: 'low' };
      const at = await index();
      try { await checkDeposit({ ux, key, address: src, amountWei, ticker: TICKER, index: at }); }
      catch (e) {
        if (e && e.duplicate) { st.nextIndex = null; await keep(); return stop(`wrap index ${at} is already used on the pool; restart to read the history again`, { index: at }); }
        alert({ level: 'warn', msg: 'auto-shield: a deposit from a fresh address would not go through, so nothing was sent', error: err(e) });
        return { did: 'failed' };
      }
      const nonce = Number(BigInt(await ux.rpc('eth_getTransactionCount', [src, 'pending'])));
      st.pending = { index: at, amountWei: String(amountWei), nonce, tx: null, phase: 'sent', at: now(), src };
      await keep();
      let sent;
      try { sent = await turn(() => sendFrom({ amountWei, index: at, ticker: TICKER, priv })); }
      catch (e) { st.pending = null; await keep(); alert({ level: 'warn', msg: 'auto-shield: a deposit from a fresh address could not be sent', error: err(e) }); return { did: 'failed' }; }
      st.pending.tx = sent.txHash; await keep();
      log({ level: 'info', msg: 'auto-shield: deposit sent from a fresh address', eth: eth(amountWei), index: at, tx: sent.txHash });
      return await finish();
    } catch (e) {
      alert({ level: 'warn', msg: 'auto-shield: a step from a fresh address failed', error: err(e) });
      return { did: 'failed' };
    } finally { busy = false; }
  }

  const info = () => ({ on: !!cfg.enabled, halted, reserveEth: eth(cfg.reserveWei), minEth: eth(cfg.minWei), pending: st && st.pending ? { index: st.pending.index, tx: st.pending.tx, amountWei: st.pending.amountWei } : null, shielded: st ? { eth: eth(st.shielded), count: st.count, lastTx: st.lastTx, lastAt: st.lastAt } : null });
  return { step, shieldFrom, info, halted: () => halted };
}
