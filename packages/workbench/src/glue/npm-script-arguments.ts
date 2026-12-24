/** npm keeps the flags before `--`; the script gets the other words, and all after it. */
export function scriptWords(words: readonly string[]): { flags: string[]; operands: string[] } {
  const end = words.includes('--') ? words.indexOf('--') : words.length;
  const isFlag = (word: string) => word.startsWith('-') && word !== '-';
  const own = words.slice(0, end);
  return {
    flags: own.filter(isFlag),
    operands: [...own.filter((word) => !isFlag(word)), ...words.slice(end + 1)],
  };
}

export function appendScriptArguments(command: string, args: readonly string[]): string {
  if (args.length === 0) return command;
  return `${command} ${args.map(quoteShellWord).join(' ')}`;
}

function quoteShellWord(value: string): string {
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}
