#!/usr/bin/env bash
# Unified installer for PDF Reader across:
#   - antigravity       (~/.gemini/config/plugins/pdf-reader)
#   - claude-desktop    (Claude Desktop claude_desktop_config.json + ~/.claude/skills/pdf-reader)
#   - deepseek-harness  (~/.dsh/skills/pdf-reader + ~/.agents/skills/pdf-reader + ~/.dsh/cordis.patch.yml + ~/.dsh/mcp.json)
#   - all               (all three hosts)
#
# Usage:
#   bash bin/install.sh --target all
#   bash bin/install.sh --target claude-desktop
#   bash bin/install.sh --target deepseek-harness
#   bash bin/install.sh --target antigravity
#   bash bin/install.sh --target all --dry-run

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_SRC="$(cd "${SCRIPT_DIR}/.." && pwd)"
LAUNCHER="${PLUGIN_SRC}/bin/mcp-launcher.mjs"

TARGET="all"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target|-t)
      TARGET="${2:-}"
      shift 2
      ;;
    --dry-run|-n)
      DRY_RUN=1
      shift
      ;;
    --help|-h)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1 (use --help)" >&2
      exit 1
      ;;
  esac
done

merge_mcp_json() {
  local cfg_file="$1"
  local host_tag="$2"
  local launcher_path="$3"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] merge pdf_reader_mcp (${host_tag}) into ${cfg_file}"
    return 0
  fi
  python3 - "${cfg_file}" "${host_tag}" "${launcher_path}" <<'PY'
import datetime as dt, json, os, shutil, sys
from pathlib import Path

cfg = Path(sys.argv[1]).expanduser()
host_tag = sys.argv[2]
launcher = sys.argv[3]

cfg.parent.mkdir(parents=True, exist_ok=True)
data = {}
if cfg.exists():
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    shutil.copy2(cfg, cfg.with_name(f"{cfg.name}.bak.{stamp}"))
    raw = cfg.read_text("utf-8").strip()
    if raw:
        data = json.loads(raw)

servers = data.setdefault("mcpServers", {})
servers["pdf_reader_mcp"] = {
    "command": "node",
    "args": [launcher],
    "env": {"PDF_READER_HOST": host_tag},
}
cfg.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", "utf-8")
print(f"  ✓ Registered pdf_reader_mcp in {cfg}")
PY
}

install_antigravity() {
  local dest="${HOME}/.gemini/config/plugins/pdf-reader"
  echo "==> Installing for Google Antigravity -> ${dest}"
  if [[ "${PLUGIN_SRC}" == "${dest}" ]]; then
    echo "  ✓ Already located at ${dest}"
    return 0
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] sync ${PLUGIN_SRC} -> ${dest}"
    return 0
  fi
  mkdir -p "${dest}"
  rsync -a --exclude '.git' --exclude 'run/' --exclude '__pycache__' --exclude '.DS_Store' "${PLUGIN_SRC}/" "${dest}/"
  echo "  ✓ Installed plugin at ${dest}"
}

install_claude() {
  local cfg
  case "$(uname -s)" in
    Darwin) cfg="${HOME}/Library/Application Support/Claude/claude_desktop_config.json" ;;
    Linux)  cfg="${XDG_CONFIG_HOME:-${HOME}/.config}/Claude/claude_desktop_config.json" ;;
    *)      cfg="${APPDATA:-${HOME}/AppData/Roaming}/Claude/claude_desktop_config.json" ;;
  esac
  echo "==> Installing for Claude Desktop (& Claude Code skill)"
  merge_mcp_json "${cfg}" "claude-desktop" "${LAUNCHER}"

  local skill_dest="${HOME}/.claude/skills/pdf-reader"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] copy SKILL.md -> ${skill_dest}/SKILL.md"
  else
    mkdir -p "${skill_dest}"
    cp "${PLUGIN_SRC}/skills/pdf-reader/SKILL.md" "${skill_dest}/SKILL.md"
    echo "  ✓ Installed skill at ${skill_dest}/SKILL.md"
  fi
}

install_dsh() {
  local dsh_home="${DSH_HOME:-${HOME}/.dsh}"
  echo "==> Installing for DeepSeek Harness (dsh) -> ${dsh_home}"

  for sdir in "${dsh_home}/skills/pdf-reader" "${HOME}/.agents/skills/pdf-reader"; do
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      echo "[dry-run] copy SKILL.md -> ${sdir}/SKILL.md"
    else
      mkdir -p "${sdir}"
      cp "${PLUGIN_SRC}/skills/pdf-reader/SKILL.md" "${sdir}/SKILL.md"
      echo "  ✓ Installed skill at ${sdir}/SKILL.md"
    fi
  done

  merge_mcp_json "${dsh_home}/mcp.json" "deepseek-harness" "${LAUNCHER}"

  local patch_file="${dsh_home}/cordis.patch.yml"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] ensure pdf-reader-mcp block in ${patch_file}"
  else
    python3 - "${patch_file}" "${LAUNCHER}" <<'PY'
import datetime as dt, shutil, sys
from pathlib import Path

patch = Path(sys.argv[1]).expanduser()
launcher = sys.argv[2]
patch.parent.mkdir(parents=True, exist_ok=True)

block = f"""- insert:
    - id: pdf-reader-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pdf_reader_mcp
        transport: stdio
        command: node
        args:
          - {launcher}
        env:
          PDF_READER_HOST: deepseek-harness
"""

if patch.exists():
    existing = patch.read_text("utf-8")
    if "id: pdf-reader-mcp" in existing:
        print(f"  ✓ pdf-reader-mcp already present in {patch}")
        sys.exit(0)
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    shutil.copy2(patch, patch.with_name(f"{patch.name}.bak.{stamp}"))
    patch.write_text(existing.rstrip() + "\n\n" + block, "utf-8")
else:
    patch.write_text("# DeepSeek Harness global patch\n" + block, "utf-8")
print(f"  ✓ Added @deepseek-ai/dsh-mcp-client entry to {patch}")
PY
  fi
}

ensure_katex_assets() {
  local katex_js="${PLUGIN_SRC}/sidecars/reader/vendor/katex/katex.min.js"
  if [[ -f "${katex_js}" ]]; then
    return 0
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] vendor offline KaTeX via ${PLUGIN_SRC}/bin/vendor-katex.sh"
    return 0
  fi
  if [[ -f "${PLUGIN_SRC}/bin/vendor-katex.sh" ]] && command -v npm >/dev/null 2>&1; then
    echo "==> Vendoring offline KaTeX assets for LaTeX rendering..."
    if ! bash "${PLUGIN_SRC}/bin/vendor-katex.sh"; then
      echo "  ! KaTeX download skipped (offline or npm unavailable); math will fall back to plain text until bin/vendor-katex.sh is run." >&2
    fi
  fi
}

ensure_katex_assets

case "${TARGET}" in
  antigravity)      install_antigravity ;;
  claude|claude-desktop) install_claude ;;
  deepseek|deepseek-harness|dsh) install_dsh ;;
  all)
    install_antigravity
    install_claude
    install_dsh
    ;;
  *)
    echo "Unknown --target '${TARGET}'. Choose: antigravity | claude-desktop | deepseek-harness | all" >&2
    exit 1
    ;;
esac

printf 'Done! Ensure Python dependencies are installed: pip install -r %q\n' "${PLUGIN_SRC}/requirements.txt"
