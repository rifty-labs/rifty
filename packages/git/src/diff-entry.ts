import { countLines, isBinary } from './line-count.ts';
import { lineDiff } from './line-diff.ts';
import type { DiffEntry, DiffHunk } from './types.ts';
import { type BlobRef, GITLINK } from './worktree-entry.ts';

export interface DiffPair {
  filepath: string;
  before: DiffSide | undefined;
  after: DiffSide | undefined;
}
export interface DiffSide {
  readonly oid: string;
  readonly bytes: Uint8Array;
  readonly mode: number;
}
const modeText = ({ mode }: DiffSide): string => mode.toString(8).padStart(6, '0');

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** One file of a diff; undefined: the side has no such file. */
export function diffEntry(filepath: string, before?: DiffSide, after?: DiffSide): DiffEntry {
  const sole = before && after ? undefined : (before ?? after);
  const file = {
    ...(sole && {
      file: { oid: sole.oid, noFinalLF: sole.bytes.length > 0 && sole.bytes.at(-1) !== 10 },
    }),
    ...(before &&
      after &&
      before.mode >> 12 !== after.mode >> 12 && {
        split: [diffEntry(filepath, before), diffEntry(filepath, undefined, after)] as const,
      }),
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

export async function readDiffSides({
  pairs,
  read,
}: {
  pairs: Array<{ filepath: string; before: BlobRef | undefined; after: BlobRef | undefined }>;
  read: (oid: string) => Promise<Uint8Array>;
}): Promise<DiffPair[]> {
  const side = async (blob?: BlobRef) =>
    blob && blob.mode !== GITLINK ? { ...blob, bytes: await read(blob.oid) } : undefined;
  const entries: DiffPair[] = [];
  for (const { filepath, before, after } of pairs) {
    const [a, b] = [await side(before), await side(after)];
    if (a || b) entries.push({ filepath, before: a, after: b });
  }
  return entries;
}
