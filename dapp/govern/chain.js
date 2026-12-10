// The Tacit chain side of a vote on /govern/, loaded only when a Tacit wallet is open on a proposal that takes chain votes (app.js imports it then).
// It opens the holder's chain notes from the Tacit key the page already holds (the same wallet the chain page uses, read from the same place on this
// device), says what they count for at a proposal's snapshot, and makes the proofs of a ballot. Nothing here talks to the governance API; the page does.
//
// The chain and its leader are the ones this site ships (tacit-chain-config.js TACIT_CHAIN): not the browser's 'tacit-chain-dev' override, which a vote
// must not follow.
import { TACIT_CHAIN } from '/tacit-chain-config.js?cb=74171404';
import { makeChainClient } from '/tacit-chain-client.js?cb=c5903996';
import { makePoolClient } from '/btc-pool-client.js?cb=59199aee';

// priv: the Tacit key (32 bytes); rpc(method, params): the page's Ethereum reads.
export function openChain({ priv, rpc }) {
  const key = Uint8Array.from(priv);
  const pool = makePoolClient({ base: '/btc-pool/' });
  let system = null;
  const client = makeChainClient({
    cfg: { blocks: TACIT_CHAIN.blocks, leader: TACIT_CHAIN.leader },
    rpcCall: (m, p) => rpc(m, p),
    priv: key,
    system: () => (system ||= pool.system()),
    storage: globalThis.localStorage,
  });
  return {
    // The notes this key holds on the chain now: { worth: TAC units (1e-8), pq: { on, elsewhere } | null }. `elsewhere`: a PQ ID whose notes this device cannot open.
    async read() {
      await client.ready();
      await client.scan();
      const [worth, pq] = await Promise.all([client.worth(), client.pqState().catch(() => null)]);
      return { worth, pq: pq ? { on: !!pq.on, elsewhere: !!pq.elsewhere } : null };
    },
    // What a ballot would count for at the snapshot (tacit-chain-client.js govPlan): { eligible, worthUnits, proofs: [{ tier, notes }], weight, usedNotes, leftUnits, nullifiers }
    plan: (snapshot, o = {}) => client.govPlan({ snapshot, ...o }),
    // The ballot's proofs: [{ tier, proof, publics, exit: { v, r } }]. o: { proposalId, choice, issued, snapshot, maxTier, onProgress }
    prove: (o) => client.voteProofs(o),
    // Opening a proposal: what to show to count `need` TAC units at a snapshot, and the proofs of it. o: { snapshot, need } and { bindId, issued,
    // snapshot, maxTier, onProgress }
    openPlan: (o) => client.openPlan(o),
    openProve: (o) => client.openProofs(o),
    close() { key.fill(0); },
  };
}
