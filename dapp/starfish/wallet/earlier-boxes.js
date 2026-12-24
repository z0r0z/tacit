// Receive uses one counter across assets. After a restore a TAC box can be
// several indices in, outside the separate range used by the V1 Move panel.
import { formatUnits } from '/starfish/wallet/starfish-v2.js?cb=55f73af6';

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
    return '0x' + value.slice(-40).toLowerCase();
  });
  // Look up LIVE() and LIVE_TAC() on this deployment's boxes contract.
  const [live, token] = await Promise.all([contract('0x2a92ee8b'), contract('0x5d0b5bdb')]);
  // TacitV2Boxes sets both immutable addresses to zero without a V1 deployment.
  // A failed or inconsistent pair still leaves the amount unknown.
  const noV1 = live === '0x' + '0'.repeat(40) && token === live;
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
      address(live) && token === info.tac.toLowerCase() ? quantity(live, '0xdf18e047') : null,
      optional(async () => {
        const code = await rpc('eth_getCode', [box, 'latest']);
        return typeof code === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(code) ? code.length > 2 : null;
      }),
    ]);
    rows.push({ index, box, held, owed, deployed, noV1 });
  }
  return rows;
}

export function mountEarlierBoxes(panel, rpc, network) {
  const find = selector => panel.querySelector(selector);
  const clear = find('[data-clear]');
  const next = find('[data-next]'), retry = find('[data-retry]'), status = find('[role=status]'), list = find('ul');
  find('[data-network]').textContent = network;
  let getWallet = null, generation = 0, start = 0;
  const incomplete = new Set();
  function reset(current) {
    generation++;
    getWallet = current;
    panel.hidden = !getWallet;
    panel.open = false;
    list.replaceChildren();
    status.textContent = '';
    start = 0;
    incomplete.clear();
    next.textContent = 'Check TAC boxes 0–4';
    next.disabled = retry.disabled = false;
    clear.hidden = retry.hidden = true;
    retry.textContent = 'Retry incomplete checks';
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
      const items = rows.map(({ index, box, held, owed, deployed, noV1 }) => {
        const li = document.createElement('li');
        li.textContent = `Box ${index} · ${box}\nHeld: ${amount(held)} · ${noV1 ? 'V1 not configured' : 'V1 owes: ' + amount(owed)}\nContract deployed: ${deployed == null ? 'unknown' : deployed ? 'yes' : 'no'}`;
        return li;
      });
      // Retry one page in place. Rotate incomplete pages so a persistent
      // failure cannot prevent retrying another range.
      if (from === start) {
        list.append(...items);
        start += SIZE;
      } else {
        items.forEach((item, i) => list.children[from + i].replaceWith(item));
      }
      incomplete.delete(from);
      if (rows.some(r => r.held == null || (!r.noV1 && r.owed == null) || r.deployed == null)) incomplete.add(from);
      status.textContent = `Checked boxes ${from}–${from + SIZE - 1}.` + (incomplete.size ? ' Some results are unknown. These boxes may still hold funds.' : '');
      next.textContent = `Check TAC boxes ${start}–${start + SIZE - 1}`;
      retry.hidden = !incomplete.size;
      if (incomplete.size) {
        const first = incomplete.values().next().value;
        retry.textContent = `Retry TAC boxes ${first}–${first + SIZE - 1}`;
      }
    } catch {
      if (active()) status.textContent = 'Could not check these boxes. Try again in a minute.';
    } finally {
      if (active()) next.disabled = retry.disabled = false;
    }
  }
  clear.onclick = () => { reset(getWallet); panel.open = true; next.focus(); };
  next.onclick = () => scan(start);
  retry.onclick = () => incomplete.size ? scan(incomplete.values().next().value) : undefined;
  return reset;
}
