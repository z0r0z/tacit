#!/usr/bin/env python3
"""Install the pinned Linux x86-64 cast used by the entry-codehash check."""
from __future__ import annotations
import hashlib
import io
from pathlib import Path
import platform
import subprocess
import tarfile
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
VERSION='v1.10.1'
ARCHIVE_SHA256='577ba5548f74748c7e75bd324a98084b8812b1a34001b5c9527c832975ad06bc'
URL=f'https://github.com/foundry-rs/foundry/releases/download/{VERSION}/foundry_{VERSION}_linux_amd64.tar.gz'


def main():
    if platform.system()!='Linux' or platform.machine() not in ('x86_64','AMD64'):
        raise SystemExit('Supply a native Foundry cast manually on this platform.')
    out=ROOT/'.cache/tools';out.mkdir(parents=True,exist_ok=True)
    cast=out/'cast-v1.10.1'
    if not cast.exists():
        request=urllib.request.Request(URL,headers={'User-Agent':'tacit-round4-pin-check/1'})
        with urllib.request.urlopen(request,timeout=60) as response:data=response.read()
        if hashlib.sha256(data).hexdigest()!=ARCHIVE_SHA256:
            raise SystemExit('Foundry archive hash differs from the reviewed release.')
        with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
            members=[m for m in archive.getmembers() if m.isfile() and Path(m.name).name=='cast']
            if len(members)!=1:raise SystemExit('Expected exactly one cast binary in the verified release archive.')
            binary=archive.extractfile(members[0]).read()
        cast.write_bytes(binary);cast.chmod(0o755)
        (out/'cast-v1.10.1.sha256').write_text(hashlib.sha256(binary).hexdigest()+'\n')
    stamp=out/'cast-v1.10.1.sha256'
    if not stamp.exists() or hashlib.sha256(cast.read_bytes()).hexdigest()!=stamp.read_text().strip():
        raise SystemExit('Existing cast cache has no matching hash receipt; no file was replaced.')
    version=subprocess.check_output([str(cast),'--version'],text=True)
    if 'Version: 1.10.1' not in version:raise SystemExit('Unexpected cast version.')
    print('Verified Foundry cast:',cast)


if __name__=='__main__':main()
