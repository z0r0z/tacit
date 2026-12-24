// The TAC vaults (TACD and TACE) are paused in the app: no new vault and no borrowing; what keeps a vault safe or takes value out stays open. This is the
// page, not the contracts: they are unchanged, cannot be paused from here, and still take a call from anywhere. The Bitcoin side of the page is not
// part of it. To open the page again, set TAC_PAUSED to false and put its words back (the notice and the lines in index.html).
export const TAC_PAUSED = true;
// the ticket's tabs while it is paused, in order: repay; add TAC, to a vault the account already has (more TAC keeps it above its liquidation line);
// take TAC out; and Close (repay it all and take the TAC out in one go)
export const PAUSED_ACTS = ['repay', 'deposit', 'withdraw', 'close'];
export const PAUSE_LINE = 'The TAC vaults are paused in the app. V2 is coming. You can still repay, add TAC to a vault you have, and withdraw.';
export const NEW_DEPOSIT_LINE = 'Adding TAC is for a vault you already have. New vaults are paused. V2 is coming.';
