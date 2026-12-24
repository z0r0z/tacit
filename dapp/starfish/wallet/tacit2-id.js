// The wallet's own tacit2 address, where the wallet is open: the Receive tab of /starfish/ (card.js) and the account of /starfish/wallet/ (page.js).
// It is read from the wallet in this tab (`address()`, `shortAddress()`): nothing is sent to any server to show it and nothing is stored. An address binds
// its deployment (contracts/starfish/wallet/src/keys.rs: a version-2 address's checksum covers the chain's `chain_binding`), so the same root has another
// address on another deployment (the Starfish beta, the Tide Pool). The page names the deployment its wallet is configured for, and the address is shown
// under that name only once its own checksum is found to bind that deployment and its short form is found to be its fingerprint; otherwise nothing is shown.
// The whole address is what is shown: a short form can be paid only once a node holds the whole one, which nothing on these pages sends it.

const PREFIX = 'tacit2:';
const ADDRESS_LEN = 1254;          // version (1) ‖ owner key (32) ‖ scan key (33) ‖ ML-KEM-768 key (1,184) ‖ checksum (4)
const DEPLOYMENT_VERSION = 2;      // every deployment's but the alpha's (version 1, whose checksum covers no deployment: never shown here)
const enc = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
async function sha256(...parts) {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', all));
}
// chain_binding (contracts/starfish/block/src/lib.rs): SHA-256("tacit-v2-chain" ‖ the chain id as a 32-byte word ‖ the landing contract)
export async function chainBinding(chainId, lander) {
  const word = new Uint8Array(32);
  new DataView(word.buffer).setBigUint64(24, BigInt(chainId));
  const l = String(lander || '').toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(l)) throw new Error('a deployment names its landing contract');
  return sha256(enc.encode('tacit-v2-chain'), word, unhex(l));
}
// Whether a whole address is this deployment's: version 2, and its checksum is SHA-256("tacit-v2-address" ‖ chain_binding ‖ the 1,250 bytes before it)
export async function bindsDeployment(address, { chainId, chain } = {}) {
  const s = String(address || '').trim();
  if (!s.toLowerCase().startsWith(PREFIX) || !/^[0-9a-f]+$/i.test(s.slice(PREFIX.length)) || s.length !== PREFIX.length + 2 * ADDRESS_LEN) return false;
  const b = unhex(s.slice(PREFIX.length).toLowerCase());
  if (b[0] !== DEPLOYMENT_VERSION) return false;
  const want = await sha256(enc.encode('tacit-v2-address'), await chainBinding(chainId, chain), b.subarray(0, ADDRESS_LEN - 4));
  return want.subarray(0, 4).every((x, i) => x === b[ADDRESS_LEN - 4 + i]);
}
// The short form a whole address has: "tacit2:" and SHA-256("tacit-v2-address-id" ‖ its 1,254 bytes) in hex (keys.rs `encode_short`)
export async function shortOf(address) {
  return PREFIX + hex(await sha256(enc.encode('tacit-v2-address-id'), unhex(String(address).trim().slice(PREFIX.length).toLowerCase())));
}

// -> { address, short, check, name } for the wallet `w` on `deployment` ({ name, chainId, chain }: the one the page configured its wallet for), or null
// when the address is not that deployment's or its short form does not match it. `check` is the address's last 8 characters (its checksum), in two groups:
// the same on every open of this wallet on this deployment, and the end of the whole address Copy gives.
const known = new WeakMap();
export function tacit2Id(w, deployment) {
  if (!w || !deployment?.chain || !deployment.name) return Promise.resolve(null);
  const key = `${deployment.chainId}:${String(deployment.chain).toLowerCase()}:${deployment.name}`;
  let got = known.get(w);
  if (!got || got.key !== key) {
    got = { key, p: (async () => {
      const [address, short] = await Promise.all([w.address(), w.shortAddress()]);
      if (!(await bindsDeployment(address, deployment))) return null;
      if ((await shortOf(address)) !== String(short).toLowerCase()) return null;
      const tail = address.slice(-8).toLowerCase();
      return { address, short, check: `${tail.slice(0, 4)} ${tail.slice(4)}`, name: deployment.name };
    })().catch(() => null) };
    known.set(w, got);
  }
  return got.p;
}

const COPY = 'Copy', COPIED = 'Copied';
// Draws the block into `host`, for the wallet `w` (null: an empty, hidden host). A page calls it on every paint; the block is made again only when the
// wallet changes. `note`: the one plain line under it; `link`: { href, text } after the line, or none.
const drawn = new WeakMap();
export function paintTacit2(host, w, deployment, { note = '', link = null } = {}) {
  if (!host) return;
  const was = drawn.get(host);
  if (!w) { if (was) { drawn.delete(host); host.replaceChildren(); } host.hidden = true; return; }
  if (was?.w === w) return;
  drawn.set(host, { w });
  host.replaceChildren();
  host.hidden = true;
  tacit2Id(w, deployment).then((id) => {
    if (drawn.get(host)?.w !== w || !id) return;
    const doc = host.ownerDocument, el = (tag, cls, text) => { const x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
    const head = el('h3', 't2-head', 'Your Tacit2 address');
    head.append(' ', el('span', 't2-net', id.name));
    const whole = el('code', 't2-full', id.address);
    whole.tabIndex = 0;
    whole.setAttribute('aria-label', 'Your whole Tacit2 address');
    const check = el('span', 't2-check');
    check.append('Check ', el('b', null, id.check));
    check.title = `The last 8 characters of the whole address. The same every time this wallet opens on ${id.name}; another deployment gives another address.`;
    const copy = el('button', 't2-copy', COPY);
    copy.type = 'button';
    copy.setAttribute('aria-label', 'Copy your whole Tacit2 address');
    const row = el('div', 't2-row');
    row.append(check, copy);
    const line = el('small', 't2-note', note);
    if (link?.href) { const a = el('a', null, link.text); a.href = link.href; line.append(' ', a); }
    let timer = null;
    copy.addEventListener('click', () => {
      const done = () => { copy.textContent = COPIED; clearTimeout(timer); timer = setTimeout(() => { copy.textContent = COPY; }, 1500); };
      // a browser that will not write the clipboard gets the whole address in a box to copy by hand
      const by = () => {
        let box = host.querySelector('.t2-whole');
        if (!box) { box = el('textarea', 't2-whole'); box.readOnly = true; box.rows = 3; box.setAttribute('aria-label', 'Your whole Tacit2 address'); row.after(box); }
        box.value = id.address; box.focus?.(); box.select?.();
      };
      const write = globalThis.navigator?.clipboard?.writeText;
      if (typeof write !== 'function') return by();
      Promise.resolve().then(() => write.call(globalThis.navigator.clipboard, id.address)).then(done, by);
    });
    host.append(head, whole, row, line);
    host.hidden = false;
  });
}
