import {
  type DiffPair,
  type DiffSide,
  type ShortId,
  isBinary,
  patchHunks,
  patchText,
} from '@riftydev/git';
import { binaryPatch } from './_git-binary.ts';

const missing = '0'.repeat(40);
type Side = Pick<DiffSide, 'mode' | 'oid'>;
const mode = (side?: Side) => side?.mode.toString(8) ?? '000000';

/** In a worktree record the destination object name is zero even when the patch names the blob. */
export function rawHeader(short: ShortId, before?: Side, after?: Side, worktree = false) {
  return `:${mode(before)} ${mode(after)} ${short(before?.oid ?? missing)} ${short(worktree ? missing : (after?.oid ?? missing))} `;
}

function status({ before, after }: DiffPair) {
  if (!before) return 'A';
  if (!after) return 'D';
  return before.mode >> 12 === after.mode >> 12 ? 'M' : 'T';
}

const range = (start: number, count: number) =>
  count === 0 ? `${start - 1},0` : count === 1 ? String(start) : `${start},${count}`;
const label = (path: string) => (path.includes(' ') ? `${path}\t` : path);
type Quote = (path: string) => string;
async function patch(
  file: DiffPair,
  short: ShortId,
  quote: Quote,
  context: number,
  binary: boolean,
  opaque: ReadonlySet<string>,
): Promise<string> {
  const { before, after, filepath } = file;
  if (status(file) === 'T')
    return (
      (await patch({ ...file, after: undefined }, short, quote, context, binary, opaque)) +
      (await patch({ ...file, before: undefined }, short, quote, context, binary, opaque))
    );
  const a = quote(`a/${filepath}`);
  const b = quote(`b/${filepath}`);
  let out = `diff --git ${a} ${b}\n`;
  if (!before) out += `new file mode ${mode(after)}\n`;
  else if (!after) out += `deleted file mode ${mode(before)}\n`;
  else if (before.mode !== after.mode) out += `old mode ${mode(before)}\nnew mode ${mode(after)}\n`;
  const sameBlob = before?.oid === after?.oid;
  if (sameBlob) return out;
  const same = before?.mode === after?.mode;
  const bytes =
    opaque.has(filepath) ||
    (before !== undefined && isBinary(before.bytes)) ||
    (after !== undefined && isBinary(after.bytes));
  if (binary && bytes) {
    out += `index ${before?.oid ?? missing}..${after?.oid ?? missing}${same ? ` ${mode(before)}` : ''}\n`;
    return out + (await binaryPatch(before?.bytes, after?.bytes));
  }
  out += `index ${short(before?.oid ?? missing)}..${short(after?.oid ?? missing)}${same ? ` ${mode(before)}` : ''}\n`;
  if (bytes)
    return `${out}Binary files ${before ? a : '/dev/null'} and ${after ? b : '/dev/null'} differ\n`;
  const text = (side?: DiffSide) => (side ? patchText(side.bytes) : '');
  const hunks = patchHunks(text(before), text(after), context);
  if (hunks.length)
    out += `--- ${before ? label(a) : '/dev/null'}\n+++ ${after ? label(b) : '/dev/null'}\n`;
  for (const h of hunks) {
    out += `@@ -${range(h.oldStart, h.oldLines)} +${range(h.newStart, h.newLines)} @@${h.heading ? ` ${h.heading}` : ''}\n`;
    for (const line of h.lines)
      out += line.endsWith('\n') ? line : `${line}\n\\ No newline at end of file\n`;
  }
  return out;
}

export async function worktreeText(
  files: DiffPair[],
  short: ShortId,
  quote: Quote,
  raw: boolean,
  z: boolean,
  withPatch: boolean,
  context: number,
  binary: boolean,
  /** Files that `-diff` makes binary. */
  opaque: ReadonlySet<string>,
) {
  if (!files.length) return '';
  const records = raw
    ? files
        .map((file) => {
          const path = z ? file.filepath : quote(file.filepath);
          return (
            rawHeader(short, file.before, file.after, true) +
            status(file) +
            (z ? `\0${path}\0` : `\t${path}\n`)
          );
        })
        .join('')
    : '';
  if (!withPatch) return records;
  return (
    records +
    (raw ? (z ? '\0' : '\n') : '') +
    (
      await Promise.all(files.map((file) => patch(file, short, quote, context, binary, opaque)))
    ).join('')
  );
}
