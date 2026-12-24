/**
 * `core.autocrlf` as git's `convert.c` does it: a text file has LF in a blob and, with `true`, CRLF
 * on disk. Every read and write of the worktree passes here, so isomorphic-git's own conversion, which
 * takes a binary file for text and has no way back, is told nothing of the setting.
 */
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { GitFs } from './fs-adapter.ts';
import { getSetting, gitdirOf } from './repo-config.ts';

const [LF, CR] = [10, 13];

/** Counts of a text; `undefined`: git takes it for a binary file. */
function lineEnds(bytes: Uint8Array): { crlf: number; lf: number } | undefined {
  let [crlf, lf, plain, odd] = [0, 0, 0, 0];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] as number;
    if (byte === LF) lf++;
    else if (byte === CR) {
      if (bytes[++i] !== LF) return undefined;
      crlf++;
    } else if (byte === 0) return undefined;
    // Backspace, tab, form feed and escape are found in texts.
    else if (byte !== 127 && (byte >= 32 || [8, 9, 12, 27].includes(byte))) plain++;
    // So is an EOF at the end.
    else if (byte !== 26 || i < bytes.length - 1) odd++;
  }
  return Math.floor(plain / 128) < odd ? undefined : { crlf, lf };
}

function toBlob(bytes: Uint8Array): Uint8Array {
  if (!lineEnds(bytes)?.crlf) return bytes;
  return bytes.filter((byte, i) => byte !== CR || bytes[i + 1] !== LF);
}

function toDisk(bytes: Uint8Array): Uint8Array {
  const found = lineEnds(bytes);
  if (!found?.lf || found.crlf) return bytes;
  const result = new Uint8Array(bytes.length + found.lf);
  let at = 0;
  for (const byte of bytes) {
    if (byte === LF) result[at++] = CR;
    result[at++] = byte;
  }
  return result;
}

export function withLineEnds(fs: GitFs, dir: string): GitFs {
  const io = fs.promises;
  const root = normalizePath(dir);
  const converts = async (path: string, when: RegExp): Promise<boolean> => {
    const at = `${normalizePath(path)}/`;
    const under = (parent: string) => at.startsWith(parent === '/' ? '/' : `${parent}/`);
    if (!under(root) || under(joinPath(root, '.git'))) return false;
    const setting = await getSetting(fs, dir, 'core.autocrlf');
    return when.test(setting ?? '') && !under(normalizePath(await gitdirOf(fs, dir)));
  };
  return {
    promises: {
      ...io,
      async readFile(path, options) {
        const data = await io.readFile(path, options);
        if (typeof data === 'string' || !data.includes(CR)) return data;
        return (await converts(path, /^(true|yes|on|1|input)$/i)) ? toBlob(data) : data;
      },
      async writeFile(path, data, options) {
        const text = typeof data !== 'string' && data.includes(LF);
        const convert = text && (await converts(path, /^(true|yes|on|1)$/i));
        await io.writeFile(path, convert ? toDisk(data) : data, options);
      },
    },
  };
}
