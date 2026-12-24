/**
 * isomorphic-git reads `.git/config` by itself: remotes, `branch.*`, `core.autocrlf`,
 * `core.filemode`, the author of a stash. Its reader knows less than git's grammar, so it is shown the settings in the
 * one form it takes without loss: not git's grammar, rifty's own readers take the file itself. It
 * never writes the file: its writer would put that form there.
 */
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { GitConfigManager } from 'isomorphic-git/managers';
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

/** Of git's booleans its reader refuses the numbers and the empty one. */
const BOOLEANS = ['filemode', 'bare', 'logallrefupdates', 'symlinks', 'ignorecase'];
const known = (value: string): string =>
  /^[-+]?\d*$/.test(value) ? String(Number(value) !== 0) : value;

function shown(config: string, without?: string): string {
  let text = '';
  try {
    for (const { section, subsection, name, value } of configEntries(config)) {
      if (`${section}.${name}` === without) continue;
      const header = subsection === undefined ? section : `${section} "${subsection}"`;
      const isBoolean = section === 'core' && BOOLEANS.includes(name);
      const said = value !== undefined && isBoolean ? known(value) : value;
      text += `[${header}]\n\t${name}${said === undefined ? '' : ` = ${written(said)}`}\n`;
    }
  } catch {
    return config; // Refused, with its line, by the first command or call that reads it as git does.
  }
  return text;
}

/**
 * A stash with `core.autocrlf` gives a CRLF file back with LF: it obeys the setting only where
 * isomorphic-git finds it by itself. TODO(backlog: shell/git-autocrlf)
 */
async function shownToStash(config: string): Promise<string> {
  const own = await GitConfigManager.get({ fs: { read: async () => config }, gitdir: '' });
  const autocrlf: unknown = await own.get('core.autocrlf');
  const text = shown(config, 'core.autocrlf');
  return autocrlf === undefined
    ? text
    : `${text}[core]\n\tautocrlf = ${written(String(autocrlf))}\n`;
}

/** For a stash, `author` is the last word on `user.name` and `user.email`; it must not reach the file. */
export function withShownConfig(
  fs: GitFs,
  dir: string,
  stash?: { readonly author: StashAuthor | undefined },
): GitFs {
  const author = stash?.author;
  const isConfig = async (path: string): Promise<boolean> => {
    if (!path?.endsWith('/config')) return false;
    // Without a question to the storage, whose failure would be lost here.
    if (normalizePath(path) === normalizePath(joinPath(dir, '.git/config'))) return true;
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
        const raw = String(config || '');
        const text = (stash ? await shownToStash(raw) : shown(raw)) + user;
        return options === undefined ? new TextEncoder().encode(text) : text;
      },
      writeFile: async (path, data, options) => {
        if (await isConfig(path)) throw new Error(`isomorphic-git writes ${path}`);
        await fs.promises.writeFile(path, data, options);
      },
    },
  };
}
