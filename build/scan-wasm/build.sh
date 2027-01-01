#!/bin/sh
# Builds src/lib.rs into dapp/vendor/tacit-scan.js: the module's bytes as base64 in a script, so a worker gets it with its other imports and nothing else is fetched.
# Needs cargo with the wasm32-unknown-unknown target. The crates are pinned by Cargo.lock.
set -e
cd "$(dirname "$0")"
cargo build --release --locked --target wasm32-unknown-unknown
node -e '
const fs = require("fs"), b = fs.readFileSync("target/wasm32-unknown-unknown/release/tacit_scan.wasm");
const sha = require("crypto").createHash("sha256").update(b).digest("hex");
fs.writeFileSync("../../dapp/vendor/tacit-scan.js", `// Made by build/scan-wasm/build.sh from build/scan-wasm/src/lib.rs. Do not edit. sha256 of the module: ${sha}\nexport const WASM = "${b.toString("base64")}";\n`);
console.log("dapp/vendor/tacit-scan.js", b.length, "bytes of wasm, sha256", sha);'
