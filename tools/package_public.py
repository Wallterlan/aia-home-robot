#!/usr/bin/env python3
"""Create a source ZIP using the exact audited allowlist, never the workspace."""
import argparse
import hashlib
import json
import sys
import zipfile
from pathlib import Path
from scan_public import ROOT, audit, public_files

parser = argparse.ArgumentParser()
parser.add_argument('destination', type=Path)
args = parser.parse_args()
destination = args.destination.resolve()
if ROOT in destination.parents:
    raise SystemExit('Choose a destination outside the source tree.')
if destination.exists():
    raise SystemExit('Destination exists; refusing to overwrite it.')
report = audit()
if not report['passed']:
    print(json.dumps({'passed': False, 'findings': report['findings']}, indent=2))
    sys.exit(1)
with zipfile.ZipFile(destination, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in public_files():
        relative=path.relative_to(ROOT)
        data=path.read_bytes()
        if path.is_symlink() or hashlib.sha256(data).hexdigest()!=report['sha256'].get(relative.as_posix()):
            raise SystemExit('A source file changed during packaging. Do not use this archive.')
        archive.writestr((Path('AIA-public-source-preview') / relative).as_posix(),data)
print(json.dumps({'created': destination.name, 'files': report['fileCount'], 'scanPassed': True}))
