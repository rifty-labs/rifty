/** Whether these `git tag` arguments create or delete a tag; false for a list and a refusal. */
export function tagMayWrite(args: string[]): boolean {
  let annotated = false;
  let deleteMode = false;
  let message: string | undefined;
  const positionals: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const token = args[i] as string;
    if (token === '-a' || token === '--annotate' || token === '-f' || token === '--force') {
      if (token === '-a' || token === '--annotate') annotated = true;
    } else if (token === '-d' || token === '--delete') {
      deleteMode = true;
    } else if (token === '-m' || token === '--message') {
      const next = args[++i];
      if (next === undefined) return false;
      annotated = true;
      message = next;
    } else if (token.startsWith('-m')) {
      annotated = true;
      message = token.slice(2);
    } else if (token.startsWith('-')) {
      return false;
    } else {
      positionals.push(token);
    }
  }
  if (deleteMode) return positionals.length > 0;
  return positionals.length > 0 && positionals.length <= 2 && (!annotated || message !== undefined);
}
