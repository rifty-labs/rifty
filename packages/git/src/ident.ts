/** A name or an address no commit can hold, in git's words. */
export class IdentError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'IdentError';
  }
}

/** git drops `<`, `>` and line ends; blanks, quotes, `,`, `:`, `;` and `\` only at the ends. */
function clean(text: string): string {
  const ENDS = '[\\0- "\',:;\\\\]+';
  return text.replace(/[<>\n]/g, '').replace(new RegExp(`^${ENDS}|${ENDS}$`, 'g'), '');
}

/** Who a commit or a tag is by, as git writes it. */
export function cleanIdent(who: { name: string; email: string }): { name: string; email: string } {
  const [name, email] = [clean(who.name), clean(who.email)];
  if (who.name === '') throw new IdentError(`empty ident name (for <${email}>) not allowed`);
  if (name === '') throw new IdentError(`name consists only of disallowed characters: ${who.name}`);
  return { name, email };
}
