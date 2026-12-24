#!/usr/bin/env python3
"""Validate the packages attached to a release, and build the updater manifest.

Two modes, chosen by the caller: the script owns no knowledge of the bundler
config it is validating.

* No public key given:
  every expected package type must be present exactly once. Signatures are not
  checked, ``latest.json`` is not created, and the skipped manifest is stated
  explicitly.
* Public key given (updater enabled): signatures are additionally
  required for every signed package type, verified with ``minisign``, and
  ``latest.json`` is written in the format the Tauri updater expects.

macOS packages are intentionally absent: the release pipeline does not build
macOS (no Apple Developer certificate in CI). Re-add the dmg/app-tarball
entries to both ``PACKAGES`` and ``PLATFORM_ORDER`` when macOS builds return.

An optional ``--notes-file`` carries the GitHub release body (the changelog)
and fills the manifest's ``notes`` field; GitHub's relative release-note links
(``#123``, commit SHAs, ``@mentions``) are rewritten to absolute URLs so they
resolve inside the app's update dialog.

Usage:

    python3 scripts/check-release-assets.py ASSETS_DIR VERSION OWNER/REPO
    python3 scripts/check-release-assets.py ASSETS_DIR VERSION OWNER/REPO \\
        --public-key PATH/TO/public.key
    python3 scripts/check-release-assets.py ASSETS_DIR VERSION OWNER/REPO \\
        --public-key PATH/TO/public.key --notes-file PATH/TO/release-notes.md

``ASSETS_DIR`` holds already-downloaded release assets; no network access is
performed. Exit status is 0 on success and non-zero on any problem, with a
human-readable message naming the offending package type and the files actually
found.
"""
import argparse
import base64
import json
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable, Sequence
from urllib.parse import quote


class MinisignError(Exception):
    """Raised when a package signature cannot be verified."""


@dataclass(frozen=True)
class Package:
    """One expected release package type.

    ``glob`` finds the asset, ``signed`` says whether an updater ``.sig`` file
    must accompany it, and ``updater_artifact`` marks files that only exist when
    the bundler emits updater artifacts (``createUpdaterArtifacts``).
    """

    name: str
    glob: str
    signed: bool
    updater_artifact: bool = False


# Single source of truth: type -> glob -> signed. Editing the bundle config
# (adding a target, turning updater artifacts on or off) is a one-line edit
# here.
PACKAGES: tuple = (
    Package("msi", "*64_en-US.msi", signed=True),
    Package("nsis installer", "*-setup.exe", signed=True),
    Package("deb", "*.deb", signed=True),
    Package("appimage", "*.AppImage", signed=True),
)

MANIFEST_NAME = "latest.json"

# Manifest key order, kept identical to the format the inline workflow heredoc
# produced. Each target names the package type that feeds it. macOS targets are
# omitted: the release pipeline does not build macOS (see the module docstring).
PLATFORM_ORDER = (
    ("windows-x86_64-nsis", "nsis installer"),
    ("windows-x86_64-msi", "msi"),
    ("windows-x86_64", "nsis installer"),
    ("linux-x86_64-deb", "deb"),
    ("linux-x86_64-appimage", "appimage"),
)


def find_packages(assets_dir: Path, packages: Iterable = PACKAGES):
    """Resolve every package type to its single matching file.

    Returns ``(matches, errors)`` where ``matches`` maps package name to path.
    """
    matches = {}
    errors = []
    for package in packages:
        found = sorted(p for p in assets_dir.glob(package.glob) if p.is_file())
        if len(found) != 1:
            names = ", ".join(p.name for p in found) or "none"
            errors.append(
                f"expected exactly one {package.name} package matching "
                f"'{package.glob}', found {len(found)}: [{names}]"
            )
            continue
        matches[package.name] = found[0]
    return matches, errors


def verify_with_minisign(asset: Path, public_key: Path, signature: Path) -> None:
    """Verify ``asset`` against ``public_key`` using the ``minisign`` binary.

    ``.sig`` files hold a base64-encoded minisign signature, so the payload is
    decoded into a temporary file first. Raises :class:`MinisignError` on any
    failure and never logs key or signature contents.
    """
    try:
        decoded = base64.b64decode(signature.read_text().strip(), validate=True)
    except (OSError, ValueError) as exc:
        raise MinisignError(f"unreadable signature {signature.name}: {exc}") from exc
    with tempfile.TemporaryDirectory() as work_dir:
        decoded_path = Path(work_dir) / "signature.minisig"
        decoded_path.write_bytes(decoded)
        completed = subprocess.run(
            ["minisign", "-Vm", str(asset), "-p", str(public_key), "-x", str(decoded_path)],
            capture_output=True,
            text=True,
        )
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip().splitlines()
        raise MinisignError(detail[-1] if detail else "minisign failed")


# GitHub's generated release notes link issues as (#123) or bare #123, commits
# as `sha` labels, and users as @mentions, all relative to the release page.
# The updater manifest is consumed inside the app, where those relatives
# resolve nowhere, so they are rewritten to absolute repository URLs. Text
# inside code spans and fenced blocks is left untouched; text that is already
# link text (e.g. GitHub's own ``[**#123**](url)``) is never re-linked.
_ISSUE_PAREN_RE = re.compile(r"(?<!\w)\(#(\d+)\)")
_ISSUE_BARE_RE = re.compile(r"(?<![\w#])#(\d+)(?![\w-])")
_MENTION_RE = re.compile(r"(?<![\w@])@([\w](?:[\w-]*\w)?)")
_FULL_SHA = r"(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}"
# A bare SHA is only linkified in the shapes GitHub's release notes use —
# "(abc1234)" or "commit abc1234" — and _FULL_SHA requires at least one a-f
# letter, so pure numbers are left alone. Shas that are already link text are
# skipped by _in_link_text, so no pattern has to model them.
_COMMIT_RE = re.compile(
    rf"(?<![\w/`])\(({_FULL_SHA})\)|(?<=commit )({_FULL_SHA})(?![`\w/])"
)
_FENCED_BLOCK_RE = re.compile(r"(```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z))", re.DOTALL)


def _in_link_text(segment: str, start: int, end: int) -> bool:
    """True when ``segment[start:end]`` is link text (``[...]``) or the link
    destination that follows ``]`` (``](#anchor)``)."""
    left = start - 1
    while left >= 0 and segment[left] == "*":
        left -= 1
    if left >= 0 and segment[left] in "[]":
        return True
    right = end
    while right < len(segment) and segment[right] == "*":
        right += 1
    return segment.startswith("](", right)


def normalize_release_notes(notes: str, repo: str) -> str:
    """Rewrite GitHub's relative release-note links to absolute URLs.

    Only text outside fenced code blocks and existing link text is rewritten;
    ``repo`` is the ``owner/name`` slug.
    """

    def linkify(segment: str) -> str:
        base = f"https://github.com/{repo}"

        def replace(pattern: re.Pattern, render) -> None:
            def sub(match: re.Match) -> str:
                if _in_link_text(segment, match.start(), match.end()):
                    return match.group(0)
                return render(match)

            nonlocal segment
            segment = pattern.sub(sub, segment)

        replace(_ISSUE_PAREN_RE, lambda m: f"[#{m.group(1)}]({base}/issues/{m.group(1)})")
        replace(_ISSUE_BARE_RE, lambda m: f"[#{m.group(1)}]({base}/issues/{m.group(1)})")
        replace(_MENTION_RE, lambda m: f"[@{m.group(1)}]({base}/users/{m.group(1)})")
        replace(
            _COMMIT_RE,
            lambda m: (
                lambda sha: f"[`{sha}`]({base}/commit/{sha})"
            )(m.group(1) or m.group(2)),
        )
        return segment

    parts = _FENCED_BLOCK_RE.split(notes)
    # re.split with one group alternates: even indexes are outside fences.
    return "".join(part if i % 2 else linkify(part) for i, part in enumerate(parts))


def write_manifest(
    assets_dir: Path, version: str, repo: str, matches, notes: str = ""
) -> Path:
    """Write ``latest.json`` for an enabled updater and return its path."""
    platforms = {}
    for target, package_name in PLATFORM_ORDER:
        asset = matches[package_name]
        platforms[target] = {
            "url": f"https://github.com/{repo}/releases/download/v{version}/{quote(asset.name)}",
            "signature": Path(str(asset) + ".sig").read_text().strip(),
        }
    manifest = {
        "version": version,
        "notes": normalize_release_notes(notes, repo),
        "pub_date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "platforms": platforms,
    }
    path = assets_dir / MANIFEST_NAME
    path.write_text(json.dumps(manifest, indent=2) + "\n")
    return path


def parse_args(argv: Sequence[str]):
    parser = argparse.ArgumentParser(
        description="Validate downloaded release packages; build latest.json when a public key is given.",
    )
    parser.add_argument("assets_dir", type=Path, help="directory with downloaded release assets")
    parser.add_argument("version", help="release version without the leading 'v'")
    parser.add_argument("repo", help="GitHub repository as owner/name")
    parser.add_argument(
        "--public-key",
        type=Path,
        help="path to the updater public key; enables signature checks and latest.json",
    )
    parser.add_argument(
        "--notes-file",
        type=Path,
        help="file with the release body (markdown changelog) for the manifest notes field",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str], run_minisign: Callable = None) -> int:
    """Run the validation. Returns the process exit code."""
    args = parse_args(argv)
    verify = run_minisign or verify_with_minisign

    errors = []
    if not args.assets_dir.is_dir():
        _report([f"assets directory not found: {args.assets_dir}"])
        return 1
    if "/" not in args.repo or args.repo.count("/") != 1:
        errors.append(f"repository must be owner/name, got '{args.repo}'")

    updater_enabled = args.public_key is not None
    if updater_enabled and not args.public_key.is_file():
        errors.append(f"public key file not found: {args.public_key}")

    notes = ""
    if args.notes_file is not None:
        try:
            notes = args.notes_file.read_text(encoding="utf-8")
        except OSError as exc:
            errors.append(f"notes file not readable: {args.notes_file}: {exc}")

    required = [p for p in PACKAGES if updater_enabled or not p.updater_artifact]
    matches, find_errors = find_packages(args.assets_dir, required)
    errors.extend(find_errors)
    if errors:
        _report(errors)
        return 1

    for package in required:
        if not updater_enabled or not package.signed:
            continue
        asset = matches[package.name]
        signature = Path(str(asset) + ".sig")
        if not signature.is_file():
            errors.append(f"missing signature for {package.name} package: expected {signature.name}")
            continue
        try:
            verify(asset, args.public_key, signature)
        except Exception as exc:  # a swapped-in verifier may raise anything
            errors.append(f"signature verification failed for {asset.name}: {exc}")
    if errors:
        _report(errors)
        return 1

    for package in required:
        print(f"ok: {package.name}: {matches[package.name].name}")

    if updater_enabled:
        manifest = write_manifest(args.assets_dir, args.version, args.repo, matches, notes)
        print(f"ok: wrote {manifest.name} for version {args.version}")
    else:
        print(
            "no public key given: signatures not checked, "
            f"{MANIFEST_NAME} not created"
        )
    return 0


def _report(errors: Sequence[str]) -> None:
    print("release asset validation failed:", file=sys.stderr)
    for error in errors:
        print(f"  - {error}", file=sys.stderr)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
