// "Your .wei name": claim one, or use one already held. Claiming is the contract's own two steps (wns.js): reserve the
// name, wait a minute, register it; then it is made the name the wallet goes by. What is reserved is kept in this
// browser, so closing the page in that minute costs nothing.
import { rpc } from '/trade/util.js?cb=d4b2bf29';
import { UserStopped } from '/trade/connect.js?cb=942e6237';
import { learnWeiName, weiName } from '/wei-names.js?cb=d0bff2f7';
import { MAX_AGE, MIN_AGE, WNS, YEAR_NOTE, available, canUse, cleanLabel, commitData, commitmentOf, committedAt, ether, price, primaryData, revealData, tokenId, validLabel } from '/chat/wns.js?cb=fc283797';

const read = (data) => rpc('eth_call', [{ to: WNS, data }, 'latest']);
// the wait is measured by the chain's clock, which is the one the contract reads: this computer's may be wrong
const chainTime = async () => Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
const KEY = (account) => 'tacit-chat-wei:' + account;
const kept = (account) => { try { return JSON.parse(localStorage.getItem(KEY(account))); } catch { return null; } };
const keep = (account, v) => { try { v ? localStorage.setItem(KEY(account), JSON.stringify(v)) : localStorage.removeItem(KEY(account)); } catch { /* a convenience */ } };
const el = (tag, className = '', text = '') => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };

const sending = new Set();   // accounts with a transaction out, kept across closing and reopening the dialog
export function openName({ wallet, W, onDone = () => {} }) {
  const account = String(W.account).toLowerCase();
  const d = el('dialog', 'namebox'), h = el('h2', '', 'Your .wei name');
  const lead = el('p', 'lead', weiName(account) ? `You show as ${weiName(account)}.` : 'Show a name in the room instead of your address. Claim a new one, or type one this wallet already holds.');
  const field = el('label', 'namefield'), input = el('input'), suffix = el('span', '', '.wei');
  Object.assign(input, { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxLength: 67, placeholder: 'yourname' });
  input.setAttribute('aria-label', 'Name');
  field.append(input, suffix);
  const status = el('p', 'status'), go = el('button', 'btn'), close = el('button', 'btn ghost', 'Close');
  status.setAttribute('role', 'status');
  go.type = close.type = 'button';
  d.append(h, lead, field, status, go, close, el('p', 'fine', YEAR_NOTE));
  d.setAttribute('aria-label', 'Your .wei name');
  document.body.append(d);
  let timer = null, asked = 0, working = false, plan = null;
  d.onclose = () => { clearTimeout(timer); d.remove(); };
  close.onclick = () => d.close();
  const say = (text, bad = false) => { status.textContent = text; status.classList.toggle('err', bad); };
  const offer = (label, run) => { go.textContent = label; go.disabled = !run; plan = run; };

  // every step is a transaction the wallet shows; it has to still be the same wallet
  const send = async (data, value = 0n) => {
    if (sending.has(account)) throw new Error('A transaction for this is still waiting. Give it a moment.');
    sending.add(account);
    let r;
    try {
      const hash = await wallet.sendTx({ to: WNS, data, value, from: account });
      say('Waiting for the network…');
      r = await wallet.receipt(hash);
    } finally { sending.delete(account); }
    if (r.status !== '0x1') throw new Error('The transaction failed. Only its network fee was spent.');
  };
  async function work(steps) {
    if (working) return;
    working = true; input.disabled = true; offer('Working…', null);
    try {
      if (String(W.account || '').toLowerCase() !== account) throw new Error('The wallet’s account changed. Open this again.');
      await steps();
    } catch (e) {
      working = false; input.disabled = false;
      say(e instanceof UserStopped ? 'Canceled.' : e.message || 'That did not work.', true);
      offer('Try again', resume);   // from wherever it got to: a name already reserved or registered is not paid for twice
      return;
    }
    working = false; input.disabled = false;
  }
  // the last step, on its own or straight after registering
  const setName = async (label) => {
    say('Set it as your name: confirm in your wallet.');
    await send(primaryData(tokenId(label)));
    keep(account, null);
    learnWeiName(account, label + '.wei');
    lead.textContent = `You show as ${label}.wei.`;
    field.hidden = true; go.hidden = true; close.textContent = 'Done'; close.className = 'btn';
    say('Done. The room shows your name.');
    onDone();
  };
  const finish = (label) => work(() => setName(label));

  // reserved: count down, then register
  function waiting(p) {
    input.value = p.label; input.disabled = true;
    let missed = 0;
    const tick = async () => {
      if (!d.isConnected) return;
      let at = 0, now = 0;
      try { [at, now] = await Promise.all([committedAt(read, commitmentOf(p.label, account, p.secret)), chainTime()]); } catch { /* asked again */ }
      const left = at && now ? at + MIN_AGE - now : null;
      if (at && now > at + MAX_AGE) { keep(account, null); input.disabled = false; return look(); }
      if (!at && now && ++missed > 30) { keep(account, null); input.disabled = false; return look(); }
      if (left === null || left > 0) {
        offer(left === null ? 'Waiting…' : `Step 2 in about ${Math.max(5, Math.ceil((left + 6) / 5) * 5)}s`, null);
        say(`${p.label}.wei is being reserved. You can close this and come back.`);
        // nothing on chain after a while: the first transaction may never have been sent
        if (!at && missed > 5) offer('Start over', () => { clearTimeout(timer); keep(account, null); input.disabled = false; look(); });
        timer = setTimeout(tick, 4000);
        return;
      }
      say(`Ready to register ${p.label}.wei.`);
      offer('Register (step 2 of 3)', () => work(async () => {
        const cost = await price(read, p.label);
        say(`Confirm ${ether(cost)} in your wallet.`);
        await send(revealData(p.label, p.secret), cost);
        keep(account, { label: p.label, registered: true });
        await setName(p.label);
      }));
    };
    tick();
  }
  const reserve = (label, cost) => work(async () => {
    const secret = '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    keep(account, { label, secret });   // kept before it is sent
    say('Step 1 of 3: confirm in your wallet. It only costs the network fee; the name costs ' + ether(cost) + ' at step 2.');
    try { await send(commitData(commitmentOf(label, account, secret))); }
    catch (e) { if (e instanceof UserStopped) keep(account, null); throw e; }
    working = false;
    waiting({ label, secret });
  });

  async function look() {
    clearTimeout(timer);
    const label = cleanLabel(input.value), mine = ++asked;
    offer('Claim', null);
    if (!label) return say('');
    if (!validLabel(label)) return say('Letters, numbers and dashes.', true);
    say('Looking…');
    try {
      if (await available(read, label)) {
        const cost = await price(read, label);
        if (mine !== asked) return;
        say(`${label}.wei is free: ${ether(cost)} a year, plus network fees. Three confirmations.`);
        offer('Claim it', () => reserve(label, cost));
      } else {
        const own = await canUse(read, label, account);
        if (mine !== asked) return;
        if (!own) return say(`${label}.wei is taken.`, true);
        say(`${label}.wei is yours.`);
        offer('Use this name', () => finish(label));
      }
    } catch { if (mine === asked) say('The name could not be looked up. Try again.', true); }
  }
  // where a claim begun earlier stands; with none, what is typed is looked up
  function resume() {
    const pending = kept(account);
    if (pending?.registered) { input.value = pending.label; say(`${pending.label}.wei is yours. One confirmation left.`); offer('Set as my name (step 3 of 3)', () => finish(pending.label)); }
    else if (pending?.secret) waiting(pending);
    else { look(); input.focus(); }
  }
  input.oninput = () => { clearTimeout(timer); asked++; offer('Claim', null); say(''); timer = setTimeout(look, 350); };
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (plan) plan(); else look(); } };
  go.onclick = () => plan?.();
  offer('Claim', null);
  d.showModal();
  resume();
}
