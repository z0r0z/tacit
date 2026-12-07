//! Browser bindings (feature `wasm`, which proves with the operating system's randomness through `crypto.getRandomValues`): a
//! wallet from its seed, its address, scanning blocks as the landing contract's calldata carries their lists, and building and
//! proving its spends. Values cross as u64 (BigInt); a spend comes back as the bytes a leader or the landing contract's queue takes.

use tacit_block_v2::Pool;
use wasm_bindgen::prelude::*;

use crate::{hex, Address, Built, Published, Terms, Wallet};

/// An asset's terms: `new AssetTerms(asset, pool, shares)`, the asset's number (1 to 4) and its pool and shares as the last block left
/// them (its public words 13 and 14).
#[wasm_bindgen]
pub struct AssetTerms(Terms);

#[wasm_bindgen]
impl AssetTerms {
    #[wasm_bindgen(constructor)]
    pub fn new(asset: u32, pool: u64, shares: u64) -> Result<AssetTerms, JsError> {
        Ok(AssetTerms(Terms::new(asset, Pool { pool, shares }).ok_or_else(|| err("an asset the chain does not hold"))?))
    }

    /// The most shares `paid` units buy, less `slack_bps` of them.
    pub fn bought(&self, paid: u64, slack_bps: u64) -> u64 {
        self.0.bought(paid, slack_bps)
    }

    /// The most units an exit of `shares` pays out.
    #[wasm_bindgen(js_name = paidOut)]
    pub fn paid_out(&self, shares: u64) -> u64 {
        self.0.paid_out(shares)
    }

    /// The least fee a spend of the asset's notes pays, in shares.
    #[wasm_bindgen(js_name = leastFee)]
    pub fn least_fee(&self) -> u64 {
        self.0.least_fee()
    }

    /// The fewest shares a fee must be to tip `tip` units, for a spend of notes or a deposit alone.
    #[wasm_bindgen(js_name = feeForTip)]
    pub fn fee_for_tip(&self, tip: u64, of_notes: bool) -> Option<u64> {
        self.0.fee_for_tip(tip, of_notes)
    }
}

/// A proven spend: `payload` is everything a leader or the queue takes; a deposit's call arguments ride beside it.
#[wasm_bindgen]
pub struct Spent(Built);

#[wasm_bindgen]
impl Spent {
    pub fn payload(&self) -> Vec<u8> {
        self.0.payload.clone()
    }

    /// The spend's body hash, which a deposit names.
    pub fn body(&self) -> Vec<u8> {
        self.0.spend.publics[1].to_vec()
    }

    /// For a deposit, the shares and amount `deposit(asset, shares, amount, body, refund)` takes.
    #[wasm_bindgen(js_name = depositShares)]
    pub fn deposit_shares(&self) -> Option<u64> {
        self.0.deposit.map(|d| d.shares)
    }

    #[wasm_bindgen(js_name = depositAmount)]
    pub fn deposit_amount(&self) -> Option<u64> {
        self.0.deposit.map(|d| d.amount)
    }
}

#[wasm_bindgen(js_name = Wallet)]
pub struct WalletJs(Wallet);

fn err(e: impl ToString) -> JsError {
    JsError::new(&e.to_string())
}

fn word(b: &[u8], what: &str) -> Result<[u8; 32], JsError> {
    b.try_into().map_err(|_| err(format!("{what} is 32 bytes")))
}

fn eth_address(b: &[u8]) -> Result<[u8; 20], JsError> {
    b.try_into().map_err(|_| err("an Ethereum address is 20 bytes"))
}

#[wasm_bindgen(js_class = Wallet)]
impl WalletJs {
    /// A wallet from its 32-byte seed, for the landing contract at `lander` on chain `chain_id` (which none of its exits or refunds
    /// goes to).
    #[wasm_bindgen(constructor)]
    pub fn new(seed: &[u8], chain_id: u64, lander: &[u8]) -> Result<WalletJs, JsError> {
        Ok(WalletJs(Wallet::at(&word(seed, "a seed")?, chain_id, eth_address(lander)?)))
    }

    pub fn address(&self) -> String {
        self.0.address().encode()
    }

    pub fn height(&self) -> u64 {
        self.0.height()
    }

    /// Takes the next landed block: its leaves, memos, nullifiers and deposits as the landing contract's calldata carries them, and the
    /// note root its `Landed` event names. Returns how many notes it found for the wallet.
    pub fn scan(&mut self, leaves: &[u8], memos: &[u8], nullifiers: &[u8], deposits: &[u8], root: &[u8]) -> Result<u32, JsError> {
        if !nullifiers.len().is_multiple_of(32) {
            return Err(err("nullifiers are 32 bytes each"));
        }
        let nfs: Vec<[u8; 32]> = nullifiers.chunks(32).map(|c| c.try_into().unwrap()).collect();
        let b = Published::from_lists(leaves, memos, &nfs, deposits, Some(word(root, "a note root")?)).map_err(err)?;
        Ok(self.0.scan(&b).map_err(err)?.len() as u32)
    }

    /// The asset's unspent shares, as a decimal string.
    pub fn balance(&self, asset: u32) -> String {
        self.0.balance(asset).to_string()
    }

    /// The wallet's notes as JSON: asset, value (a decimal string), position, leaf, the heights that made and spent it.
    pub fn notes(&self) -> String {
        let items: Vec<String> = self
            .0
            .notes()
            .iter()
            .map(|n| {
                let spent = n.spent.map_or("null".to_string(), |h| h.to_string());
                format!(r#"{{"asset":{},"value":"{}","position":{},"leaf":"0x{}","made":{},"spent":{}}}"#, n.asset, n.value, n.position, hex(&n.leaf), n.made, spent)
            })
            .collect();
        format!("[{}]", items.join(","))
    }

    /// Sends `value` shares of the terms' asset to the address `to` (its text), paying `fee` shares, proven.
    pub fn send(&self, terms: &AssetTerms, to: &str, value: u64, fee: u64) -> Result<Spent, JsError> {
        let to = Address::decode(to).map_err(err)?;
        Ok(Spent(self.0.send(&terms.0, &to, value, fee).map_err(err)?.prove().map_err(err)?))
    }

    /// Exits `shares` of the terms' asset to the Ethereum address `to`, paying `fee` shares, proven.
    pub fn exit(&self, terms: &AssetTerms, to: &[u8], shares: u64, fee: u64) -> Result<Spent, JsError> {
        Ok(Spent(self.0.exit(&terms.0, eth_address(to)?, shares, fee).map_err(err)?.prove().map_err(err)?))
    }

    /// Deposits `amount` units of the terms' asset for `shares`, less `fee` shares, at the least nonce no landed block has taken in,
    /// proven; `refund` gets it back if no block takes it in.
    pub fn deposit(&self, terms: &AssetTerms, shares: u64, amount: u64, fee: u64, refund: &[u8]) -> Result<Spent, JsError> {
        let nonce = self.0.deposit_nonce(terms.0.asset, shares, amount, fee).map_err(err)?;
        Ok(Spent(self.0.deposit(&terms.0, shares, amount, fee, nonce, eth_address(refund)?).map_err(err)?.prove().map_err(err)?))
    }
}
