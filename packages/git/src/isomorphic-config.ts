/**
 * isomorphic-git reads `.git/config` by itself: remotes, `branch.*`, `core.autocrlf`,
 * `core.filemode`, the author of a stash. Its reader knows less than git's grammar, so it is shown the settings in the
 * one form it takes without loss: not git's grammar, rifty's own readers take the file itself. It
 * never writes the file: its writer would put that form there.
 */
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { type ConfigEntry, configBoolean, configEntries } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf, seenAutocrlf } from './repo-config.ts';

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

/** Its reader refuses git's other words for a boolean. */
const BOOLEANS = ['filemode', 'bare', 'logallrefupdates', 'symlinks', 'ignorecase'];

async function shown(config: string): Promise<string> {
  let text = '';
  try {
    // `[branch "work.merge"]` is to it a last value of the key `branch.work.merge`: the longer first.
    const length = ({ subsection }: ConfigEntry): number => subsection?.length ?? 0;
    const entries = configEntries(config).sort((a, b) => length(b) - length(a));
    for (const { section, subsection, name, value } of entries) {
      if (section === 'core' && name === 'autocrlf') continue;
      const header = subsection === undefined ? section : `${section} "${subsection}"`;
      const isBoolean = value !== undefined && section === 'core' && BOOLEANS.includes(name);
      const said = isBoolean ? String(configBoolean(value) ?? value) : value;
      text += `[${header}]\n\t${name}${said === undefined ? '' : ` = ${written(said)}`}\n`;
    }
  } catch {
    return config; // Refused, with its line, by the first command or call that reads it as git does.
  }
  const autocrlf = await seenAutocrlf(config);
  return autocrlf === undefined ? text : `${text}[core]\n\tautocrlf = ${written(autocrlf)}\n`;
}

/** `author`: the last word on `user.name` and `user.email`; git's own must not reach the file. */
export function withShownConfig(fs: GitFs, dir: string, author?: StashAuthor): GitFs {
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
        const text = (await shown(String(config || ''))) + user;
        return options === undefined ? new TextEncoder().encode(text) : text;
      },
      writeFile: async (path, data, options) => {
        if (await isConfig(path)) throw new Error(`isomorphic-git writes ${path}`);
        await fs.promises.writeFile(path, data, options);
      },
    },
  };
}
