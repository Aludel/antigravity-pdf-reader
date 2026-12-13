/*
 * M1 modular UI entry point.
 * Connects `app.js` bridge events to Capture Tray, AI Annotation controller,
 * and exposes offline KaTeX + dual-mode editor helpers on `window.__pdfReaderM1`.
 */

import { emit } from './bus.js';
import { M1State, setDoc, setPage, setLang, setTray, setActiveTasks } from './state.js';
import { renderMdMath, renderMdMathInto, mountDualModeEditor } from './md-math.js';
import { createAgentBeacon, resolveAgentBrand } from './agent-beacon.js';
import { choosePdfExport, pdfExportInfo } from './pdf-export.js';
import { openKnowledge, closeKnowledge, cancelKnowledgeInteraction, focusKnowledgeSearch, isKnowledgeOpen } from './knowledge.js';
import { initTray, refreshTray, addToTray, renderChatAction } from './tray.js';
import { initAiAnnot, syncActiveTasksFromPoll, prepareAnnotationDocumentChange } from './ai-annot.js';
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
    prepareAnnotationDocumentChange,
    refreshQuestionDestinations() {
      renderChatAction();
      renderQuestionDestination();
    },
    openNotesSplit,
    openKnowledge,
    closeKnowledge,
    cancelKnowledgeInteraction,
    focusKnowledgeSearch,
    isKnowledgeOpen,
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
