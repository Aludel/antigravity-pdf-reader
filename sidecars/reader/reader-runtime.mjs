// On-disk protocol shared with the Python reader and the standalone gateway.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const READER_PROTOCOL = 4;

const pad = (n) => String(n).padStart(2, '0');

export function localISO(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return fallback;
  }
}

export function writeBufferAtomic(path, buf) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, path);
}

export function writeJsonAtomic(path, obj) {
  writeBufferAtomic(path, Buffer.from(`${JSON.stringify(obj, null, 2)}\n`, 'utf-8'));
}

export function clip(s, n) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

export function safeUnlink(path) {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {}
}
