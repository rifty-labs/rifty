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
import {
  childName,
  commandFileSystem,
  isWalkErrno,
  readPath,
  resolve,
  strerror,
} from './_shared.ts';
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

class Search {
  status = 0;
  /** `-quit`, or the run was cancelled. */
  private ended = false;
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
      const at = resolve(this.ctx.cwd, shown);
      // `link/` and `link/.` ask for the directory.
      const asked = readPath(this.ctx.cwd, shown);
      const stat = asked === at ? this.fs.lstatSync(at) : this.fs.statSync(asked);
      const kind = kindOf(stat);
      // The directory itself, as an open one: `d/sub/..` outlives `d/sub`.
      const dir = kind === 'd' ? this.fs.realpathSync(asked) : at;
      return { shown, name: startName(shown), at: dir, kind, stat: () => stat };
    });
  }

  private async visit(file: Found, depth: number): Promise<void> {
    const { depthFirst, minDepth, maxDepth, expression } = this.plan;
    this.pruned = false;
    if (!depthFirst && depth >= minDepth) await this.holds(expression, file);
    if (file.kind === 'd' && depth < maxDepth && !this.pruned && !this.ended) {
      const entries = this.reporting(file.shown, () => [...this.fs.readdirSync(file.at)]) ?? [];
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        // Appended, never normalized: a `..` stays for the view to take physically.
        const at = childName(file.at, entry.name);
        const shown = childName(file.shown, entry.name);
        let known: FsStat | undefined;
        const stat = (): FsStat => {
          known ??= this.fs.lstatSync(at);
          return known;
        };
        await this.visit({ shown, name: entry.name, at, kind: kindOf(entry), stat }, depth + 1);
        if (this.ended) return;
      }
    }
    if (depthFirst && depth >= minDepth) await this.holds(expression, file);
    if (this.ctx.signal?.aborted) this.ended = true;
  }

  private async holds(of: Expression, file: Found): Promise<boolean> {
    switch (of.kind) {
      case 'test':
        return this.reporting(file.shown, () => of.test(file)) ?? false;
      case 'not':
        return !(await this.holds(of.of, file)) && !this.ended;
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
        if (this.plan.depthFirst || file.kind === 'd') this.pruned = true;
        else return this.reporting(file.shown, file.stat) !== undefined;
        return true;
      case 'quit':
        this.ended = true;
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
      const at = resolve(this.ctx.cwd, file.shown);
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
    if (this.ctx.signal?.aborted) this.ended = true;
    else if (typeof result !== 'number' && result.signal !== null)
      this.ctx.stderr.write(
        `find: '${name}' terminated by signal ${result.signal === 'SIGINT' ? 2 : 15}\n`,
      );
    return (typeof result === 'number' ? result : result.code) === 0;
  }
}

export function findCmd(programs: EnvPrograms): ShellCommand {
  return async (args, ctx) => {
    let plan: FindPlan;
    try {
      plan = parseFind(args, commandFileSystem(ctx), ctx.cwd);
    } catch (error) {
      if (!(error instanceof FindUsageError)) throw error;
      ctx.stderr.write(`find: ${error.message}\n`);
      return 1;
    }
    for (const { words } of execs(plan.expression)) assertProgram('find', words[0] ?? '');
    return new Search(plan, programs, ctx).run();
  };
}
