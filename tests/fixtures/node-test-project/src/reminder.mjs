/** Calls `send(text)` after `ms`; `{ cancel }`. */
export function remind(text, ms, send) {
  const due = Date.now() + ms;
  const timer = setTimeout(() => send(text, Date.now() - due), ms);
  return { cancel: () => clearTimeout(timer) };
}
