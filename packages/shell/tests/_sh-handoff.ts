import type { MemoryFsSync } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { createShellChildCommands, execTarget } from '../src/child-commands.ts';
import { runScriptFile } from '../src/script-execution.ts';

type Reading = readonly [status: number | null, stdout: string, stderr: string];
interface Writer {
  write(data: string | Uint8Array): void;
  text(): string;
}
type At = { readonly cwd: string; readonly env: Readonly<Record<string, string>> };

/**
 * rifty's run of `./test.sh` (or `start.file`), each `exec` taken as the Worker takes it (node-entry-sh.ts,
 * `execTarget`, no second search): a sh file stays rifty's shell, `node` runs as `node` runs it.
 */
export async function handedOff(
  fs: MemoryFsSync,
  start: At & {
    readonly file?: string;
    readonly args: readonly string[];
    readonly stdout: Writer;
    readonly stderr: Writer;
  },
  node: (argv: readonly string[], at: At) => Reading,
): Promise<Reading> {
  const { stdout, stderr } = start;
  const commands = createShellChildCommands({ fileSystem: () => linkView(fs) });
  let [file, argv, at]: [string, readonly string[], At] = [
    start.file ?? './test.sh',
    start.args,
    start,
  ];
  for (;;) {
    const end = await runScriptFile(file, argv, { ...at, fileSystem: fs, stdout, stderr });
    if (end.kind === 'exit') return [end.code, stdout.text(), stderr.text()];
    at = { cwd: end.cwd, env: { ...end.env } };
    const found = execTarget(end, (f, a, argv0) =>
      commands.lookup(f, a, { ...at, programs: ['node'], argv0 }),
    );
    if (found.kind === 'refusal') throw found.error;
    if (found.kind === 'sh') {
      [file, argv] = [found.argv[0]!, found.argv.slice(1)];
      continue;
    }
    if (found.kind === 'program') {
      const exit = await found.run({
        ...at,
        stdout,
        stderr,
        programs: [],
        spawn: () => Promise.reject(new Error('no child')),
      });
      return [exit.code, stdout.text(), stderr.text()];
    }
    const program = found.kind === 'node' ? found.argv : found.kind === 'machine' ? end.argv : null;
    if (program === null) throw new Error(`handoff: ${JSON.stringify(found)}`);
    const [status, out, err] = node(program, at);
    return [status, stdout.text() + out, stderr.text() + err];
  }
}
