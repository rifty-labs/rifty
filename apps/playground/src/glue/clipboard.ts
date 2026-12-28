/** Clipboard write with the legacy command as the fallback (denied permission / no API). */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* fall through to execCommand */
  }
  const doc = globalThis.document;
  if (!doc) return false;
  // Through the event, not a selected textarea: taking the focus ends whatever is being typed.
  let ok = false;
  const onCopy = (e: ClipboardEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData?.setData('text/plain', text);
    ok = e.clipboardData !== null;
  };
  doc.addEventListener('copy', onCopy, true);
  try {
    return doc.execCommand('copy') && ok;
  } catch {
    return false;
  } finally {
    doc.removeEventListener('copy', onCopy, true);
  }
}
