// txBTC on mainnet: each lock's progress, read while the page is open. The data file names a lock by three things (its NFT contract, its token id, the transaction that issued it);
// everything else is read. Ethereum gives the token's record, who it was issued to, who it was sent to and who burned it, the vault and the ERC-20; Bitcoin gives the payment's
// block, whether the lock's coin is spent and where it went. A read that fails keeps what was last read and never turns a step into "not yet". The readers are passed in, so all
// of this runs without a network.

import { el, short, explorer } from '/taxis/ui.js?cb=a66cf678';

// function selectors and event topics (`cast sig`, `cast sig-event`)
const SEL = { gate: '0x7a0ebc88', vault: '0xfbfa77cf', art: '0x301bd28e', record: '0x2c16cd8a', escrowed: '0x34918bde', redeemKeyOf: '0x6fb0e625', wrapper: '0x7e20bffa', totalSupply: '0x18160ddd', lockURI: '0xd762d481' };
export const TOPIC = {
  deposited: '0x2022440f50631d636ef51e9ece9d4188f8acca12f949b0a5f038d1a40450bd65',   // TaxisVault.Deposited(nft, class, owner, sats)
  released: '0xc54e58b354929a6a4a12e153f2a98c4c92566087d94655f6ad67b9fdfdf500ff',    // TaxisGate.Released(seed, id, holder, key, epoch)
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
};
const STEP = 9999;   // blocks in one log read: inside what the route and the public nodes take

const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const words = (hex) => (String(hex).slice(2).match(/.{64}/g) || []);
const address = (w) => `0x${w.slice(24)}`;
const ZERO = /^0x0*$/;
const reversed = (h) => h.match(/../g).reverse().join('');
export const isLock = (c) => /^0x[0-9a-fA-F]{40}$/.test(c?.nft) && /^\d{1,78}$/.test(c?.id) && /^0x[0-9a-f]{64}$/.test(c?.mintTx);

// satoshis -> "0.001"
export const fmtBtc = (sats) => { const s = BigInt(sats).toString().padStart(9, '0'); return `${s.slice(0, -8)}.${s.slice(-8)}`.replace(/\.?0+$/, ''); };

async function call(rpc, to, data) {
  const out = await rpc('eth_call', [{ to, data }, 'latest']);
  if (typeof out !== 'string' || out.length < 66) throw new Error(`no answer from ${to}`);
  return out;
}

// the picture the token's art contract draws, as a data URI for an <img> (which runs no script and loads nothing), or null. `data` is the ABI string of a
// `data:application/json;base64,` URI whose `image` is a base64 SVG; anything else is refused.
export function pictureOf(data, decode = atob) {
  try {
    const w = words(data), len = Number(BigInt(`0x${w[1]}`));
    const hex = String(data).slice(130, 130 + len * 2);
    const uri = hex.match(/../g).map((x) => String.fromCharCode(parseInt(x, 16))).join('');
    const head = 'data:application/json;base64,';
    if (!uri.startsWith(head)) return null;
    const image = JSON.parse(decode(uri.slice(head.length))).image;
    return /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/.test(image) ? image : null;
  } catch { return null; }
}

const hexOf = (text) => [...text].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');   // as an OP_RETURN carries plain text
const isMove = (l, nft, id) => l.address.toLowerCase() === nft.toLowerCase() && l.topics[0] === TOPIC.transfer && l.topics[3]?.slice(2) === id;

// what does not change once issued: the contracts around the token, its record, its picture and its mint's block
async function readFixed(rpc, cfg) {
  const id = word(cfg.id);
  const [g, v, rec, receipt] = await Promise.all([call(rpc, cfg.nft, SEL.gate), call(rpc, cfg.nft, SEL.vault), call(rpc, cfg.nft, SEL.record + id), rpc('eth_getTransactionReceipt', [cfg.mintTx])]);
  const r = words(rec);
  if (r.length < 8 || BigInt(`0x${r[2]}`) === 0n) throw new Error('no such token');
  // the receipt must be the one that issued this token
  const issued = receipt?.logs?.some((l) => l.address.toLowerCase() === cfg.nft.toLowerCase() && l.topics.some((t) => t.slice(2) === id));
  if (!issued) throw new Error('the mint transaction does not issue this token');
  const first = receipt.logs.find((l) => isMove(l, cfg.nft, id) && ZERO.test(l.topics[1]));
  const fixed = { nft: cfg.nft, gate: address(words(g)[0]), vault: address(words(v)[0]), rawTxid: r[0], txid: reversed(r[0]), vout: Number(BigInt(`0x${r[1]}`)), sats: BigInt(`0x${r[2]}`), seed: `0x${r[4]}`, classId: r[7],
    mintBlock: Number(BigInt(receipt.blockNumber)), mintedTo: first ? address(first.topics[2].slice(2)) : null, picture: null };
  try {
    const art = address(words(await call(rpc, fixed.gate, SEL.art))[0]);
    if (!ZERO.test(art)) fixed.picture = pictureOf(await call(rpc, art, SEL.lockURI + r[0] + r[1] + r[2] + r[7]));
  } catch { /* the picture is not needed to follow the lock */ }
  return fixed;
}

// the token's moves, the vault's deposits, the gate's burns and the ERC-20's mints since the token was issued, read in steps; what was read is kept, and a step that fails is read again next time
async function readHistory(rpc, f, wrapper, head, h) {
  const at = [f.nft, f.vault, f.gate, ...(wrapper ? [wrapper] : [])];
  if (h.at !== at.join()) Object.assign(h, { at: at.join(), next: f.mintBlock, logs: new Map() });
  const rewind = Math.max(f.mintBlock, head - 20);
  h.next = Math.min(h.next, rewind);
  while (h.next <= head) {
    const to = Math.min(head, h.next + STEP);
    const logs = await rpc('eth_getLogs', [{ address: at, fromBlock: `0x${h.next.toString(16)}`, toBlock: `0x${to.toString(16)}` }]);
    if (!Array.isArray(logs)) throw new Error('no logs');
    // Replace only a successfully read range. An empty answer can remove an orphan.
    for (const l of logs) {
      const block = Number(l.blockNumber);
      if (!Number.isSafeInteger(block) || block < h.next || block > to || l.removed ||
          !l.transactionHash || l.logIndex == null || typeof l.address !== 'string' || !Array.isArray(l.topics)) {
        throw new Error('invalid history log');
      }
    }
    for (const [key, log] of h.logs) {
      const block = Number(log.blockNumber);
      if (block > head || (block >= h.next && block <= to)) h.logs.delete(key);
    }
    for (const l of logs) h.logs.set(`${l.transactionHash}:${l.logIndex}`, l);
    if (to >= head) { h.next = rewind; break; }   // the last blocks are read again: they can still change
    h.next = to + 1;
  }
}

// The Bitcoin address of the key that signed an Ethereum transaction. The signature gives the public key, and a key has one ordinary bc1q address, so a reader can check that a
// lock's coin went to the wallet that burned its token. Null unless this is a plain type 2 transaction that `who` sent itself. `k` is the site's curve and hash library.
export function btcAddressOf(t, who, k) {
  try {
    if (t.type !== '0x2' || t.accessList?.length || t.from.toLowerCase() !== who.toLowerCase()) return null;
    const bytes = (x) => k.hexToBytes(x.slice(2)), int = (x) => { const h = BigInt(x).toString(16); return h === '0' ? new Uint8Array() : k.hexToBytes(h.length % 2 ? `0${h}` : h); };
    const head = (n, o) => (n < 56 ? Uint8Array.of(o + n) : k.concatBytes(Uint8Array.of(o + 55 + int(n).length), int(n)));
    const item = (b) => (b.length === 1 && b[0] < 0x80 ? b : k.concatBytes(head(b.length, 0x80), b));
    const body = k.concatBytes(...[int(t.chainId), int(t.nonce), int(t.maxPriorityFeePerGas), int(t.maxFeePerGas), int(t.gas), bytes(t.to), int(t.value), bytes(t.input)].map(item), Uint8Array.of(0xc0));
    const hash = k.keccak_256(k.concatBytes(Uint8Array.of(2), head(body.length, 0xc0), body));
    const key = new k.secp.Signature(BigInt(t.r), BigInt(t.s)).addRecoveryBit(Number(t.yParity ?? t.v)).recoverPublicKey(hash);
    if (`0x${k.bytesToHex(k.keccak_256(key.toRawBytes(false).slice(1))).slice(-40)}` !== who.toLowerCase()) return null;
    return k.bech32.encode('bc', [0, ...k.bech32.toWords(k.ripemd160(k.sha256(key.toRawBytes(true))))]);
  } catch { return null; }
}

// one lock, now. `memo` holds what is kept between reads. Throws when the state could not be read at all; the history and Bitcoin may each be missing on their own.
export async function readLock({ rpc, btc, cfg, memo, keys }) {
  const f = memo.fixed ||= await readFixed(rpc, cfg);
  const id = word(cfg.id);
  const [inVault, key, wrap, headHex] = await Promise.all([call(rpc, f.vault, SEL.escrowed + id), call(rpc, f.gate, SEL.redeemKeyOf + f.seed.slice(2)), call(rpc, f.vault, SEL.wrapper + f.classId), rpc('eth_blockNumber', [])]);
  const wrapper = ZERO.test(address(words(wrap)[0])) ? null : address(words(wrap)[0]);
  const s = { ...f, id: cfg.id, mintTx: cfg.mintTx, escrowed: BigInt(inVault) !== 0n, burned: BigInt(key) !== 0n, wrapper, supply: wrapper ? BigInt(await call(rpc, wrapper, SEL.totalSupply)) : 0n };

  const h = memo.history ||= {};
  let complete = true;
  try { await readHistory(rpc, f, wrapper, Number(BigInt(headHex)), h); } catch { complete = false; }
  const logs = [...(h.logs?.values() || [])].sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex)));
  const from = (who) => logs.filter((l) => l.address.toLowerCase() === who.toLowerCase());
  const ref = (l) => (l ? { tx: l.transactionHash, block: Number(BigInt(l.blockNumber)) } : null);
  s.complete = complete;
  s.deposit = ref(from(f.vault).find((l) => l.topics[0] === TOPIC.deposited && l.topics[1]?.slice(2) === id));
  const moves = logs.filter((l) => isMove(l, f.nft, id)).map((l) => ({ ...ref(l), from: address(l.topics[1].slice(2)), to: address(l.topics[2].slice(2)) }));
  const vault = (a) => a.toLowerCase() === f.vault.toLowerCase();
  s.moves = moves.filter((m) => !ZERO.test(m.from) && !ZERO.test(m.to) && !vault(m.from) && !vault(m.to));   // from one wallet to another
  s.burner = moves.find((m) => ZERO.test(m.to))?.from || null;
  s.burn = ref(from(f.gate).find((l) => l.topics[0] === TOPIC.released && l.topics[1] === f.seed));
  s.wrap = ref(wrapper && s.deposit && from(wrapper).find((l) => l.topics[0] === TOPIC.transfer && ZERO.test(l.topics[1]) && Number(BigInt(l.blockNumber)) >= s.deposit.block));

  // A successful history refresh can remove or replace the burn.
  const ownerFor = s.burn && s.burner ? s.burn.tx + ':' + s.burner : null;
  if (memo.ownerFor !== ownerFor) {
    memo.ownerFor = ownerFor;
    delete memo.own;
  }
  if (btc) {
    try { memo.paid ||= await btc(`/tx/${f.txid}/status`).then((x) => (x?.confirmed ? x.block_height : null)); } catch { /* shown without the block */ }
    try {
      const o = await btc(`/tx/${f.txid}/outspend/${f.vout}`);
      if (typeof o?.spent !== 'boolean') throw new Error('no answer');
      memo.out = { spent: o.spent, tx: o.txid, confirmed: !!o.status?.confirmed, block: o.status?.block_height, read: true };
    } catch { if (memo.out) memo.out.read = false; }
    if (memo.out?.spent && memo.claim?.tx !== memo.out.tx) {
      try {
        const outs = (await btc(`/tx/${memo.out.tx}`)).vout, pays = outs.filter((o) => o.scriptpubkey_address);
        memo.claim = { tx: memo.out.tx, to: pays.length === 1 ? pays[0].scriptpubkey_address : null, sats: pays.reduce((n, o) => n + o.value, 0), data: outs.filter((o) => /^6a/.test(o.scriptpubkey)).map((o) => o.scriptpubkey).join() };
      } catch { /* shown without where it went */ }
    }
    if (memo.claim?.to && ownerFor && keys && memo.own === undefined) {
      try { memo.own = btcAddressOf(await rpc('eth_getTransactionByHash', [s.burn.tx]), s.burner, await keys()); } catch { /* read again next time */ }
    }
  }
  s.paid = memo.paid || null;
  s.out = memo.out || null;
  s.claim = memo.claim && memo.claim.tx === memo.out?.tx ? { ...memo.claim, own: !!memo.own && memo.own === memo.claim.to, names: !!s.burn && memo.claim.data.includes(hexOf(s.burn.tx)) } : null;
  return s;
}

// what was read -> the steps, the lock's one-line status and, for a token redeemed by a wallet it was not issued to, the sentence that says so. A step is 'done', 'active', 'pending' (not yet) or 'unread'.
export function lockView(s) {
  const btcRef = (block, tx) => [block ? { kind: 'btcBlock', id: block } : null, { kind: 'btcTx', id: tx }, { kind: 'btcTxScan', id: tx }].filter(Boolean);
  const ethRef = (r) => (r ? [{ kind: 'ethBlock', id: r.block }, { kind: 'ethTx', id: r.tx }] : []);
  const step = (key, label, state, note, refs = []) => ({ key, label, state, note, refs });
  const unread = (key, label) => step(key, label, 'unread', 'Ethereum\u2019s history could not be read just now.');
  const claimed = s.burned && !!s.out?.spent && s.out.confirmed;
  const sats = (n) => `${Number(n).toLocaleString('en-US')} sats`;
  const party = (kind, id, pre) => (id ? [{ kind, id, pre }] : []);
  const sent = s.moves?.[s.moves.length - 1];
  // a burned token that was never in the vault can no longer go there: those two steps are left out
  const unused = s.burned && s.complete && !s.deposit;

  const steps = [
    step('paid', 'Bitcoin paid', 'done', `${sats(s.sats)} into the lock.`, btcRef(s.paid, s.txid)),
    step('minted', 'Token minted', 'done', 'Issued on Ethereum once the payment was checked on chain.', [...ethRef({ block: s.mintBlock, tx: s.mintTx }), ...party('ethAddress', s.mintedTo, 'to ')]),
    ...(sent ? [step('moved', 'Changed hands', 'done', s.moves.length > 1 ? `Sent on ${s.moves.length} times, like any token.` : 'Sent to another wallet, like any token.', [...ethRef(sent), ...party('ethAddress', sent.to, 'to ')])] : []),
    ...(unused ? [] : [s.escrowed ? step('vault', 'In the vault', 'done', 'Held now: one txBTC unit for each satoshi.', ethRef(s.deposit))
      : s.deposit ? step('vault', 'In the vault', 'done', 'Deposited, and since taken out.', ethRef(s.deposit))
        : !s.complete ? unread('vault', 'In the vault') : step('vault', 'In the vault', 'pending', 'Not deposited yet.'),
    s.escrowed && s.supply > 0n ? step('erc20', 'Wrapped as ERC-20', 'done', `${fmtBtc(s.supply)} txBTC of this class is in ERC-20 form.`, ethRef(s.wrap))
      : s.wrap ? step('erc20', 'Wrapped as ERC-20', 'done', 'It was held as ERC-20.', ethRef(s.wrap))
        : !s.complete ? unread('erc20', 'Wrapped as ERC-20') : step('erc20', 'Wrapped as ERC-20', 'pending', 'Not wrapped yet.')]),
    s.burned ? step('burned', 'Burned to redeem', 'done', 'Burned by its holder. The lock now opens only to the key named in the burn.', [...ethRef(s.burn), ...party('ethAddress', s.burner, 'by ')])
      : step('burned', 'Burned to redeem', 'pending', 'Not burned.'),
    !s.out ? step('claimed', 'Bitcoin claimed', 'unread', 'Bitcoin could not be read just now.')
      : claimed ? step('claimed', 'Bitcoin claimed', 'done', !s.claim ? 'The lock\u2019s coin is spent.' : s.claim.own ? `${sats(s.claim.sats)} went to the Bitcoin address of the wallet that burned the token.${s.claim.names ? ' The payment names the burn.' : ''}` : `${sats(s.claim.sats)} left the lock.`,
        [...btcRef(s.out.block, s.out.tx), ...party('btcAddress', s.claim?.to, 'to ')])
        : s.out.spent ? step('claimed', 'Bitcoin claimed', 'active', s.burned ? 'The spend is waiting for a Bitcoin block.' : 'The lock\u2019s coin is spent, with no burn recorded.', btcRef(s.out.block, s.out.tx))
          : step('claimed', 'Bitcoin claimed', 'pending', s.out.read ? 'Not claimed. The coin is still in the lock.' : 'Not claimed at the last read of Bitcoin.'),
  ];
  const status = claimed ? 'Redeemed' : s.burned ? 'Burned, claim pending' : s.out?.spent ? 'Coin spent' : s.escrowed ? (s.supply > 0n ? 'In the vault, ERC-20' : 'In the vault') : s.deposit ? 'Out of the vault' : 'Minted';
  const sum = claimed && s.claim?.own && s.mintedTo && s.burner && s.burner.toLowerCase() !== s.mintedTo.toLowerCase()
    ? 'Minted to one wallet, redeemed by another. Your browser checked it: the sats went to the Bitcoin address of the key that signed the burn.' : null;
  return { steps, status, sum };
}

// ---- drawing ------------------------------------------------------------------------------------------------------------------------------------------------

const WORD = { done: 'Done: ', active: 'Under way: ', pending: 'Not yet: ', unread: 'Not read: ' };
const NAME = { btcBlock: (id) => `block ${Number(id).toLocaleString('en-US')}`, btcTx: (id) => `tx ${short(id)}`, btcTxScan: () => 'on tacitscan', ethBlock: (id) => `Ethereum block ${Number(id).toLocaleString('en-US')}`, ethTx: (id) => `tx ${short(id)}`, ethAddress: (id) => short(id, 6, 4), btcAddress: (id) => short(id, 8, 6) };
const link = (doc, href, text, title) => (href ? el(doc, 'a', { href, target: '_blank', rel: 'noopener noreferrer', title }, text) : el(doc, 'span', { title }, text));

export function drawLock(doc, s, { links, n }) {
  const v = lockView(s), name = `txbtc-${n}`;
  const steps = v.steps.map((x) => el(doc, 'li', { class: `s ${x.state === 'unread' ? 'pending' : x.state}`, 'data-step': x.key, 'data-state': x.state }, el(doc, 'i', { 'aria-hidden': 'true' }),
    el(doc, 'div', {}, el(doc, 'b', {}, el(doc, 'span', { class: 'sr' }, WORD[x.state]), x.label), el(doc, 'span', { class: 'note' }, x.note),
      x.refs.length ? el(doc, 'span', { class: 'refs' }, x.refs.map((r) => link(doc, explorer(links, r.kind, r.id), `${r.pre || ''}${NAME[r.kind](r.id)}`, String(r.id)))) : null)));
  const at = (a) => link(doc, explorer(links, 'ethAddress', a), short(a, 6, 4), a);
  const facts = el(doc, 'dl', { class: 'facts' }, el(doc, 'dt', {}, 'Token (NFT)'), el(doc, 'dd', {}, at(s.nft), ` id ${short(s.id, 8, 6)}`), el(doc, 'dt', {}, 'Vault'), el(doc, 'dd', {}, at(s.vault)),
    s.wrapper ? [el(doc, 'dt', {}, 'ERC-20'), el(doc, 'dd', {}, at(s.wrapper))] : null, el(doc, 'dt', {}, 'Gate'), el(doc, 'dd', {}, at(s.gate)));
  return el(doc, 'article', { class: 'demo txl', id: name, 'aria-labelledby': `${name}-h` },
    el(doc, 'div', { class: 'demo-h' }, el(doc, 'span', { class: 'route' }, `Lock ${n}`), el(doc, 'span', { class: `chip${v.status === 'Redeemed' ? '' : ' live'}` }, v.status)),
    el(doc, 'h3', { id: `${name}-h` }, el(doc, 'a', { class: 'self', href: `#${name}` }, `${fmtBtc(s.sats)} BTC`)),
    v.sum ? el(doc, 'p', { class: 'sum' }, v.sum) : null,
    el(doc, 'div', { class: 'txl-b' }, el(doc, 'ol', { class: 'steps' }, steps),
      s.picture ? el(doc, 'figure', {}, el(doc, 'img', { src: s.picture, width: 220, height: 220, alt: `The token\u2019s picture: the ${fmtBtc(s.sats)} BTC lock\u2019s output` }),
        el(doc, 'figcaption', {}, s.burned ? 'Drawn on chain. This token is burned.' : 'Drawn on chain.')) : null),
    facts);
}

// the section: one card a lock, read again about every `every` seconds while the tab is open; a card is redrawn only when what it says changes
export function mountTxbtc({ root, locks, links, rpc, btc, keys, every = 45, setTimer = setTimeout, clearTimer = clearTimeout, hidden = () => root.ownerDocument.hidden, drawn = () => {} }) {
  const doc = root.ownerDocument, list = (Array.isArray(locks) ? locks : []).filter(isLock);
  const S = { busy: false, timer: null };
  const slots = list.map((cfg, i) => ({ cfg, memo: {}, said: '', box: el(doc, 'div', {}, el(doc, 'p', { class: 'mute' }, 'Reading the chain\u2026')), n: i + 1 }));
  root.replaceChildren(...(slots.length ? slots.map((x) => x.box) : [el(doc, 'p', { class: 'mute' }, 'No lock is listed.')]));
  async function one(x, eth, bitcoin) {
    try {
      const s = await readLock({ rpc: eth, btc: bitcoin, cfg: x.cfg, memo: x.memo, keys });
      const said = JSON.stringify([lockView(s), s.wrapper, !!s.picture]);
      if (said !== x.said) { x.said = said; x.box.replaceChildren(drawLock(doc, s, { links, n: x.n })); drawn(); }
    } catch {
      if (!x.said) x.box.replaceChildren(el(doc, 'p', { class: 'mute' }, 'The chain could not be read just now; the page tries again.'));
    }
  }
  async function refresh() {
    if (S.busy) return;
    S.busy = true;
    try {
      const [eth, bitcoin] = await Promise.all([rpc().catch(() => null), btc().catch(() => null)]);
      await Promise.all(slots.map((x) => one(x, eth, bitcoin)));
    } finally { S.busy = false; }
  }
  const tick = () => { S.timer = setTimer(async () => { if (!hidden()) await refresh(); tick(); }, every * 1000); };
  return { refresh, start: () => { tick(); return refresh(); }, stop: () => clearTimer(S.timer) };
}
