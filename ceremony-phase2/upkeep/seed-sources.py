#!/usr/bin/env python3
"""Seed <chain-dir>/sources.json from a coordinator log, once, when --per-source is first turned on.

The coordinator counts contributions per transfer address (the address that uploads) from the moment it records them; contributions accepted before
that are not in the count. A single-request upload shows its source address at the end of its log line:

    2026/11/29 20:32:36 http: PUT /api/upload 200 530B 18m49.336s 181.177.103.2

This reads those lines (status 200 only), keys each address as the coordinator does (an IPv4 address as it is, an IPv6 address by its /48) and writes
{key: contributions} to sources.json (mode 0600). It does not overwrite an existing sources.json unless --force is given. Run it with the coordinator
stopped or just before it is restarted with --per-source, so the file is not rewritten under it.

    seed-sources.py <ceremony.log> <chain-dir> [--force]
"""
import ipaddress
import json
import os
import re
import sys

LINE = re.compile(r"http: PUT /api/upload 200 \S+ \S+ (\S+)\s*$")


def key(addr):
    a = ipaddress.ip_address(addr)
    if isinstance(a, ipaddress.IPv6Address):
        if a.ipv4_mapped:
            return str(a.ipv4_mapped)
        return str(ipaddress.ip_network((a, 48), strict=False))
    return str(a)


def count(lines):
    out = {}
    for line in lines:
        m = LINE.search(line)
        if not m:
            continue
        try:
            k = key(m.group(1))
        except ValueError:
            continue
        out[k] = out.get(k, 0) + 1
    return out


def main(argv):
    force = "--force" in argv
    args = [a for a in argv if a != "--force"]
    if len(args) != 2:
        print(__doc__)
        return 2
    log, chain = args
    dest = os.path.join(chain, "sources.json")
    if os.path.exists(dest) and not force:
        print(f"{dest} exists; not overwriting (use --force)")
        return 1
    with open(log, errors="replace") as f:
        counts = count(f)
    tmp = dest + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(counts, f)
    os.replace(tmp, dest)
    top = sorted(counts.items(), key=lambda kv: -kv[1])[:5]
    print(f"{len(counts)} addresses, {sum(counts.values())} contributions; most: " + ", ".join(f"{k}: {v}" for k, v in top))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
