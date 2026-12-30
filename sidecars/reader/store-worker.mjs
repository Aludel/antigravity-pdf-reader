// One lazy JSON Lines connection. The gateway supplies the child launcher,
// including its interpreter, storage locations and runtime scope.
function clipLog(text, limit) {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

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
          console.error('[pdf-reader][py-store] non-JSON stdout:', clipLog(line, 300));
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
      if (text) console.error('[pdf-reader][py-store]', clipLog(text, 800));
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
