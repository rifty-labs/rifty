import type { GitFs } from '@riftydev/git';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';

/**
 * `fs` that shows `author` at the end of `root`'s config. isomorphic-git's stash takes the author
 * from the config alone and reads it by its own rules: only `"` is escaped, a comment sign needs
 * quotes. git's author (from the environment, a default) must not reach the file.
 */
export function withStashAuthor(
  fs: GitFs,
  root: string,
  author: { readonly name: string; readonly email: string },
): GitFs {
  const config = normalizePath(joinPath(root, '.git/config'));
  const written = (value: string): string => {
    const line = value.replace(/[\r\n]/g, '').replaceAll('"', '\\"');
    return /[#;]/.test(line) ? `"${line}"` : line;
  };
  const user = `\n[user]\n\tname = ${written(author.name)}\n\temail = ${written(author.email)}\n`;
  return {
    promises: {
      ...fs.promises,
      readFile: async (path, options) => {
        if (normalizePath(path) !== config) return fs.promises.readFile(path, options);
        const read = await fs.promises.readFile(path, options).catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '';
          throw error;
        });
        const text = (typeof read === 'string' ? read : new TextDecoder().decode(read)) + user;
        return options === undefined ? new TextEncoder().encode(text) : text;
      },
    },
  };
}
