/**
 * DeepSeek Harness (`dsh`) Cordis plugin entry for `pdf-reader`.
 *
 * Mounts `pdf_reader_mcp` via `@deepseek-ai/dsh-mcp-client` when loaded inside
 * a Cordis / DeepSeek Harness runtime, and registers the `pdf-reader` and
 * `pdf-init` skills into `ctx.skills` when the skill service is active.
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

const SKILL_ENTRIES = [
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
];

function registerSkills(ctx) {
  if (!ctx?.skills || typeof ctx.skills.register !== 'function') return;
  for (const entry of SKILL_ENTRIES) {
    try {
      const content = readFileSync(entry.path, 'utf-8');
      ctx.skills.register({
        ...entry,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: dirname(entry.path) },
        content,
      });
    } catch (error) {
      ctx.logger?.warn?.(`pdf-reader: failed to register skill "${entry.name}": ${error?.message || error}`);
    }
  }
}

async function mountMcpClient(ctx, env, config) {
  if (!ctx || typeof ctx.plugin !== 'function') return;
  let mcpClient;
  try {
    mcpClient = await import('@deepseek-ai/dsh-mcp-client');
  } catch (error) {
    ctx.logger?.warn?.(`pdf-reader: unable to load @deepseek-ai/dsh-mcp-client (${error?.message || error})`);
    return;
  }
  if (ctx.fiber && ctx.fiber.uid === null) return;
  const serverName = typeof config.serverName === 'string' && config.serverName.trim()
    ? config.serverName.trim()
    : 'pdf_reader_mcp';
  ctx.plugin(mcpClient.default || mcpClient, {
    serverName,
    transport: 'stdio',
    command: process.execPath,
    args: [LAUNCHER],
    env,
  });
}

export function apply(ctx, config = {}) {
  const env = {
    PDF_READER_HOST: 'deepseek-harness',
    ...(config.notesDir ? { PDF_READER_NOTES_DIR: String(config.notesDir) } : {}),
    ...(config.pythonPath ? { PDF_READER_PYTHON: String(config.pythonPath) } : {}),
  };

  if (ctx && typeof ctx.inject === 'function') {
    ctx.inject(['skills'], (innerCtx) => {
      registerSkills(innerCtx);
    });
    ctx.inject(['tools'], async (innerCtx) => {
      await mountMcpClient(innerCtx, env, config);
    });
    return;
  }

  // Fallback for lightweight/mocked contexts without Cordis `ctx.inject()`
  registerSkills(ctx);
  if (ctx && typeof ctx.plugin === 'function') {
    void mountMcpClient(ctx, env, config);
  }
}

export default { name, apply };
