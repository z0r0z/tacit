// Buying from a vault with ETH or TAC held in Starfish. The coin leaves Starfish as one exit to the escrow of an intent whose one call is the vault helper's
// `buy`, paid to the address the buyer names; the relay runs it once the exit has landed, and returns the money to that same address if it cannot run in time.
// So no Ethereum account sends anything, and nothing ties the buy to the buyer's Starfish wallet. The amount, what is bought and the address it goes to are public.
// (the wallet is opened as the shop's card buys open it: cards-starfish.js. The relay's side: server/starfish-swap.mjs)
import { makeStarfishPay } from '/shop/cards-starfish.js?cb=d7031a58';
import { relayFetch } from '/starfish/wallet/move.js?cb=220bc3ff';
import { swapAsk } from '/starfish/wallet/swap.js?cb=5c607ed9';
import { apiFetch } from '/private-route.js?cb=015c5669';
import { starCalls } from '/shop/vault-core.js?cb=007d3e98';
import { readV2Fee } from '/starfish/wallet/starfish-v2.js?cb=43dc2af1';

export const UNIT = 10n ** 10n;                          // wei of a coin to one unit in Starfish
export const ASSET = Object.freeze({ eth: 1, tac: 2 });
const DEADLINE_SECS = 2 * 3600, KEY = 'tacit-vault-starfish';
const said = (message) => Object.assign(new Error(message), { shown: true });

/// The relay's terms for running a buy paid in `pay`: { relay, bounty } (wei of that coin), or null when it takes none.
export async function starQuote(pay, fetch = relayFetch) {
  try {
    const r = await fetch(`/starfish-move/swap-quote-buy-${ASSET[pay]}`), j = await r.json();
    return r.ok && j?.ready && /^0x[0-9a-f]{40}$/i.test(String(j.relay)) && /^\d+$/.test(String(j.bounty)) ? { relay: j.relay.toLowerCase(), bounty: BigInt(j.bounty) } : null;
  } catch { return null; }
}
/// Starfish's own fee for an exit right now, in wei of each coin, which the wallet pays from the balance on top of what leaves: { eth, tac }, null where it is
/// not said. It moves with gas.
export async function starFees(read = readV2Fee) {
  // the Starfish node is asked through the private route or not at all, and no Starfish wallet need be open to ask
  (globalThis.__tacitV2 ||= {}).routeFetch ||= apiFetch({ fetchImpl: () => Promise.reject(new Error('The private route is not answering.')), ask: () => false });
  let q = null;
  try { q = await read(); } catch { /* not said */ }
  const of = (asset) => { const f = q?.assets?.find((x) => Number(x.asset) === asset)?.fee; return /^\d+$/.test(String(f)) ? BigInt(f) * UNIT : null; };
  return { eth: of(ASSET.eth), tac: of(ASSET.tac) };
}
/// What leaves Starfish for plan `p`, in units: its price and the relay's fee, with a hundredth over for the pool's rate between now and the exit's block. What is
/// over comes back: beyond what the exit is asked for, to the address named; within it, as shares.
export const starValue = (p, bounty) => ((p.spend + bounty) * 101n / 100n + UNIT - 1n) / UNIT;

async function hand(intent, fetch) {
  let r, j;
  try {
    r = await fetch('/starfish-move/swap', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent }, (_, v) => (typeof v === 'bigint' ? String(v) : v)) });
    j = await r.json().catch(() => null);
  } catch { throw said('The relay did not answer, so nothing was sent. Try again in a minute.'); }
  if (!r.ok || !j?.state) throw said(r.status === 402 ? 'Gas moved while this was being prepared. Nothing was sent: press again.' : `The relay did not take this buy${j?.error ? ` (${j.error})` : ''}. Nothing was sent.`);
}

export function makeVaultStarfish({ conn, pay: opener = null, fetch = relayFetch, ask = swapAsk, now = () => Date.now(), storage = globalThis.localStorage, enable = globalThis }) {
  const starfish = opener || makeStarfishPay({ conn });
  const read = () => { try { const x = JSON.parse(storage.getItem(KEY) || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
  const write = (x) => { try { storage.setItem(KEY, JSON.stringify(x.slice(-12))); } catch { /* the page still says where it stands while it is open */ } };

  /// Sends it. `plan(bountyWei)` gives the buy as the chain stands now; `S` the vault it is from. -> the row kept for it.
  async function buy({ S, kind, plan, to, say }) {
    if (!/^0x[0-9a-f]{40}$/i.test(String(to)) || /^0x0{40}$/.test(String(to))) throw said('Name the address it goes to.');
    const s = await starfish.open(say);
    (enable.__tacitV2 ||= {}).exitAndCall = true;                       // this page's copy of the wallet only
    say('Asking the relay.');
    const first = plan(0n);
    if (first.error !== undefined) throw said(first.error);
    const terms = await starQuote(first.pay, fetch);
    if (!terms) throw said('The relay is not taking buys right now. Nothing was sent.');
    const p = plan(terms.bounty), deadline = BigInt(Math.floor(now() / 1000) + DEADLINE_SECS);
    if (p.error !== undefined) throw said(p.error);
    let escrow = null;
    say('Making the proof.');
    await new Promise((resolve, reject) => {
      let held = false;
      const take = () => { if (!held) { held = true; resolve(); } };
      s.wallet.exitAndCall(ASSET[p.pay], starValue(p, terms.bounty), {
        bounty: terms.bounty, calls: [], outTokens: [], minOuts: [], to, refund: to, canceller: terms.relay, deadline, note: `Buy from a vault`,
        plan: async (wei) => {
          // (what the call spends is all the exit is asked for but the fee: never less than the price read a moment ago)
          if (wei < terms.bounty + p.spend) throw said('Starfish would pay out less than this buy takes. Nothing was sent: try again.');
          return { calls: starCalls(S, p, { wei: wei - terms.bounty, to, deadline }) };
        },
      }, {
        announce: false, timeoutMs: 30 * 60_000,
        handOver: async ({ intent, escrow: e }) => {
          await hand(intent, fetch); escrow = e;
          write([...read(), { escrow: e, kind, ids: p.ids.map(String), to, at: now(), deadline: Number(deadline) }]);
          say('Sending it from Starfish.');
        },
        onStage: (stage) => { if (stage === 'accepted') queueMicrotask(take); },
      }).then((r) => { escrow ||= r?.escrow; take(); }, (e) => { if (!held) reject(e); });
    });
    return read().find((r) => r.escrow === escrow) || null;
  }

  /// The kept buys from `kind`'s vault with where each stands: 'waiting', 'sending', 'returning', 'ran', 'returned', or null when the relay could not say.
  const rows = (kind) => read().filter((r) => r.kind === kind);
  async function check(kind) {
    const all = read();
    for (const r of all) {
      if (r.kind !== kind || r.state === 'ran' || r.state === 'returned') continue;
      const got = await ask(r.escrow);
      if (got?.state) Object.assign(r, { state: got.state, why: got.why || '' });
    }
    write(all);
    return rows(kind);
  }
  const forget = (escrow) => write(read().filter((r) => r.escrow !== escrow));

  return { buy, rows, check, forget, another: () => starfish.another?.() };
}
