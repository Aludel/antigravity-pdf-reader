// Private reader routes. An Agent can only stage its response through
// pdf_graph_batch; it never receives the reader operations or a save button.
export function knowledgeLinkRoutes({ api, worker, requireDoc }) {
  api('/api/knowledge/links', async d => {
    if (!['preview', 'start', 'status', 'revoke', 'accept'].includes(d.op)) {
      throw new Error('Use the Agent suggestion workflow or draw a connection manually.');
    }
    const doc = await requireDoc(d.doc);
    return worker.call('agent_links', {
      doc: doc.id, fp: d.fp, op: d.op, node: d.node, revision: d.revision,
      first: d.first, last: d.last, stamp: d.stamp, request: d.request, ids: d.ids,
    });
  });

  api('/api/knowledge/mastery', async d => {
    if (!['read', 'settings', 'handoff', 'cancel', 'apply', 'undo'].includes(d.op) || d.auto_mark) {
      throw new Error('Use an Agent self-check and confirm progress in the reader.');
    }
    const doc = await requireDoc(d.doc);
    return worker.call('knowledge_mastery', {
      doc: doc.id, fp: d.fp, op: d.op, node_id: d.node_id, lang: d.lang,
      enabled: d.enabled, auto_mark: false, attempt: d.attempt, generation: d.generation,
      context: d.context, answer: d.answer, own_answer: d.own_answer, practice: d.practice === true,
    });
  });
}
