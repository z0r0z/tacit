// Closing a vault in one press. A debt includes the borrow fee, which was minted to the fee address and never reached the borrower, so a wallet holds a little less of the synth than the
// debt: closing takes what is missing from the market that sells it (a Precision pool, vault/pools.js), then the repayment of all of it and the withdrawal of all the TAC. This does it with
// the wallet's own calls and no contract of its own: where the wallet can send several calls as one transaction (EIP-5792) they go as one; otherwise the purchase is its own transaction
// (an approval first, for a token), and the repayment and withdrawal are one `multicall` of the vault, with the synth's permit when it is short of an allowance. A purchase that lands and a
// repayment that does not leave the account holding the synth, so pressing the button again simply repays: nothing is lost between the steps.
import { swapOf } from '/vault/reopen.js?cb=40aab9d5';
import * as M from '/vault/math.js?cb=57814eee';
import { word, addrWord, wordAt, SEL, encApprove, encMulticall, encPermit, encRepay, encWithdraw, refusal } from '/vault/chain.js?cb=d6944a3e';
import { simulateBundle } from '/vault/batch.js?cb=4beda57b';

const ZERO = '0x0000000000000000000000000000000000000000';
// A price that moves a little before the purchase lands still pays what is needed: the amount sent is this much over the exact one (the rest of what it buys stays in the wallet).
export const SLACK_BPS = 50n;
// ETH left for the fees of the steps, when the purchase is paid in ETH.
export const GAS_KEEP = 3n * 10n ** 15n;
// PrecisionPool.swapExactIn(address tokenIn, uint256 amountIn, uint256 minOut, address to)
const SWAP_EXACT_IN = '0xa6220b66';

// The pool's own price for `want` of its token bought with the quote: the least amount in that its swap pays `want` for (a bisection on the pool's arithmetic, vault/reopen.js swapOf, which
// is monotone in the amount), and `maxIn`, that amount and SLACK_BPS more, as what is sent. `m` is the market (vault/pools.js), `s` the pool now: { supply, r0, r1 }. null when no amount
// pays it: the pool holds less, or the price would leave the band the pool trades in.
export function quoteBuy(m, s, want) {
  if (!(want > 0n) || !(s?.supply > 0n)) return null;
  const tokenIn = m.quote.addr ? m.quote.addr.toLowerCase() : ZERO, zeroForOne = m.t.token0 === tokenIn;
  const sw = (a) => swapOf(m.t, s, zeroForOne, a);
  let hi = 1n;
  while (sw(hi).out < want) { hi *= 2n; if (hi > 1n << 126n) return null; }
  let lo = hi / 2n;
  while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if (sw(mid).out >= want) hi = mid; else lo = mid; }
  const maxIn = hi + (hi * SLACK_BPS + 9999n) / 10000n, exact = sw(hi), q = sw(maxIn);
  if (!exact.ok || !q.ok) return null;
  return { tokenIn, zeroForOne, amountIn: hi, maxIn, out: q.out, minOut: want };
}

// The purchase as a call: what the pool takes of the quote is the call's value for ETH, else an approval first (`approve` below).
export const swapCall = (b, from) => ({ to: b.pool, data: SWAP_EXACT_IN + addrWord(b.tokenIn) + word(b.maxIn) + word(b.minOut) + addrWord(from), value: b.tokenIn === ZERO ? b.maxIn : 0n });

// The calls, one after another from the account, that close the vault: the approvals the purchase and the repayment need, the purchase (`b`, from vault/pools.js buyPlan, or null), the
// repayment of all of it (more than the debt repays all of it) and the withdrawal of all the TAC (more than the collateral withdraws all of it).
export function closeCalls({ vault, synth, from, debt, collateral, synAllow, b }) {
  const calls = [];
  if (b && b.tokenIn !== ZERO && (b.allow ?? 0n) < b.maxIn) calls.push({ to: b.tokenIn, data: encApprove(b.pool, b.maxIn) });
  if (b) { const s = swapCall(b, from); calls.push({ to: s.to, data: s.data, value: s.value }); }
  if ((synAllow ?? 0n) < debt) calls.push({ to: synth, data: encApprove(vault, debt) });
  calls.push({ to: vault, data: encRepay(from, M.MAX_UINT) });
  if (collateral > 0n) calls.push({ to: vault, data: encWithdraw(M.MAX_UINT) });
  return calls;
}

const POOL_WHY = {
  '0xbb2875c3': 'The market moved. Try again.', '0x37c8a83c': 'The price is outside this market’s range.', '0xf591b277': 'This market is not open yet.',
  '0xbb55fd27': 'That amount is too small for this market.', '0x1f2a2005': 'That amount is too small for this market.', '0xe143a034': 'The market does not accept this.',
};
const stopped = (e) => e?.code === 4001 || /user (rejected|denied)|rejected the request|request rejected|denied (transaction|message)/i.test(e?.message || '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// `E`: the vault engine (vault/engine.js), whose reads, permit and bundle helpers this uses; `pools`: vault/pools.js (buyPlan, readNow, live); `ui`: { esc, mk, synMk, txLink, market };
// `hooks`: { say, busy, connect, sent, closed }.
export function makeCloser({ E, S, W, wallet, rpc, ui, pools, hooks, canAct, UserStopped, StopWaiting }) {
  const { esc, mk, synMk, txLink } = ui;
  const say = (t, kind) => hooks.say(t, kind);
  const unit = (b, v) => M.fmtAmount(M.sigTo(v, 3, 'up'), b.qdec === 18 ? 6 : 2, b.qdec);

  // What the Close tab shows and what pressing it does, from the vault and the market as last read: the usual plan (rows, hint, button) plus `buy` (the purchase) and `bundled`.
  function plan(V) {
    const x = V && E.derive(V);
    const P = { kind: 'close', x, ok: false, cta: 'Close vault', rows: [], hint: '', err: false, max: 0n, maxText: '', buy: null, bundled: false };
    if (!x) { P.cta = 'Reading the vault…'; return P; }
    const m = x.me, d = x.d, sym = x.sym, bal = d.synBal ?? 0n, syn = (v) => E.syn(x, v), tac = (v) => E.tac(v);
    if (m.debt === 0n) {
      P.cta = m.collateral === 0n ? 'Nothing to close' : 'Nothing owed';
      if (m.collateral > 0n) P.hint = 'Nothing is owed here: Withdraw takes the TAC out.';
      return P;
    }
    const short = m.debt > bal ? m.debt - bal : 0n;
    const owe = ['You owe', `${synMk(x)}${esc(syn(m.debt))} ${esc(sym)}`];
    const back = m.collateral > 0n ? [['You get back', `${mk('tac')}${esc(tac(m.collateral))} TAC`]] : [];
    const sig = (d.synAllow ?? 0n) < m.debt, ends = x.auction ? ' It also ends the auction.' : '';
    if (short === 0n) {
      P.ok = true; P.bundled = !!S.batchOk;
      P.rows = [owe, ...back];
      P.hint = `${P.bundled ? 'One confirmation: your wallet sends it all together.' : `One confirmation in your wallet: repay and take out your TAC${sig ? ' (and a signature that costs nothing)' : ''}.`}${ends}`;
      return P;
    }
    P.rows = [owe, ['In your wallet', `${synMk(x)}${esc(syn(bal))} ${esc(sym)}`]];
    const b = pools.buyPlan(V.key, short);
    if (!b || (!b.ok && b.why === 'reading')) { P.cta = 'Reading the market…'; return P; }
    if (!b.ok) {
      P.err = true;
      P.hint = b.why === 'thin'
        ? `You hold ${syn(bal)} of the ${syn(m.debt)} ${sym} you owe, and the market cannot sell the ${syn(short)} more that closing takes now. Repay part of it, or close when the market holds more.`
        : `You hold ${syn(bal)} of the ${syn(m.debt)} ${sym} you owe. ${ui.market(V.key, sym)}`;
      return P;
    }
    P.buy = b;
    const eth = b.tokenIn === ZERO, need = eth ? b.maxIn + GAS_KEEP : b.maxIn;
    P.rows.push(['You pay', `${mk(b.qsym.toLowerCase())}${esc(unit(b, b.maxIn))} ${esc(b.qsym)}<small>buys ${esc(syn(b.out))} ${esc(sym)} · ${esc(b.tier ? `${b.tier} pool, ` : '')}${esc(b.fee)} fee</small>`], ...back);
    if (b.bal != null && b.bal < need) {
      P.cta = `Not enough ${b.qsym}`; P.err = true;
      P.hint = `Buying the rest takes about ${unit(b, b.maxIn)} ${b.qsym}${eth ? ' and a little for fees' : ''}; you hold ${M.fmtAmount(b.bal, b.qdec === 18 ? 6 : 2, b.qdec)}. Add some, then close.`;
      return P;
    }
    P.ok = true; P.cta = `Buy ${sym} and close vault`; P.bundled = !!S.batchOk && !eth;
    const qApprove = !eth && (b.allow ?? 0n) < b.maxIn ? 1 : 0, n = P.bundled ? 1 : qApprove + 2;
    const list = [...(qApprove ? [`approve ${b.qsym}`] : []), `buy ${sym}`, 'repay and take out your TAC'];
    P.hint = `${P.bundled ? 'One confirmation: your wallet sends it all together.' : `${n} confirmations in your wallet: ${list.join(', then ')}${sig ? ' (and a signature that costs nothing)' : ''}.`} Any ${sym} left over stays in your wallet.${ends}`;
    return P;
  }

  const explain = (x, e) => {
    const why = refusal(e);
    if (why) return E.failText(x, 'repay', e);
    return `${POOL_WHY[String(e?.data || '').slice(0, 10).toLowerCase()] || 'This would fail.'} Nothing was sent; the figures above are current.`;
  };
  const sim = (to, data, from, value = 0n) => rpc('eth_call', [{ from, to, data, ...(value ? { value: '0x' + value.toString(16) } : {}) }, 'latest']).then(() => ({ ok: true }), (e) => ({ ok: false, e }));

  // one transaction, tested first (`again`: how many more times a refusal is tried, for a node that has not yet seen what the step before it did): its hash once it has landed
  async function sendOne({ to, data, value = 0n }, from, confirm, again = 0) {
    say('Checking it first…');
    let s = await sim(to, data, from, value);
    for (let i = 0; i < again && !s.ok; i++) { await sleep(2000); s = await sim(to, data, from, value); }
    if (!s.ok) throw Object.assign(new Error('refused'), { sim: s.e });
    say(confirm);
    const h = await E.askTicket(() => wallet.sendTx({ to, data, from, ...(value ? { value } : {}) }));
    say(`Sent ${txLink(h)}. Waiting for it to land…`);
    if ((await wallet.receipt(h)).status !== '0x1') throw new Error(`The transaction failed (${h.slice(0, 10)}…). Nothing was lost but its network fee.`);
    return h;
  }

  async function oneByOne(V, P, from) {
    const x = P.x, b = P.buy, sym = x.sym, synth = x.s.synth;
    let approved = false;
    if (b) {
      if (b.tokenIn !== ZERO) {
        // everything first, as the account: a purchase or a repayment that would fail is found before the wallet is asked for anything
        const pre = await simulateBundle(rpc, from, closeCalls({ vault: V.addr, synth, from, debt: x.me.debt, collateral: x.me.collateral, synAllow: x.d.synAllow, b }));
        if (pre.ok === false) throw Object.assign(new Error('refused'), { sim: pre.e });
        const allow = wordAt(await E.ethCall(b.tokenIn, SEL.allowance + addrWord(from) + addrWord(b.pool)), 0);
        if (allow < b.maxIn) {
          say(`Approve in your wallet. It lets the market take exactly ${unit(b, b.maxIn)} ${b.qsym}.`);
          const a = await E.askTicket(() => wallet.sendTx({ to: b.tokenIn, data: encApprove(b.pool, b.maxIn), from }));
          say(`Waiting for the approval ${txLink(a)}`);
          if ((await wallet.receipt(a)).status !== '0x1') throw new Error('The approval did not go through.');
          approved = true;
        }
      }
      await sendOne(swapCall(b, from), from, `Confirm the purchase in your wallet: ${unit(b, b.maxIn)} ${b.qsym} for about ${E.syn(x, b.out)} ${sym}.`, approved ? 3 : 0);
    }
    // what the purchase left: read until the balance shows it (the node asked may be a block behind the one that took the transaction)
    let x2 = x;
    for (let i = 0; i < 6; i++) {
      await E.load(); x2 = E.derive(V);
      if (!b || (x2.d.synBal ?? 0n) >= x2.me.debt) break;
      await sleep(1500);
    }
    if ((x2.d.synBal ?? 0n) < x2.me.debt) throw new Error(`The purchase did not bring enough ${sym}. Nothing more was sent: press the button again.`);
    const acc = await E.withAccess({ V, token: x2.s.synth, amount: x2.me.debt, allowance: x2.d.synAllow ?? 0n, from,
      make: (p) => encMulticall([...(p ? [encPermit('permitSynth', p)] : []), encRepay(from, M.MAX_UINT), ...(x2.me.collateral > 0n ? [encWithdraw(M.MAX_UINT)] : [])]) });
    let ok = await sim(V.addr, acc.data, from);
    for (let i = 0; i < 3 && !ok.ok && (acc.approved || b) && ['access', 'balance'].includes(refusal(ok.e)); i++) { await sleep(1500); ok = await sim(V.addr, acc.data, from); }
    if (!ok.ok) throw Object.assign(new Error('refused'), { sim: ok.e });
    return sendOne({ to: V.addr, data: acc.data }, from, 'Confirm the transaction in your wallet. It repays the debt and takes your TAC out.');
  }

  async function together(V, P, from) {
    const x = P.x, calls = closeCalls({ vault: V.addr, synth: x.s.synth, from, debt: x.me.debt, collateral: x.me.collateral, synAllow: x.d.synAllow, b: P.buy });
    say('Checking it first…');
    const s = await simulateBundle(rpc, from, calls);
    if (s.ok === false) throw Object.assign(new Error('refused'), { sim: s.e });
    say(`Confirm in your wallet: ${P.buy ? 'the purchase, the repayment and the withdrawal' : 'the repayment and the withdrawal'} go as one transaction.`);
    try { return await E.askTicket(() => E.sendAsBundle(from, calls)); } catch (e) {
      // the engine has noted that this wallet cannot send a batch (so the next press goes a step at a time); its own words there are about price records
      if (!S.batchOk && /could not send these together/.test(e?.message || '')) throw new Error('Your wallet could not send these together. Nothing was sent: press the button again to go one step at a time.');
      throw e;
    }
  }

  async function run(V) {
    if (S.busy) return;
    if (!W.account) { hooks.connect(); return; }
    if (!V || !canAct()) return;
    const from = W.account, shown = plan(V);
    if (!shown.ok) return;
    S.busy = true; hooks.busy(true);
    try {
      say('Reading the vault and the market again…');
      await Promise.all([E.load(), pools.readNow(V.key)]);
      const P = plan(V), x = P.x;
      if (!P.ok) { say(`<span class="err">${P.hint || 'That is no longer possible.'} Nothing was sent; the figures above are current.</span>`); return; }
      if (P.buy && !shown.buy) { say(`<span class="err">The ${esc(P.x.sym)} in your wallet changed, so closing now takes a purchase. Nothing was sent; the figures above are current.</span>`); return; }
      if (P.buy && shown.buy && P.buy.maxIn > shown.buy.maxIn + shown.buy.maxIn / 100n) { say(`<span class="err">The price moved: it now takes ${esc(unit(P.buy, P.buy.maxIn))} ${esc(P.buy.qsym)}. Nothing was sent; the figures above are current.</span>`); return; }
      const collateral = x.me.collateral, sym = x.sym;
      const hash = await (P.bundled ? together(V, P, from) : oneByOne(V, P, from));
      hooks.sent?.();
      await Promise.all([E.load().catch(() => {}), pools.readNow(V.key)]);
      const x3 = E.derive(V), left = x3 ? x3.d.synBal ?? 0n : 0n;
      hooks.closed?.();
      say(`<span class="ok">Closed. ${collateral > 0n ? `${esc(E.tac(collateral))} TAC is back in your wallet.` : 'The debt is repaid.'}${left > 0n ? ` ${esc(E.syn(x3, left))} ${esc(sym)} is left over.` : ''}</span> ${txLink(hash)}`);
    } catch (e) {
      const x = E.derive(V);
      say(e instanceof StopWaiting ? esc(e.message) : e instanceof UserStopped ? esc(e.message) : e.sim ? `<span class="err">${esc(explain(x, e.sim))}</span>` : stopped(e) ? 'Cancelled. Nothing more was sent.' : `<span class="err">${E.errText(e)}</span>`);
    } finally { S.busy = false; hooks.busy(false); }
  }

  return { plan, run };
}
