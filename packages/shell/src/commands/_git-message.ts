/** git's cleanup of a message no editor has seen. */
export function tidy(message: string): string {
  const lines = message.split('\n').map((line) => line.replace(/[ \t\r]+$/, ''));
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

/** git counts a tidied message of `Signed-off-by: …` lines alone as none. */
export const isEmptyMessage = (tidied: string): boolean =>
  /^(?:Signed-off-by: [^\n]+(?:\n+|$))*$/.test(tidied);
