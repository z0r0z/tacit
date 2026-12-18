# Source-fragment attribution

`validation/current-parameters-harness.rs` contains selected, unchanged source
fragments from the Ziren project (`z0r0z/Ziren`) at the commit that
`source-lock.json` pins for it. Paths, line ranges and hashes are in
`validation/current-parameters-fragments.json`. `validation/private-source.rs`
contains selected, unchanged fragments from the same Ziren commit; its manifest
is `validation/private-fragments.json`. The original dual-license texts are
included as `Ziren-LICENSE-APACHE` and `Ziren-LICENSE-MIT`.

The surrounding harness supplies imports, derives, field constants, a default
environment and a test driver. It is not the complete upstream crate. Each
regenerator verifies the complete source files against `source-lock.json`
before extracting any body, and the current-parameters harness includes the
production default-environment accessors. The private-geometry adapter checks
dimensions and lengths, not the full upstream field and challenger
implementation.

The codec and spend probes compile the locked Plonky3 and Postcard
dependencies. `source-lock.json` identifies the reviewed upstream files and
`harnesses/codec/Cargo.lock` the Postcard crate checksum. Dependency caches
and compiler binaries are not included.

`validation/independent-calculator/` preserves the two calculator files
published in gist `9ae6837ddb12852e2aab9971c67fae0a`, with provenance and
hashes in `source.json`. The stored `calc.py` is the published file with the
run label on line 182 shortened to `m=3 candidate`. `source-lock.json`
declares that edit, and `scripts/check_sources.py --fetch-external` checks the
stored file against the published one with only that edit applied.
No independent license grant is inferred here.

The parameter reports cite Dao, Kominers and Thaler, *Reed–Solomon Codes
Beyond Johnson: Efficient Decoding and Smaller Cryptographic Proofs*,
https://opencryptology.org/2026/2056.pdf (CC BY 4.0). Its exact PDF identity and
cited pages are in `validation/dkt26-paper-source.json`. The coding-theory
paper is not formalized by the arithmetic modules.

The solvency compile uses two Solady source files, `tokens/ERC20.sol` and
`utils/SafeTransferLib.sol`, from v0.1.26, commit
`acd959aa4bd04720d640bf4e6a5c71037510cc4b`. `scripts/setup_symbolic.py` fetches
them from the upstream repository and `scripts/compile_solvency.py` verifies
their SHA-256 before compiling. They are not copied here.
