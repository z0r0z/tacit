// The states of the flows that keep a record in the browser and move it on over minutes or hours, said once, with every other
// place in the app that repeats part of them. tests/flow-states.test.mjs reads the source and holds each copy to this list.
// docs/STATE-MACHINES.md is the map of every such flow in the app, these among them.
//
// Why this exists: a flow's states are written by one module (its owner) and read by many: the words for each state, the
// lists of which states are over, the step each state stands on, the count in the header. Each reader keeps its own copy, and
// a state added to the owner reaches only the copies its author remembers. `aborted` was added to the Bitcoin locker on
// 2026-11-24; the BTC and ETH page was taught it and the TAC fast bridge was not, which showed the bare word "aborted" and never
// counted the bridge as over.
//
// How to use it:
//   - a new state in an owner module: add it here, and the test names every copy that does not know it yet;
//   - a copy that leaves a state out on purpose: say so under `not`, with the reason. A reason that no longer holds fails
//     the test too, so the list cannot rot;
//   - best of all, do what the front page does for IN_DONE (it imports it from dapp/bridge-tick.js): export the list from
//     the owner, import it where it is needed, and take the copy out of this file.
//
// A copy is one of:
//   over    a list of the states in which the flow is over (class 'end'), so nothing steps it, counts it or holds for it
//   words   a table with an entry for every state, so no state is shown as its bare name
//   same    lists or tables that must hold the same entries as each other
// and is found in its file by `name` (a `const NAME = [...]`, `new Set([...])` or `{...}`), or by `at` (a pattern whose
// first group is the list) when it has no name.


const CLASSIC_OVER = 'the classic app lists only bridges under way; the toast after a step that ends one shows the bare word';

export const FLOWS = {
  // ── fast bridge and the BTC and ETH pair: the side that locks on Bitcoin ──
  'fast-bitcoin-locker': {
    what: 'A fast swap seen from the side that locks on Bitcoin: TAC to Ethereum (/fast/), BTC to ETH (/btc/), and the provider of the reverse way.',
    owner: 'dapp/fastbridge-bl.js', field: 'phase', kept: 'localStorage tacit-fastbridge-v1:<net>:<pub>: and tacit-fastbridge-pair-v1:…:fwd:',
    states: {
      built: 'open', broadcast: 'open', offered: 'open', claiming: 'open', claimed: 'open', 'refund-wait': 'open',
      done: 'end', refunded: 'end', 'counter-took': 'end', aborted: 'end',
    },
    copies: [
      { kind: 'over', file: 'dapp/fastbridge-client.js', name: 'TERMINAL' },
      { kind: 'words', file: 'dapp/fastbridge-client.js', name: 'SAYS' },
      { kind: 'over', file: 'dapp/fast/ui.js', name: 'DONE_PHASES' },
      { kind: 'over', file: 'dapp/front/main.js', at: /if \(!\[([^\]]+)\]\.includes\(r\?\.phase\) \|\| JRN\.get\(`fast:/ },
      { kind: 'over', file: 'dapp/fastbridge-pair.js', name: 'FWD_END' },
      { kind: 'over', file: 'dapp/fastbridge-pair.js', name: 'TERMINAL_COINS' },
      { kind: 'words', file: 'dapp/fastbridge-pair.js', name: 'FWD_SAYS' },
      { kind: 'over', file: 'dapp/burndep-ux.js', name: 'FAST_ENDED' },      // (the regular bridge's own reading of these records: whose notes it may take)
      { kind: 'over', file: 'dapp/fastbridge-reverse-provider.js', name: 'TERMINAL',
        not: { aborted: 'this side starts its lock with no quote expiry (bl.start gets no validUntil), and only a lock with one is ever stopped unsent' } },
    ],
  },
  // ── the same swaps from the side that locks on Ethereum ──
  'fast-ethereum-locker': {
    what: 'A fast swap seen from the side that locks in the pool on Ethereum: the TAC provider, TAC to Bitcoin (reverse), ETH to BTC.',
    owner: 'dapp/fastbridge-el.js', field: 'phase', kept: 'localStorage tacit-fastlp-v1:…:swaps:, tacit-fastbridge-reverse-v1:…, the pair stores',
    states: {
      accepted: 'open', locking: 'open', locked: 'open', offered: 'open', taking: 'open', refunding: 'open',
      done: 'end', refunded: 'end', aborted: 'end', lost: 'end',
    },
    copies: [
      { kind: 'over', file: 'dapp/fastbridge-reverse-client.js', name: 'TERMINAL' },
      { kind: 'words', file: 'dapp/fastbridge-reverse-client.js', name: 'SAYS' },
      { kind: 'over', file: 'dapp/fastbridge-pair.js', name: 'REV_END' },
      { kind: 'words', file: 'dapp/fastbridge-pair.js', name: 'REV_SAYS' },
      { kind: 'over', file: 'dapp/fastbridge-provider.js', name: 'TERMINAL', also: { rejected: 'no module writes this phase' } },
      { kind: 'over', file: 'dapp/fast/wire.js', name: 'TERMINAL', also: { rejected: 'no module writes this phase' } },
      { kind: 'over', file: 'dapp/fast/app.js', name: 'ENDED', also: { rejected: 'no module writes this phase' } },
    ],
  },
  // ── the regular bridge, Bitcoin to Ethereum ──
  'bridge-in': {
    what: 'A bridge from Bitcoin to Ethereum (burn and mint), by either path: the note is burned where it is (reflected), or moved to a burn address first (deposit).',
    owner: 'dapp/burndep-ux.js', field: 'stage', tables: ['stageByStatus'], kept: 'localStorage tacit-burndep-bridge-v1:<net>:<pub>',
    states: {
      'rburn-signed': 'open', 'rburn-sent': 'open', 'rburn-mined': 'open', rfolded: 'open',
      'migrate-signed': 'open', 'migrate-sent': 'open', 'migrate-confirmed': 'open', traced: 'open',
      'burn-signed': 'open', 'burn-submitted': 'open', 'burn-mined': 'open', registered: 'open', folded: 'open',
      'reclaim-sent': 'open', recovering: 'open',
      'not-recorded': 'held', stopped: 'held', recovered: 'held',
      minted: 'end', reclaimed: 'end',
    },
    copies: [
      { kind: 'over', file: 'dapp/bridge-tick.js', name: 'IN_DONE' },
      { kind: 'same', as: 'held', file: 'dapp/bridge-tick.js', name: 'IN_HELD' },
      // the step a stage stands on: a stage with no entry draws no step list on the front page and the first step on /bridge/
      { kind: 'words', file: 'dapp/front/main.js', name: 'BR_AT', not: Object.fromEntries(['minted', 'reclaimed', 'reclaim-sent', 'recovering', 'not-recorded', 'stopped', 'recovered'].map((s) => [s, 'has no step of its own: the row says it arrived, went back or is held'])) },
      { kind: 'same', as: 'in-steps', file: 'dapp/front/main.js', name: 'BR_AT' },
      { kind: 'same', as: 'in-steps', file: 'dapp/bridge/track.js', name: 'IN_AT' },
      // (IN_SIGNED is said once, in bridge/track.js, and the front page imports it; so is IN_BURN_SENT, in bridge-tick.js)
      { kind: 'same', as: 'in-waits', file: 'dapp/burndep-ux.js', name: 'WAITS' },
      { kind: 'same', as: 'in-waits', file: 'dapp/front/main.js', name: 'BR_WAIT', not: { traced: 'the front page gives a traced bridge Burn it before BR_WAIT is looked at; in the list, Check now would run a step on it' } },
      // (the classic app lists only bridges under way, so its table has no words for one that is over; the toast after a step that
      // ends one, `toast(_BURNDEP_STAGE_LABEL[after.stage] || after.stage)`, then shows the bare word)
      { kind: 'words', file: 'dapp/tacit.js', name: '_BURNDEP_STAGE_LABEL', not: { minted: CLASSIC_OVER, reclaimed: CLASSIC_OVER } },
    ],
  },
  // ── the regular bridge, Ethereum to Bitcoin ──
  'bridge-out': {
    what: 'A bridge from Ethereum to Bitcoin (burn in the pool, mint on Bitcoin).',
    owner: 'dapp/crossout-ux.js', field: 'stage', kept: 'localStorage tacit-crossout-bridge-v1:<net>:<pub>',
    states: {
      settling: 'open', settled: 'open', covered: 'open', 'mint-signed': 'open', 'mint-submitted': 'open', 'mint-confirmed': 'open', 'mint-rejected': 'open',
      minted: 'end',
    },
    copies: [
      // (said once: the front page imports OUT_AT from bridge/track.js)
      { kind: 'words', file: 'dapp/bridge/track.js', name: 'OUT_AT', not: { minted: 'has no step of its own: the row says it arrived' } },
    ],
  },
};

// A key the browser keeps a flow's records under, written out in more than one file. A page that renamed its own copy alone
// would read an empty list and write where no other page looks.
export const KEYS = [
  { key: 'tacit-lite-bridge-plan-v1', what: 'what a bridge does once it has arrived (stay private, go public, go to the Tacit chain)', files: ['dapp/bridge/track.js', 'dapp/bridge-in.js', 'dapp/chrome.js'] },   // (track.js and bridge-in.js import nothing, so each says it; chrome.js is not a module)
  { key: 'tacit-burndep-bridge-v1', what: 'the bridges from Bitcoin', files: ['dapp/burndep-ux.js', 'dapp/chrome.js', 'dapp/bridge/track.js', 'dapp/confidential-pool-ux.js'] },
  { key: 'tacit-swap-later-v1', what: 'swaps that finish later', files: ['dapp/swap/later.js', 'dapp/swap/card.js'] },
];
