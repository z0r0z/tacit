// node --test contracts/sp1/pool-s/tools/gen-extracts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mask, parseItems, closure, run } from './gen-extracts.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function crate(files) {
  const d = mkdtempSync(join(tmpdir(), 'extracts-'));
  const src = join(d, 'src');
  mkdirSync(src);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(src, f), text);
  return { d, src };
}

const SHARED = `
pub const DOMAIN: &[u8] = b"dom"; // a comment naming unrelated_one
pub fn leaf(x: u8) -> u8 { helper(x) + DOMAIN.len() as u8 }
fn helper(x: u8) -> u8 { deep(x) }
fn deep(x: u8) -> u8 { x }
fn unrelated_one() {}
fn unrelated_two() { let _ = "a string that says leaf"; }
pub struct Acc { n: u64 }
impl Acc {
    pub fn new() -> Self { Acc { n: 0 } }
    pub fn bump(&mut self) { self.n = tail(self.n); }
}
fn tail(n: u64) -> u64 { n + 1 }
fn other_tail() {}
#[cfg(test)]
mod tests {
    use super::*;
    fn only_in_tests() { other_tail(); }
}
#[cfg(test)]
fn test_only_fn() { other_tail(); }
`;

test('the closure follows names to a fixed point, through constants, helpers and the methods of a reached type', () => {
  const { src, d } = crate({
    'lib.rs': SHARED,
    'gate_a.rs': 'use crate::leaf;\nfn go() {\n    let mut a = Acc::new();\n    a.bump();\n    leaf(1);\n}\n',
  });
  const out = join(d, 'out');
  const { names } = run(['--src', src, '--out', out, '--shared', 'lib.rs', '--entry', 'gate_a.rs', '--entry-extra', '']);
  const got = new Set(names.map((x) => x.split(':')[1]));
  for (const n of ['leaf', 'DOMAIN', 'helper', 'deep', 'Acc', 'tail']) assert.ok(got.has(n), `${n} reached`);
  // an impl block is named by its type and shipped with all its methods
  assert.match(readFileSync(join(out, 'EXTRACTS_lib.rs'), 'utf8'), /pub fn bump/);
  for (const n of ['unrelated_one', 'unrelated_two', 'other_tail', 'only_in_tests', 'test_only_fn']) {
    assert.ok(!got.has(n), `${n} not reached (a comment, a string and test code are not references)`);
  }
  rmSync(d, { recursive: true });
});

test('--require fails the run for an item that is not in the output', () => {
  const { src, d } = crate({ 'lib.rs': SHARED, 'gate_a.rs': 'fn go() { leaf(1); }\n' });
  const r = run(['--src', src, '--out', join(d, 'o'), '--shared', 'lib.rs', '--entry', 'gate_a.rs', '--entry-extra', '', '--require', 'leaf,deep,unrelated_two']);
  assert.deepEqual(r.missing, ['unrelated_two']);
  rmSync(d, { recursive: true });
});

test('the parser handles attributes, doc comments, multi-line signatures, consts with blocks, and braces in strings', () => {
  const items = parseItems(`
/// doc
#[inline]
pub fn a(
    x: u8,
) -> u8 {
    let s = "}{";
    let c = '}';
    x
}
pub const T: [u8; 2] = [1, 2];
const U: u8 = { 3 };
pub(crate) struct S { f: u8 }
impl<T: Copy> Trait for Wrapper<T> { fn m(&self) {} }
macro_rules! mm { () => {}; }
`);
  assert.deepEqual(items.map((i) => i.name), ['a', 'T', 'U', 'S', 'Wrapper', 'mm']);
  assert.equal(items[0].start, 2); // the doc comment and attribute belong to the item
  assert.match(items[0].text, /let s = "\}\{"/);
});

test('mask blanks comments, strings, raw strings and chars but keeps lifetimes and line numbers', () => {
  const src = "fn f<'a>(x: &'a str) { // note\n let r = r#\"not } code\"#; let c = '{'; /* a { b */ }\n";
  const m = mask(src);
  assert.equal(m.split('\n').length, src.split('\n').length);
  assert.equal(m.length, src.length);
  assert.ok(!m.includes('note') && !m.includes('code') && !m.includes('{ b'));
  assert.ok(m.includes("'a"));
});

test('closure() reaches an item only through a name an entry or a reached item mentions', () => {
  const shared = { 'a.rs': parseItems('fn x() { y(); }\nfn y() {}\nfn z() {}\n') };
  const { picked } = closure(new Set(['x']), shared);
  assert.deepEqual([...picked.get('a.rs')].sort(), [0, 1]);
});

// The shared crate itself: every item the gate-audit checklist names must be in the output, so the reading aids
// cannot silently drop one of them again.
const REQUIRED = [
  // bitcoin.rs
  'verify_witness_commitment', 'verify_header_chain', 'compute_txid', 'extract_inputs', 'extract_merkle_root',
  'is_coinbase', 'extract_taproot_envelope_keyed', 'parse_burn_envelope', 'parse_cxfer_bound_envelope',
  'parse_crossout_mint_envelope', 'note_spends_bind_outputs', 'output_p2tr_xonly', 'sha256_once', 'be_bytes_lte',
  // eth_reflection.rs
  'eth_crossout_imt',
  // lib.rs: the Fiat-Shamir transcript, its domains and constants, the spend record, the IMT root
  'Transcript', 'N_BITS', 'BPP_DOMAIN', 'CXFER_KERNEL_DOMAIN', 'BRIDGE_BURN_ID_DOMAIN', 'BTC_NOTE_AUTH_DOMAIN',
  'BTC_NOTE_AUTH_DOMAIN_BOUND', 'DetectedSpend', 'imt_root',
];

test('the real shared crate: every required security-critical item is extracted', () => {
  const d = mkdtempSync(join(tmpdir(), 'extracts-real-'));
  const r = run(['--src', join(here, '..', 'cxfer-core', 'src'), '--out', d, '--require', REQUIRED.join(',')]);
  assert.deepEqual(r.missing, []);
  const lib = readFileSync(join(d, 'EXTRACTS_lib.rs'), 'utf8');
  assert.match(lib, /impl Transcript/); // new, append, challenge ship with the type
  assert.match(lib, /fn challenge/);
  rmSync(d, { recursive: true });
});
