/** A command's redirects: their words read, their files opened and, at its end, written. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { expandBraces } from './brace-expand.ts';
import type { RunnerHost } from './builtin.ts';
import type { Expansion, Reading } from './expansion.ts';
import {
  type Fd,
  type Fds,
  deviceFd,
  openDiagnostic,
  openInput,
  openOutput,
  textFd,
  writerOf,
} from './fds.ts';
import type { Redirect, Word } from './script-tree.ts';
import { Exit, type State } from './shell-state.ts';
import type { ProcessExit } from './types.ts';

/** A redirect failed, its diagnostic written: the command does not start. */
export class RedirectFailed {
  /** `exit`: a word of it failed, not the opening. */
  constructor(readonly exit?: ProcessExit) {}
}

/** A command's descriptors, and the numbers its redirects changed: `2>&2` changes none. */
interface Redirected {
  readonly fds: Fds;
  readonly changed: ReadonlySet<number>;
}

export class Redirects {
  private readonly bash: boolean;
  constructor(
    private readonly host: RunnerHost,
    private readonly expansion: Expansion,
    /** The shell's own diagnostic. */
    private readonly report: (fds: Fds, at: number, message: string) => void,
  ) {
    this.bash = host.dialect === 'bash';
  }

  /**
   * Apply redirects in order, each target opened before the command starts. `forked`: the process
   * of the command, which reads their words and alone dies of a key.
   */
  async open(
    redirects: readonly Redirect[],
    state: State,
    fds: Fds,
    at = redirects[0]!.target.at,
    whole?: Uint8Array,
    forked?: State,
  ): Promise<Redirected> {
    const own = new Map(fds);
    try {
      const apply = () => this.apply(redirects, own, state, fds, at, whole, forked);
      const changed = await (forked ? state.fork(forked, apply) : apply());
      this.host.redirected?.(redirects, own);
      return { fds: own, changed };
    } catch (error) {
      // A diagnostic can be in a file this list opened.
      if (error instanceof RedirectFailed) {
        await this.settle(own, state);
        if (forked && error.exit) state.waited(error.exit);
      }
      throw error;
    }
  }

  /** The descriptors land in `own`; the numbers changed. */
  async apply(
    redirects: readonly Redirect[],
    own: Map<number, Fd>,
    state: State,
    fds: Fds,
    at: number,
    whole?: Uint8Array,
    forked?: State,
  ): Promise<ReadonlySet<number>> {
    const changed = new Set<number>();
    const put = (fd: number, to?: Fd): void => {
      changed.add(fd);
      if (to) own.set(fd, to);
      else own.delete(fd);
    };
    const fail = (message: string): never => {
      this.report(own, at, message);
      throw new RedirectFailed();
    };
    const access = { fs: this.host.fs, guard: this.host.guard, cwd: state.cwd };
    const open = async (op: string, target: string): Promise<Fd> => {
      try {
        const device = deviceFd(target, own);
        if (device) {
          if (whole?.length) device.writer?.write(whole);
          return device;
        }
        return op === '<'
          ? openInput(access, target)
          : await openOutput(access, target, op === '>>', whole);
      } catch (error) {
        return this.openFailed(own, op, target, error, fail);
      }
    };
    // dash reads every name, then opens the first; a here-document it reads in its turn.
    const names = new Map<Redirect, string>();
    if (!this.bash)
      for (const redirect of redirects)
        if (redirect.op !== '<<')
          names.set(redirect, await this.target(redirect.target, { state, fds, at }, fail));
    for (const redirect of redirects) {
      const { op, fd, target } = redirect;
      // An error in dash's here-document is a failed redirect.
      const goesOn = forked !== undefined || (op === '<<' && !this.bash);
      const read = (reading: Promise<string>): Promise<string> =>
        reading.catch((error: unknown) => {
          throw error instanceof Exit && (forked || (goesOn && !error.by))
            ? new RedirectFailed(error.exit)
            : error;
        });
      if (op === '<<' || op === '<<<') {
        const text = await read(this.expansion.text(target, { state: forked ?? state, fds, at }));
        put(fd, textFd(op === '<<' ? text : `${text}\n`));
        continue;
      }
      const word =
        names.get(redirect) ??
        (await read(this.target(target, { state: forked ?? state, fds, at }, fail)));
      if (op !== '>&' && op !== '<&') put(fd, await open(op, word));
      else if (word === '-') put(fd);
      else if ((this.bash ? /^\d+$/u : /^\d$/u).test(word)) {
        if (Number(word) !== fd)
          put(fd, own.get(Number(word)) ?? fail(`${word}: Bad file descriptor`));
      } else if (this.bash && op === '>&' && fd === 1) {
        // bash's other spelling of `&>word`.
        const both = await open('>', word);
        put(1, both);
        put(2, both);
      } else fail(this.bash ? `${target.raw}: ambiguous redirect` : 'Syntax error: Bad fd number');
      // Cancelled while it opened: the next file keeps its content.
      this.host.checkpoint?.();
    }
    return changed;
  }

  private async target(
    target: Word,
    from: Reading,
    fail: (message: string) => never,
  ): Promise<string> {
    if (!this.bash) return this.expansion.text(target, from);
    const fields: string[] = [];
    for (const word of expandBraces(target))
      fields.push(...(await this.expansion.split(word, { ...from, at: word.at })));
    return fields.length === 1 ? fields[0]! : fail(`${target.raw}: ambiguous redirect`);
  }

  private openFailed(
    fds: Fds,
    op: string,
    target: string,
    error: unknown,
    fail: (message: string) => never,
  ): never {
    if (error instanceof NotImplementedError) throw error;
    const why = openDiagnostic(this.bash, op, target, error);
    if (why !== undefined) return fail(why);
    // The store's or the host's own refusal, in its words.
    if (op === '<') throw error;
    this.writeFailed(fds, this.host.name, target, error);
    throw new RedirectFailed();
  }

  /** What the command wrote is in its files; a write that failed is its status. */
  async settle(fds: Fds, state: State, name = this.host.name): Promise<void> {
    for (const { sink } of new Set(fds.values())) {
      if (sink === undefined) continue;
      try {
        await sink.settle();
      } catch (error) {
        this.writeFailed(fds, name, sink.target, error);
        state.status = 1;
      }
    }
  }

  private writeFailed(fds: Fds, name: string, target: string, error: unknown): void {
    writerOf(fds, 2).write(
      `${name}: redirect write failed: ${target}: ${(error as Error).message} [EREDIRECT]\n`,
    );
  }
}
