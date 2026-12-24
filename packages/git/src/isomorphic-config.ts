/**
 * isomorphic-git reads `.git/config` by itself: remotes, `branch.*`, `core.filemode`,
 * the author of a stash. Its reader knows less than git's grammar, so it is shown the settings in the
 * one form it takes without loss: not git's grammar, rifty's own readers take the file itself. It
 * never writes the file: its writer would put that form there.
 */
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { configEntries } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './repo-config.ts';

export interface StashAuthor {
  readonly name: string;
  readonly email: string;
}

/** Its reader unescapes `"` alone, takes one line, and needs quotes around a `#`, `;` or an outer blank. */
function written(value: string): string {
  const [, body = '', slashes] = /^(.*?)(\\*)$/s.exec(value.replace(/[\r\n]/g, '')) ?? [];
  const escaped = body.replaceAll('"', '\\"');
  return /^\s|\s$|[#;]/.test(body) ? `"${escaped}"${slashes}` : `${escaped}${slashes}`;
}

function shown(config: string): string {
  let text = '';
  try {
    for (const { section, subsection, name, value } of configEntries(config)) {
      // It has the bytes converted already ({@link withLineEnds}).
      if (section === 'core' && name === 'autocrlf') continue;
      const header = subsection === undefined ? section : `${section} "${subsection}"`;
      // Of git's numbers for a boolean it knows none.
      const known = section === 'core' ? ({ 0: 'false', 1: 'true' }[value ?? ''] ?? value) : value;
      text += `[${header}]\n\t${name}${known === undefined ? '' : ` = ${written(known)}`}\n`;
    }
  } catch {
    return config; // Refused, with its line, by the first command or call that reads it as git does.
  }
  return text;
}

/** `author`: the last word on `user.name` and `user.email`; git's own must not reach the file. */
export function withShownConfig(fs: GitFs, dir: string, author?: StashAuthor): GitFs {
  const isConfig = async (path: string): Promise<boolean> => {
    if (!path?.endsWith('/config')) return false;
    const gitdir = await gitdirOf(fs, dir).catch(absentOnProbe);
    return gitdir !== false && normalizePath(path) === normalizePath(joinPath(gitdir, 'config'));
  };
  const user = author
    ? `[user]\n\tname = ${written(author.name)}\n\temail = ${written(author.email)}\n`
    : '';
  return {
    promises: {
      ...fs.promises,
      readFile: async (path, options) => {
        if (!(await isConfig(path))) return fs.promises.readFile(path, options);
        const read = fs.promises.readFile(path, 'utf8');
        const config = await (author ? read.catch(absentOnProbe) : read);
        const text = shown(String(config || '')) + user;
        return options === undefined ? new TextEncoder().encode(text) : text;
      },
      writeFile: async (path, data, options) => {
        if (await isConfig(path)) throw new Error(`isomorphic-git writes ${path}`);
        await fs.promises.writeFile(path, data, options);
      },
    },
  };
}
