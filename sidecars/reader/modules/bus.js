/*
 * Lightweight event bus for M1 modular UI.
 * Zero external dependencies so it sits at the root of the topological DAG.
 */

const target = new EventTarget();

export function on(type, handler) {
  const listener = (ev) => handler(ev.detail, ev);
  target.addEventListener(type, listener);
  return () => target.removeEventListener(type, listener);
}

export function once(type, handler) {
  const listener = (ev) => handler(ev.detail, ev);
  target.addEventListener(type, listener, { once: true });
  return () => target.removeEventListener(type, listener);
}

export function emit(type, detail = {}) {
  target.dispatchEvent(new CustomEvent(type, { detail }));
}

export default { on, once, emit };
