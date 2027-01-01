/**
 * A command's descriptors: what pipes, redirects and heredocs connect. One `Fd` object is one
 * open file description — `2>&1` shares it, so the bytes keep the order they were written in.
 */
import type { StdinState } from '@riftydev/io';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { VfsError, guardVfsMutations } from '@riftydev/vfs/internal';
import { enc, readPath, resolve, strerror } from './commands/_shared.ts';
import type { Program, Redirect, Word } from './script-tree.ts';
import type { CommandContext, Output, Outputs, StdinReader, Writer } from './types.ts';

export interface Fd {
  readonly reader?: StdinReader;
  readonly writer?: Writer;
  /** The run's own terminal. */
  readonly tty?: boolean;
  /** The process's own descriptor of this number, as it started. */
  readonly own?: number;
  /** A file open for writing: what was written must land before the next command starts. */
  readonly sink?: FileSink;
  /** What it is open on; absent: a pipe, the terminal. */
  readonly on?: Output;
  /** A pipe's writing side: the background jobs that hold it. */
  readonly held?: Promise<void>[];
}
export type Fds = ReadonlyMap<number, Fd>;

/**
 * `exec > file`: what `made` holds is the shell's from here. A command that ended leaves its shell
 * the same, but the numbers its own redirects `changed`.
 */
export function keep(shell: Fds, made: Fds, changed?: ReadonlySet<number>): void {
  const own = shell as Map<number, Fd>;
  for (const fd of new Set([...own.keys(), ...made.keys()])) {
    if (changed?.has(fd)) continue;
    const now = made.get(fd);
    if (now) own.set(fd, now);
    else own.delete(fd);
  }
}

export const toBytes = (chunk: string | Uint8Array): Uint8Array =>
  // Buffer.slice() aliases the producer's memory. Snapshot before it can be reused.
  typeof chunk === 'string' ? enc.encode(chunk) : new Uint8Array(chunk);

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Input held whole: `read`'s next line without a read per byte. */
export interface LineReader extends StdinReader {
  /** The bytes through the next `delimiter`, or all that is left; `null`: none. */
  until(delimiter: number): Uint8Array | null;
  /** A file's: `rest` of what was read is read again. */
  giveBack?(rest: Uint8Array): void;
}

/** Bytes read from `load` at the first read, then in the reader's lengths; a `file` is not loaded to be polled. */
function lazyReader(load: () => Uint8Array, file = false): LineReader {
  let rest: Uint8Array | undefined;
  return {
    until(delimiter) {
      rest ??= load();
      if (rest.byteLength === 0) return null;
      const found = rest.indexOf(delimiter);
      const line = found < 0 ? rest : rest.subarray(0, found + 1);
      rest = rest.subarray(line.byteLength);
      return line;
    },
    async read(_signal, length) {
      rest ??= load();
      if (rest.byteLength === 0) return null;
      const chunk = length === undefined ? rest : rest.subarray(0, length);
      rest = rest.subarray(chunk.byteLength);
      return chunk;
    },
    ready(): StdinState {
      if (file) return 'file';
      rest ??= load();
      return rest.byteLength > 0 ? 'data' : 'end';
    },
    ...(file && {
      giveBack(bytes: Uint8Array) {
        rest = bytes;
      },
    }),
  };
}

export const textFd = (text: string): Fd => ({ reader: lazyReader(() => enc.encode(text)) });
/** `/dev/null`; also a descriptor nothing is connected to, which Node opens there at its start. */
export const NULL_FD: Fd = {
  reader: lazyReader(() => new Uint8Array(0), true),
  writer: { write() {} },
  on: '/dev/null',
};
export function outputsOf(fds: Fds): Outputs {
  const on = (fd: number): Output => (fds.get(fd) ?? NULL_FD).on ?? 0o10600;
  return [on(1), on(2)];
}
export const writerOf = (fds: Fds, fd: number): Writer => fds.get(fd)?.writer ?? NULL_FD.writer!;

/** Retire a command's writers without closing the descriptors shared with other commands. */
export const untilClosed =
  (closed: () => boolean) =>
  (writer: Writer): Writer => ({
    write: (chunk) => {
      if (!closed()) writer.write(chunk);
    },
  });

const shared = new WeakMap<Writer, Writer>();
/** A command's own end of `writer`, `closed` with it. What the command starts gets {@link handed}. */
export function ownEnd(writer: Writer, closed: () => boolean): Writer {
  const end = untilClosed(closed)(writer);
  shared.set(end, writer);
  return end;
}
/** `ctx` for a program its command starts: the descriptors themselves, which outlive the command. */
export function handed(ctx: CommandContext): CommandContext {
  const stdout = shared.get(ctx.stdout);
  const stderr = shared.get(ctx.stderr);
  return stdout || stderr ? { ...ctx, ...(stdout && { stdout }), ...(stderr && { stderr }) } : ctx;
}

/** A pipe: its bytes are read once the writing side ended. */
export function pipe(): { readonly input: Fd; readonly output: Fd; bytes(): Uint8Array } {
  const chunks: Uint8Array[] = [];
  const bytes = (): Uint8Array => concat(chunks);
  return {
    input: { reader: lazyReader(bytes) },
    output: { writer: { write: (chunk) => void chunks.push(toBytes(chunk)) }, held: [] },
    bytes,
  };
}

/** Where a redirect's file is opened. */
export interface FileAccess {
  readonly fs: FsSync;
  readonly guard?: VfsMutationGuard;
  readonly cwd: string;
}

/** The sink whose turn's writes wait to go together; a write to another sink sends them first. */
let deferredSink: FileSink | undefined;

/**
 * A file open for writing. Writes go to the store as they come; behind a host guard those that
 * arrive in one turn, or while it holds one, go together (a guard may answer in its turn), in
 * the order the writes were made across sinks. A failure surfaces at `settle`, once.
 */
class FileSink implements Writer {
  private queue: Uint8Array[] = [];
  private draining: Promise<void> | undefined;
  private failure: { readonly error: unknown } | undefined;
  private failed = false;
  constructor(
    private readonly at: FileAccess,
    private readonly path: string,
    readonly target: string,
    /** The next write's offset; `null` appends (`O_APPEND`). */
    private position: number | null,
  ) {}

  write(chunk: string | Uint8Array): void {
    if (this.failed) return;
    // Before a guard runs: it may reuse the producer's buffer.
    const bytes = toBytes(chunk);
    // Sending one may make another deferred (a guard that writes): send that too.
    while (deferredSink !== undefined && deferredSink !== this) deferredSink.sendDeferred();
    this.queue.push(bytes);
    if (this.draining !== undefined) return;
    if (this.at.guard === undefined) {
      this.drain();
      return;
    }
    deferredSink = this;
    this.draining = Promise.resolve().then(() => this.sendDeferred());
  }

  /** This turn's writes, now; once. A deferral exists only for `deferredSink`: sent already, gone. */
  private sendDeferred(): void {
    if (deferredSink !== this) return;
    deferredSink = undefined;
    this.draining = undefined;
    this.drain();
  }

  private drain(): void {
    try {
      while (this.queue.length > 0) {
        const { guard } = this.at;
        const done = guardVfsMutations(guard, [{ kind: 'write', path: this.path }], () =>
          this.put(concat(this.queue.splice(0))),
        );
        if (!(done instanceof Promise)) continue;
        this.draining = done.then(
          () => {
            this.draining = undefined;
            this.drain();
          },
          (error: unknown) => this.fail(error),
        );
        return;
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private put(bytes: Uint8Array): void {
    try {
      this.at.fs.writeFileRangeSync(this.path, bytes, this.position);
    } catch (error) {
      // Unlinked while open: the bytes go to a file no name reaches.
      if (!(error instanceof VfsError) || error.code !== 'ENOENT') throw error;
    }
    if (this.position !== null) this.position += bytes.byteLength;
  }

  private fail(error: unknown): void {
    this.draining = undefined;
    this.queue = [];
    this.failed = true;
    this.failure = { error };
  }

  /** Every byte written so far is in the store; rejects with the write that failed. */
  async settle(): Promise<void> {
    while (this.draining !== undefined) await this.draining;
    const { failure } = this;
    this.failure = undefined;
    if (failure !== undefined) throw failure.error;
  }
}
export type { FileSink };

/** `> target` / `>> target`: the file exists, truncated or not, before the command starts. */
export async function openOutput(
  at: FileAccess,
  target: string,
  append: boolean,
  /** All its command prints, when that is known: truncated and written in one mutation. */
  whole: Uint8Array = new Uint8Array(0),
): Promise<Fd> {
  const path = resolve(at.cwd, target);
  const existing = (): boolean => {
    const stat = append ? at.fs.statSyncOrNull(path) : null;
    if (stat?.isDirectory) throw new VfsError('EISDIR', path);
    return stat !== null;
  };
  // Opening a file to append changes nothing.
  if (!existing())
    await guardVfsMutations(at.guard, [{ kind: 'write', path }], () => {
      if (!existing()) at.fs.writeFileSync(path, whole);
    });
  const sink = new FileSink(at, path, target, append ? null : 0);
  return { writer: sink, sink, on: [path, at.fs.statSync(path).metadata?.ino ?? -1] };
}

/** `< target`: read at the command's first read, so `cat < f > f` reads what `>` left. */
export function openInput(at: FileAccess, target: string): Fd {
  const path = readPath(at.cwd, target);
  // Loud here where bash fails the first read: the same words and status.
  const stat = at.fs.statSync(path);
  if (stat.isDirectory) throw new VfsError('EISDIR', path);
  return {
    reader: lazyReader(() => at.fs.readFileBytesSync(path), true),
    on: [path, stat.metadata?.ino ?? -1],
  };
}

/** The descriptor `/dev/null`, `/dev/stdin`, `/dev/stdout`, `/dev/stderr` or `/dev/fd/N` names. */
export function deviceFd(path: string, fds: Fds): Fd | undefined {
  if (path === '/dev/null') return NULL_FD;
  const fd = /^\/dev\/(?:(stdin|stdout|stderr)|fd\/(\d+))$/u.exec(path);
  if (fd === null) return undefined;
  const number = fd[1] ? ['stdin', 'stdout', 'stderr'].indexOf(fd[1]) : Number(fd[2]);
  const found = fds.get(number);
  if (found === undefined) throw new VfsError('ENOENT', path);
  return found;
}

export type OutputStream = 'stdout' | 'stderr';

/** The run's own fd 1 and 2: bytes out as written, text for the host's display and the result. */
export class Display {
  stdout = '';
  stderr = '';
  private readonly taps = {
    stdout: new TextDecoder('utf-8', { ignoreBOM: true }),
    stderr: new TextDecoder('utf-8', { ignoreBOM: true }),
  };
  private lastStart: OutputStream = 'stderr';
  constructor(
    private readonly hooks: {
      readonly onChunk?: (chunk: string, stream: OutputStream) => void;
      readonly onOutput?: (bytes: Uint8Array, stream: OutputStream) => void;
    },
  ) {}

  writer(stream: OutputStream): Writer {
    return { write: (chunk) => this.write(chunk, stream) };
  }

  write(chunk: string | Uint8Array, stream: OutputStream): void {
    const bytes = toBytes(chunk);
    // If both decoders hold a partial character, flush the earlier lead byte first.
    // A continuation-only write can't change which character started last.
    if (bytes.some((byte) => (byte & 0xc0) !== 0x80)) this.lastStart = stream;
    this.show(this.taps[stream].decode(bytes, { stream: true }), stream);
    this.hooks.onOutput?.(bytes, stream);
  }

  /** The run ended: a partial character is what it is. */
  flush(): void {
    const first = this.lastStart === 'stdout' ? 'stderr' : 'stdout';
    this.show(this.taps[first].decode(), first);
    this.show(this.taps[this.lastStart].decode(), this.lastStart);
  }

  private show(text: string, stream: OutputStream): void {
    if (text) this.hooks.onChunk?.(text, stream);
    this[stream] += text;
  }
}

/** Read twice, a word is the same and changes nothing. */
const repeatable = (word: Word, nounset: boolean): boolean =>
  word.parts.every((part) => {
    if (part.kind !== 'parameter') return part.kind === 'literal';
    const { op } = part;
    if (op?.kind === 'default') return '-+'.includes(op.test) && repeatable(op.word, nounset);
    // Under `set -u` it can end the line, the file opened.
    if (nounset) return false;
    if (op === undefined || op.kind === 'length') return true;
    return op.kind === 'trim' && repeatable(op.pattern, nounset);
  });
/** They print their words. */
const PRINTS = new Set(['echo', 'printf']);
/**
 * A lone `> file` of a command that reads no file: its here-documents. A dev server builds what it
 * finds between two mutations, and nothing in the line can tell this file's emptying from its text.
 * A substitution can: it runs once, in its place, as does what assigns or can fail.
 */
export function loneOutput(
  redirects: readonly Redirect[],
  name: string,
  args: readonly string[],
  nounset: boolean,
  /** Read after the file is opened. */
  late: readonly Word[] = [],
): readonly Redirect[] | undefined {
  const input = redirects.filter(({ op, fd }) => fd === 0 && (op === '<<' || op === '<<<'));
  const [output, ...others] = redirects.filter((redirect) => !input.includes(redirect));
  if (output?.fd !== 1 || (output.op !== '>' && output.op !== '>|')) return undefined;
  if (others.length > 0 || input.length > 1) return undefined;
  const words = [...late, ...redirects.map(({ target }) => target)];
  if (!words.every((word) => repeatable(word, nounset))) return undefined;
  const reads = name === 'cat' ? args.length > 0 || input.length === 0 : !PRINTS.has(name);
  return reads ? undefined : input;
}

/** bash: `$(< file)` is the file. */
export function loneInput(body: Program): readonly Redirect[] | undefined {
  const only = body.length === 1 && body[0]!.stages.length === 1 ? body[0]!.stages[0] : undefined;
  if (only?.kind !== 'simple' || only.words.length + only.assignments.length > 0) return undefined;
  const [input, ...more] = only.redirects;
  return input?.op === '<' && input.fd === 0 && more.length === 0 ? only.redirects : undefined;
}

/** The shell's words for an errno of `open(2)`; none: another refusal. */
export function openDiagnostic(
  bash: boolean,
  op: string,
  target: string,
  error: unknown,
): string | undefined {
  const reason = error instanceof VfsError ? strerror(error) : undefined;
  if (!(error instanceof VfsError) || reason === error.code) return undefined;
  if (bash) return `${target}: ${reason}`;
  const absent = error.code === 'ENOENT' || error.code === 'ENOTDIR';
  if (op === '<') return `cannot open ${target}: ${absent ? 'No such file' : reason}`;
  return `cannot create ${target}: ${absent ? 'Directory nonexistent' : reason}`;
}

/** The run's own descriptors: its input and the display. */
export function rootFds(
  display: Display,
  run: Pick<CommandContext, 'stdin' | 'terminalInput' | 'isTTY' | 'stderrIsTTY' | 'outputs'>,
): Fds {
  const onTerminal = run.isTTY === true;
  const reads = run.terminalInput !== undefined;
  const err = run.stderrIsTTY ?? (onTerminal || reads);
  return new Map([
    ...(run.stdin ? [[0, { own: 0, reader: run.stdin, tty: reads }] as const] : []),
    [
      1,
      { own: 1, writer: display.writer('stdout'), tty: onTerminal, on: run.outputs?.[0] },
    ] as const,
    [2, { own: 2, writer: display.writer('stderr'), tty: err, on: run.outputs?.[1] }],
  ]);
}
/** The descriptors `exec` changed in one input, for the next: a file, one of the run's own by its number, closed. */
export type MovedFds = ReadonlyMap<number, Fd | number | undefined>;
export function movedFds(root: Fds, fds: Fds): MovedFds {
  const changed = [...new Set([...root.keys(), ...fds.keys()])].filter(
    (fd) => fds.get(fd) !== root.get(fd),
  );
  return new Map(changed.map((fd) => [fd, fds.get(fd)?.own ?? fds.get(fd)]));
}
export function redirected(root: Fds, moved: MovedFds): Fds {
  const fds = new Map(root);
  for (const [fd, to] of moved) {
    const now = typeof to === 'number' ? root.get(to) : to;
    if (now) fds.set(fd, now);
    else fds.delete(fd);
  }
  return fds;
}
/** They are as the process got them. */
export const untouched = (fds: Fds): boolean => [0, 1, 2].every((fd) => fds.get(fd)?.own === fd);

/** A job holds the pipes it was given; the returned call lets go of all but the `kept`. */
export function hold(fds: Fds): (kept?: readonly Fd[]) => void {
  const holds = new Map<Fd, () => void>();
  for (const fd of new Set(fds.values()))
    fd.held?.push(new Promise((resolve) => holds.set(fd, resolve)));
  return (kept = []) => {
    for (const [fd, release] of holds) if (!kept.includes(fd)) release();
  };
}
