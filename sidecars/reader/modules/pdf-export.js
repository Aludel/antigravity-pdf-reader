import { tr } from './state.js';

const byId = id => document.getElementById(id);

// Ask on every export. Never reuse one book's sharing choices for another book.
export function choosePdfExport(name) {
  const dialog = byId('pdf-export');
  if (dialog.open || document.querySelector('dialog:modal')) return null;
  byId('pdf-export-title').textContent = tr('Export a PDF copy', '导出 PDF 副本');
  byId('pdf-export-name').textContent = name;
  const items = window.__pdfReaderBridge?.items || [];
  const counts = {
    include_ai: items.filter(it => it.kind === 'ai_note' || it.kind === 'qa' || it.author === 'agent').length,
    include_highlights: items.filter(it => it.kind === 'highlight').length,
    include_annotations: items.filter(it => it.kind === 'area' || (it.kind === 'highlight' && String(it.comment || '').trim())).length,
    include_page_notes: items.filter(it => it.kind === 'note').length,
  };
  const fields = [
    ['include_ai', tr('AI annotations, agent items and saved Q&A', 'AI 批注、智能体标记和历史问答')],
    ['include_highlights', tr('Highlighter strokes', '荧光笔高亮')],
    ['include_annotations', tr('Area boxes and highlight comments', '区域框和高亮批注文字')],
    ['include_page_notes', tr('Page notes', '页笔记')],
    ['include_book_notes', tr('Book notes and Markdown attachment', '全书笔记与 Markdown 附件')],
    ['include_summary', tr('Printable summary of selected annotations', '已选批注汇总（可打印）')],
    ['include_knowledge', tr('Knowledge cards, relationships and supplements', '知识卡片、关系和书外补充')],
  ];
  const list = byId('pdf-export-fields');
  list.replaceChildren();
  const inputs = fields.map(([key, title]) => {
    if (key === 'include_ai' || key === 'include_book_notes') {
      const heading = document.createElement('h3');
      heading.textContent = key === 'include_ai' ? tr('On original pages', '原页标记') : tr('Appendices', '文末附录');
      list.append(heading);
    }
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = key;
    input.checked = key !== 'include_knowledge';
    const textSpan = document.createElement('span');
    textSpan.className = 'pdf-export-field-text';
    textSpan.textContent = title;
    label.append(input, textSpan);
    if (counts[key] > 0) {
      const badge = document.createElement('span');
      badge.className = 'pdf-export-count';
      badge.textContent = String(counts[key]);
      label.append(badge);
    }
    list.append(label);
    return input;
  });
  const presets = byId('pdf-export-presets');
  presets.replaceChildren();
  const custom = byId('pdf-export-custom');
  custom.open = false;
  const choices = [
    ['review', tr('Study copy', '复习版'), key => key !== 'include_knowledge',
      tr('AI notes, highlights, comments and page notes on the original pages, plus book notes and a printable summary.',
        '原页保留 AI 批注、荧光笔、区域标记和页笔记；文末附全书笔记和可打印批注汇总。')],
    ['all', tr('With knowledge cards', '含知识卡片'), () => true,
      tr('Study copy plus saved cards, relationships and supplements.', '复习版的全部内容，另附已保存的知识卡片、关系和书外补充。')],
    ['marks', tr('My highlights only', '仅个人高亮'), key => key === 'include_highlights',
      tr('Adds only your highlights, without comments or notes.', '只添加荧光笔高亮标记，不附带批注文字或笔记。')],
  ];
  function describe() {
    const selected = inputs.filter(input => input.checked);
    const match = choices.find(([, , select]) => inputs.every(input => input.checked === select(input.name)));
    for (const button of presets.children) {
      button.setAttribute('aria-pressed', String(button.dataset.preset === match?.[0]));
    }
    byId('pdf-export-selection').textContent = match?.[3] || (selected.length
      ? selected.map(input => input.parentElement.querySelector('.pdf-export-field-text')?.textContent || input.parentElement.textContent).join(' · ')
      : tr('Copy the original without adding reader notes.', '仅复制原件，不添加阅读器内容。'));
    custom.querySelector('summary').textContent = tr('Customize', '自定义内容') + ' · ' + selected.length + '/' + inputs.length;
    const book = inputs.find(input => input.name === 'include_book_notes').checked;
    byId('pdf-export-help').textContent = (book
      ? tr('Book notes include a Markdown attachment. Saved drafts take priority. ', '全书笔记优先使用已保存的草稿，并附 Markdown 原文。')
      : '') + tr('The original stays unchanged. Its existing annotations and attachments remain in the copy.',
        '原件不变，副本保留原有批注和附件。');
  }
  for (const [id, title, select] of choices) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.preset = id;
    button.textContent = title;
    button.onclick = () => {
      for (const input of inputs) input.checked = select(input.name);
      describe();
    };
    presets.append(button);
  }
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.dataset.preset = 'none';
  clear.textContent = tr('Clear all', '全部取消');
  clear.onclick = () => {
    for (const input of inputs) input.checked = false;
    describe();
  };
  list.append(clear);
  list.onchange = describe;
  describe();
  byId('pdf-export-cancel').textContent = tr('Cancel', '取消');
  byId('pdf-export-confirm').textContent = tr('Export copy', '导出副本');
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'confirm'
        ? Object.fromEntries(inputs.map(input => [input.name, input.checked])) : null);
    }, { once: true });
    dialog.showModal();
  });
}

export function pdfExportInfo(result, options) {
  const parts = [tr(`${result.exported_items} items`, `已导出 ${result.exported_items} 条标记与笔记`)];
  if (result.unanchored_highlights) {
    parts.push(tr(
      `Saved ${result.unanchored_highlights} highlights as notes because their exact location was not unique or could not be verified`,
      `有 ${result.unanchored_highlights} 条高亮无法核实唯一位置，已保留为文字批注`
    ));
  }
  if (result.skipped_editions) {
    parts.push(tr('Skipped items from other or unknown editions (' + result.skipped_editions + ')',
      '已跳过 ' + result.skipped_editions + ' 条版本不符或来源不明的批注'));
  }
  if (result.skipped_items) {
    const pages = result.skipped_pages.slice(0, 8).join(', ') + (result.skipped_pages.length > 8 ? '…' : '');
    parts.push(tr(`Skipped ${result.skipped_items} items with no usable page or anchor (p. ${pages})`,
      `已跳过 ${result.skipped_items} 条没有可用页码或定位的批注（页码 ${pages}）`));
  }
  if (result.appendix_pages) {
    parts.push(tr(`Appendix pages: ${result.appendix_pages}`, `附录 ${result.appendix_pages} 页`));
  }
  if (options.include_book_notes && !result.book_pages) parts.push(tr('No book notes', '全书笔记为空'));
  if (options.include_summary && !result.summary_pages) parts.push(tr('No annotations to summarize', '无批注可汇总'));
  if (options.include_knowledge && !result.knowledge_pages) parts.push(tr('No saved cards', '没有已保存的卡片'));
  return parts.length ? ' · ' + parts.join(' · ') : '';
}
