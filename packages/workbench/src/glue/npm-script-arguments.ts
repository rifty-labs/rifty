export function appendScriptArguments(command: string, args: readonly string[]): string {
  if (args.length === 0) return command;
  return `${command} ${args.map((word) => quoteShellWord(word)).join(' ')}`;
}

export function quoteShellWord(value: string, always = false): string {
  if (!always && /^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}
