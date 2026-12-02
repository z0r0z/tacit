# The Tacit Praxis ceremony is closed

No new contributions are taken.

| | |
|---|---|
| Final file | `phase2-282` |
| sha256 | `fae64faf8c14aeda28900a58bf138c4cb8da7e190c4b9aec93e666689a8a0000` |
| Contributions | 265 in this ceremony on top of Succinct's 18, 283 in all |
| Bitcoin tip when this notice was written | block 978519 |
| **Seal block** | **block 978520**, the first one mined after this notice |

## The seal

As fixed in [README.md](README.md) before the close: the final randomness is
`SHA-256("tacit-praxis-beacon-v1" ‖ block hash ‖ quicknet randomness)`, with the hash of Bitcoin block 978520 and the
first drand quicknet round after that block's timestamp. Neither existed while anyone was contributing.

```sh
./tacit-ceremony beacon <hash of block 978520> <quicknet round>
./tacit-ceremony seal <phase1> phase2-282 <evals> <beacon hex> <out dir>
```

## Next

The proving key, the verifying key, the Solidity verifier, the beacon inputs and the final transcript with the list of
IPFS CIDs are published here once the block has 6 confirmations.

Thank you to everyone who contributed, and to those who were still in line.
