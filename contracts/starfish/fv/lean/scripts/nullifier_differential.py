#!/usr/bin/env python3
"""Compare the Lean insertion model to the unchanged pinned Rust block crate.

A real NfTree builds authenticated witnesses. Each SHA-256 h64 query is recorded
as a finite oracle table consumed by the hash-parametric Lean model. This tests
control flow, word ordering, index/path orientation, and output roots; it is not
SHA-256 security, Rust extraction, or a replacement for an opening-binding proof.
Cargo may download the pinned block crate's sha2 dependencies on a first run.
"""
from __future__ import annotations
import hashlib,json,os,shutil,subprocess,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
BLOCK=ROOT.parents[1]/"block"

def tool(name):
    return shutil.which(name) or str(Path.home()/(".elan/bin" if name=="lake" else ".cargo/bin")/name)

def main():
    lake,cargo=tool("lake"),tool("cargo")
    subprocess.run([lake,"build","Tacit.NullifierTree"],cwd=ROOT,check=True)
    with tempfile.TemporaryDirectory(prefix="tacit-nf-refinement-") as td:
        p=Path(td);(p/"src").mkdir()
        (p/"Cargo.toml").write_text('[package]\nname="tacit-nf-differential"\nversion="0.1.0"\nedition="2021"\n[dependencies]\ntacit-block-v2={path='+json.dumps(str(BLOCK))+',features=["tree"]}\n')
        (p/"Cargo.lock").write_text((BLOCK/"Cargo.lock").read_text()+'\n[[package]]\nname = "tacit-nf-differential"\nversion = "0.1.0"\ndependencies = ["tacit-block-v2"]\n')
        (p/"src/main.rs").write_bytes((ROOT/"scripts/nullifier_vectors.rs").read_bytes())
        env=dict(os.environ)
        env["PATH"]=str(Path.home()/".cargo/bin")+os.pathsep+env["PATH"]
        rust=subprocess.run([cargo,"run","--release","--locked","--quiet","--manifest-path",str(p/"Cargo.toml")],env=env,text=True,capture_output=True,check=True)
        vectors=rust.stdout
        lean=subprocess.run([lake,"env","lean","--run","scripts/NullifierVectors.lean"],cwd=ROOT,text=True,input=vectors,capture_output=True,check=True)
        results=lean.stdout.splitlines()
        assert len(results)==768,(len(results),lean.stdout)
        assert results.count("accept")==64,results.count("accept")
        assert results.count("reject")==704,results.count("reject")
        report={
          "source_commit":json.loads((ROOT/"source-lock.json").read_text())["current_tacit"],
          "source_sha256":hashlib.sha256((BLOCK/"src/lib.rs").read_bytes()).hexdigest(),
          "source_cargo_lock_sha256":hashlib.sha256((BLOCK/"Cargo.lock").read_bytes()).hexdigest(),
          "builder_sha256":hashlib.sha256((BLOCK/"src/nf_tree.rs").read_bytes()).hexdigest(),
          "driver_sha256":hashlib.sha256((ROOT/"scripts/nullifier_vectors.rs").read_bytes()).hexdigest(),
          "corpus_sha256":hashlib.sha256(vectors.encode()).hexdigest(),
          "cargo_lock_sha256":hashlib.sha256((p/"Cargo.lock").read_bytes()).hexdigest(),
          "cases":len(results),"accepted":64,"rejected":704,"mismatches":0,
          "cryptographic_oracle":"Actual SHA-256 compression via unchanged Rust h64; finite per-vector query tables",
          "limitations":"finite differential check of nf_insert and rootOf; not full program refinement, hash security, or authenticated-opening proof",
        }
        (ROOT/"validation/nullifier-differential.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report,indent=2))
if __name__=="__main__":main()
