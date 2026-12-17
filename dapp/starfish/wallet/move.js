// "Move to Starfish beta": TAC leaves the Tacit chain by an ordinary withdrawal to this wallet's own beta deposit box, and the box is completed
// into a Starfish note with one confirmation. Nothing here uses the Tacit chain's migrate operation or a move between Starfish deployments.
import { confirmV2Spend } from '/starfish/wallet/starfish-v2.js?cb=7a07e240';
import { rememberBox, tacRoom } from '/starfish/wallet/move-guard.js?cb=933eedef';
const TAC = 2, UNIT = 10n ** 10n;
const M = { box: null, index: null, held: 0n, room: null, busy: false, at: null };
const show = (u) => (Number(u / 10n ** 4n) / 1e4).toLocaleString('en-US', { maximumFractionDigits: 4 });
const el = (tag, text) => { const e = document.createElement(tag); if (text != null) e.textContent = text; return e; };
export function paintMove(root, env) {
  root.textContent = '';
  root.append(el('h2', 'Move to Starfish beta'));
  const w = env.wallet();
  if (!w) { root.append(el('p', 'TAC on the Tacit chain moves over in two steps: withdraw it to your deposit box, then complete the box. Connect and sign above to see your box.')); return; }
  const btn = (label, fn, off = false) => { const b = el('button', label); b.type = 'button'; b.disabled = M.busy || off; b.addEventListener('click', () => run(fn)); return b; };
  const run = async (fn) => {
    M.busy = true; paintMove(root, env);
    try { await fn(); } catch (e) { env.say(e?.message || String(e)); }
    M.busy = false; paintMove(root, env);
  };
  const look = async () => {
    const { short } = await w.ready;
    const box = await w.newBox(TAC);
    const rec = JSON.parse(localStorage.getItem(`tacit-v2-box:${short}:${TAC}`) || 'null');
    if (!rec || rec.address !== box) throw new Error('The deposit box could not be read back. Nothing was sent.');
    const r = await tacRoom(env.read, box);
    Object.assign(M, { box, index: rec.index, held: r.held, room: r.room, at: env.address() });
    rememberBox(box);
  };
  if (!M.box || M.at !== env.address()) { root.append(btn('Show my TAC deposit box', async () => { env.say(''); await look(); })); return; }
  root.append(el('p', '1. In your Tacit wallet, send TAC to this address as a withdrawal:'));
  root.append(el('code', M.box));
  root.append(el('p', M.room > 0n ? `${show(M.room)} TAC fits into Starfish beta right now.` : 'Starfish beta has no room for more TAC right now.'));
  if (M.room > 0n) {
    root.append(btn('Copy address', async () => { await navigator.clipboard.writeText(M.box); env.say('Copied.'); }));
    const a = el('a', 'Open my Tacit wallet'); a.href = '/'; a.target = '_blank'; a.rel = 'noopener'; root.append(a);
  }
  root.append(el('p', `2. In the box: ${show(M.held)} TAC.`));
  root.append(btn('Check the box', look));
  if (M.held > 0n) {
    root.append(btn(`Complete: ${show(M.held)} TAC into Starfish beta`, async () => {
      const now = await tacRoom(env.read), units = M.held;
      if (units > now.room) throw new Error(`Only ${show(now.room)} TAC fits into Starfish beta right now. The TAC stays in your box.`);
      env.say('Proving on this device…');
      const r = await w.completeBox(M.index, TAC, units, { confirm: info => !info.uncertain || confirmV2Spend(info) });
      env.say(`Sent${r?.txHash ? ` (${String(r.txHash).slice(0, 12)}…)` : ''}. Your balance shows once a block takes it in.`);
    }));
    root.append(btn('Send it back to my address', async () => {
      const r = await w.reclaimBox(M.index, TAC, env.address(), { token: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279' });
      env.say(`Sent (${String(r.txHash).slice(0, 12)}…).`);
    }));
  }
}
