//! An asset's terms, as the block program holds a spend to them: how its notes count, what a deposit buys and an exit pays, and the
//! least fee a spend of its notes gives. Values are in the asset's value units (1e-8 of it).
//!
//! A share pool (TAC today; every asset in the four-asset design) counts its notes in shares of the pool, at the rate (pool + VIRTUAL)
//! / (shares + VIRTUAL) the last block left: a deposit buys shares at that rate, an exit pays out at it less EXIT_FEE_BPS, and a spend
//! of notes ends at least `min_fee` units' worth of shares as its fee. The block program checks each spend against the rate before its
//! block, and no block lowers the rate, so an exit or a fee built at the rate a wallet last saw still holds when its block lands; a
//! deposit may not, and buys with room to spare (`Terms::bought`).
//!
//! A plain asset (ETH as the block program treats it today) counts value units one for one, and its fee may be anything.

use tacit_block_v2::{EXIT_FEE_BPS, VIRTUAL};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rate {
    /// Notes count value units: a deposit buys its value, an exit pays its value.
    Plain,
    /// Notes count shares of a pool of `pool` units over `shares` shares, as the last block left them.
    Pool { pool: u64, shares: u64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Terms {
    pub rate: Rate,
    /// The least a spend of the asset's notes gives as its fee, in value units.
    pub min_fee: u64,
}

impl Terms {
    pub fn plain(min_fee: u64) -> Terms {
        Terms { rate: Rate::Plain, min_fee }
    }

    pub fn pool(pool: u64, shares: u64, min_fee: u64) -> Terms {
        Terms { rate: Rate::Pool { pool, shares }, min_fee }
    }

    /// The rate as (pool, shares), each with VIRTUAL added.
    fn ratio(&self) -> Option<(u128, u128)> {
        match self.rate {
            Rate::Plain => None,
            Rate::Pool { pool, shares } => Some((pool as u128 + VIRTUAL, shares as u128 + VIRTUAL)),
        }
    }

    /// Whether `paid` units buy `shares`: paid / shares at least the rate.
    pub fn covers(&self, paid: u64, shares: u64) -> bool {
        match self.ratio() {
            None => paid == shares,
            Some((p, s)) => matches!((paid as u128).checked_mul(s).zip((shares as u128).checked_mul(p)), Some((a, b)) if a >= b),
        }
    }

    /// Whether an exit of `shares` may pay out `paid` units: no more than their worth less EXIT_FEE_BPS of it, rounded up.
    pub fn pays(&self, paid: u64, shares: u64) -> bool {
        match self.ratio() {
            None => paid == shares,
            Some((p, s)) => {
                let Some(worth) = (shares as u128).checked_mul(p) else { return false };
                let fee = worth / 10_000 * EXIT_FEE_BPS + (worth % 10_000 * EXIT_FEE_BPS).div_ceil(10_000);
                matches!((paid as u128).checked_mul(s), Some(a) if a <= worth - fee)
            }
        }
    }

    /// Whether `shares` are worth at least `min` units.
    pub fn worth_at_least(&self, shares: u64, min: u64) -> bool {
        match self.ratio() {
            None => shares >= min,
            Some((p, s)) => matches!((shares as u128).checked_mul(p).zip((min as u128).checked_mul(s)), Some((w, m)) if w >= m),
        }
    }

    /// The most shares `paid` units buy, less `slack_bps` of them so that a rate risen by that much before the deposit's block still
    /// covers them. A product past u128, here and below, buys nothing, pays out nothing, and puts the least fee out of reach.
    pub fn bought(&self, paid: u64, slack_bps: u64) -> u64 {
        let most = match self.ratio() {
            None => return paid,
            Some((p, s)) => match (paid as u128).checked_mul(s) {
                Some(x) => x / p,
                None => return 0,
            },
        };
        u64::try_from(most - most * slack_bps.min(10_000) as u128 / 10_000).unwrap_or(0)
    }

    /// The most units an exit of `shares` pays out.
    pub fn paid_out(&self, shares: u64) -> u64 {
        match self.ratio() {
            None => shares,
            Some((p, s)) => {
                let Some(worth) = (shares as u128).checked_mul(p) else { return 0 };
                let fee = worth / 10_000 * EXIT_FEE_BPS + (worth % 10_000 * EXIT_FEE_BPS).div_ceil(10_000);
                u64::try_from((worth - fee) / s).unwrap_or(0)
            }
        }
    }

    /// The fewest shares whose exit pays out `paid` units, if any number of shares does.
    pub fn exit_shares(&self, paid: u64) -> Option<u64> {
        let Some((p, _)) = self.ratio() else { return Some(paid) };
        // whether shares pay out `paid` only grows with the shares, up to where their worth would leave u128
        let top = u64::try_from(u128::MAX / p).unwrap_or(u64::MAX);
        if !self.pays(paid, top) {
            return None;
        }
        let (mut lo, mut hi) = (0u64, top);
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            if self.pays(paid, mid) {
                hi = mid;
            } else {
                lo = mid;
            }
        }
        Some(if self.pays(paid, lo) { lo } else { hi })
    }

    /// The fewest shares worth `min_fee`: the least fee a spend of the asset's notes gives.
    pub fn min_fee_shares(&self) -> u64 {
        match self.ratio() {
            None => self.min_fee,
            Some((p, s)) => (self.min_fee as u128).checked_mul(s).and_then(|m| u64::try_from(m.div_ceil(p)).ok()).unwrap_or(u64::MAX),
        }
    }
}
