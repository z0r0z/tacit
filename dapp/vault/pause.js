// The TAC vaults (TACD and TACE) are paused in the app: nothing new goes in, and everything that takes value out stays open. This is the page,
// not the contracts: they are unchanged, cannot be paused from here, and still take a call from anywhere. The Bitcoin side of the page is not
// part of it. To open the page again, set TAC_PAUSED to false and put its words back (the notice and the lines in index.html).
export const TAC_PAUSED = true;
// the ticket's tabs while it is paused: repay, take TAC out, and Close (repay it all and take the TAC out in one go)
export const PAUSED_ACTS = ['repay', 'withdraw', 'close'];
export const PAUSE_LINE = 'The TAC vaults are paused in the app. V2 is coming. You can still repay and withdraw.';
