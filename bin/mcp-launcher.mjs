#!/usr/bin/env node
/**
 * Cross-platform MCP stdio launcher for `pdf_reader_mcp`.
 *
 * Used by:
 *   - Claude Desktop `.mcpb` bundle (`manifest.json` -> `node ${__dirname}/bin/mcp-launcher.mjs`)
 *   - Claude Desktop `claude_desktop_config.json`
 *   - DeepSeek Harness (`dsh` via `@deepseek-ai/dsh-mcp-client` or `.dsh/mcp.json`)
 *
 * Locates a Python 3 interpreter with `mcp` + `pymupdf` (or `pypdf`), falling back
 * to `uv run --with-requirements requirements.txt` if available, and forwards stdio cleanly.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..');
const SERVER = join(PLUGIN_ROOT, 'server', 'mcp_server.py');
const REQUIREMENTS = join(PLUGIN_ROOT, 'requirements.txt');
const HOME = homedir();
const IS_WIN = process.platform === 'win32';

// Strip empty template placeholders from .mcpb user_config when optional fields are left blank.
const env = { ...process.env };
for (const key of ['PDF_READER_NOTES_DIR', 'PDF_READER_PYTHON']) {
  if (!env[key] || /^\$\{user_config\./.test(env[key]) || !env[key].trim()) {
    delete env[key];
  }
}

function which(bin) {
  const cmd = IS_WIN ? 'where' : 'which';
  const r = spawnSync(cmd, [bin], { encoding: 'utf-8', timeout: 3000 });
  if (r.status !== 0 || !r.stdout) return '';
  return r.stdout.split(/\r?\n/)[0].trim();
}

const candidates = [
  env.PDF_READER_PYTHON || '',
  !IS_WIN ? '/opt/miniconda3/bin/python3' : '',
  !IS_WIN ? join(HOME, 'miniconda3', 'bin', 'python3') : join(HOME, 'miniconda3', 'python.exe'),
  !IS_WIN ? join(HOME, 'anaconda3', 'bin', 'python3') : join(HOME, 'anaconda3', 'python.exe'),
  !IS_WIN ? '/opt/homebrew/bin/python3' : '',
  !IS_WIN ? '/usr/local/bin/python3' : '',
  which('python3'),
  which('python'),
  !IS_WIN ? '/usr/bin/python3' : '',
].filter(Boolean);

let chosen = '';
let fallback = '';
const seen = new Set();

for (const py of candidates) {
  if (seen.has(py) || !existsSync(py)) continue;
  seen.add(py);
  const probe = spawnSync(py, [join(__dirname, 'check-python.py')], { encoding: 'utf8', timeout: 8000 });
  if (probe.status !== 0) continue;
  if (probe.stdout.trim() === 'pymupdf') {
    chosen = py;
    break;
  }
  if (!fallback && probe.stdout.trim() === 'pypdf') fallback = py;
}

const extraArgs = process.argv.slice(2);

function launch(cmd, args, engine = 'pymupdf') {
  const child = spawn(cmd, args, {
    stdio: 'inherit',
    env: { ...env, PDF_READER_NODE: process.execPath, PDF_READER_ENGINE: engine },
  });
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  });
  child.on('error', (err) => {
    process.stderr.write(`pdf-reader launcher error: ${err.message}\n`);
    process.exit(1);
  });
}

if (chosen || fallback) {
  launch(chosen || fallback, [SERVER, ...extraArgs], chosen ? 'pymupdf' : 'pypdf');
} else {
  const uv = which('uv') || (!IS_WIN && existsSync(join(HOME, '.local', 'bin', 'uv')) ? join(HOME, '.local', 'bin', 'uv') : '');
  if (uv) {
    launch(uv, ['run', '--no-project', '--python', '>=3.10', '--with-requirements', REQUIREMENTS, 'python3', SERVER, ...extraArgs]);
  } else {
    // The host's current directory need not be the plugin directory.
    const file = IS_WIN ? `"${REQUIREMENTS}"` : `'${REQUIREMENTS.replaceAll("'", "'\\''")}'`;
    process.stderr.write(
      `pdf-reader: No compatible Python 3.10+ environment or uv found. Run: pip install -r ${file}\n`,
    );
    process.exit(1);
  }
}
