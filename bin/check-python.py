"""Probe the supported runtime before launching an MCP server on stdio."""
import importlib
import importlib.metadata
import re
import sys
from pathlib import Path


def supported(name):
    requirements = (Path(__file__).resolve().parents[1] / "requirements.txt").read_text("utf-8")
    rule = next(line for line in requirements.splitlines() if line.startswith(name + ">="))
    try:
        installed = importlib.metadata.version(name).split("+")[0]
        if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)*", installed):
            return False
        version = tuple(map(int, installed.split("."))) + (0, 0)
        for bound in rule[len(name):].split(","):
            limit = tuple(map(int, bound.lstrip(">=<").split(".")))
            if bound.startswith(">=") and version < limit or bound.startswith("<") and version >= limit:
                return False
        importlib.import_module(name)
        return True
    except (ImportError, OSError, importlib.metadata.PackageNotFoundError):
        return False


if sys.version_info < (3, 10) or not supported("mcp"):
    sys.exit(1)
if supported("pymupdf"):
    print("pymupdf")
else:
    importlib.import_module("pypdf")
    print("pypdf")
