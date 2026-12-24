# Tacit V2 (Starfish beta) wallet, one file

`tacit-v2.html` is the whole wallet in one page: its code, its proof program and its fonts are inside it, and it loads no other script.

    shasum -a 256 -c SHA256SUMS      # in this folder; prints "tacit-v2.html: OK"

`SHA256SUMS` here is the file's hash as built. Compare it with the same hash from a second place (a rebuild, the release notes, the page in IPFS),
because a hash served beside the file by one host proves nothing about that host.

Open the file from disk, or serve this folder on your own computer:

    python3 -m http.server 8000 --bind 127.0.0.1

and open http://localhost:8000/tacit-v2.html.

Rebuild it from source: the file names the git commit it was built from (the box "Verify this file" in the page). In a clone of
https://github.com/z0r0z/tacit: `git checkout <that commit> && npm ci && node build/tacit-v2-dapp/build.mjs`, then compare `build/tacit-v2-dapp/dist/SHA256SUMS`.


The same file is pinned on IPFS: CID QmavrhTa8zgFkwUMX6jhmGYr8RTjYtf2e4oYWYBXEjLxHQ (https://ipfs.filebase.io/ipfs/QmavrhTa8zgFkwUMX6jhmGYr8RTjYtf2e4oYWYBXEjLxHQ). Fetch it from any gateway, or add it yourself and compare:

    ipfs add --only-hash tacit-v2.html      # prints that CID, with the default settings

Guides: docs/STARFISH-SELF-HOST.md and build/tacit-v2-dapp/README.md in the repository.
