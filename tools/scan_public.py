#!/usr/bin/env python3
"""Audit only the explicit public allowlist. Prints categories/paths, not values.

This is a bounded release check, not a universal secret detector. It never
uploads data and does not read ignored runtime state or dependency directories.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
EXACT = {
    'README.md', 'LICENSE', 'NOTICE', 'LICENSE-STATUS.md', '.gitignore',
    'central/package.json', 'central/package-lock.json', 'central/.env.example',
    'raspberry/package.json', 'raspberry/central-client.mjs',
    'raspberry/central-client.example.json',
    'docs/BUILD-STATUS.md', 'docs/SETUP.md', 'docs/HARDWARE.md',
    'docs/PRIVACY-AND-SECURITY.md', 'docs/SOURCE-PROVENANCE.json',
    'tools/scan_public.py', 'tools/package_public.py',
    'firmware/README.md',
}
PATTERNS = [
    ('central/src/', {'.mjs'}), ('central/web/', {'.mjs', '.js', '.css', '.html'}),
    ('central/scripts/', {'.mjs'}), ('central/test/', {'.mjs'}),
    ('raspberry/services/', {'.mjs', '.py'}),
]
OMITTED = {'config.local.h'}
IGNORED_DIRS = {'node_modules', '.git', 'data', 'logs', 'reports-local', '__pycache__'}

def is_public(relative):
    name = relative.as_posix()
    if any(part in IGNORED_DIRS for part in relative.parts):
        return False
    if relative.name in OMITTED:
        return False
    return name in EXACT or any(name.startswith(prefix) and relative.suffix in suffixes for prefix, suffixes in PATTERNS)

def public_files(root=ROOT):
    # Prune private/dependency directories before traversing them.
    def walk(directory):
        for child in sorted(directory.iterdir()):
            if child.name in IGNORED_DIRS:
                continue
            if child.is_symlink():
                if is_public(child.relative_to(root)):
                    yield child
            elif child.is_dir():
                yield from walk(child)
            elif is_public(child.relative_to(root)):
                yield child
    return list(walk(root))

def audit(root=ROOT):
    # Patterns are joined so this scanner does not report its own signatures.
    signatures = [
        ('openai_key', re.compile(r'sk-' + r'(?:proj-|svcacct-)?[A-Za-z0-9_-]{25,}')),
        ('github_token', re.compile(r'gh' + r'[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{35,}')),
        ('google_api_key', re.compile('AIza' + r'[A-Za-z0-9_-]{30,}')),
        ('aws_access_key', re.compile('AKIA' + r'[A-Z0-9]{16}')),
        ('private_key', re.compile('-----BEGIN ' + r'(?:RSA |EC |OPENSSH )?PRIVATE KEY-----')),
        ('local_filesystem_path', re.compile(r'(?<![A-Za-z0-9./])/(?:Users|home)/[A-Za-z0-9_.-]+/', re.I)),
    ]
    findings = []
    manifest = {}
    for path in public_files(root):
        relative = path.relative_to(root).as_posix()
        if path.is_symlink():
            findings.append({'file': relative, 'category': 'symlink_not_publishable'})
            continue
        data = path.read_bytes()
        manifest[relative] = hashlib.sha256(data).hexdigest()
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            findings.append({'file': relative, 'category': 'binary_not_allowlisted'})
            continue
        for category, pattern in signatures:
            for match in pattern.finditer(text):
                findings.append({'file': relative, 'line': text.count('\n', 0, match.start()) + 1, 'category': category})
    return {'passed': not findings, 'fileCount': len(manifest), 'findings': findings,
            'sha256': manifest,
            'scope': 'Explicit text-source allowlist only; no history, runtime state, media or dependencies.',
            'limits': 'Pattern scan plus manual review; does not guarantee absence of every possible secret.'}

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--manifest', action='store_true')
    args = parser.parse_args()
    report = audit()
    if not args.manifest:
        report.pop('sha256')
    print(json.dumps(report, indent=2))
    sys.exit(0 if report['passed'] else 1)

