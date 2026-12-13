// Gateway transfer budgets. The standalone JSON envelope includes base64 expansion;
// the handlers (and the store's separate 12 MiB limit) still validate decoded bytes.
import { createHash, randomBytes } from 'node:crypto';
import { constants, readdirSync, unlinkSync } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';

const MiB = 1024 * 1024;
export const MAX_PNG_BYTES = 25 * MiB;
export const MAX_STORED_PNG_BYTES = 12 * MiB;
const IMAGE_APIS = new Set(['/api/state', '/api/annot/upsert', '/api/tray/add']);
export function requestBodyLimit(path) {
  if (path === '/api/upload') return 4 * MiB;
  if (IMAGE_APIS.has(path)) return 4 * Math.ceil(MAX_PNG_BYTES / 3) + MiB;
  return 20 * MiB;
}

export const MAX_AI_IMAGES_BYTES = 32 * MiB;
function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

export async function readTaskCapture(path, remaining) {
  // Pin the file before measuring it. Never read to EOF: a concurrent writer
  // cannot cause us to allocate or consume more than the approved byte count.
  const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || !before.size) throw new Error('Selected capture unavailable');
    if (before.size > 12 * MiB || before.size > remaining) {
      throw new Error('Direct AI images exceed 32 MiB total or 12 MiB per image. Select fewer or smaller crops.');
    }
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Selected capture changed');
      offset += bytesRead;
    }
    if (!sameFile(before, await file.stat({ bigint: true }))
        || !sameFile(before, await fs.lstat(path, { bigint: true }))) {
      throw new Error('Selected capture changed');
    }
    return bytes;
  } finally {
    await file.close();
  }
}

const UPLOAD_TTL = 60000;

function removePartial(path) {
  try { unlinkSync(path); } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[pdf-reader] Could not remove partial upload:', err.code);
  }
}

function sweepPartials(dir) {
  // Readers can share their run directory. Never follow a link, remove a
  // differently named file, or assume an inaccessible owner has exited.
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (err) {
    console.warn('[pdf-reader] Could not check partial uploads:', err.code);
    return;
  }
  for (const file of entries) {
    const match = /^upload_([1-9][0-9]{0,9})_[0-9a-f]{24}\.pdf$/.exec(file.name);
    if (!file.isFile() || !match) continue;
    const pid = Number(match[1]);
    // At startup nothing in the directory belongs to this instance yet.
    if (pid !== process.pid) {
      try {
        process.kill(pid, 0);
        continue;
      } catch (err) {
        if (err.code !== 'ESRCH') continue;
      }
    }
    removePartial(join(dir, file.name));
  }
}

// One active PDF per gateway. Only server-generated paths reach the store.
export class PdfUploads {
  constructor(dir, save) {
    this.dir = dir;
    this.save = save;
    this.completed = new Map();
    sweepPartials(dir);
  }

  discard(job = this.current) {
    if (!job || this.current !== job) return;
    clearTimeout(job.timer);
    this.current = null;
    removePartial(job.path);
  }

  acknowledge(job) {
    job.replaceable = false;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => this.discard(job), UPLOAD_TTL);
    job.timer.unref();
    return { ok: true, uploadId: job.id, offset: job.size };
  }

  async receive(d) {
    const id = d.uploadId;
    if (id && (typeof id !== 'string' || !/^[0-9a-f]{48}$/.test(id))) throw new Error('Invalid upload ID');
    let job = id && this.current?.id === id ? this.current : null;
    if (d.cancel === true) {
      if (job) {
        await job.pending?.catch(() => {});
        this.discard(job);
      }
      return { ok: true };
    }
    const data = d.data;
    const bytes = typeof data === 'string' && data.length <= 3 * MiB ? Buffer.from(data, 'base64') : null;
    if (!bytes?.length || bytes.toString('base64') !== data) {
      if (job && !job.pending) this.discard(job);
      throw new Error('Invalid upload chunk');
    }
    const signature = createHash('sha256').update(JSON.stringify([d.offset, Boolean(d.final)]))
      .update(bytes).digest('hex');
    const done = this.completed.get(id);
    if (done && done.expires > Date.now()) {
      if (signature !== done.signature || (d.name && d.name !== done.name)) throw new Error('Upload already completed');
      return done.result;
    }
    // Older clients obtain the ID from the first response. New clients pick
    // a random ID before the first request so even that response is retryable.
    const name = String(d.name || 'document.pdf');
    if (!id && this.current?.legacy && this.current.name === name && d.offset === 0
        && !this.current.replaceable && this.current.signature === signature) job = this.current;
    if (!job) {
      if (d.offset !== 0) throw new Error('Upload expired');
      if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('Invalid PDF');
      if (this.current && !this.current.replaceable) throw new Error('Another PDF is being imported');
      this.discard();
      job = this.current = {
        id: id || randomBytes(24).toString('hex'), legacy: !id, name, size: 0, receipts: new Map(),
        path: join(this.dir, 'upload_' + process.pid + '_' + randomBytes(12).toString('hex') + '.pdf'),
      };
    }
    if (d.name && name !== job.name) {
      if (!job.pending) this.discard(job);
      throw new Error('Upload name changed');
    }
    if (job.pending) {
      if (job.signature === signature) return job.pending;
      throw new Error('Another chunk is in progress');
    }
    if (job.receipts.get(d.offset) === signature) return this.acknowledge(job);
    if (d.offset !== job.size) {
      // A corrected offset may still resume; a new import can reclaim the slot immediately.
      job.replaceable = true;
      throw new Error('Unexpected upload offset');
    }
    job.replaceable = false;
    clearTimeout(job.timer);
    job.signature = signature;
    job.pending = this.append(job, bytes, d.final);
    try {
      return await job.pending;
    } catch (err) {
      this.discard(job);
      throw err;
    } finally {
      job.pending = null;
    }
  }

  async append(job, bytes, final) {
    if (job.size + bytes.length > 300 * MiB) throw new Error('PDF exceeds 300 MiB');
    // Don't recreate a missing partial and silently save only the remaining chunks.
    const flag = job.size ? constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW : 'wx';
    await fs.appendFile(job.path, bytes, { flag, mode: 0o600 });
    if (!final) {
      // All 150 browser chunks fit; bound metadata even for tiny custom chunks.
      job.receipts.set(job.size, job.signature);
      if (job.receipts.size > 256) job.receipts.delete(job.receipts.keys().next().value);
      job.size += bytes.length;
      return this.acknowledge(job);
    }
    const result = await this.save({ name: job.name, temp_path: job.path });
    this.discard(job);
    this.completed.set(job.id, {
      name: job.name, signature: job.signature, result, expires: Date.now() + UPLOAD_TTL,
    });
    if (this.completed.size > 8) this.completed.delete(this.completed.keys().next().value);
    return result;
  }
}
