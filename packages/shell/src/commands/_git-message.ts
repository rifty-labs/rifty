/** git's cleanup of a message no editor has seen. */
export function tidy(message: string): string {
  const lines = message.split('\n').map((line) => line.replace(/[ \t\r\v\f]+$/, ''));
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}
