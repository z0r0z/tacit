#!/bin/sh
# Builds src/ into dapp/vendor/tacit-scan-simd.js: the module's bytes as base64 in a script, so a worker gets it with its other imports and nothing else is fetched.
# Needs cargo with the wasm32-unknown-unknown target; .cargo/config.toml turns the vectors on. `cargo test` here compares it with the usual crates.
set -e
cd "$(dirname "$0")"
cargo build --release --locked --target wasm32-unknown-unknown
node -e '
const fs = require("fs"), b = fs.readFileSync((process.env.CARGO_TARGET_DIR || "target") + "/wasm32-unknown-unknown/release/tacit_scan_simd.wasm");
const sha = require("crypto").createHash("sha256").update(b).digest("hex");
fs.writeFileSync("../../dapp/vendor/tacit-scan-simd.js", `// Made by build/scan-simd/build.sh from build/scan-simd/src. Do not edit. sha256 of the module: ${sha}\nexport const WASM = "${b.toString("base64")}";\n`);
console.log("dapp/vendor/tacit-scan-simd.js", b.length, "bytes of wasm, sha256", sha);'
