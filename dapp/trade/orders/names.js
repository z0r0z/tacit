// Who an order is for: an address, or a .wei name that points at one. A name is read from the Wei Name Service on the chain (two Ethereum
// endpoints that must agree, as the rest of the site reads names), and the page shows the address it came to before anything is placed.
// The reader is loaded with the first name, not with the page.
const ADDR = /^0x[0-9a-fA-F]{40}$/;
let reader = null;
const load = () => (reader ||= Promise.all([import('/confidential-names.js?cb=5a3ba07b'), import('/vendor/tacit-deps.min.js')])
  .then(([n, v]) => n.makeConfidentialNames({ call: n.makeMainnetCall(), secp: v.secp, keccak256: v.keccak_256 }))
  .catch((e) => { reader = null; throw e; }));

// What was typed, as the page reads it: 'empty', 'address', 'name' (a .wei name still to look up), or 'bad'.
export function kindOf(text) {
  const t = String(text || '').trim();
  if (!t) return 'empty';
  if (ADDR.test(t)) return 'address';
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*(\.wei)?$/i.test(t) && !/^0x/i.test(t)) return 'name';
  return 'bad';
}
export const nameOf = (text) => { const t = String(text || '').trim().toLowerCase(); return t.endsWith('.wei') ? t : `${t}.wei`; };

// → { address, name|null }; throws an Error with words for the person.
export async function resolveRecipient(text) {
  const k = kindOf(text);
  if (k === 'address') return { address: String(text).trim().toLowerCase(), name: null };
  if (k !== 'name') throw new Error('Enter an Ethereum address or a .wei name.');
  const name = nameOf(text);
  let got;
  try { got = await (await load()).resolveAddress(name); }
  catch (e) { throw new Error(e?.name === 'NameError' || /name/i.test(e?.code || '') ? e.message : 'Could not read that name. Check your connection and try again.'); }
  if (!got?.address) throw new Error(`${name} is not registered, or does not point at an address.`);
  return { address: got.address.toLowerCase(), name };
}
