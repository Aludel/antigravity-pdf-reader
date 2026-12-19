"""Stage only verified, missing distributions for a (possibly retried) PyPI release."""
import argparse
from hashlib import sha256
from http.client import HTTPException
import json
from pathlib import Path
import re
import shutil
from urllib.error import HTTPError
from urllib.request import urlopen

PROJECT = "antigravity-pdf-reader"
STEM = "antigravity_pdf_reader"


def digest(path):
    with path.open("rb") as stream:
        h = sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_release(version):
    try:
        with urlopen(f"https://pypi.org/pypi/{PROJECT}/{version}/json", timeout=20) as response:
            data = json.load(response)
    except HTTPError as error:
        if error.code == 404:
            return []
        raise
    if data["info"]["version"] != version or not isinstance(data["urls"], list) or not data["urls"]:
        raise ValueError("Unexpected PyPI release metadata")
    return data["urls"]


def stage(artifacts, destination, version, published):
    names = (f"{STEM}-{version}-py3-none-any.whl", f"{STEM}-{version}.tar.gz")
    local = {name: digest(artifacts / name) for name in names}
    existing = set()
    for entry in published:
        filename = entry["filename"]
        if filename not in local or filename in existing:
            raise ValueError(f"Unexpected PyPI artifact: {filename}")
        if entry["yanked"] is not False or entry["digests"]["sha256"] != local[filename]:
            raise ValueError(f"PyPI already has a yanked or different artifact: {filename}; refusing to upload")
        existing.add(filename)
    # A fresh staging directory prevents stale distributions from reaching the publisher.
    destination.mkdir()
    for filename in names:
        if filename not in existing:
            shutil.copyfile(artifacts / filename, destination / filename)
    return len(names) - len(existing)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", args.version):
        parser.error("expected a stable X.Y.Z version")
    try:
        print(stage(args.artifacts, args.destination, args.version, load_release(args.version)))
    except (OSError, HTTPException, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"Could not stage PyPI distributions: {error}\n")
