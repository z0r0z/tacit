# Source-fragment attribution

`validation/resolver-harness.rs` contains selected, unchanged computation
bodies from the Ziren project at
`7b8ba2963f8388ffa4d563ad05360007eb374665`. Per-fragment paths, line ranges and
SHA-256 hashes are in `validation/resolver-fragments.json`. The original
dual-license texts are included as `Ziren-LICENSE-APACHE` and
`Ziren-LICENSE-MIT`.

The surrounding harness supplies imports, derives, field constants, a default
environment and a test driver. It is not the complete upstream crate. The
regenerator verifies the complete source files against `source-lock.json`
before extracting these bodies.

The round-three `validation/current-parameters-harness.rs` contains 84 selected
unchanged source fragments from Ziren at
`6a9a8f27af5573394a4ee6965e16056d7e473a7d`. Paths, lines and hashes are in
`validation/current-parameters-fragments.json`; the same upstream dual-license
texts are retained. The complete source files are checked before extraction.
The current harness includes actual production default environment accessors.

The round-four `validation/round4-private-source.rs` contains 11 selected
unchanged fragments from that same Ziren commit. Its fragment manifest and
supplemental source lock identify the inputs; the same dual-license texts
apply. The adapter checks dimensions and lengths, not the full upstream
field/challenger implementation.

The round-four codec and spend probes compile the locked Plonky3 and
Postcard dependencies. Their supplemental source manifests identify the
reviewed upstream files and Postcard crate checksum. Dependency caches and
compiler binaries are not included in the deliverable archive.

`validation/independent-calculator/` preserves the two calculator files supplied
by the user through gist `9ae6837ddb12852e2aab9971c67fae0a`, with provenance and
hashes in `source.json`. No independent license grant is inferred here.

The mathematical report cites Dao, Kominers and Thaler, *Reed–Solomon Codes
Beyond Johnson: Efficient Decoding and Smaller Cryptographic Proofs*,
https://opencryptology.org/2026/2056.pdf (CC BY 4.0). Its exact PDF identity and
cited pages are in `validation/dkt26-paper-source.json`. The coding-theory
paper is not formalized by the arithmetic modules.

The ZIP's two used Solady source files are from v0.1.26, commit
`acd959aa4bd04720d640bf4e6a5c71037510cc4b`, with the upstream license included
beside that dependency snapshot.
