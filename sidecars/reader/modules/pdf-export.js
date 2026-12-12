import { tr } from './state.js';

const byId = id => document.getElementById(id);

// Ask on every export. Never reuse one book's sharing choices for another book.
export function choosePdfExport(name) {
  const dialog = byId('pdf-export');
  if (dialog.open) return null;
  byId('pdf-export-title').textContent = tr('Export a PDF copy', '导出 PDF 副本');
  byId('pdf-export-name').textContent = name;
  const fields = [
    ['include_ai', tr('AI annotations, agent items and saved Q&A', 'AI 批注、智能体标记和已保存的问答')],
    ['include_highlights', tr('Highlighter strokes', '荧光笔高亮')],
    ['include_annotations', tr('Area boxes and highlight comments', '区域框和高亮批注文字')],
    ['include_page_notes', tr('Page notes', '逐页笔记')],
    ['include_book_notes', tr('Book notes and Markdown attachment', '整书笔记和 Markdown 附件')],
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
    input.checked = key !== 'include_summary' && key !== 'include_knowledge';
    label.append(input, title);
    list.append(label);
    return input;
  });
  const presets = byId('pdf-export-presets');
  presets.replaceChildren();
  for (const [id, title, select] of [
    ['all', tr('Select all', '全部选择'), () => true],
    ['marks', tr('My highlights only', '仅个人高亮'), key => key === 'include_highlights'],
    ['none', tr('Clear all', '全部取消'), () => false],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.preset = id;
    button.textContent = title;
    button.onclick = () => { for (const input of inputs) input.checked = select(input.name); };
    presets.append(button);
  }
  byId('pdf-export-help').textContent = tr(
    'Book notes use the saved draft when available. Existing PDF annotations and attachments remain even if you clear all. The original stays unchanged.',
    '整书笔记优先使用已保存的草稿。即使全部取消，副本仍会保留原 PDF 自带的批注和附件。原件不变。');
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
  const parts = [];
  if (result.skipped_items) {
    const pages = result.skipped_pages.slice(0, 8).join(', ') + (result.skipped_pages.length > 8 ? '…' : '');
    parts.push(tr(`Skipped ${result.skipped_items} items on missing pages ${pages}`,
      `已跳过 ${result.skipped_items} 条越界批注（页码 ${pages}）`));
  }
  if (result.appendix_pages) {
    parts.push(tr(`Appendix pages: ${result.appendix_pages}`, `附录 ${result.appendix_pages} 页`));
  }
  if (options.include_book_notes && !result.book_pages) parts.push(tr('No book notes', '整书笔记为空'));
  if (options.include_summary && !result.summary_pages) parts.push(tr('No annotations to summarize', '无批注可汇总'));
  if (options.include_knowledge && !result.knowledge_pages) parts.push(tr('No saved cards', '没有已保存的卡片'));
  return parts.length ? ' · ' + parts.join(' · ') : '';
}
