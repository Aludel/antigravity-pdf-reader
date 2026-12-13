/*
 * M1 modular UI entry point.
 * Connects `app.js` bridge events to Capture Tray, AI Annotation controller,
 * and exposes offline KaTeX + dual-mode editor helpers on `window.__pdfReaderM1`.
 */

import { emit } from './bus.js';
import { M1State, setDoc, setPage, setLang, setTray, setActiveTasks, tr } from './state.js';
import { renderMdMath, renderMdMathInto, mountDualModeEditor } from './md-math.js';
import { createAgentBeacon, resolveAgentBrand } from './agent-beacon.js';
import { choosePdfExport, pdfExportInfo } from './pdf-export.js';
import { pdfPageGroups } from './page-groups.js';
import { initTray, refreshTray, addToTray, renderChatAction } from './tray.js';
import { initAiAnnot, syncActiveTasksFromPoll } from './ai-annot.js';
import { initQuestion, openAnnotationQuestion, renderQuestionDestination } from './question.js';
import {
  initNotesSplit,
  flushNotes,
  openNotesSplit,
  closeNotesSplit,
  isNotesSplitOpen,
  onItemsChanged,
  onMdSigChanged,
} from './notes-split.js';

let knowledge;
let openRequest = 0;
const cancelKnowledgeOpen = () => { openRequest++; };

async function openKnowledge(initialize = false) {
  const bridge = window.__pdfReaderBridge;
  const otherwiseBusy = () => document.querySelector('dialog:modal, .modal:not(.hidden)');
  if (bridge?.knowledgeEnabled === false || bridge?.settingsOpen || otherwiseBusy()) return;
  const doc = bridge?.doc;
  if (!doc?.fp) return bridge?.toast(tr('Open a PDF first', '请先打开 PDF'));
  if (knowledge) return knowledge.openKnowledge(initialize);

  const turn = ++openRequest;
  try {
    knowledge = await window.__pdfReaderLoadKnowledge();
  } catch (error) {
    if (turn !== openRequest) return;
    globalThis.__pdfReaderReport?.('error', 'knowledge: ' + error.message, error.stack);
    return bridge.toast(tr('Could not load the knowledge map. Try opening it again.', '无法加载知识导图，请重新打开。'));
  }
  if (turn === openRequest && bridge.knowledgeEnabled && !bridge.settingsOpen && !otherwiseBusy()
      && bridge.doc?.id === doc.id && bridge.doc?.fp === doc.fp) return knowledge.openKnowledge(initialize);
}

function handlePollUpdate(payload, mirrorChanged = false) {
  if (!payload || typeof payload !== 'object') return;
  const prevMdSig = M1State.mdSig;
  const prevDraftSig = M1State.draftSig;
  if (payload.draftSig !== undefined) M1State.draftSig = payload.draftSig;
  if (payload.mdSig !== undefined) {
    M1State.mdSig = String(payload.mdSig || '0:0');
    if (M1State.doc && (mirrorChanged || prevMdSig !== M1State.mdSig || prevDraftSig !== M1State.draftSig)) {
      onMdSigChanged(M1State.mdSig);
    }
  }
  if (Array.isArray(payload.tray)) {
    setTray(payload.tray, payload.traySig || M1State.traySig);
  } else if (payload.traySig !== undefined && payload.traySig !== M1State.traySig && M1State.doc) {
    refreshTray(M1State.doc.id);
  }
  if (Array.isArray(payload.activeTasks)) {
    setActiveTasks(payload.activeTasks);
    syncActiveTasksFromPoll(payload.activeTasks);
  }
}

export function initM1() {
  initTray();
  initAiAnnot();
  initQuestion();
  initNotesSplit();

  const bridge = window.__pdfReaderBridge;
  if (bridge) {
    if (bridge.lang) setLang(bridge.lang);
    if (bridge.doc) setDoc(bridge.doc);
    if (bridge.page) setPage(bridge.page);
  }

  window.__pdfReaderM1 = {
    state: M1State,
    renderMdMath,
    renderMdMathInto,
    mountDualModeEditor,
    createAgentBeacon,
    resolveAgentBrand,
    addToTray,
    openAnnotationQuestion,
    refreshQuestionDestinations() {
      renderChatAction();
      renderQuestionDestination();
    },
    openNotesSplit,
    openKnowledge,
    pdfPageGroups,
    closeKnowledge() { cancelKnowledgeOpen(); knowledge?.closeKnowledge(); },
    cancelKnowledgeOpen,
    cancelKnowledgeInteraction: () => knowledge?.cancelKnowledgeInteraction() || false,
    focusKnowledgeSearch: () => knowledge?.focusKnowledgeSearch() || false,
    isKnowledgeOpen: () => knowledge?.isKnowledgeOpen() || false,
    knowledgeInUse: () => Boolean(knowledge?.isKnowledgeOpen() || knowledge?.isBookIndexRunning()),
    relayoutSidebars() {
      emit('layout:sidebars');
    },
    choosePdfExport,
    pdfExportInfo,
    reviewNotes() {
      openNotesSplit('book');
      emit('notes:review');
    },
    closeNotesSplit,
    isNotesSplitOpen,
    flushNotes,
    onItemsChanged,
    onDocOpened(doc) {
      setDoc(doc);
      setPage(window.__pdfReaderBridge?.page || 1);
    },
    onPageChanged(page) {
      setPage(page);
    },
    onLangChanged(lang) {
      setLang(lang);
    },
    onDocMetaChanged() {
      emit('doc:meta');
    },
    onPollUpdate: handlePollUpdate,
    getPollParams() {
      return { traySig: M1State.traySig };
    },
    getStateParams() {
      return { tray_prompt: M1State.trayPrompt };
    },
  };
}

initM1();
