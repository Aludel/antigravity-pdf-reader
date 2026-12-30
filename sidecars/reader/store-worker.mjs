import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clip } from './reader-runtime.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function locatePdfStore() {
  const candidates = [
    join(__dirname, '..', '..', 'server', 'pdf_store.py'), // repo / plugin layout
    join(__dirname, '..', 'pdf_store.py'), // PyPI wheel layout
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(`pdf_store.py not found (checked: ${candidates.join(', ')})`);
}

function locatePython() {
  const envPy = String(process.env.PDF_READER_PYTHON || '').trim();
  if (envPy) {
    if (!envPy.includes('/') && !envPy.includes('\\')) return envPy;
    if (existsSync(envPy)) return envPy;
  }
  const candidates = [
    '/opt/miniconda3/bin/python3',
    join(homedir(), 'miniconda3', 'bin', 'python3'),
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return 'python3';
}

function startStore(notesRoot, runDir) {
  const storeScript = locatePdfStore();
  const pyBin = locatePython();
  return spawn(pyBin, ['-u', storeScript, '--stdio-worker'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PDF_READER_NOTES_DIR: notesRoot,
      PDF_READER_RUN_DIR: runDir,
    },
  });
}

// Each gateway owns its worker processes. Slow saves and serial Vision calls
// must not queue behind, or stall, interactive storage operations.
export function createStoreWorkers({ notesRoot, runDir }) {
  const start = () => startStore(notesRoot, runDir);
  const worker = new StoreWorker(start);
  let visionWorker = null;
  let visionBusy = false;
  let visionIdleTimer = null;
  let exportWorker = null;

  async function runVision(params) {
    // Keep Vision OCR strictly serial off the main storage worker, reusing one warm worker
    // across consecutive page OCR calls and releasing it after 30s idle.
    if (visionBusy) throw new Error('Local OCR is busy. Retry when it finishes.');
    visionBusy = true;
    clearTimeout(visionIdleTimer);
    visionIdleTimer = null;
    if (!visionWorker) visionWorker = new StoreWorker(start);
    try {
      return await visionWorker.call('book_index', params, null);
    } finally {
      visionBusy = false;
      visionIdleTimer = setTimeout(() => {
        if (!visionBusy && visionWorker) {
          visionWorker.shutdown();
          visionWorker = null;
        }
      }, 30000);
      visionIdleTimer.unref?.();
    }
  }

  async function exportPdf(params) {
    if (exportWorker) throw new Error('Another PDF export is running.');
    // A stalled save must never block the storage queue or a subsequent export.
    const isolated = exportWorker = new StoreWorker(start);
    try {
      return await isolated.call('export_annotated_pdf', { ...params, deadline_ms: Date.now() + 90000 }, 90000);
    } finally {
      isolated.shutdown();
      exportWorker = null;
    }
  }

  function shutdown() {
    clearTimeout(visionIdleTimer);
    exportWorker?.shutdown();
    visionWorker?.shutdown();
    worker.shutdown();
  }

  return { worker, runVision, exportPdf, shutdown };
}

// One lazy JSON Lines connection, restarted only for a subsequent call.
export class StoreWorker {
  constructor(start) {
    this.start = start;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closing = false;
  }

  ensureStarted() {
    if (this.child && this.child.exitCode === null && !this.child.killed && this.child.stdin?.writable) {
      return this.child;
    }
    const child = this.start();
    this.child = child;
    let buf = '';

    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          console.error('[pdf-reader][py-store] non-JSON stdout:', clip(line, 300));
          continue;
        }
        const entry = this.pending.get(msg?.id);
        if (entry?.child !== child) continue;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(String(msg.error || 'Storage RPC failed')));
      }
    });

    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) console.error('[pdf-reader][py-store]', clip(text, 800));
    });

    const onDown = (reason) => {
      if (this.child === child) this.child = null;
      for (const [id, entry] of this.pending) {
        if (entry.child !== child) continue;
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };

    // A broken pipe is reported asynchronously on stdin, not by throwing
    // from write(). Fail these calls; a later explicit request can start a
    // new worker, but replaying a mutation could duplicate an unknown outcome.
    child.stdin.on('error', (err) => {
      onDown(`Python store worker input failed: ${err.message}`);
      if (child.exitCode === null && !child.killed) child.kill();
    });
    child.on('error', (err) => onDown(`Python store worker failed: ${err.message}`));
    child.on('exit', (code, signal) => {
      onDown(`Python store worker exited (code=${code}, signal=${signal})`);
    });
    return child;
  }

  call(method, params = {}, timeoutMs = 30000) {
    if (this.closing) return Promise.reject(new Error('Gateway is shutting down'));
    let child;
    try {
      child = this.ensureStarted();
    } catch (err) {
      return Promise.reject(err);
    }
    const id = this.nextId++;
    const payload = `${JSON.stringify({ id, method, params })}\n`;
    return new Promise((resolveCall, rejectCall) => {
      const timer = timeoutMs === null ? null : setTimeout(() => {
        this.pending.delete(id);
        rejectCall(new Error(`Storage RPC timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { child, resolve: resolveCall, reject: rejectCall, timer });
      try {
        child.stdin.write(payload, 'utf-8');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectCall(new Error(`Failed to write to store worker: ${err.message}`));
      }
    });
  }

  shutdown() {
    this.closing = true;
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && !child.killed) {
      try { child.stdin?.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
    }
  }
}
