// A withdrawal from the Tacit chain to a Starfish beta deposit box is checked against the room under the beta's TAC cap before anything is
// proven: TAC that does not fit would sit in the box until the cap is raised. The boxes are the ones /starfish/wallet/ drew in this browser.
export const BETA = '0x000000000000001a8f86d612db457d7c0252a282';
export const BOXES_KEY = 'tacit-starfish-boxes';
const TAC_ASSET = '2'.padStart(64, '0');
export function knownBoxes(storage = globalThis.localStorage) {
  try { const l = JSON.parse(storage?.getItem(BOXES_KEY) || '[]'); return Array.isArray(l) ? l.map((x) => String(x).toLowerCase()) : []; } catch { return []; }
}
export function rememberBox(addr, storage = globalThis.localStorage) {
  const a = String(addr).toLowerCase(), l = knownBoxes(storage);
  if (!l.includes(a)) storage.setItem(BOXES_KEY, JSON.stringify([...l, a]));
}
// { cap, inChain, waiting, held, room } in value units (1e-8 TAC). The contract counts its cap as inChain + the deposit (`_pastCaps`); deposits not yet in a
// block and TAC already in the box are counted against the room here too.
export async function tacRoom(call, box = null) {
  const read = async (to, data) => {
    const r = String(await call(to, data) || '').replace(/^0x/, '');
    if (r.length < 64) throw new Error('The room under the Starfish beta TAC cap could not be read. Nothing was sent.');
    return BigInt('0x' + r.slice(0, 64));
  };
  const [cap, inChain, waiting, token] = await Promise.all([read(BETA, '0x6cc6a48c' + TAC_ASSET), read(BETA, '0x72245946' + TAC_ASSET), read(BETA, '0x8e9f8087' + TAC_ASSET), read(BETA, '0x60a0d00d')]);
  let held = 0n;
  if (box) held = (await read('0x' + token.toString(16).padStart(40, '0'), '0x70a08231' + String(box).toLowerCase().replace(/^0x/, '').padStart(64, '0'))) / 10n ** 10n;
  const left = cap - inChain - waiting - held;
  return { cap, inChain, waiting, held, room: left > 0n ? left : 0n };
}
const show = (units) => (Number(units / 10n ** 4n) / 1e4).toLocaleString('en-US', { maximumFractionDigits: 4 });
export async function assertFitsBox(to, units, call, storage = globalThis.localStorage) {
  if (!knownBoxes(storage).includes(String(to).toLowerCase())) return;
  const { room } = await tacRoom(call, to);
  if (BigInt(units) > room) throw new Error(`Only ${show(room)} TAC fits into Starfish beta right now. Move that much or less. Nothing was sent.`);
}
