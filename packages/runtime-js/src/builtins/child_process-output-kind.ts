/**
 * Where a child's output goes: a pipe its parent's program reads; an fd of its parent's that is no file (a pipe
 * further up, a terminal, a host's output); a stream object of that program (another child's stdin); a file,
 * whoever handed it on; nowhere; an fd nobody here knows to be a file or not.
 */
export const OUTPUT_KINDS = ['pipe', 'fd', 'stream', 'file', 'ignore', 'unknown'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
export type OutputKinds = Readonly<Record<'stdout' | 'stderr', OutputKind>>;

/** How a same-realm child's write gets there (B44). */
interface OutputWay {
  /** The write is done as it returns, so an end in the same turn keeps it. Else it waits for a turn of the parent's. */
  readonly now: boolean;
  /** Passed on in a turn of the parent's, in the order written, ahead of the child's end. */
  readonly ordered: boolean;
}

export function outputWay(kind: OutputKind): OutputWay {
  switch (kind) {
    case 'pipe':
    case 'fd':
    case 'stream':
      return { now: true, ordered: true };
    case 'file': // the child's next line finds it there
      return { now: true, ordered: false };
    default: // also a kind not named here
      return { now: false, ordered: false };
  }
}
