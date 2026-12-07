//! An asset's terms, as the block program prices a spend: the asset and its pool as the last block left it, priced with the block
//! crate's own `Pool` methods, so a wallet holds its spends to the arithmetic the block program checks them with. Values are in the
//! asset's value units (1e-8 of a token); notes count shares.
//!
//! Every asset is a share pool: a deposit buys shares at the rate (pool + VIRTUAL) / (shares + VIRTUAL) the last block left, an exit
//! pays out at it less EXIT_FEE_BPS, and a spend of notes ends at least the asset's MIN_FEE's worth of shares as its fee, what they are
//! worth above it a tip for whoever its block names. A deposit alone has no least, so its whole fee is a tip. The block program checks
//! each spend against the rate before its block and no block lowers a rate, so an exit or a fee built at the rate a wallet last saw
//! still holds when its block lands; a deposit may not, and buys with room to spare (`Terms::bought`).

use tacit_block_v2::{Pool, State, ASSETS, MIN_FEE};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Terms {
    /// The asset's number, 1 to 4.
    pub asset: u32,
    pub pool: Pool,
}

impl Terms {
    /// The asset's terms at `pool`, for an asset the chain holds.
    pub fn new(asset: u32, pool: Pool) -> Option<Terms> {
        (1..=ASSETS as u32).contains(&asset).then_some(Terms { asset, pool })
    }

    /// The asset's terms as `state` leaves them.
    pub fn of(state: &State, asset: u32) -> Option<Terms> {
        Terms::new(asset, *state.pools.get((asset as usize).checked_sub(1)?)?)
    }

    fn index(&self) -> usize {
        self.asset as usize - 1
    }

    /// Whether `paid` units buy `shares`.
    pub fn covers(&self, paid: u64, shares: u64) -> bool {
        self.pool.covers(self.index(), paid, shares)
    }

    /// Whether an exit of `shares` may pay out `paid` units.
    pub fn pays(&self, paid: u64, shares: u64) -> bool {
        self.pool.pays(self.index(), paid, shares)
    }

    /// The most shares `paid` units buy, less `slack_bps` of them, so that a rate risen by that much before the deposit's block still
    /// covers them.
    pub fn bought(&self, paid: u64, slack_bps: u64) -> u64 {
        let most = self.pool.bought(self.index(), paid);
        most - (most as u128 * slack_bps.min(10_000) as u128 / 10_000) as u64
    }

    /// The most units an exit of `shares` pays out.
    pub fn paid_out(&self, shares: u64) -> u64 {
        self.pool.paid_out(self.index(), shares)
    }

    /// The least fee a spend of the asset's notes pays, in shares.
    pub fn least_fee(&self) -> u64 {
        self.pool.least_fee(self.index())
    }

    /// What `fee` shares tip whoever the block names, in units: what they are worth above the asset's least for a spend of notes, all
    /// of it for a deposit alone. Err below the least.
    pub fn tip(&self, fee: u64, of_notes: bool) -> Result<u64, &'static str> {
        self.pool.tip(self.index(), fee, if of_notes { MIN_FEE[self.index()] } else { 0 })
    }

    /// The fewest shares whose exit pays out `paid` units, if any number of shares does.
    pub fn exit_shares(&self, paid: u64) -> Option<u64> {
        // whether shares pay out `paid` only grows with the shares, up to where their worth leaves u128
        let top = u64::try_from(u128::MAX / self.pool.rate(self.index()).0).unwrap_or(u64::MAX);
        fewest(top, |v| self.pays(paid, v))
    }

    /// The fewest shares a fee must be to tip `tip` units, for a spend of notes or a deposit alone.
    pub fn fee_for_tip(&self, tip: u64, of_notes: bool) -> Option<u64> {
        // the tip only grows with the fee, up to where it would leave u64 (fee * pool / shares) or the fee's worth u128
        let (p, s) = self.pool.rate(self.index());
        let top = (u64::MAX as u128).checked_mul(s).map_or(u128::MAX, |x| x / p).min(u128::MAX / p).min(u64::MAX as u128) as u64;
        fewest(top, |fee| self.tip(fee, of_notes).is_ok_and(|t| t >= tip))
    }
}

/// The least v in 0..=top for which `holds` (which, once it holds, holds for every larger v up to `top`), if any.
fn fewest(top: u64, holds: impl Fn(u64) -> bool) -> Option<u64> {
    if !holds(top) {
        return None;
    }
    let (mut lo, mut hi) = (0u64, top);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if holds(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    Some(if holds(lo) { lo } else { hi })
}
