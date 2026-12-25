// The reward tree is a function of the ledger's amounts alone, and the settlement asks for it on every turn of the loop, to see whether its root
// is the one already published. Building it hashes every account, makes every proof and checks each one: about 5 s for the first season's 5,976
// accounts, in which the service answered nothing (one process runs the loop and the requests), on every turn, though the amounts change once a
// day. The root is kept here with a digest of the amounts it was built from, and the tree is built again only when the amounts differ.
import { createHash } from 'node:crypto';

// A digest of exactly what the tree is built from: each row's address and amount as they are stored, in the order given. Rows that would build the
// same tree in another order or another spelling give another digest, and the tree is then built again: never the wrong tree, at worst a needless one.
export function rewardsDigest(rewards) {
  const h = createHash('sha256');
  for (const r of rewards) h.update(`${String(r.address)}:${String(r.cumulativeWei)}\n`);
  return h.digest('hex');
}

// build(rewards) -> the tree ({ root, ... }).
//   of(rewards) -> { root, tree() }: the root from memory when these are the amounts it was last built from; tree() is the whole tree, built again
//                  if it was let go. A build that throws keeps nothing and throws as it did.
//   release()   -> lets the tree go and keeps its root: for when the root is the published one, so the tree is not needed until the amounts change
//                  (the first season's is some 8 MB of proofs, in a heap of 256).
export function makeTreeMemo({ build, digest = rewardsDigest }) {
  let key = null, root = null, tree = null;
  return {
    of(rewards) {
      const k = digest(rewards);
      if (k !== key) {
        const built = build(rewards);
        key = k; root = built.root; tree = built;
      }
      const mine = root;
      return {
        root: mine,
        tree() {
          if (k !== key) return build(rewards);            // the amounts have moved on since: this caller's own tree, kept by nobody
          if (!tree) {
            const built = build(rewards);
            if (built.root !== mine) throw new Error(`the reward tree built again has root ${built.root}, not ${mine}`);
            tree = built;
          }
          return tree;
        },
      };
    },
    release() { tree = null; },
  };
}
