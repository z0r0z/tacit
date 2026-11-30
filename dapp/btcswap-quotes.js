// The Bitcoin TAC asset used by btcswap-desk/config.example.json.
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const pubkey = /^(02|03)[0-9a-f]{64}$/;
const units = (s) => typeof s === 'string' && /^(0|[1-9][0-9]{0,29})$/.test(s);
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
// btcswap.js checks a desk lock for at least 72 blocks. A fresh holder lock also
// needs the 6-block lock delay, 24-block take margin and one confirmation.
const minDeskBlocks = 72, lockMargin = 6 + 24 + 1;

function readLimits(c) {
  if (!c || !units(c.amount) || !units(c.minOut)) throw Error('amount and minOut must be decimal strings in TAC base units');
  const amount = BigInt(c.amount), floor = BigInt(c.minOut);
  if (floor < 1n || floor > amount) throw Error('require 0 < minOut <= amount');
  if (!integer(c.maxHolderBlocks, 1, 65535) || !integer(c.minValiditySecs, 1, 86400)) throw Error('set maxHolderBlocks (1–65535) and minValiditySecs (1–86400)');
  if (!Array.isArray(c.desks) || !integer(c.desks.length, 1, 16)) throw Error('configure 1–16 desks');
  const urls = new Set(), keys = new Set();
  const desks = c.desks.map(d => {
    const u = new URL(d.url);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (!(u.protocol === 'https:' || (loopback && u.protocol === 'http:')) || u.username || u.password || u.search || u.hash)
      throw Error('desk URL must be HTTPS (HTTP allowed on loopback), with no credentials, query or fragment');
    const url = u.href.replace(/\/+$/, '');
    if (!pubkey.test(d.deskPub) || urls.has(url) || keys.has(d.deskPub)) throw Error('each desk needs a distinct URL and pinned compressed public key');
    urls.add(url);
    keys.add(d.deskPub);
    return { url, deskPub: d.deskPub };
  });
  return { amount, floor, desks };
}

// Only the public terms and an amount quote are requested. The desk may store its quote.
export async function compareQuotes(config, { fetchImpl = fetch, now = () => Math.floor(Date.now() / 1000), asset = TAC } = {}) {
  const { amount, floor, desks } = readLimits(config);
  async function request(url, body) {
    const opts = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
    const r = await fetchImpl(url, { ...opts, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw Error('HTTP ' + r.status);
    return r.json();
  }
  const replies = await Promise.all(desks.map(async desk => {
    try {
      const info = await request(desk.url + '/info');
      if (info?.v !== 1 || info.asset !== asset || info.deskPub !== desk.deskPub) throw Error('unexpected desk, asset or protocol version');
      if (!units(info.minAmount) || !units(info.maxAmount) || amount < BigInt(info.minAmount) || amount > BigInt(info.maxAmount)) throw Error('outside desk amount limits');
      if (!integer(info.csvHolder, 1, config.maxHolderBlocks) || !integer(info.csvDesk, minDeskBlocks, info.csvHolder - lockMargin)) throw Error('timelock outside limits');
      if (!integer(info.feeBps, 0, 10000) || !units(info.flatFee)) throw Error('invalid fee terms');
      const expected = amount - amount * BigInt(info.feeBps) / 10000n - BigInt(info.flatFee);
      if (expected < floor) throw Error('below minimum output');
      if (!units(info.available) || BigInt(info.available) < expected) throw Error('insufficient confirmed desk inventory reported');
      const q = await request(desk.url + '/quote', { amount: config.amount });
      if (q?.ok === false) throw Error('quote declined');
      if (!q || typeof q.id !== 'string' || !/^[a-f0-9]{32}$/.test(q.id) || q.asset !== asset || q.deskPub !== desk.deskPub || q.value !== config.amount || q.csvHolder !== info.csvHolder)
        throw Error('quote terms or identity changed');
      if (!units(q.out) || BigInt(q.out) !== expected) throw Error('quote differs from advertised fee');
      if (!Number.isSafeInteger(q.validUntil)) throw Error('invalid quote expiry');
      return { ...desk, id: q.id, asset, value: q.value, out: q.out, fee: String(amount - expected), validUntil: q.validUntil, csvHolder: q.csvHolder };
    } catch (e) {
      return { url: desk.url, reason: e.message || 'desk unavailable' };
    }
  }));
  const at = now(), quotes = [], excluded = [];
  for (const r of replies) {
    if (r.reason) excluded.push(r);
    else if (r.validUntil - at < config.minValiditySecs) excluded.push({ url: r.url, reason: 'quote expires too soon' });
    else quotes.push(r);
  }
  quotes.sort((a, b) => a.out !== b.out ? (BigInt(a.out) > BigInt(b.out) ? -1 : 1)
    : a.csvHolder - b.csvHolder || b.validUntil - a.validUntil || a.url.localeCompare(b.url));
  return { at, asset, amount: config.amount, minOut: config.minOut, quotes, excluded };
}

// Round up so a one-unit rounding error can never exceed the holder's discount.
export function minimumOutput(amount, maxDiscountBps) {
  if (!integer(maxDiscountBps, 0, 9999) || BigInt(amount) <= 0n) throw Error('set a positive amount and a maximum discount of 0–9999 bps');
  return (BigInt(amount) * BigInt(10000 - maxDiscountBps) + 9999n) / 10000n;
}

export function lockFeeSats(pair, coins, notes) {
  // The reveal spends commit vout 0. Any dust omitted from change pays miners.
  const funding = new Map(coins.map(c => [`${c.txid}:${c.vout}`, c.value]));
  const input = pair.commitTx.inputs.reduce((s, i) => s + BigInt(funding.get(`${i.txid}:${i.vout}`)), 0n)
    + notes.reduce((s, n) => s + BigInt(n.value), 0n);
  const outputs = [...pair.commitTx.outputs.slice(1), ...pair.revealTx.outputs];
  const fee = input - outputs.reduce((s, o) => s + BigInt(o.value), 0n);
  if (fee < 0n) throw Error('invalid lock funding');
  return fee;
}

// A quote shown by this wallet session can be confirmed once against the same amount.
// The check is also used after the wallet's asynchronous coin and fee lookups.
export function makeDeskSelection(policy, options = {}) {
  if (!integer(policy.maxLockFeeSats, 1, Number.MAX_SAFE_INTEGER)) throw Error('set a positive maxLockFeeSats for the holder lock');
  const shown = new WeakSet();
  const now = options.now || (() => Math.floor(Date.now() / 1000));
  return {
    async quote(amount) {
      const minOut = minimumOutput(amount, policy.maxDiscountBps);
      const result = await compareQuotes({ ...policy, amount: String(amount), minOut: String(minOut) }, options);
      if (!result.quotes.length) return null;
      const best = result.quotes[0];
      const q = Object.freeze({ ...best, startBy: best.validUntil - policy.minValiditySecs });
      shown.add(q);
      return q;
    },
    check(amount, q) {
      if (!shown.has(q) || q.value !== String(amount) || BigInt(q.out) < minimumOutput(amount, policy.maxDiscountBps)) throw Error('request a new quote for this note');
      if (q.validUntil - now() < policy.minValiditySecs) throw Error('this quote has expired or expires too soon; request a new quote');
    },
    consume(amount, q, pair, coins, notes) {
      this.check(amount, q);
      if (lockFeeSats(pair, coins, notes) > BigInt(policy.maxLockFeeSats)) throw Error('Bitcoin lock exceeds the holder fee limit');
      shown.delete(q);
    },
  };
}
