// The wallet chip in a page's header: connects an Ethereum account, and shows the one that is connected. A page drives it through what makeConnect returns.
import { announceWalletConnect, wcSheets, WC_PROJECT_ID } from '/walletconnect.js?cb=dc58f42a';
import { makeWallet, UserStopped } from '/trade/wallet.js?cb=de572451';
import { overlay, esc } from '/trade/sheet.js?cb=222af970';
import { rpc, RPCS, short, $ } from '/trade/util.js?cb=d4b2bf29';

export { UserStopped };

const soon = window.requestIdleCallback || ((f) => setTimeout(f, 1500));
const sheetCode = () => import('/trade/sign-in.js?cb=569081b4');

export function makeConnect({ describe, name = 'tacit trade', rpc: read = rpc, rows = () => '', wire = () => {}, leave = () => {}, busy = () => false, say = () => {}, onChange = () => {}, restore = true, rewards = true, idle = 'Connect' }) {
  const sheets = wcSheets((title, onClose) => overlay({ title, slim: true, onClose }), { qrFirst: true });
  const WC = announceWalletConnect({
    projectId: WC_PROJECT_ID, chains: [1], rpcMap: { 1: RPCS[0] },
    metadata: { name, description: describe, url: location.origin, icons: [`${location.origin}/tac-logo.png`] },
    onPair: sheets.onPair, onAsk: sheets.onAsk,
  });
  const wallet = makeWallet({ rpc: read, busy, leave: (p) => (p?.isWalletConnect ? WC.disconnect() : null) });
  const W = wallet.state;

  let asking = null, changing = false;
  // Resolves true once an account is connected, or false when it was left. A second call joins the one under way.
  function connect() {
    if (asking) return asking;
    asking = sheetCode().then((m) => m.connectSheet(wallet)).catch((e) => { say(esc(e?.message || 'The wallet did not connect.'), true); return false; }).finally(() => { asking = null; renderChip(); });
    renderChip();
    return asking;
  }
  async function changeAccount() {
    if (asking || changing) return;
    if (W.prov?.isWalletConnect) { await leaveAccount(); await connect(); return; }
    changing = true; renderChip();
    try { await wallet.chooseAccount(); }
    catch (e) { say(esc(e instanceof UserStopped ? 'Account not changed.' : (e.message || 'The wallet did not change account.')), !(e instanceof UserStopped)); }
    finally { changing = false; renderChip(); }
  }
  async function leaveAccount() { const addr = W.account; await leave(addr); await wallet.disconnect(); }
  // the account connected here, for a sign-in that is to use it (sign-in.js `here`)
  const here = () => (!W.account || !W.prov ? null : W.prov.isWalletConnect ? { wc: true, address: W.account } : { uuid: W.uuid, address: W.account });

  function renderChip() {
    const on = !!W.account, wrong = on && W.chain && W.chain !== '0x1', waits = !!asking || changing;
    if (on) (globalThis.__tacitOwn ||= new Set()).add(W.account.toLowerCase());          // (said before the page draws this account: its picture is asked for by the private route, pfp.js)
    $('#wallet-dot').classList.toggle('on', on && !wrong && !waits); $('#wallet-dot').classList.toggle('warn', !!wrong || waits);
    $('#wallet-label').textContent = on ? short(W.account, 4) : idle;
    $('#wallet-chip').setAttribute('aria-label', waits ? 'Waiting for your wallet' : on ? `Wallet ${W.account}${wrong ? ', on another network' : ''}` : idle === 'Connect' ? 'Connect a wallet' : idle);
    $('#wallet-chip').toggleAttribute('aria-busy', waits);
    if (on) import('/pfp-ui.js?cb=e6ca42a8').then((m) => m.paintChip(W.account)).catch(() => {}); else document.getElementById('wallet-pfp')?.remove();
    $('#wallet-chip').title = waits ? 'Waiting for your wallet…' : wrong ? 'Your wallet is on another network. It is asked to switch to Ethereum when you send.' : '';
  }
  function accountSheet() {
    const o = overlay({ title: 'Wallet', slim: true }), addr = W.account;
    const wrong = W.chain && W.chain !== '0x1', stop = busy(), app = W.prov?.peerName?.();
    o.body.innerHTML = `<div class="acct"><button class="acct-face" type="button" data-pfp aria-label="Choose a picture" title="Choose a picture"><img alt="" width="44" height="44"></button>
        <div><b>${esc(W.name)}${app ? ` · ${esc(app)}` : ''}</b><span class="addr-s">${esc(addr)}</span></div></div>
      ${wrong ? '<div class="kv"><span>Network</span><b>Not Ethereum <button class="linkbtn" type="button" data-switch>Switch</button></b></div>' : ''}${rows()}
      <div class="acct-do"><button class="btn ghost" type="button" data-copy>Copy address</button>${stop ? '' : '<button class="btn ghost" type="button" data-change>Change account</button>'}${rewards ? `<a class="btn ghost" href="/rewards/?q=${esc(addr)}">Rewards →</a>` : ''}<button class="btn ghost" type="button" data-leave${stop ? ' disabled' : ''}>Disconnect</button></div>${stop ? '<p class="note">Something is in progress; disconnect when it ends.</p>' : ''}`;
    const on = (s, run) => o.body.querySelector(s)?.addEventListener('click', run), face = o.body.querySelector('.acct-face img'), own = $('#wallet-pfp')?.getAttribute('src');
    if (own) face.src = own; else import('/wallet-avatar.js?cb=434041ab').then((m) => { face.src = m.walletAvatarSrc(addr); }, () => {});
    on('[data-switch]', (e) => { e.target.disabled = true; wallet.ensureMainnet().then(() => { o.close(); renderChip(); }, () => { e.target.disabled = false; }); });
    on('[data-copy]', (e) => navigator.clipboard?.writeText(addr).then(() => { e.target.textContent = 'Copied'; }, () => { e.target.textContent = 'Could not copy'; }));
    on('[data-change]', () => { o.close(); changeAccount(); });
    on('[data-pfp]', () => { o.close(); import('/pfp-ui.js?cb=e6ca42a8').then((m) => m.openPicker({ W, wallet, onDone: renderChip })).catch(() => say('The picture picker could not open. Try again.', true)); });
    on('[data-leave]', async () => { o.close(); await leaveAccount(); });
    wire(o.body, o.close);
  }
  $('#wallet-chip').addEventListener('click', () => { if (W.account) accountSheet(); else connect(); });
  let owedFor = null;
  const markOwed = (on) => { const nav = document.querySelector('header.top .sn'); if (nav) { nav.toggleAttribute('data-owed', !!on); document.documentElement.toggleAttribute('data-owed', !!on); nav.querySelector('a[href="/rewards/"]')?.setAttribute('aria-label', on ? 'Rewards, something to claim' : 'Rewards'); } };
  function checkOwed() {
    const a = W.account ? W.account.toLowerCase() : null;
    if (!rewards || a === owedFor) return;
    owedFor = a; markOwed(false);
    if (a) soon(() => import('/trade/rewards-dot.js?cb=220b00bc').then((m) => m.owedDot(a, (on) => { if (owedFor === a) markOwed(on); })).catch(() => {}));
  }
  wallet.onChange(() => { renderChip(); onChange(); checkOwed(); });
  const restoreLast = () => wallet.restore().catch(() => {});
  (restore ? restoreLast() : Promise.resolve()).then(() => { if (!W.account) soon(() => { sheetCode().catch(() => {}); }); });
  renderChip();
  window.walletPressed?.(connect);                      // a press made before this was here (side-early.js)
  return { wallet, W, connect, changeAccount, here, renderChip, restore: restoreLast };
}
