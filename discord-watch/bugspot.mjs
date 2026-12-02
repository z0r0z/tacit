// Does a message read like a bug report? For chat channels, where a bug report is out of place (the bugs channel is the place for it, where the maintainers look): the watcher asks this of every message in the
// channels it was told to (WATCH_STRAY_CHANNELS) and, when the answer is yes, tells the API (POST /mod/stray), which counts it. It is STRICT on purpose: a missed report costs nothing (a maintainer meets it
// anyway), a false hit costs a person a warning. So a message must show all three of
//   - a SYMPTOM: something said not to work (not working, can't swap, an error, a failed transaction, stuck, nothing happens, a balance that is missing ...);
//   - a PRODUCT word: what it is about (swap, bridge, wallet, vault, balance, the page ...);
//   - a CUE that somebody tried something: "I", "my", "when I", a screenshot, a transaction hash, "getting this error".
// ... and be long enough to be more than a word. A link or a mention is never read as words. No model is asked: the same message gives the same answer, and a reader can see why (the matched words come back).
// -> { hit: true, matched: [symptom, product, cue] } (the words that made it a hit, for the moderators' log), or { hit: false }.
const AUX = "(?:has\\s+|have\\s+|just\\s+|keeps?\\s+|kept\\s+|still\\s+)?";
// A message that ASKS something (it has a question mark) is a bug report only when it names an obvious break (HARD: an error, "not working", "can't swap", stuck, a crash, a bug); the softer words ("doesn't show", "something
// is wrong", a balance that seems missing) in a question are most often someone asking how it works, and are left for people to answer.
const HARD = [
  // it stops, or does not start,
  /\b(?:not|isn'?t|aren'?t|wasn'?t|weren'?t|never)\s+(?:working|loading|connecting|responding|processing|going\s+through)\b/i,
  /(?<!\b(?:we|you|they|i)\s)\b(?:won'?t|wouldn'?t|doesn'?t|don'?t|didn'?t|does\s+not|did\s+not|do\s+not|will\s+not|would\s+not)\s+(?:work|load|respond|go\s+through|sync|open)\b/i,
  // something that cannot be done,
  /\b(?:can'?t|cannot|can\s+not|unable\s+to|couldn'?t|could\s+not|fail(?:s|ed)?\s+to)\s+(?:(?:even|seem\s+to|manage\s+to|just|really|now)\s+)?(?:swap|bridge|send|withdraw|deposit|repay|borrow|connect|claim|vote|sign|approve|shield|unshield|stake|unstake|submit|confirm|log\s?in|load|remove|redeem|split|transfer|cross-?chain|tick|click|select|mint)\b/i,
  /\b(?:can'?t|cannot|can\s+not)\s+be\s+(?:bridged|withdrawn|claimed|swapped|sent|redeemed|repaid|seen|found|shielded|unshielded)\b/i,
  // an error, a revert, a bug (not a bug bounty),
  /\b(?:error|errors|reverted|reverts|glitch|glitchy|bugged|buggy|broken)\b/i,
  /\bbugs?\b(?!\s+bount)/i,
  /\b(?:tx|transaction|swap|bridge|transfer|deposit|withdraw(?:al)?|repay(?:ment)?|claim|shield|proof|request|call|mint|approval|signing|it|this|that)\s+(?:\w+\s+)?(?:failed|fails)\b|\bfailed\s+(?:with|tx|transaction)\b/i,
  // stuck, frozen, blank,
  /\b(?:is|are|was|were|got|gets|getting|still|keeps?|been|remains?)\s+stuck\b|\bstuck\s+(?:in|at|on|pending|forever|for\s+\w+|since|waiting|loading|processing|confirming|with\s+an?\s+error)\b/i,
  new RegExp(`\\b(?:app|page|site|dapp|website|tab|browser|wallet|screen|button|prover|relay|it)\\s+${AUX}(?:froze|frozen|freezes|freezing|hangs|hung|crash(?:ed|es)|crashing)\\b`, 'i'),
  /\b(?:blank|white|black|empty)\s+(?:page|screen)\b/i,
  /\bnothing\s+(?:happens|happened|shows|showed|showing|appears|appeared|loads|loaded|arrives|arrived|works|worked)\b/i,
];
const SOFT = [
  /\b(?:not|isn'?t|aren'?t|wasn'?t|weren'?t|never)\s+(?:showing|updating|appearing|arriving|confirming|syncing|displaying|opening|finishing)\b/i,
  /(?<!\b(?:we|you|they|i)\s)\b(?:won'?t|wouldn'?t|doesn'?t|don'?t|didn'?t|does\s+not|did\s+not|do\s+not|will\s+not|would\s+not)\s+(?:show|appear|arrive|display|recogni[sz]e)\b/i,
  /\b(?:can'?t|cannot|can\s+not|unable\s+to|couldn'?t|could\s+not)\s+(?:see|find)\s+(?:my|the|any)\s+(?:balance|funds|tac|tx|transaction|transfer|deposit|position|vault|nft|tokens?|coins?|assets?|notes?)\b/i,
  /\bsomething\s+(?:is\s+|was\s+|went\s+|seems\s+)?(?:wrong|off|broken)\b/i,
  /\b(?:have|has|having|had|noticed|found|facing|face|got|get|getting|there'?s)\s+(?:an?\s+)?(?:issues?|problems?)\b/i,
  // a balance or transfer that is missing,
  /\b(?:balance|funds|tac|tx|transaction|transfer|deposit)\b[^.\n]{0,40}\b(?:(?:(?:is|are|was|were|has|have)\s+)?(?:completely\s+|just\s+)?(?:missing|disappeared|vanished)|(?:is|are|was|were)\s+(?:completely\s+|just\s+)?gone\b(?!\s+(?:up|down|to|from|over|under|through|by|parabolic))|not\s+(?:showing|updating|there|arrived|received|credited|visible))/i,
  /\b(?:missing|lost|disappeared|vanished)\s+(?:my\s+)?(?:balance|funds|tac|tx|transaction|transfer|deposit)\b/i,
  /\b(?:shows?|showing|says?|saying|displays?|displaying|displayed|reads?)\s+(?:as\s+)?(?:0|zero|nothing|no\s+balance)\b/i,
];
const PRODUCT = /\b(?:swap|swaps|swapping|bridge|bridging|wallet|shield|shielded|unshield|tac|tace|tacd|cusd|cbtc|teth|vault|borrow|repay|deposit|withdraw|withdrawal|balance|pool|farm|farming|stake|staking|page|app|button|screen|tile|tab|transaction|tx|relay|prover|proof|nft|zombi|shop|listing|activity|notes?|coins?|assets?|collateral|debt|liquidity|mint|minted|cross-?chain)\b/i;
const CUES = [/\b(?:i|i'm|i've|i'd|my|me|mine)\b/i, /\bwhen\s+(?:i|you|we)\b/i, /\b0x[0-9a-f]{40,64}\b/i, /["“][^"”]{0,80}\b(?:error|failed|revert\w*)\b[^"”]{0,80}["”]/i, /\b(?:getting|got|get|see|seeing|saw)\s+(?:this|an?|the|that)\s+(?:error|message|warning|popup)\b/i];
// (a long message is an essay or a discussion, not a report: every report found in a month of real chat was under 450 characters)
// ... and a question about why it is the way it is, or a suggestion, is a discussion, whatever words it uses ("is there a reason we don't show ...", "is it on purpose", "should we ...")
const DISCUSSION = /\b(?:intentional(?:ly)?|on\s+purpose|by\s+design|is\s+there\s+(?:a|any)\s+reason|any\s+reason\s+(?:why|that|for)|why\s+(?:don'?t|do|does|did|is|are)\s+(?:we|you|they|the\s+(?:app|site|team))|should\s+(?:we|the\s+(?:app|site))\s+(?:show|have|add|let|allow)|would\s+it\s+be\s+(?:possible|better|nice)|feature\s+request)\b/i;
export const MIN_CHARS = 25, MIN_CHARS_WITH_PICTURE = 12, MAX_CHARS = 900;

export function looksLikeBugReport(text, { images = 0 } = {}) {
  // (phones write the apostrophe as ’ : it is the same word)
  const t = String(text ?? '').replace(/[\u2018\u2019\u02bc\u0060\u00b4]/g, "'").replace(/https?:\/\/\S+/gi, ' ').replace(/<[@#&!]?\d{5,}>/g, ' ').replace(/\s+/g, ' ').trim(), shots = Number(images) > 0;
  if (t.length < (shots ? MIN_CHARS_WITH_PICTURE : MIN_CHARS) || t.length > MAX_CHARS) return { hit: false };
  const asked = t.includes('?'), sym = (asked ? HARD : [...HARD, ...SOFT]).map((re) => t.match(re)?.[0]).find(Boolean), prod = t.match(PRODUCT)?.[0], cue = CUES.map((re) => t.match(re)?.[0]).find(Boolean) || (shots ? 'a screenshot' : '');
  if (!sym || !prod || !cue || DISCUSSION.test(t)) return { hit: false };
  return { hit: true, matched: [sym, prod, cue].map((x) => x.replace(/\s+/g, ' ').slice(0, 40)) };
}
