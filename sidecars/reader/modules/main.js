/*
 * M1 modular UI entry point.
 * Connects `app.js` bridge events to Capture Tray, AI Annotation controller,
 * and exposes offline KaTeX + dual-mode editor helpers on `window.__pdfReaderM1`.
 */

import { emit, on } from './bus.js';
import { M1State, setDoc, setPage, setLang, setActiveTasks, tr } from './state.js';
import { renderMdMath, renderMdMathInto, mountDualModeEditor } from './md-math.js';
import { createAgentBeacon, resolveAgentBrand } from './agent-beacon.js';
import { choosePdfExport, pdfExportInfo } from './pdf-export.js';
import { pdfPageGroups } from './page-groups.js';
import { initTray, refreshTray, addToTray, renderChatAction, getTrayDraftState } from './tray.js';
import { initAiAnnot, syncActiveTasksFromPoll } from './ai-annot.js';
import { initQuestion, openAnnotationQuestion, renderQuestionDestination } from './question.js';
import { chatIsCurrent, currentChat } from './question-delivery.js';
import {
  initNotesSplit,
  flushNotes,
  openNotesSplit,
  closeNotesSplit,
  isNotesSplitOpen,
  onItemsChanged,
  onMdSigChanged,
} from './notes-split.js';

let readerChat;
function initChatLauncher() {
  const launch = document.getElementById('reader-chat-open');
  if (!launch || !window.__pdfReaderLoadChat) return;
  launch.closest('.viewer-shell').classList.toggle('has-host-ask', !window.__PDF_READER_STANDALONE__);
  const refresh = () => {
    const selection = document.getElementById('sel-chat');
    if (selection) {
      selection.hidden = !M1State.doc?.fp;
      selection.querySelector('span').textContent = tr('Chat here', '就地对话');
      selection.title = tr('Chat beside this selection', '在选中文字旁对话');
    }
    if (!readerChat) {
      launch.hidden = !M1State.doc?.fp;
      document.getElementById('reader-chat-label').textContent = tr('Chat', '对话');
    }
  };
  on('state:doc', refresh);
  on('state:lang', refresh);
  refresh();
  launch.onclick = () => void openReaderChat();
}

let chatLoading;
async function openReaderChat(selection) {
  const doc = M1State.doc;
  if (!doc?.fp || !window.__pdfReaderLoadChat || chatLoading) return false;
  const { id, fp } = doc;
  const chat = currentChat(), conversation = window.sidecar?.conversationId;
  const canOpen = () => {
    const bridge = window.__pdfReaderBridge;
    const visible = bridge?.doc;
    // Reopening a book replaces the M1 document. A metadata refresh can
    // replace just the bridge's copy of the same edition.
    return M1State.doc === doc && visible?.fp === fp && visible.id === id
      && window.sidecar?.conversationId === conversation && chatIsCurrent(chat)
      && !bridge.settingsOpen && !document.querySelector('dialog:modal, .modal:not(.hidden)');
  };
  if (!canOpen()) return false;
  if (!readerChat) {
    const launch = document.getElementById('reader-chat-open');
    const select = document.getElementById('sel-chat');
    launch.disabled = select.disabled = true;
    try {
      chatLoading = window.__pdfReaderLoadChat();
      const [module, orca, defaults] = await chatLoading;
      // A settings dialog may now own the default read. Don't supersede it.
      if (!canOpen()) return false;
      // Resolve a cold default before attaching the first selection. Once
      // text is in the composer a late read must not change its destination.
      let initial = null;
      if (selection?.parts?.length && defaults) {
        initial = await defaults.store.read();
        if (!initial || !canOpen()) return false;
      }
      module.initReaderChat(orca, defaults?.store, initial);
      readerChat = module;
    } catch {
      if (canOpen()) window.__pdfReaderBridge?.toast(tr('Could not open chat. Try again.', '无法打开对话，请重试。'));
    } finally {
      chatLoading = null;
      launch.disabled = select.disabled = false;
    }
  }
  if (!readerChat || !canOpen()) return false;
  readerChat.openReaderChat(selection);
  return true;
}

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
  if (M1State.doc?.fp && payload.trayFp === M1State.doc.fp && payload.traySig !== M1State.traySig) {
    refreshTray(M1State.doc);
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
  initChatLauncher();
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
    openReaderChat,
    positionReaderChat: () => readerChat?.schedulePosition(),
    readerChatInUse: () => readerChat?.readerChatInUse() || false,
    refreshQuestionDestinations() {
      readerChat?.syncReaderChat();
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
      return { tray_fp: M1State.doc?.fp };
    },
    getStateParams() {
      return getTrayDraftState();
    },
  };
}

initM1();
