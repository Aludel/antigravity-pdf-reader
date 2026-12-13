/**
 * DeepSeek Harness (`dsh`) Cordis plugin entry for `pdf-reader`.
 *
 * Mounts `pdf_reader_mcp` via `@deepseek-ai/dsh-mcp-client` when loaded inside
 * a Cordis / DeepSeek Harness runtime, and registers the `pdf-reader` skill
 * into `ctx.skills` when the skill service is active.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = join(__dirname, '..', '..');
export const LAUNCHER = join(PLUGIN_ROOT, 'bin', 'mcp-launcher.mjs');
export const SKILL_PATH = join(PLUGIN_ROOT, 'skills', 'pdf-reader', 'SKILL.md');
export const INIT_SKILL_PATH = join(PLUGIN_ROOT, 'skills', 'pdf-init', 'SKILL.md');

export const name = 'pdf-reader';

export function apply(ctx, config = {}) {
  const env = {
    PDF_READER_HOST: 'deepseek-harness',
    ...(config.notesDir ? { PDF_READER_NOTES_DIR: String(config.notesDir) } : {}),
    ...(config.pythonPath ? { PDF_READER_PYTHON: String(config.pythonPath) } : {}),
  };

  // 1. Register skills if DeepSeek Harness's skill registry is present on context
  if (ctx?.skills && typeof ctx.skills.register === 'function') {
    for (const entry of [
      {
        name: 'pdf-reader',
        description: 'Read, search, highlight, crop equations, and sync PDF reading notes to Markdown / Typora.',
        path: SKILL_PATH,
      },
      {
        name: 'pdf-init',
        description: 'Initialize a local PDF for study and build an evidence-backed full-book knowledge map via pdf_graph_batch.',
        path: INIT_SKILL_PATH,
      },
    ]) {
      try {
        const content = readFileSync(entry.path, 'utf-8');
        ctx.skills.register({ ...entry, content });
      } catch {}
    }
  }

  // 2. Mount the stdio MCP server through @deepseek-ai/dsh-mcp-client if available
  if (ctx && typeof ctx.plugin === 'function') {
    import('@deepseek-ai/dsh-mcp-client')
      .then((mcpClient) => {
        ctx.plugin(mcpClient.default || mcpClient, {
          serverName: 'pdf_reader_mcp',
          transport: 'stdio',
          command: process.execPath,
          args: [LAUNCHER],
          env,
        });
      })
      .catch(() => {
        // Fallback info if @deepseek-ai/dsh-mcp-client is configured via cordis.patch.yml instead
      });
  }
}

export default { name, apply };
