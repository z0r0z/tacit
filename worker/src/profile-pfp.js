// A wallet's profile picture: one Zombi, Zorgified Zombi or zOrg the wallet holds, shown next to its address across the dapp (the wallet chip, governance,
// the prover board, Praxis, the fast-bridge board). Kept here so a page asks once for all the addresses it shows, and so nothing is read from a chain per page.
//
// What makes a picture the wallet's own:
//   - SETTING one takes the wallet's signature over a message that names the address, the card and the time (EIP-191 personal_sign, free, no transaction), and the
//     chain must show that wallet holding the card right then. Time is within ten minutes and later than the last change, so an old signature cannot be sent
//     again. The message is rebuilt here from the fields: nothing is parsed out of what was signed.
//   - CHANGING or REMOVING it afterwards may use the token this answered the first signature with (kept by that browser, only its hash is kept here), so a wallet
//     already set up is not asked to sign again. A token can only move a picture between cards the wallet holds, or take it down: it cannot name a card the chain
//     does not show in that wallet.
//   - SHOWING one checks the holdings index (worker/src/nft-holdings.js) each time: a card that has been sold or moved away from the address is no longer shown.
//     When the index cannot answer, no picture is shown (the page's own default stands).
// Only a collection this site shows, and an id in its range, is ever named; a picture is a reference (collection, id), never an address of an image to fetch.
//
// KV: pfp:<owner> = { c, id, at, th } (owner lowercase; th = hash of the token).

export const PFP_SKEW_S = 600;
export const PFP_MAX_OWNERS = 60;

// The message a wallet signs. `pic` is { c, id } or null for taking the picture down. The dapp builds the same text (dapp/pfp.js pfpMessage; tests/profile-pfp.test.mjs keeps them equal).
export function pfpMessage(owner, pic, at) {
  return `Tacit profile picture\n\nAddress: ${String(owner).toLowerCase()}\nPicture: ${pic ? `${String(pic.c).toLowerCase()} #${pic.id}` : 'none'}\nTime: ${at}\n\nSigning costs nothing and sends no transaction. It only sets this picture.`;
}

const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a));
const isId = (x) => /^\d{1,9}$/.test(String(x));

// deps: kv { get, put }; sets [{ address, ranges }]; recover(message, sig) -> address (throws on a bad signature); ownerOf(c, id) -> current holder from the chain, or null when
// unread; heldBy(c, id, who) -> true | false | null from the holdings index; sha256hex(text); randomToken(); now() -> seconds.
export function makePfpStore({ kv, sets, recover, ownerOf, heldBy, sha256hex, randomToken, now = () => Math.floor(Date.now() / 1000), memoMs = 30000 }) {
  const memo = new Map();
  const collectionOk = (c, id) => {
    const s = sets.find((x) => x.address.toLowerCase() === String(c).toLowerCase());
    return !!s && isId(id) && s.ranges.some(([a, b]) => Number(id) >= a && Number(id) <= b);
  };
  const read = async (owner) => { const v = await kv.get(`pfp:${owner}`); try { return v ? JSON.parse(v) : null; } catch { return null; } };

  return {
    // body: { owner, collection, tokenId | null, at, sig? , token? } -> { ok, token? } | { ok: false, error }
    async set(body) {
      const bad = (error) => ({ ok: false, error });
      if (!body || typeof body !== 'object') return bad('bad request');
      const owner = String(body.owner || '').toLowerCase();
      if (!isAddr(owner)) return bad('owner must be an address');
      const clear = body.collection == null && body.tokenId == null;
      const pic = clear ? null : { c: String(body.collection || '').toLowerCase(), id: String(body.tokenId) };
      if (pic && !collectionOk(pic.c, pic.id)) return bad('that is not a card this site shows');
      const at = Number(body.at);
      if (!Number.isInteger(at) || Math.abs(at - now()) > PFP_SKEW_S) return bad('the time is off by more than ten minutes: check this device clock');
      const cur = await read(owner);
      if (cur && at <= cur.at) return bad('an older request: nothing was changed');
      // who is asking: the wallet's signature, or the token this gave it before
      let by = null, token = null;
      if (body.token && cur?.th) {
        if (!/^[0-9a-f]{64}$/.test(String(body.token)) || (await sha256hex(String(body.token))) !== cur.th) return bad('that token is not this wallet\'s');
        by = 'token';
      } else if (body.sig) {
        let who;
        try { who = String(recover(pfpMessage(owner, pic, at), String(body.sig))).toLowerCase(); } catch { return bad('that signature could not be read'); }
        if (who !== owner) return bad('that signature is from another address');
        by = 'sig';
      } else return bad('a signature is needed');
      // the chain must show the wallet holding the card now (a removal needs no card)
      if (pic) {
        let holder = null;
        try { holder = await ownerOf(pic.c, pic.id); } catch { return bad('the chain could not be read just now: try again in a moment'); }
        if (!holder || String(holder).toLowerCase() !== owner) return bad('that card is not in this wallet');
      }
      // a signature always makes a new token (and ends the old one); a token keeps its own
      if (by === 'sig') token = randomToken();
      const th = by === 'sig' ? await sha256hex(token) : cur.th;
      if (pic) await kv.put(`pfp:${owner}`, JSON.stringify({ c: pic.c, id: pic.id, at, th }));
      else await kv.put(`pfp:${owner}`, JSON.stringify({ c: null, id: null, at, th }));
      memo.delete(owner);
      return by === 'sig' ? { ok: true, token } : { ok: true };
    },
    // owners -> { owner: { c, id } } for those with a picture they still hold
    async get(owners) {
      const list = [...new Set((owners || []).map((o) => String(o).toLowerCase()).filter(isAddr))].slice(0, PFP_MAX_OWNERS);
      const t = Date.now(), out = {};
      await Promise.all(list.map(async (o) => {
        let rec = memo.get(o);
        if (!rec || t - rec.t > memoMs) { rec = { t, v: await read(o) }; memo.set(o, rec); if (memo.size > 5000) memo.clear(); }
        const v = rec.v;
        if (!v?.c) return;
        if ((await heldBy(v.c, v.id, o)) === true) out[o] = { c: v.c, id: v.id };
      }));
      return out;
    },
  };
}
