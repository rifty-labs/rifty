import { countLines, isBinary } from './line-count.ts';
import { lineDiff } from './line-diff.ts';
import type { DiffEntry, DiffHunk } from './types.ts';

export interface DiffSide {
  readonly bytes: Uint8Array;
  readonly mode: number;
}
const modeText = ({ mode }: DiffSide): string => mode.toString(8).padStart(6, '0');

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** One file of a diff; undefined: the side has no such file. */
export function diffEntry(filepath: string, before?: DiffSide, after?: DiffSide): DiffEntry {
  const file = {
    filepath,
    change: !before ? 'add' : !after ? 'delete' : 'modify',
    ...(before && { oldMode: modeText(before) }),
    ...(after && { newMode: modeText(after) }),
  } as const;
  const [was, is] = [before?.bytes ?? new Uint8Array(), after?.bytes ?? new Uint8Array()];
  if (isBinary(was) || isBinary(is))
    return {
      ...file,
      hunks: [],
      binary: true,
      ...(sameBytes(was, is) ? {} : { sizes: [was.length, is.length] }),
    };
  let hunks: DiffHunk[] | undefined;
  return {
    ...file,
    // Made for a patch alone: a list has no use for them.
    get hunks() {
      const decoder = new TextDecoder();
      hunks ??= lineDiff(decoder.decode(was), decoder.decode(is));
      return hunks;
    },
    lines: countLines(was, is),
  };
}
