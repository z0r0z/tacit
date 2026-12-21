// Receive uses one counter across assets. After a restore a TAC box can be
// several indices in, outside the separate range used by the V1 Move panel.
import { formatUnits } from '/starfish/wallet/starfish-v2.js?cb=1effc4aa';

const SIZE = 5;
const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && BigInt(value) !== 0n;
const amount = value => value == null ? 'unknown' : formatUnits(value, 18, 18) + ' TAC';

export async function earlierBoxes(wallet, rpc, start, active) {
  if (!Number.isSafeInteger(start) || start < 0 || start > 0xffffffff - SIZE) throw new RangeError('Invalid box range');
  const { info } = await wallet.ready;
  if (!active()) return [];
  if (!address(info.tac) || !address(info.boxes)) throw new Error('Missing deployment');
  const optional = async fn => { try { return await fn(); } catch { return null; } };
  const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
  const contract = selector => optional(async () => {
    const value = await call(info.boxes, selector);
    if (typeof value !== 'string' || !/^0x0{24}[0-9a-f]{40}$/i.test(value)) return null;
    const addr = '0x' + value.slice(-40).toLowerCase();
    return address(addr) ? addr : null;
  });
  // Look up LIVE() and LIVE_TAC() on this deployment's boxes contract.
  const [live, token] = await Promise.all([contract('0x2a92ee8b'), contract('0x5d0b5bdb')]);
  const rows = [];
  for (let index = start; index < start + SIZE && active(); index++) {
    const box = await wallet.boxAt(index, 2);
    if (!active()) return [];
    if (!address(box)) throw new Error('Invalid box address');
    const quantity = (to, selector) => optional(async () => {
      const value = await call(to, selector + box.slice(2).padStart(64, '0'));
      return typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) ? BigInt(value) : null;
    });
    const [held, owed, deployed] = await Promise.all([
      quantity(info.tac, '0x70a08231'),
      live && token === info.tac.toLowerCase() ? quantity(live, '0xdf18e047') : null,
      optional(async () => {
        const code = await rpc('eth_getCode', [box, 'latest']);
        return typeof code === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(code) ? code.length > 2 : null;
      }),
    ]);
    rows.push({ index, box, held, owed, deployed });
  }
  return rows;
}

export function mountEarlierBoxes(panel, rpc, network) {
  const find = selector => panel.querySelector(selector);
  const clear = find('[data-clear]');
  const next = find('[data-next]'), retry = find('[data-retry]'), status = find('[role=status]'), list = find('ul');
  find('[data-network]').textContent = network;
  let getWallet = null, generation = 0, start = 0;
  function reset(current) {
    generation++;
    getWallet = current;
    panel.hidden = !getWallet;
    panel.open = false;
    list.replaceChildren();
    status.textContent = '';
    start = 0;
    next.textContent = 'Check TAC boxes 0–4';
    next.disabled = retry.disabled = false;
    clear.hidden = retry.hidden = true;
  }
  async function scan(from) {
    if (!getWallet || next.disabled) return;
    const id = generation, active = () => id === generation;
    clear.hidden = false;
    next.disabled = retry.disabled = true;
    status.textContent = 'Checking through the private route…';
    try {
      const wallet = getWallet();
      if (!wallet) {
        status.textContent = 'Wait for the wallet to finish opening, then try again.';
        return;
      }
      const rows = await earlierBoxes(wallet, rpc, from, active);
      if (!active()) return;
      const items = rows.map(({ index, box, held, owed, deployed }) => {
        const li = document.createElement('li');
        li.textContent = `Box ${index} · ${box}\nHeld: ${amount(held)} · V1 owes: ${amount(owed)}\nContract deployed: ${deployed == null ? 'unknown' : deployed ? 'yes' : 'no'}`;
        return li;
      });
      while (list.children.length > from) list.lastElementChild.remove();
      list.append(...items);
      start = from + SIZE;
      const partial = rows.some(r => r.held == null || r.owed == null || r.deployed == null);
      status.textContent = `Checked boxes ${from}–${start - 1}. ` + (partial ? 'Some reads failed. Unknown amounts may still hold funds.' : '');
      next.textContent = `Check TAC boxes ${start}–${start + SIZE - 1}`;
      retry.hidden = !partial;
    } catch {
      if (active()) status.textContent = 'Could not check these boxes. Try again in a minute.';
    } finally {
      if (active()) next.disabled = retry.disabled = false;
    }
  }
  clear.onclick = () => { reset(getWallet); panel.open = true; next.focus(); };
  next.onclick = () => scan(start);
  retry.onclick = () => scan(start - SIZE);
  return reset;
}
