#!/usr/bin/env python3
"""Check the version to ship, without creating a tag or publishing anything."""
import argparse
import json
from pathlib import Path
import re
try:
    import tomllib
except ModuleNotFoundError:  # Python 3.10
    import tomli as tomllib

MANIFESTS = ("package.json", "plugin.json", ".claude-plugin/plugin.json",
             "manifest.json", "server.json")


def check(root: Path, expected: str | None = None, ref: str | None = None) -> str:
    version = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
    if not isinstance(version, str) or not re.fullmatch(r"(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}", version):
        raise ValueError(f"pyproject.toml: expected a stable X.Y.Z version, got {version!r}")
    errors = []
    if expected is not None and expected != version:
        errors.append(f"pyproject.toml: expected {expected!r}, found {version!r}")
    tag = f"refs/tags/v{version}"
    if ref is not None and ref != tag:
        errors.append(f"release ref: expected {tag!r}, found {ref!r}")
    for name in MANIFESTS:
        manifest = json.loads((root / name).read_text(encoding="utf-8"))
        if manifest.get("version") != version:
            errors.append(f"{name}: expected {version!r}, found {manifest.get('version')!r}")
        if name == "server.json":
            bundles = [p for p in manifest.get("packages", []) if p.get("registryType") == "mcpb"]
            if len(bundles) != 1:
                errors.append("server.json: expected one MCPB package")
            else:
                bundle = bundles[0]
                url = ("https://github.com/Aludel/antigravity-pdf-reader/releases/"
                       f"download/v{version}/pdf-reader-v{version}.mcpb")
                if bundle.get("version") != version or bundle.get("identifier") != url:
                    errors.append(f"server.json: MCPB package must be version {version!r} at {url}")
    if errors:
        raise ValueError("\n".join(errors))
    return version


def main() -> str:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--version", help="Intended version (X.Y.Z, without v); useful before tagging")
    mode.add_argument("--ref", help="Actual full Git ref from release CI (refs/tags/vX.Y.Z)")
    args = parser.parse_args()
    try:
        return check(Path(__file__).resolve().parents[1], args.version, args.ref)
    except (OSError, KeyError, TypeError, ValueError) as exc:
        parser.exit(1, f"Release check failed:\n{exc}\n")


if __name__ == "__main__":
    print(main())
