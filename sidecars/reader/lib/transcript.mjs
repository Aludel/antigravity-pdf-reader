/**
 * Finds the agent's answer to a question sent from the reader pane.
 *
 * The pane sends `<PDF_READER_REQUEST id="qa_...">` into the conversation; the
 * host logs it as a SYSTEM_MESSAGE in
 *   <app data>/brain/<cid>/.system_generated/logs/transcript.jsonl
 * followed by the agent's PLANNER_RESPONSE steps. The turn is over when a planner
 * step has no tool calls, or when the next user request starts.
 */

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const APP_DATA = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
export const BRAIN_ROOT = join(APP_DATA, 'brain');
const CID_RE = /^[A-Za-z0-9_-]{6,80}$/;

const cache = new Map(); // cid -> { sig, rows }

function logsDir(cid) {
  return join(BRAIN_ROOT, cid, '.system_generated', 'logs');
}

function loadRows(cid) {
  const path = join(logsDir(cid), 'transcript.jsonl');
  let st;
  try {
    st = statSync(path);
  } catch {
    return null;
  }
  const sig = `${st.size}:${st.mtimeMs}`;
  const hit = cache.get(cid);
  if (hit && hit.sig === sig) return hit.rows;
  const rows = [];
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    if (!line.trim()) {
      rows.push(null);
      continue;
    }
    try {
      rows.push(JSON.parse(line));
    } catch {
      rows.push(null);
    }
  }
  cache.set(cid, { sig, rows });
  if (cache.size > 12) cache.delete(cache.keys().next().value);
  return rows;
}

const fullCache = new Map(); // cid -> { sig, lines } of transcript_full.jsonl

function fullLines(cid) {
  const path = join(logsDir(cid), 'transcript_full.jsonl');
  let st;
  try {
    st = statSync(path);
  } catch {
    return [];
  }
  const sig = `${st.size}:${st.mtimeMs}`;
  const hit = fullCache.get(cid);
  if (hit && hit.sig === sig) return hit.lines;
  const lines = readFileSync(path, 'utf-8').split('\n');
  fullCache.set(cid, { sig, lines });
  if (fullCache.size > 4) fullCache.delete(fullCache.keys().next().value);
  return lines;
}

function fullField(cid, index, row, fields) {
  for (const f of fields) {
    if (row[f]) return String(row[f]);
  }
  if (!Array.isArray(row.truncated_fields) || !row.truncated_fields.some((f) => fields.includes(f))) return '';
  try {
    const line = fullLines(cid)[index];
    const full = line ? JSON.parse(line) : null;
    for (const f of fields) {
      if (full && full[f]) return String(full[f]);
    }
  } catch {}
  return '';
}

const USER_TURN_RE = /<USER_REQUEST>|<USER_SIDECAR_REQUEST>|<PDF_READER_REQUEST/;

/**
 * @returns {{status: 'missing'|'waiting'|'working'|'done', answer?: string}}
 *   missing: no transcript or the request is not logged yet
 */
export function findAnswer(cid, requestId) {
  if (!CID_RE.test(String(cid || ''))) return { status: 'missing' };
  const rows = loadRows(cid);
  if (!rows) return { status: 'missing' };
  const needle = `id="${requestId}"`;
  let start = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const r = rows[i];
    if (!r || (r.type !== 'SYSTEM_MESSAGE' && r.type !== 'USER_INPUT')) continue;
    if (fullField(cid, i, r, ['content']).includes(needle)) {
      start = i;
      break;
    }
  }
  if (start < 0) return { status: 'missing' };

  let lastText = '';
  let lastPlannerHasTools = null;
  let lastPlannerDone = false;
  let ended = false;
  for (let i = start + 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r) continue;
    if (r.type === 'USER_INPUT' && (!r.source || r.source === 'USER_EXPLICIT')) {
      ended = true;
      break;
    }
    if (r.type === 'SYSTEM_MESSAGE' && USER_TURN_RE.test(fullField(cid, i, r, ['content']))) {
      ended = true;
      break;
    }
    if (r.type === 'PLANNER_RESPONSE') {
      const text = fullField(cid, i, r, ['content', 'response', 'text']).trim();
      if (text) lastText = text;
      lastPlannerHasTools = Array.isArray(r.tool_calls) && r.tool_calls.length > 0;
      lastPlannerDone = !r.status || r.status === 'DONE';
    }
  }
  if (ended || (lastPlannerHasTools === false && lastPlannerDone)) {
    return { status: 'done', answer: lastText };
  }
  return { status: lastPlannerHasTools === null ? 'waiting' : 'working' };
}
