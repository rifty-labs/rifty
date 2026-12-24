/** npm's `--ignore-scripts`, anywhere before `--`; a following `true`/`false` is its value. */
export function takeIgnoreScripts(args: readonly string[]): {
  readonly ignoreScripts: boolean;
  readonly rest: readonly string[];
} {
  let ignoreScripts = false;
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') return { ignoreScripts, rest: [...rest, ...args.slice(index)] };
    const flag = /^--(no-)?ignore-scripts(?:=(true|false))?$/.exec(arg);
    if (!flag) {
      rest.push(arg);
      continue;
    }
    let value = flag[2];
    const next = args[index + 1];
    if (value === undefined && (next === 'true' || next === 'false')) {
      value = next;
      index += 1;
    }
    ignoreScripts = (value !== 'false') !== (flag[1] !== undefined);
  }
  return { ignoreScripts, rest };
}
