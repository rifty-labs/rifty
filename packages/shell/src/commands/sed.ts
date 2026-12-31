/** Load the editor on first use. Pass the shell's shared code as in timeout.ts. */
import { pipe } from '../fds.ts';
import { lazyCommand } from '../interruptible.ts';
import { decodeText, encodeText } from './_line-text.ts';
import { PatternError, parsePattern } from './_posix-regex.ts';
import { lineMatcher } from './_regex-match.ts';
import { commandFileSystem, guardOperands, isWalkErrno, readPath, strerror } from './_shared.ts';

const parts = {
  PatternError,
  parsePattern,
  lineMatcher,
  decodeText,
  encodeText,
  commandFileSystem,
  guardOperands,
  pipe,
  isWalkErrno,
  readPath,
  strerror,
};
export type SedParts = typeof parts;

export const sed = lazyCommand(async () => {
  const { sed } = await import('./_sed.ts');
  return (args, ctx) => sed(args, ctx, parts);
});
