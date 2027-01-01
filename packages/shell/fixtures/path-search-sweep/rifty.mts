/**
 * rifty's answer to every row of `cases.mts`, as JSON keyed by row: `tsx rifty.mts <out.json>
 * [checkout]` (default: this checkout). node itself is not run: a node file prints its
 * `console.log` word, as the real side's files do. `README.md`.
 */
import { writeFileSync } from 'node:fs';
import type * as ChildCommands from '../../src/child-commands.ts';
import type { ChildCommandIo, ChildCommandStdio } from '../../src/exec-commands.ts';
import type * as ShellIndex from '../../src/index.ts';
import type { ShellOptions } from '../../src/shell-options.ts';
import type * as Handoff from '../../tests/_sh-handoff.ts';
import { rows } from './cases.mts';

type Found = ChildCommands.ChildCommandFound;
interface Answer {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string;
  threw?: string;
}

const copy = process.argv[3] ?? new URL('../../../..', import.meta.url).pathname;
const at = (path: string) => `${copy.replace(/\/$/u, '')}/${path}`;
const { MemoryFsSync } = await import(at('packages/vfs/src/internal/index.ts'));
const { createShellChildCommands } = (await import(
  at('packages/shell/src/child-commands.ts')
)) as typeof ChildCommands;
const { Shell } = (await import(at('packages/shell/src/index.ts'))) as typeof ShellIndex;
const { shProcess } = (await import(at('packages/shell/tests/_sh-handoff.ts'))) as typeof Handoff;
// The Workbench's npx context, as a file: a shell fixture imports no workbench module.
const { localNpxContext } = (await import(at('packages/workbench/src/glue/npm-npx.ts'))) as {
  localNpxContext: NonNullable<ShellOptions['npxContext']>;
};
const NODE = '/usr/local/bin';
const text = (chunk: string | Uint8Array) => Buffer.from(chunk).toString();

const out: Record<string, Answer> = {};
for (const r of rows()) {
  const fs = new MemoryFsSync();
  for (const [file, entry] of Object.entries(r.tree)) {
    const path = `/work/${file}`;
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    if ('link' in entry) fs.symlinkSync(entry.link, path);
    else fs.writeFileSync(path, new TextEncoder().encode(entry[0]), entry[1]);
  }
  /** A node file's output: the word its `console.log` prints, found from the cwd. */
  const nodeOut = (path: string, cwd: string) => {
    try {
      const file = path.startsWith('/') ? path : `${cwd}/${path}`;
      const source = new TextDecoder().decode(fs.readFileBytesSync(file));
      return `${/console\.log\("(\w+)"\)/u.exec(source)?.[1] ?? `<node ${path}>`}\n`;
    } catch {
      return `<node ${path}>\n`;
    }
  };
  const env = Object.fromEntries(
    Object.entries(r.env).map(([key, value]) => [key, value.replaceAll('@NODE@', NODE)]),
  );
  const back = (s: string) => s.replaceAll(NODE, '@NODE@');
  try {
    if (r.via === 'child') {
      const where = { cwd: r.cwd, env, programs: ['node'] };
      const got = { stdout: '', stderr: '' };
      const start = async (found: Found, stdio: ChildCommandStdio) => {
        if (found.kind === 'node') {
          stdio.stdout.write(Buffer.from(nodeOut(found.argv[0]!, stdio.cwd)));
          return { code: 0, signal: null };
        }
        if (found.kind !== 'program' && found.kind !== 'sh') throw new Error(`kind ${found.kind}`);
        const io: ChildCommandIo = {
          ...stdio,
          programs: ['node'],
          spawn: (_name, _args, child, its) => start(child, its),
        };
        return found.run(io);
      };
      const commands = createShellChildCommands({ fileSystem: () => fs });
      const found = commands.lookup(r.argv[0]!, r.argv.slice(1), where);
      if (found.kind === 'error') out[r.key] = { error: found.code };
      else if (found.kind === 'refusal')
        out[r.key] = { status: 1, stdout: '', stderr: `REFUSED ${found.error.message}` };
      else {
        const into = (name: keyof typeof got) => ({
          write: (chunk: string | Uint8Array) => {
            got[name] += text(chunk);
          },
        });
        const exit = await start(found, {
          ...where,
          stdout: into('stdout'),
          stderr: into('stderr'),
        });
        out[r.key] = { status: exit.code, stdout: back(got.stdout), stderr: back(got.stderr) };
      }
      continue;
    }
    const script = r.via === 'npm run';
    // npm puts the script's `.bin` directories first; the terminal's upward `.bin` is its own.
    const shellEnv = script
      ? { ...env, PATH: `/work/w/node_modules/.bin:/work/node_modules/.bin:${env.PATH}` }
      : r.via === 'terminal' && r.cwd === '/work/w'
        ? { ...env, PATH: `${NODE}:/usr/bin:/bin` }
        : env;
    const shell = new Shell({
      cwd: r.cwd,
      shName: script ? 'sh' : undefined,
      ...(r.via === 'binSh' && { binSh: true }),
      fileSystem: fs,
      npxContext: localNpxContext,
      env: shellEnv,
      execBin: async (path, _args, ctx) => {
        ctx.stdout.write(nodeOut(path, ctx.cwd));
        return 0;
      },
      execSh: async (zero, args, ctx) => {
        const [code, stdout, stderr] = await shProcess(fs, [zero, ...args], ctx, (argv, its) => [
          0,
          nodeOut(argv[0]!, its.cwd),
          '',
        ]);
        ctx.stdout.write(stdout);
        ctx.stderr.write(stderr);
        return code ?? 1;
      },
    });
    const git = '-c user.name=u -c user.email=u@x -c core.hooksPath=hooks';
    if (r.via === 'hook') await shell.run('git init -q');
    const result = await shell.run(
      r.via === 'hook' ? `git ${git} commit -q --allow-empty -m x` : r.line,
    );
    out[r.key] = {
      status: result.exitCode,
      stdout: back(result.stdout),
      stderr: back(result.stderr),
    };
  } catch (error) {
    out[r.key] = { threw: String(error).slice(0, 200) };
  }
}
writeFileSync(process.argv[2]!, JSON.stringify(out));
console.log(Object.keys(out).length);
process.exit(0);
