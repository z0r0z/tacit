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
