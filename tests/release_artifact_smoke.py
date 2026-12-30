"""Exercise the installed or extracted package over real MCP stdio."""
import argparse
import asyncio
from importlib import metadata, resources
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import pymupdf
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

MARKER = "PDF Reader release smoke fixture"
REQUIRED_ASSETS = {
    "index.html", "main.mjs", "store-worker.mjs", "reader-runtime.mjs", "reader-poll.mjs", "reader-state.mjs",
    "modules/main.js", "modules/knowledge.js",
    "vendor/pdfjs/build/pdf.worker.min.mjs", "vendor/katex/katex.min.js",
    "vendor/katex/fonts/KaTeX_Main-Regular.woff2",
}


def check_assets(assets):
    # Discover new entries and modules from the checkout, even if omitted from the bundle.
    reader = Path(__file__).resolve().parents[1] / "sidecars" / "reader"
    expected = REQUIRED_ASSETS.copy()
    for pattern in ("*.mjs", "*.js", "*.html", "*.css", "modules/*.js"):
        expected.update(path.relative_to(reader).as_posix() for path in reader.glob(pattern))
    for asset in sorted(expected):
        if not assets.joinpath(asset).is_file():
            raise ValueError(f"Missing bundled reader asset: {asset}")


def target(kind, version, bundle):
    if kind == "python":
        if metadata.version("antigravity-pdf-reader") != version:
            raise ValueError(f"Installed Python distribution does not report {version}")
        return str(Path(sys.executable).with_name("antigravity-pdf-reader")), [], "standalone", (
            resources.files("antigravity_pdf_reader_assets")
        )
    if kind == "mcpb":
        manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
        cfg = manifest["server"]["mcp_config"]
        args = [part.replace("${__dirname}", str(bundle)) for part in cfg["args"]]
        host = cfg["env"]["PDF_READER_HOST"]
    else:
        manifest = json.loads((bundle / "plugin.json").read_text(encoding="utf-8"))
        cfg = json.loads((bundle / "mcp_config.json").read_text(encoding="utf-8"))["mcpServers"]["pdf_reader_mcp"]
        args = [part.replace("${PLUGIN_ROOT}", str(bundle)) for part in cfg["args"]]
        host = "antigravity"
    if manifest["version"] != version:
        raise ValueError(f"{kind} manifest does not report {version}")
    return cfg["command"], args, host, bundle / "sidecars/reader"


async def exercise(params, pdf, expected_tools):
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        tools = {tool.name for tool in (await client.list_tools()).tools}
        if tools != expected_tools:
            raise ValueError(f"Unexpected MCP tools: missing {expected_tools - tools}; extra {tools - expected_tools}")
        result = await client.call_tool("pdf_read", {"doc": str(pdf), "pages": "1"})
        if result.isError or not any(MARKER in getattr(item, "text", "") for item in result.content):
            raise ValueError(f"Packaged server could not read the fixture: {result}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("python", "mcpb", "zip"))
    parser.add_argument("version")
    parser.add_argument("reference_manifest", type=Path)
    parser.add_argument("bundle", type=Path, nargs="?")
    args = parser.parse_args()
    reference = json.loads(args.reference_manifest.read_text(encoding="utf-8"))
    expected_tools = {tool["name"] for tool in reference["tools"]}
    command, argv, host, assets = target(args.kind, args.version, args.bundle)
    check_assets(assets)
    with TemporaryDirectory(prefix="pdf-release-") as temp:
        root = Path(temp)
        pdf = root / "fixture.pdf"
        with pymupdf.open() as doc:
            doc.new_page().insert_text((50, 60), MARKER)
            doc.save(pdf)
        before = pdf.read_bytes()
        params = StdioServerParameters(command=command, args=argv, cwd=temp, env={
            "PDF_READER_HOST": host, "PDF_READER_NOTES_DIR": str(root / "notes"),
            "PDF_READER_RUN_DIR": str(root / "run"), "PDF_READER_PYTHON": sys.executable,
        })
        asyncio.run(asyncio.wait_for(exercise(params, pdf, expected_tools), timeout=45))
        if pdf.read_bytes() != before:
            raise ValueError("Read-only smoke test changed the fixture PDF")
    print(f"{args.kind}: {args.version}, {len(expected_tools)} MCP tools, fixture text and reader assets OK")


if __name__ == "__main__":
    main()
