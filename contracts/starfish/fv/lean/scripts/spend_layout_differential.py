#!/usr/bin/env python3
"""Exhaust all 128x14 fixed cells against the verbatim Rust layout function.

The generated harness supplies a tiny F/RowMajorMatrix adapter to expose the
source's publicly known signed constants. It does not mock the control flow
or reproduce the layout loop. No Cargo dependency or proof-system execution
is used here; the real spend tests are recorded separately.
"""
from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parents[1] / 'spend/src/lib.rs'


def balanced_function(text, signature):
    start = text.index(signature)
    opening = text.index('{', start)
    level = 1
    end = opening + 1
    while level:
        level += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


def main():
    source = SOURCE.read_text()
    function = balanced_function(source, 'pub fn layout()')
    constants = []
    wanted = {'DEPTH', 'IN_ROWS', 'OUT_ROW', 'ROWS', 'PREP_WIDTH'}
    for line in source.splitlines():
        match = re.match(r'(?:pub )?const (\w+): usize = (.*);$', line)
        if match and (match.group(1) in wanted or match.group(1).startswith('Q_')):
            constants.append(line)
    assert len(constants) == 19, len(constants)
    harness = '''
#[derive(Clone, Copy)]
pub struct F(i64);
impl F {
    const ZERO: Self = Self(0);
    const ONE: Self = Self(1);
    const NEG_ONE: Self = Self(-1);
    fn from_u32(v: u32) -> Self { Self(v as i64) }
}
pub struct RowMajorMatrix<T> { values: Vec<T>, width: usize }
impl<T> RowMajorMatrix<T> {
    fn new(values: Vec<T>, width: usize) -> Self { Self { values, width } }
}
'''
    harness += '\n'.join(constants) + '\n' + function
    harness += '''
fn main() {
    let m = layout();
    for (i, row) in m.values.chunks(m.width).enumerate() {
        print!("{}", i);
        for v in row { print!(",{}", v.0); }
        println!();
    }
}
'''
    rustc = shutil.which('rustc') or str(Path.home()/'.cargo/bin/rustc')
    lake = shutil.which('lake') or str(Path.home()/'.elan/bin/lake')
    with tempfile.TemporaryDirectory(prefix='tacit-spend-layout-') as temp:
        temp = Path(temp)
        (temp/'layout.rs').write_text(harness)
        subprocess.run([rustc, '--edition=2021', str(temp/'layout.rs'), '-o', str(temp/'layout')], check=True)
        rust = subprocess.check_output([str(temp/'layout')], text=True).splitlines()
        lean = subprocess.check_output([lake, 'env', 'lean', '--run', 'scripts/SpendLayoutVectors.lean'], cwd=ROOT, text=True).splitlines()
    assert len(rust) == len(lean) == 128
    mismatches = [(i,a,b) for i,(a,b) in enumerate(zip(rust,lean)) if a != b]
    result = {
        'source': str(SOURCE.relative_to(ROOT.parents[3])),
        'source_sha256': hashlib.sha256(source.encode()).hexdigest(),
        'extracted_function_sha256': hashlib.sha256(function.encode()).hexdigest(),
        'rows': 128, 'columns': 14, 'comparisons': 1792,
        'mismatches': mismatches,
        'scope': 'Verbatim Rust layout control flow vs Lean layout; signed F constants adapter; excludes chip/field/runtime refinement.'
    }
    (ROOT/'validation/spend-layout-differential.json').write_text(json.dumps(result,indent=2)+'\n')
    if mismatches:
        raise SystemExit(f'FAIL: {len(mismatches)} differing rows')
    print('PASS: all 1792 preprocessing cells match the verbatim pinned Rust layout.')


if __name__ == '__main__':
    main()
