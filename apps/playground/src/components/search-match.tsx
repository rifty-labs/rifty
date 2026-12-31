import { For } from 'solid-js';

/** Inline runs preserve original spelling, including repeated literal matches. */
export function searchMatch(text: string, query?: string) {
  const term = query?.trim();
  if (!term || !text.toLowerCase().includes(term.toLowerCase())) return text;
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const runs = text.split(new RegExp(`(${literal})`, 'iu'));
  return <For each={runs}>{(run, index) => (index() % 2 ? <mark>{run}</mark> : run)}</For>;
}
