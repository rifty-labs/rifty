/**
 * `find [-P] [PATH…] [EXPRESSION]` as GNU findutils 4.10 (`_find-expression.ts` reads it). Files come
 * sorted by name; links are never followed. `-exec` runs programs as `env` does.
 */

import type { FsStat } from '@riftydev/vfs';
import { VfsError, guardVfsMutations } from '@riftydev/vfs/internal';
import type { CommandContext, ShellCommand, ShellCommandResult } from '../types.ts';
import {
  type ExecAction,
  type Expression,
  type FileKind,
  type FindPlan,
  FindUsageError,
  type Found,
  parseFind,
} from './_find-expression.ts';
import { childName, commandFileSystem, isWalkErrno, readPath, strerror } from './_shared.ts';
import { type EnvPrograms, assertProgram, execvp } from './env.ts';

const kindOf = (entry: { isDirectory: boolean; isSymbolicLink?: boolean }): FileKind =>
  entry.isSymbolicLink ? 'l' : entry.isDirectory ? 'd' : 'f';

/** A start path's own name: its last segment, `/` for the root. */
function startName(path: string): string {
  const trimmed = path.replace(/\/+$/u, '');
  return trimmed === '' ? path.slice(0, 1) : trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** Every `-exec` of the expression, as written. */
function execs(of: Expression): ExecAction[] {
  if (of.kind === 'exec') return [of];
  if (of.kind === 'not') return execs(of.of);
  return 'left' in of ? [...execs(of.left), ...execs(of.right)] : [];
}

/** How long the walk may hold the event loop, ms: a cancel arrives as an event. */
const TURN = 50;

class Search {
  status = 0;
  private quit = false;
  private turn = Date.now();
  private pruned = false;
  /** The paths each `-exec … +` has yet to run with. */
  private readonly waiting = new Map<ExecAction, string[]>();
  private readonly fs;

  constructor(
    private readonly plan: FindPlan,
    private readonly programs: EnvPrograms,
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

  /** What is in the directory now: `-exec` may have removed it, or put a link in its place. */
  private entries(file: Found, depth: number): Found[] {
    if (!this.fs.lstatSync(file.at).isDirectory) throw new VfsError('ENOTDIR', file.at);
    // The start's own path: `d/sub/..` outlives `d/sub`. Below it names are appended to it.
    const dir = depth === 0 ? this.fs.realpathSync(file.at) : file.at;
    const { fs } = this;
    const entries = [...fs.readdirSync(dir)].sort((a, b) => (a.name < b.name ? -1 : 1));
    return entries.map((entry) => {
      const at = childName(dir, entry.name);
      let known: FsStat | undefined;
      const shown = childName(file.shown, entry.name);
      const found: Found = { shown, name: entry.name, at, kind: kindOf(entry), stat };
      // As GNU: what it is by then, and by the directory's list until it is asked.
      function stat(this: void): FsStat {
        known ??= fs.lstatSync(at);
        found.kind = kindOf(known);
        return known;
      }
      return found;
    });
  }

  private async visit(file: Found, depth: number): Promise<void> {
    const { depthFirst, minDepth, maxDepth, expression } = this.plan;
    if (Date.now() - this.turn > TURN) {
      await new Promise((resume) => setTimeout(resume));
      this.turn = Date.now();
      if (this.ended) return;
    }
    this.pruned = false;
    // A directory is asked at its visit: an action may have put something else in its place, and
    // what is done in it moves its mtime.
    if (file.kind === 'd' && !this.reporting(file.shown, file.stat)) return;
    const enters = file.kind === 'd';
    if (!depthFirst && depth >= minDepth) await this.holds(expression, file);
    if (enters && depth < maxDepth && !this.pruned && !this.ended) {
      for (const child of this.reporting(file.shown, () => this.entries(file, depth)) ?? []) {
        await this.visit(child, depth + 1);
        if (this.ended) return;
      }
    }
    if (depthFirst && depth >= minDepth) await this.holds(expression, file);
  }

  private async holds(of: Expression, file: Found): Promise<boolean> {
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
        // GNU stats a file here, not a directory: one that `-exec rm` took is reported.
        if (file.kind !== 'd') return this.reporting(file.shown, file.stat) !== undefined;
        this.pruned = true;
        return true;
      case 'quit':
        this.quit = true;
        return true;
      case 'delete':
        return this.delete(file);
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

  private async delete(file: Found): Promise<boolean> {
    if (file.shown === '.') return true;
    try {
      // rmdir(2) of `d/.`, and of `link/`.
      if (/(?:^|\/)\.\/*$/u.test(file.shown)) throw new VfsError('EINVAL', file.shown);
      // The host is asked for the file itself: a start path may go through a link.
      const at = this.fs.canonical(file.at.replace(/\/\.$/u, ''), false);
      if (file.shown.endsWith('/') && this.fs.lstatSync(at).isSymbolicLink)
        throw new VfsError('ENOTDIR', file.shown);
      await guardVfsMutations(this.ctx.mutationGuard, [{ kind: 'rm', path: at }], () => {
        if (file.kind === 'd' && this.fs.readdirSync(at).length > 0)
          throw new VfsError('ENOTEMPTY', at);
        this.fs.rmSync(at, { recursive: file.kind === 'd' });
      });
      return true;
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      this.report(`cannot delete '${file.shown}': ${strerror(error)}`);
      return false;
    }
  }

  /** Whether the program ran and exited with 0. */
  private async exec([name, ...args]: string[]): Promise<boolean> {
    const result: ShellCommandResult = await execvp(this.programs, 'find', name!, args, this.ctx);
    if (!this.ctx.signal?.aborted && typeof result !== 'number' && result.signal !== null)
      this.ctx.stderr.write(
        `find: '${name}' terminated by signal ${result.signal === 'SIGINT' ? 2 : 15}\n`,
      );
    return (typeof result === 'number' ? result : result.code) === 0;
  }
}

export function findCmd(programs: EnvPrograms): ShellCommand {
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
    for (const { words } of execs(plan.expression)) {
      const [name, ...rest] = words;
      // `-exec {} …`: each file is the program, asked when it runs.
      if (name === undefined || name.includes('{}')) continue;
      programs.assertCommand?.(name, rest);
      assertProgram('find', name);
    }
    return new Search(plan, programs, ctx).run();
  };
}
