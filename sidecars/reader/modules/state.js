/*
 * Shared reactive state store for Capture Tray, AI Annotation tasks, and bridge metadata.
 */

import { emit } from './bus.js';

export const M1State = {
  doc: null,
  page: 1,
  lang: 'en',
  trayItems: [],
  traySig: '0:0',
  trayPrompt: '',
  aiConfig: {
    directAvailable: false,
    provider: null,
    recipient: null,
    model: null,
    endpointId: null,
    endpointLabel: null,
    hostAgent: null,
    maxImages: 8,
  },
  activeTask: null,
  activeTasks: [],
  mdSig: '0:0',
  draftSig: '0:0',
};

export function setDoc(doc) {
  const prevId = M1State.doc ? M1State.doc.id : '';
  const nextId = doc ? doc.id : '';
  const changed = prevId !== nextId || M1State.doc?.fp !== doc?.fp;
  M1State.doc = doc || null;
  if (changed) {
    M1State.mdSig = '0:0';
    M1State.draftSig = '0:0';
    M1State.trayItems = [];
    M1State.traySig = '0:0';
    M1State.trayPrompt = '';
    M1State.activeTask = null;
    M1State.activeTasks = [];
  }
  emit('state:doc', { doc: M1State.doc, changed });
}

export function setPage(page) {
  const prev = M1State.page;
  M1State.page = Number(page) || 1;
  emit('state:page', { page: M1State.page, changed: prev !== M1State.page });
}

export function setLang(lang) {
  M1State.lang = lang === 'zh' ? 'zh' : 'en';
  emit('state:lang', { lang: M1State.lang });
}

export function setTray(items, sig) {
  // A previous poll can arrive after a newer response to a tray operation.
  if (M1State.traySig.startsWith('db:') && sig?.startsWith('db:')
      && Number(sig.slice(3)) < Number(M1State.traySig.slice(3))) return false;
  M1State.trayItems = Array.isArray(items) ? items : [];
  if (sig !== undefined) M1State.traySig = String(sig || '0:0');
  emit('state:tray', { items: M1State.trayItems, sig: M1State.traySig });
  return true;
}

export function setTrayPrompt(prompt) {
  M1State.trayPrompt = String(prompt || '');
}

export function setAiConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  M1State.aiConfig = {
    directAvailable: Boolean(cfg.directAvailable && cfg.recipient),
    recipient: cfg.recipient || null,
    provider: cfg.provider || null,
    model: cfg.model || null,
    endpointId: cfg.endpoint_id || null,
    endpointLabel: cfg.endpoint_label || null,
    hostAgent: cfg.hostAgent || null,
    maxImages: Number(cfg.maxImages) || 8,
  };
  emit('state:ai-config', M1State.aiConfig);
}

export function setActiveTask(task) {
  M1State.activeTask = task || null;
  emit('state:active-task', { task: M1State.activeTask });
}

export function setActiveTasks(tasks) {
  M1State.activeTasks = Array.isArray(tasks) ? tasks : [];
  emit('state:active-tasks', { tasks: M1State.activeTasks });
}

export function tr(en, zh) {
  return M1State.lang === 'zh' ? zh : en;
}
