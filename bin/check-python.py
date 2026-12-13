"""Probe the supported runtime before launching an MCP server on stdio."""
import importlib
import importlib.metadata
import sys
from pathlib import Path

if sys.version_info < (3, 10):
    sys.exit(1)

try:
    from packaging.requirements import Requirement
    from packaging.version import InvalidVersion, Version
except ImportError:
    # Older pip environments may predate the explicit packaging dependency.
    from pip._vendor.packaging.requirements import Requirement
    from pip._vendor.packaging.version import InvalidVersion, Version


def supported(name):
    try:
        installed = Version(importlib.metadata.version(name) or "")
        if not requirements[name].specifier.contains(installed, prereleases=False):
            return False
        importlib.import_module(name)
        return True
    except (ImportError, OSError, InvalidVersion):
        return False


requirements = {}
for line in (Path(__file__).resolve().parents[1] / "requirements.txt").read_text("utf-8").splitlines():
    rule = line.partition("#")[0].strip()
    if rule:
        requirement = Requirement(rule)
        requirements[requirement.name.lower()] = requirement

if not supported("mcp"):
    sys.exit(1)
if supported("pymupdf"):
    print("pymupdf")
else:
    importlib.import_module("pypdf")
    print("pypdf")
