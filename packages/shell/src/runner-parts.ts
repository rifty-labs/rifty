/** Compound commands a runner leaves to a function: `case … esac`, a write of an array. */
import type { Expansion, Reading } from './expansion.ts';
import type { Fds } from './fds.ts';
import type { Command, Program, Word } from './script-tree.ts';
import { type State, Unassignable } from './shell-state.ts';
import type { ProcessExit } from './types.ts';
import { type Xtrace, quoteAssignment } from './xtrace.ts';

interface Runs {
  readonly bash: boolean;
  report(fds: Fds, at: number, message: string): void;
  readonly expansion: Expansion;
  readonly xtrace: Xtrace;
  list(program: Program, state: State, fds: Fds, main: boolean): Promise<void>;
}

export async function runCase(
  runner: Runs,
  command: Extract<Command, { kind: 'case' }>,
  state: State,
  fds: Fds,
  main: boolean,
): Promise<void> {
  const { expansion, xtrace } = runner;
  const at = command.subject.at;
  if (runner.bash) await xtrace.line(`case ${command.subject.raw} in`, { state, fds, at });
  const subject = await expansion.text(command.subject, { state, fds, at, track: { status: 0 } });
  const matched = async (patterns: readonly Word[]): Promise<boolean> => {
    for (const pattern of patterns)
      if (await expansion.matches(subject, pattern, { state, fds, at: pattern.at })) return true;
    return false;
  };
  // Of the last body run; `$?` in a pattern or a body is the last command's.
  let result: ProcessExit = { code: 0, signal: null };
  let falls = false;
  for (const { patterns, body, end } of command.arms) {
    if (!falls && !(await matched(patterns))) continue;
    await runner.list(body, state, fds, main);
    result = body.length > 0 ? state.exit : { code: 0, signal: null };
    if (end === ';;') break;
    falls = end === ';&';
  }
  state.exit = result;
}

/**
 * `a=(…)`, `a[i]=x` and their `+=`, read in `from` and written to `scope`; `command`'s own too.
 * The name a command's own `a=(…)` gave, the text `(…)`, as bash.
 */
export async function assignArray(
  runner: Runs,
  word: Word,
  command: string | undefined,
  scope: State,
  from: Reading,
): Promise<string | undefined> {
  const { expansion, xtrace } = runner;
  const told = word.raw.slice(0, word.raw.search(/\+?=/u));
  const key = /^\w+/u.exec(word.raw)![0];
  if (command === undefined) from.state.checkArray(key);
  const { state } = from;
  // bash shows `a=(…)` with its words spaced once.
  const spelled =
    word.elements &&
    `${told}${word.raw[told.length] === '+' ? '+' : ''}=(${word.elements.map((e) => e.raw).join(' ')})`;
  if (spelled && state.xtrace && (command === undefined || key !== told))
    await xtrace.line(spelled, from);
  if (word.elements && key !== told)
    throw new Unassignable(`${told}: cannot assign list to array member`);
  // A command's own element bash tells of and drops.
  if (command !== undefined && !word.elements) {
    runner.report(from.fds, from.at, `\`${told}': not a valid identifier`);
    return undefined;
  }
  if (command !== undefined) {
    const texts = [];
    for (const each of word.elements!)
      texts.push(await expansion.text(each, { ...from, state: scope }));
    scope.plain(key);
    scope.exported.add(key);
    const text = `(${texts.join(' ')})`;
    if (state.xtrace) await xtrace.line(quoteAssignment(key, text), from);
    scope.set(key, text);
    return key;
  }
  const trace = (left: string, text: string) => xtrace.line(quoteAssignment(left, text), from);
  const read = expansion.arrayValue(word, from, state.xtrace ? trace : undefined);
  const values = read instanceof Promise ? await read : read;
  state.setArray(key, values, !word.elements || word.raw.startsWith(`${key}+=`));
  return undefined;
}
