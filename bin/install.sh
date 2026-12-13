#!/usr/bin/env bash
# Unified installer for PDF Reader across:
#   - antigravity       (~/.gemini/config/plugins/pdf-reader)
#   - claude-desktop    (Claude Desktop claude_desktop_config.json + ~/.claude/skills/{pdf-reader,pdf-init})
#   - deepseek-harness  (~/.dsh/skills/ + ~/.agents/skills/ + ~/.dsh/cordis.patch.yml + ~/.dsh/mcp.json)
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
entry = servers.setdefault("pdf_reader_mcp", {})
entry.update(command="node", args=[launcher])
entry.setdefault("env", {})["PDF_READER_HOST"] = host_tag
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

  install_skills "${HOME}/.claude/skills"
}

install_skills() {
  local root="$1" skill dest
  for skill in pdf-reader pdf-init; do
    dest="${root}/${skill}"
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      echo "[dry-run] copy ${PLUGIN_SRC}/skills/${skill}/ -> ${dest}/"
    else
      mkdir -p "${dest}"
      cp -R "${PLUGIN_SRC}/skills/${skill}/." "${dest}/"
      echo "  ✓ Installed skill at ${dest}/SKILL.md"
    fi
  done
}

install_dsh() {
  local dsh_home="${DSH_HOME:-${HOME}/.dsh}"
  echo "==> Installing for DeepSeek Harness (dsh) -> ${dsh_home}"

  local patch_file="${dsh_home}/cordis.patch.yml"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[dry-run] ensure pdf-reader-mcp block in ${patch_file}"
  else
    python3 - "${patch_file}" "${LAUNCHER}" <<'PY'
import datetime as dt, json, os, re, shutil, sys, tempfile
from pathlib import Path

patch = Path(sys.argv[1]).expanduser()
launcher = sys.argv[2]
patch.parent.mkdir(parents=True, exist_ok=True)

prefix = """- insert:
    - id: pdf-reader-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pdf_reader_mcp
        transport: stdio
        command: node
        args:
          - """
suffix = """
        env:
          PDF_READER_HOST: deepseek-harness"""
# Use a YAML-compatible double-quoted string, even for paths containing '#',
# backslashes or whitespace. Escape YAML-specific line break characters, too.
scalar = json.dumps(launcher, ensure_ascii=False)
for codepoint in (0x85, 0x2028, 0x2029):
    scalar = scalar.replace(chr(codepoint), f"\\u{codepoint:04x}")

exists = patch.exists()
existing = patch.read_text(encoding="utf-8") if exists else "# DeepSeek Harness global patch\n"
pattern = re.compile(r"^" + re.escape(prefix) + r"([^\n]*)" + re.escape(suffix) + r"$", re.M)
matches = list(pattern.finditer(existing))
ids = re.findall(r"^\s*-\s*id:\s*['\"]?pdf-reader-mcp['\"]?\s*(?:#.*)?$", existing, re.M)
if len(matches) == len(ids) == 1:
    a, b = matches[0].span(1)
    updated = existing[:a] + scalar + existing[b:]
elif ids or "pdf-reader-mcp" in existing:
    raise SystemExit(f"Existing pdf-reader-mcp entry in {patch} was not generated by this installer; "
                     "update its launcher path manually (configuration was left unchanged).")
else:
    updated = existing.rstrip() + "\n\n" + prefix + scalar + suffix + "\n"

if updated != existing:
    if exists:
        stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S_%f")
        shutil.copy2(patch, patch.with_name(f"{patch.name}.bak.{stamp}"))
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=patch.parent, prefix=f".{patch.name}.", mode="w",
                                         encoding="utf-8", delete=False) as staged:
            tmp = Path(staged.name)
            staged.write(updated)
        if exists:
            shutil.copymode(patch, tmp)
        os.replace(tmp, patch)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)
print(f"  ✓ Ensured @deepseek-ai/dsh-mcp-client entry in {patch}")
PY
  fi
  merge_mcp_json "${dsh_home}/mcp.json" "deepseek-harness" "${LAUNCHER}"
  install_skills "${dsh_home}/skills"
  install_skills "${HOME}/.agents/skills"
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
