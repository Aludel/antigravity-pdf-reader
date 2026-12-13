// Only the native sidecar calls this module. Never accept caller-supplied file paths.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, rename, rm, open, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const run = promisify(execFile);
let preparing = null;
let busy = false;

async function build() {
  const dir = join(homedir(), 'Library', 'Application Support', 'PDF Reader', 'helpers');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(dir, 'build-'));
  const dest = join(dir, 'PDFReaderAttach');
  try {
    const source = fileURLToPath(new URL('./attach-macos.swift', import.meta.url));
    const binary = join(stage, 'PDFReaderAttach');
    await run('/usr/bin/swiftc', [source, '-o', binary], { timeout: 90000 });
    await rename(binary, dest);
    return dest;
  } catch {
    throw new Error('Cannot compile PDFReaderAttach. Check Xcode Command Line Tools.');
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export function selectedImages(request, tray) {
  const images = tray.items.filter(it => it.selected !== false && it.image_rel);
  if (!request.fp || !request.sig || request.sig !== tray.sig || !Array.isArray(request.ids) ||
      !images.length || images.length > 8 || images.length !== request.ids.length ||
      images.some((it, i) => it.id !== request.ids[i] || !/^\.pdfnotes\/captures\/tr_[A-Za-z0-9_-]+\.png$/.test(it.image_rel))) {
    throw new Error('Selection changed. Review the selected screenshots again.');
  }
  return images;
}

export async function attachDraft(request, getTray, resolvePath) {
  if (busy || request.confirm !== true || typeof request.conversation !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(request.conversation)) {
    throw new Error('Confirm a connected conversation first.');
  }
  busy = true;
  let dir;
  try {
    selectedImages(request, await getTray());
    preparing ??= build().catch(err => { preparing = null; throw err; });
    const binary = await preparing;
    const images = selectedImages(request, await getTray());
    dir = await mkdtemp(join(tmpdir(), 'pdf-draft-'));
    const paths = [];
    let total = 0;
    for (const image of images) {
      const handle = await open(resolvePath(image.image_rel), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        total += stat.size;
        if (!stat.isFile() || stat.size > 25 * 1024 * 1024 || total > 64 * 1024 * 1024) {
          throw new Error('Selected screenshots too large.');
        }
        const file = join(dir, paths.length + '.png');
        await writeFile(file, await handle.readFile(), { mode: 0o600 });
        paths.push(file);
      } finally { await handle.close(); }
    }
    selectedImages(request, await getTray());
    try {
      await run(binary, [request.conversation, ...paths], { timeout: 25000 });
    } catch (e) {
      throw new Error(e.stderr?.trim().slice(0, 180) || 'Check your draft before retrying. 请先检查草稿。');
    }
    return { ok: true, attempted: paths.length };
  } finally {
    busy = false;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
