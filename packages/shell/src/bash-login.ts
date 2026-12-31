/** A login bash's file: opened after its profiles, which may move the directory, `PATH` or the file. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { openBashFile } from './bash-program.ts';
import type { RunnerHost } from './builtin.ts';
import { type Fds, writerOf } from './fds.ts';
import type { Program, Source } from './script-tree.ts';
import { Exit, type State } from './shell-state.ts';
import { ScriptSyntaxError } from './word-syntax.ts';

/** bash's account of what is no syntax: where, and its look at the line. */
export function syntaxTold(
  { message, line }: ScriptSyntaxError,
  { text, file }: Source,
  label = file,
): string {
  const where = `${label}: line ${line}: `;
  const near = message.includes(' near ') ? `${where}\`${text.split('\n')[line - 1]}'\n` : '';
  return `${where}${message.replace(/^shell: /u, '')}\n${near}`;
}

/**
 * The file as `bash <file>` would open it now, checked whole. One bash cannot open ends it, EXIT
 * not run; one that is no syntax runs nothing, EXIT does. None to open: `undefined`.
 */
function loginFile(host: RunnerHost, state: State, fds: Fds): [Source, Program] | undefined {
  if (!host.opens) return undefined;
  const told = (text: string) => writerOf(fds, 2).write(text);
  const opened = openBashFile(host.fs, host.opens, state.cwd, state.get('PATH'));
  if ('code' in opened) {
    told(opened.message);
    throw new Exit(opened.code, true, { code: opened.code, signal: null });
  }
  try {
    const { program, warnings } = host.opens.parse(opened);
    for (const warning of warnings) told(`${host.name}: ${warning}\n`);
    return [opened, program];
  } catch (error) {
    if (!(error instanceof ScriptSyntaxError)) throw error;
    told(syntaxTold(error, opened));
    throw new Exit(2);
  }
}

/** `loginFile`; what rifty refuses in it is told as any refusal, once `finish` ran the EXIT set. */
export async function checkedLoginFile(
  host: RunnerHost,
  state: State,
  fds: Fds,
  finish: (run: () => Promise<void>, state: State, fds: Fds, main: boolean) => Promise<void>,
): Promise<[Source, Program] | undefined> {
  try {
    return loginFile(host, state, fds);
  } catch (error) {
    if (error instanceof NotImplementedError)
      await finish(() => Promise.reject(new Exit(1)), state, fds, true).catch((end) => {
        if (!(end instanceof Exit)) throw end;
      });
    throw error;
  }
}
