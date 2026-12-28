/**
 * `find [-P] [PATH…] [EXPRESSION]` as GNU findutils 4.10 (`_find-expression.ts` reads it). Files come
 * sorted by name; links are never followed. No line changes a file: `-delete` is refused, `-exec`
 * runs rifty's own reading programs only.
 */

import { NotImplementedError } from '@riftydev/io';
import { dateNow, setTimeout } from '@riftydev/io/internal';
import type { FsStat } from '@riftydev/vfs';
import { DEFAULT_PATH } from '../executable-file.ts';
import { programDirName, reach, spellings } from '../program-dirs.ts';
import type { CommandContext, ShellCommand } from '../types.ts';
import {
  type ExecAction,
  type FileKind,
  type FindExpression,
  type FindPlan,
  type Found,
  byHand,
  parseFind,
} from './_find-expression.ts';
import { FindUsageError } from './_find-tree.ts';
import { childName, commandFileSystem, isWalkErrno, readPath, strerror } from './_shared.ts';
import { type EnvPrograms, PROGRAM_FILE_BUILTINS } from './env.ts';

const kindOf = (entry: { isDirectory: boolean; isSymbolicLink?: boolean }): FileKind =>
  entry.isSymbolicLink ? 'l' : entry.isDirectory ? 'd' : 'f';

/** A start path's own name: its last segment, `/` for the root. */
function startName(path: string): string {
  const trimmed = path.replace(/\/+$/u, '');
  return trimmed === '' ? path.slice(0, 1) : trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** Every `-exec` of the expression, as written. */
function execs(of: FindExpression): ExecAction[] {
  if (of.kind === 'exec') return [of];
  if (of.kind === 'not') return execs(of.of);
  return 'left' in of ? [...execs(of.left), ...execs(of.right)] : [];
}

/**
 * The programs `-exec` runs: they only read. What a changed tree does to the rest of the walk is
 * GNU's own order of reading it, and a mistake there removes a user's files.
 */
const READS =
  'basename cat dirname echo false grep head ls printf pwd realpath tail true wc which'.split(' ');

export type FindPrograms = Pick<EnvPrograms, 'host' | 'shell' | 'assertCommand'>;

/** rifty's own reader `name` is on this `PATH`; a file, a link or a host's program there is refused. */
function reader(programs: FindPrograms, name: string, ctx: CommandContext): ShellCommand {
  const fs = commandFileSystem(ctx);
  for (const spelled of spellings(name, ctx.env.PATH ?? DEFAULT_PATH)) {
    const reached = reach(fs, ctx.cwd, spelled);
    if (reached.kind !== 'missing' || (reached.path && programs.host(reached.path))) break;
    const own = programDirName(reached.path ?? '');
    if (own === undefined) continue;
    const command = READS.includes(own) && !programs.host(own) ? programs.shell(own) : undefined;
    if (command) return command;
    break;
  }
  // `xargs` refuses those as well.
  const more = PROGRAM_FILE_BUILTINS.has(name) ? '' : `; ${byHand(`${name} …`)}`;
  throw new NotImplementedError(
    'shell.find.-exec',
    `find -exec ${name}: find runs only its own programs that read (${READS.join(', ')})${more}`,
  );
}

/** How long the walk may hold the event loop, ms: a cancel arrives as an event. */
const TURN = 50;

class Search {
  status = 0;
  private quit = false;
  private turn = dateNow();
  private pruned = false;
  /** The paths each `-exec … +` has yet to run with. */
  private readonly waiting = new Map<ExecAction, string[]>();
  private readonly fs;

  constructor(
    private readonly plan: FindPlan,
    private readonly programs: ReadonlyMap<string, ShellCommand>,
    private readonly assertCommand: EnvPrograms['assertCommand'],
    private readonly ctx: CommandContext,
  ) {
    this.fs = commandFileSystem(ctx);
  }

  async run(): Promise<number> {
    for (const path of this.plan.paths) {
      if (this.ended) break;
      const start = this.start(path);
      if (start) await this.visit(start, 0);
    }
    for (const exec of execs(this.plan.expression)) {
      const paths = this.waiting.get(exec);
      if (paths && !this.ctx.signal?.aborted && !(await this.exec([...exec.words, ...paths])))
        this.status = 1;
    }
    return this.ctx.signal?.aborted ? 130 : this.status;
  }

  /** `-quit`, or the run was cancelled. */
  private get ended(): boolean {
    return this.quit || this.ctx.signal?.aborted === true;
  }

  private report(message: string): void {
    this.ctx.stderr.write(`find: ${message}\n`);
    this.status = 1;
  }

  /** `run`, or `undefined` once the file's walk error is reported. */
  private reporting<T>(shown: string, run: () => T): T | undefined {
    try {
      return run();
    } catch (error) {
      if (!isWalkErrno(error)) throw error;
      this.report(`'${shown}': ${strerror(error)}`);
      return undefined;
    }
  }

  private start(shown: string): Found | undefined {
    return this.reporting(shown, () => {
      // `link/` and `link/.` ask for the directory.
      const at = readPath(this.ctx.cwd, shown);
      const stat = this.fs.lstatSync(at);
      return { shown, name: startName(shown), at, kind: kindOf(stat), stat: () => stat };
    });
  }

  private entries(file: Found, depth: number): Found[] {
    // The start's own path: a link is followed only there. Below it names are appended to it.
    const dir = depth === 0 ? this.fs.realpathSync(file.at) : file.at;
    const entries = [...this.fs.readdirSync(dir)].sort((a, b) => (a.name < b.name ? -1 : 1));
    return entries.map((entry) => {
      const at = childName(dir, entry.name);
      let known: FsStat | undefined;
      const stat = (): FsStat => {
        known ??= this.fs.lstatSync(at);
        return known;
      };
      const shown = childName(file.shown, entry.name);
      return { shown, name: entry.name, at, kind: kindOf(entry), stat };
    });
  }

  private async visit(file: Found, depth: number): Promise<void> {
    const { depthFirst, minDepth, maxDepth, expression } = this.plan;
    if (dateNow() - this.turn > TURN) {
      await new Promise<void>((resume) => setTimeout(resume));
      this.turn = dateNow();
      if (this.ended) return;
    }
    this.pruned = false;
    if (!depthFirst && depth >= minDepth) await this.holds(expression, file);
    if (file.kind === 'd' && depth < maxDepth && !this.pruned && !this.ended) {
      for (const child of this.reporting(file.shown, () => this.entries(file, depth)) ?? []) {
        await this.visit(child, depth + 1);
        if (this.ended) return;
      }
    }
    if (depthFirst && depth >= minDepth) await this.holds(expression, file);
  }

  private async holds(of: FindExpression, file: Found): Promise<boolean> {
    switch (of.kind) {
      case 'test':
        return this.reporting(file.shown, () => of.test(file)) ?? false;
      case 'not':
        return !(await this.holds(of.of, file));
      case 'and':
        return (await this.holds(of.left, file)) && !this.ended && this.holds(of.right, file);
      case 'or':
        return (await this.holds(of.left, file)) || (!this.ended && this.holds(of.right, file));
      case 'list':
        await this.holds(of.left, file);
        return !this.ended && this.holds(of.right, file);
      case 'print':
      case 'print0':
        this.ctx.stdout.write(`${file.shown}${of.kind === 'print' ? '\n' : '\0'}`);
        return true;
      case 'prune':
        this.pruned = true;
        return true;
      case 'quit':
        this.quit = true;
        return true;
      case 'exec': {
        if (!of.all)
          return this.exec(of.words.map((word) => word.replaceAll('{}', () => file.shown)));
        const paths = this.waiting.get(of);
        if (paths) paths.push(file.shown);
        else this.waiting.set(of, [file.shown]);
        return true;
      }
    }
  }

  /** Whether the program exited with 0. */
  private async exec([name, ...args]: string[]): Promise<boolean> {
    this.assertCommand?.(name!, args);
    const result = await this.programs.get(name!)!(args, { ...this.ctx, argv0: name });
    return (typeof result === 'number' ? result : result.code) === 0;
  }
}

export function findCmd(programs: FindPrograms): ShellCommand {
  return async (args, ctx) => {
    let plan: FindPlan;
    const warn = (message: string) => ctx.stderr.write(`find: warning: ${message}\n`);
    try {
      plan = parseFind(args, commandFileSystem(ctx), ctx.cwd, warn);
    } catch (error) {
      if (!(error instanceof FindUsageError)) throw error;
      ctx.stderr.write(`find: ${error.message}\n`);
      return 1;
    }
    const readers = new Map<string, ShellCommand>();
    for (const { words } of execs(plan.expression)) {
      const [name = '{}', ...rest] = words;
      programs.assertCommand?.(name, rest);
      readers.set(name, reader(programs, name, ctx));
    }
    return new Search(plan, readers, programs.assertCommand, ctx).run();
  };
}
