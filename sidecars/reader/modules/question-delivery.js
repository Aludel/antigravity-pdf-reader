/* Keep the reviewed conversation and transport together across async requests. */
export function currentChat() {
  const sidecar = window.sidecar;
  const agent = sidecar?.agent;
  const id = typeof sidecar?.conversationId === 'string' ? sidecar.conversationId.trim() : '';
  return id && typeof agent?.sendMessage === 'function' ? { id, agent, send: agent.sendMessage } : null;
}

export function chatIsCurrent(target) {
  const chat = currentChat();
  return (!chat && !target) || Boolean(chat && target && chat.id === target.id
    && chat.agent === target.agent && chat.send === target.send);
}

export async function sendQuestionToChat(chat, text, timeout = 15000) {
  // A host can leave its acknowledgement pending indefinitely. Timeout is
  // uncertainty, not cancellation or permission to send a second message.
  let timer;
  try {
    const sent = Promise.resolve(chat.send.call(chat.agent, text, chat.id)).then(() => true, () => false);
    return await Promise.race([sent, new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout); })]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function questionEnter(event, composing = false) {
  return event.key === 'Enter' && !composing && !event.isComposing && event.keyCode !== 229 && !event.repeat;
}

export function confirmQuestionDelivery({ title, target, warning, confirm, cancel }) {
  const dialog = document.getElementById('handoff-review');
  if (document.querySelector('dialog:modal')) return Promise.resolve(false);
  for (const [id, text] of Object.entries({ title, target, warning, confirm, cancel })) {
    document.getElementById('handoff-' + id).textContent = text;
  }
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}
