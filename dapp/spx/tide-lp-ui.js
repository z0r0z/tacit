// The Tide Pool's Join and Leave panel on the SPX page (dapp/spx/tide-lp.js holds the logic; dapp/spx/tide.js the deployment, the wallet and the move from V1).
// Opened by front/main.js only once the Tide Pool is on chain. Every read that names the reader's account or amounts goes through the private route (tide.js `chainOf`).
// SPX/ETH is the one slot shown; the others are built the same way and appear only where the reader has a balance in them.
import { TIDE, chainOf, loadWallet, ensureStyle, selectors, deployed, sigText, amountText, el } from '/spx/tide.js?cb=00000000';
import { slotsOf, shown, quoteJoin, join, planLeave, leave, readExits, writeExits, exitTerms, canSettle, settle, positions, joinWarnings, parseUnits, shareOf, KIND, UNIT } from '/spx/tide-lp.js?cb=00000000';

const EXTRA = `
.tide.tide-lp .tl-tabs { display: flex; gap: 8px; }
.tide.tide-lp .tl-tabs button { flex: 1; min-height: 44px; padding: 10px; font: 900 13px/1.1 var(--disp); letter-spacing: .1em; color: var(--ink); background: var(--card); border: 2px solid var(--black); cursor: pointer; }
.tide.tide-lp .tl-tabs button[aria-pressed="true"] { color: #fff; background: var(--black); box-shadow: 4px 4px 0 var(--magenta); }
.tide.tide-lp fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-wrap: wrap; gap: 8px 16px; }
.tide.tide-lp fieldset legend { padding: 0; margin-bottom: 6px; font: 700 10px/1.2 var(--mono); letter-spacing: .14em; color: var(--mute); }
.tide.tide-lp fieldset label { display: inline-flex; gap: 6px; align-items: center; min-height: 32px; cursor: pointer; }
.tide.tide-lp fieldset input { accent-color: var(--magenta); margin: 0; }
.tide.tide-lp input[type="text"] { width: 100%; box-sizing: border-box; min-height: 48px; padding: 10px 12px; font: 700 16px/1.2 var(--mono); color: var(--ink); background: var(--card); border: 2px solid var(--black); border-radius: 0; }
.tide.tide-lp .tl-pane[hidden] { display: none; }
.tide.tide-lp .tl-pane { display: grid; gap: 14px; }
.tide.tide-lp .tl-warn { padding: 10px 12px; background: #fff3c4; border-left: 4px solid #e0a800; }
.tide.tide-lp .tl-pct { display: flex; gap: 8px; flex-wrap: wrap; }
.tide.tide-lp .tl-pos { display: grid; gap: 6px; padding: 12px; background: var(--lime); border: 2px solid var(--black); }
.tide.tide-lp .tl-pos small { font: 700 10px/1.2 var(--mono); letter-spacing: .14em; }
.tide.tide-lp .tl-pos strong { font: 900 18px/1.2 var(--disp); overflow-wrap: anywhere; }
`;

const READ_EVERY = 60e3;
const slotShown = (slots) => shown(slots)[0] || null;
const say2 = (e) => (e?.code === 4001 ? 'Cancelled. Nothing was sent.' : e?.message || String(e));
const shortAddr = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;

/// Draws the panel into `root`. `host` is the page's (pub, root, canResign, resign, address, provider). Called again it repaints.
export function mountTideLp(root, host, { dep = TIDE } = {}) {
  if (root.__tlp) { root.__tlp.host = host; root.__tlp.refresh(); return root.__tlp; }
  ensureStyle();
  if (!document.getElementById('tide-lp-css')) document.head.append(el('style', { id: 'tide-lp-css' }, EXTRA));
  root.classList.add('tide', 'tide-lp');
  const slots = slotsOf(dep), main = slotShown(slots);
  const S = { tab: 'join', pay: 'eth', amount: '', pct: 100, kind: 'eth', to: '', quote: null, qErr: '', plan: null, pErr: '', pos: null, exits: [], busy: false, msg: '', max: 0n, sel: null, d: null };
  const m = { host, refresh: () => look(), state: S };
  root.__tlp = m;
  const h = () => m.host;
  const say = (t) => { S.msg = t || ''; const p = root.querySelector('.td-say'); if (p) p.textContent = S.msg; };
  const needSlot = () => { if (!main) throw Object.assign(new Error('The Tide Pool has no open slot here.'), { said: true }); return main; };

  async function walletNow() {
    let r = h().root();
    if (!r && h().canResign()) { say('Sign once to open your Tide Pool keys.'); await h().resign({ onStep: say }); r = h().root(); }
    if (!r) throw Object.assign(new Error('This sign-in gives no Tide Pool keys. Sign in with an Ethereum wallet or a passkey.'), { said: true });
    return (await loadWallet(h())).forRoot(r);
  }
  const confirmSpend = (x) => globalThis.confirm([
    x.kind === 'send' ? 'Take liquidity out of your private balance, to the payout box below.' : 'Deposit into the Tide Pool.',
    x.pay ? `You pay: ${x.pay}` : '', x.note || '', x.more || '', x.recipient ? `Payout box: ${x.recipient}` : '',
  ].filter(Boolean).join('\n\n') + '\n\nContinue?');
  const act = async (fn) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    try { await fn(); } catch (e) { say(say2(e)); }
    S.busy = false; look();
  };

  // ---- reads --------------------------------------------------------------------------------------------------------------------------------
  async function look() {
    if (S.busy) return paint();
    try {
      S.sel ||= await selectors();
      S.d ||= await import('/vendor/tacit-deps.min.js');
      if (h().pub()) S.exits = readExits(h().pub());
      if (h().pub() && h().root()) {
        const w = (await loadWallet(h())).forRoot(h().root());
        const b = await w.balances();
        S.pos = await positions({ c: chainOf(), dep, slots, balances: b, sel: S.sel });
        S.max = main ? BigInt((await w.sendable(main.id).catch(() => ({ send: 0n }))).send || 0n) : 0n;
      } else S.pos = null;
    } catch { if (!S.msg) S.msg = 'Having trouble reading the Tide Pool right now. Nothing has moved; this keeps trying.'; }
    paint();
  }
  let qTimer = null, qSeq = 0;
  function requote() {
    S.quote = null; S.qErr = '';
    clearTimeout(qTimer);
    const slot = main, dec = S.pay === 'eth' ? 18 : slot?.tokenDecimals, amt = slot ? parseUnits(S.amount, dec) : null;
    if (!slot || !amt || amt <= 0n) { paint(); return; }
    const seq = ++qSeq;
    qTimer = setTimeout(async () => {
      try {
        S.sel ||= await selectors();
        const q = await quoteJoin({ c: chainOf(), dep, slot, pay: S.pay, amount: amt, sel: S.sel });
        if (seq !== qSeq) return;
        q.worth = null;
        S.quote = q;
      } catch (e) { if (seq !== qSeq) return; S.qErr = say2(e); }
      paint();
    }, 350);
    paint();
  }
  let pSeq = 0;
  async function replan() {
    S.plan = null; S.pErr = '';
    const slot = main, seq = ++pSeq;
    const units = slot && S.max > 0n ? shareOf(S.max, S.pct) : 0n;
    if (!slot || units <= 0n || !h().address()) { paint(); return; }
    try {
      S.sel ||= await selectors();
      S.d ||= await import('/vendor/tacit-deps.min.js');
      const w = await walletNow();
      const paid = await w.exitPays(slot.id, units);
      const to = (S.to || h().address()).trim();
      const plan = await planLeave({ c: chainOf(), dep, slot, units, kind: S.kind, recipient: to, settler: h().address(), paid, keccak: S.d.keccak_256, sel: S.sel, rand: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) });
      if (seq === pSeq) S.plan = plan;
    } catch (e) { if (seq === pSeq) S.pErr = say2(e); }
    paint();
  }

  // ---- actions ------------------------------------------------------------------------------------------------------------------------------
  const doJoin = () => act(async () => {
    const slot = needSlot(), amt = parseUnits(S.amount, S.pay === 'eth' ? 18 : slot.tokenDecimals);
    if (!amt) throw Object.assign(new Error('Enter an amount.'), { said: true });
    if (!h().address()) throw Object.assign(new Error('Connect an Ethereum wallet to pay from.'), { said: true });
    S.sel ||= await selectors();
    const w = await walletNow();
    const r = await join({ wallet: w, c: chainOf(), dep, slot, pay: S.pay, amount: amt, sel: S.sel, confirm: confirmSpend, address: h().address(), onStage: (st) => { if (st === 'approve') say('Approve in your wallet…'); else if (st === 'sign') say('Sign the Permit2 transfer in your wallet…'); else if (st === 'wallet') say('Confirm the deposit in your wallet…'); else if (st === 'sent') say('Sent. Waiting for Ethereum…'); } });
    S.amount = '';
    say(`Joined: ≈ ${sigText(r.quote.receive, 18)} ${slot.name} LP, private once the next block lands (usually 5 to 20 minutes).`);
  });
  const doLeave = () => act(async () => {
    const slot = needSlot();
    if (!S.plan) throw Object.assign(new Error(S.pErr || 'Nothing to take out yet.'), { said: true });
    const w = await walletNow();
    const rec = await leave({ wallet: w, slot, plan: S.plan, pub: h().pub(), confirm: (x) => confirmSpend({ ...x, recipient: S.plan.box }), onStage: (st) => { if (st === 'sending') say('Proving your exit on this device…'); } });
    S.plan = null;
    say(`Your exit is on its way to its payout box (${shortAddr(rec.box)}). Once a block takes it in, press SETTLE below.`);
  });
  const doSettle = (rec) => act(async () => {
    const slot = slots[rec.slot]; S.sel ||= await selectors();
    const hash = await settle({ c: chainOf(), slot, rec, host: h(), sel: S.sel });
    writeExits(h().pub(), readExits(h().pub()).filter((x) => x.box !== rec.box));
    say(`Settle sent (${shortAddr(hash)}). The payout lands in your account once Ethereum confirms.`);
  });
  const dropExit = (rec) => { if (!globalThis.confirm('Forget this exit here? Only do this once it has been paid. The box and its funds are not touched.')) return; writeExits(h().pub(), readExits(h().pub()).filter((x) => x.box !== rec.box)); look(); };

  // ---- the page -----------------------------------------------------------------------------------------------------------------------------
  const sea = el('div', { class: 'td-sea' });
  sea.innerHTML = '<svg class="td-wave" viewBox="0 0 1200 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 22 C100 6 200 38 300 22 S500 6 600 22 S800 38 900 22 S1100 6 1200 22 V46 H0 Z" fill="#fff" stroke="#0a0a0a" stroke-width="2"/></svg>'.repeat(2);
  sea.prepend(el('h2', {}, 'JOIN THE TIDE', el('span', {}, 'SPX/ETH LIQUIDITY, PRIVATE')));
  const body = el('div', { class: 'td-in' });
  root.replaceChildren(sea, body);
  const posBox = el('div'), tabs = el('div', { class: 'tl-tabs', role: 'tablist' }), joinPane = el('div', { class: 'tl-pane' }), leavePane = el('div', { class: 'tl-pane' }), exitsBox = el('div'), sayP = el('p', { class: 'td-say', role: 'status' });
  const amtIn = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': 'Amount to pay', placeholder: '0.0' });
  amtIn.addEventListener('input', () => { S.amount = amtIn.value; requote(); });
  const toIn = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Pay out to (leave empty for your connected account)', placeholder: 'your connected account' });
  toIn.addEventListener('input', () => { S.to = toIn.value; clearTimeout(toIn.__t); toIn.__t = setTimeout(replan, 400); });
  const quoteBox = el('div'), planBox = el('div'), joinBtn = el('button', { type: 'button', class: 'td-go' }, 'JOIN THE TIDE POOL'), leaveBtn = el('button', { type: 'button', class: 'td-go' }, 'TAKE IT OUT');
  joinBtn.addEventListener('click', doJoin); leaveBtn.addEventListener('click', doLeave);
  const radio = (name, value, label, get, set) => { const i = el('input', { type: 'radio', name: `tl-${name}`, value }); i.addEventListener('change', () => { set(value); }); i.checked = get() === value; return el('label', {}, i, el('span', {}, label)); };
  const tabBtn = (id, t) => { const b = el('button', { type: 'button', role: 'tab', 'aria-pressed': String(S.tab === id) }, t); b.addEventListener('click', () => { S.tab = id; if (id === 'leave') replan(); paint(); }); return b; };
  const payName = main ? main.tokenSymbol : 'SPX';
  const payFs = el('fieldset', {}, el('legend', {}, 'PAY WITH'), radio('pay', 'eth', 'ETH', () => S.pay, (v) => { S.pay = v; requote(); }), radio('pay', 'token', payName, () => S.pay, (v) => { S.pay = v; requote(); }));
  const kindFs = el('fieldset', {}, el('legend', {}, 'GET PAID IN'), radio('kind', 'eth', 'ETH', () => S.kind, (v) => { S.kind = v; replan(); }), radio('kind', 'token', payName, () => S.kind, (v) => { S.kind = v; replan(); }), radio('kind', 'lp', 'Liquidity (LP) tokens', () => S.kind, (v) => { S.kind = v; replan(); }));
  const pctRow = el('div', { class: 'tl-pct' }, ...[25, 50, 100].map((p) => { const b = el('button', { type: 'button', class: 'td-btn alt' }, `${p}%`); b.addEventListener('click', () => { S.pct = p; replan(); paint(); }); return b; }));
  joinPane.append(payFs, el('label', {}, el('small', { class: 'td-small' }, 'AMOUNT'), amtIn), quoteBox, joinBtn,
    el('p', { class: 'td-small' }, 'One transaction: your payment buys the pair\'s liquidity and deposits it, and what you hold afterwards is a private balance. The deposit itself is public on Ethereum, as any deposit is; what you hold and every send and exit after it is private.'));
  leavePane.append(kindFs, el('div', {}, el('small', { class: 'td-small' }, 'HOW MUCH OF YOUR PRIVATE BALANCE'), pctRow), el('label', {}, el('small', { class: 'td-small' }, 'PAY OUT TO'), toIn), planBox, leaveBtn,
    el('p', { class: 'td-small' }, 'Your exit is private, and pays a one-time payout box that sends your ETH, token or LP to the account above. The box\'s address names that account and the least you accept, so it is public once it is paid. ETH or token payouts are settled by your own account before their deadline, and after it anyone may settle them as LP, so nothing is ever stuck.'));
  body.append(el('p', {}, 'Put ETH or SPX into SPX/ETH liquidity in one step. It earns the pair\'s trading fees and a share of every private send\'s fee, and what you hold stays private. Leave to ETH, SPX or liquidity tokens whenever you like.'), posBox, tabs, joinPane, leavePane, exitsBox, sayP);

  function paint() {
    const signed = !!h().pub();
    posBox.replaceChildren(...(!signed ? [el('button', { type: 'button', class: 'td-go', onclick: () => h().signIn() }, 'SIGN IN TO JOIN OR LEAVE')]
      : S.pos == null ? [el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => act(async () => { await walletNow(); }) }, 'SHOW MY TIDE POOL BALANCE')]
      : S.pos.length ? S.pos.map((p) => el('div', { class: 'tl-pos' }, el('small', {}, `YOUR ${p.slot.name.toUpperCase()} POSITION, PRIVATE`), el('strong', {}, `≈ ${sigText(p.lp, 18)} LP`),
          p.worth ? el('em', {}, `worth ≈ ${amountText(p.worth.token, p.slot.tokenDecimals, p.slot.tokenDecimals > 8 ? 0 : 2)} ${p.slot.tokenSymbol} + ${sigText(p.worth.eth, 18, 3)} ETH at the pair's reserves now`) : null))
      : [el('p', { class: 'td-small' }, 'You hold nothing in the Tide Pool yet.')]));
    tabs.replaceChildren(tabBtn('join', 'JOIN'), tabBtn('leave', 'LEAVE'));
    joinPane.hidden = S.tab !== 'join'; leavePane.hidden = S.tab !== 'leave';
    // join
    const amt = main ? parseUnits(S.amount, S.pay === 'eth' ? 18 : main.tokenDecimals) : null, q = S.quote;
    const warns = main && amt && S.pay === 'eth' ? joinWarnings(main, amt) : [];
    quoteBox.replaceChildren(...[
      q ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU GET, AT LEAST'), el('strong', {}, `≈ ${sigText(q.receive, 18)} LP`),
        el('em', {}, `price limit ${Number(q.bps) / 100}%: it fails, spending only gas, if it would give less. Up to ${sigText(q.change, 18)} LP of change comes back to your wallet.`)) : null,
      S.qErr ? el('p', { class: 'tl-warn' }, S.qErr) : null,
      ...warns.map((t) => el('p', { class: 'tl-warn' }, t)),
    ].filter(Boolean));
    joinBtn.disabled = S.busy || !q || !h().pub(); joinBtn.textContent = S.busy ? 'WORKING…' : 'JOIN THE TIDE POOL';
    // leave
    const p = S.plan;
    planBox.replaceChildren(...[
      S.max <= 0n && signed && S.pos ? el('p', { class: 'td-small' }, 'Nothing to take out yet.') : null,
      p ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU GET, AT LEAST'), el('strong', {}, `${p.kind === 'lp' ? `${sigText(p.minOut, 18)} LP` : p.kind === 'eth' ? `${sigText(p.minOut, 18, 4)} ETH` : `${amountText(p.minOut, main?.tokenDecimals ?? 8, 2)} ${main?.tokenSymbol || ''}`}`),
        el('em', {}, `limit ${Number(p.bps) / 100}% under the pool's own quote; to ${shortAddr(p.terms.recipient)}${p.kind === 'lp' ? '' : `, settled by ${shortAddr(p.terms.settler)} before ${new Date(Number(p.terms.deadline) * 1000).toLocaleTimeString()}, then as LP`}.`)) : null,
      S.pErr ? el('p', { class: 'tl-warn' }, S.pErr) : null,
    ].filter(Boolean));
    leaveBtn.disabled = S.busy || !p;
    // exits in flight
    const rows = S.exits.map((rec) => {
      const t = exitTerms(rec), late = BigInt(Math.floor(Date.now() / 1000)) > t.deadline;
      return el('li', {}, el('div', {}, el('b', {}, `${sigText(BigInt(rec.paid) * UNIT, 22)} exit`), ` to ${shortAddr(t.recipient)} as ${['LP', 'ETH', 'token'][t.kind]}${late && t.kind !== KIND.lp ? ': past its deadline, it now pays as LP' : ''}`, el('em', {}, `box ${shortAddr(rec.box)}`)),
        el('div', { class: 'td-acts' }, el('button', { type: 'button', class: 'td-btn', disabled: S.busy, onclick: () => doSettle(rec) }, 'SETTLE'), el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => dropExit(rec) }, 'FORGET')));
    });
    exitsBox.replaceChildren(...(rows.length ? [el('div', { class: 'td-boxes' }, el('small', {}, 'EXITS WAITING TO BE SETTLED'), el('ul', {}, ...rows),
      el('p', { class: 'td-small' }, 'A block has to take your private exit in before it can be settled (usually 5 to 20 minutes). If SETTLE says it is too early, wait and press again.'))] : []));
    sayP.textContent = S.msg;
  }
  paint(); look();
  setInterval(() => { if (!document.hidden && !S.busy) look(); }, READ_EVERY).unref?.();
  return m;
}
