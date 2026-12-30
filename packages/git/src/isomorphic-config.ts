/**
 * isomorphic-git reads `.git/config` by itself: remotes, `branch.*`, `core.autocrlf`,
 * `core.filemode`, the author of a stash. Its reader takes a section header for a key and knows
 * fewer booleans, so it is shown the settings one to a section; rifty's own readers take the file
 * itself. It never writes the file: its writer would put that form there.
 */
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import {
  type ConfigEntry,
  configBoolean,
  configEntries,
  headerText,
  settingText,
} from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './repo-config.ts';

export interface StashAuthor {
  readonly name: string;
  readonly email: string;
}

function shown(config: string, ownLineEnds: boolean): string {
  let entries: ConfigEntry[];
  try {
    entries = configEntries(config);
  } catch {
    return config; // Refused, with its line, by the first command or call that reads it as git does.
  }
  // `[branch "work.merge"]` is to it a last value of the key `branch.work.merge`: the longer first.
  const length = ({ subsection }: ConfigEntry): number => subsection?.length ?? 0;
  const isAutocrlf = ({ section, subsection, name }: ConfigEntry) =>
    section.toLowerCase() === 'core' && subsection === undefined && name === 'autocrlf';
  return entries
    .filter((entry) => !(ownLineEnds && isAutocrlf(entry)))
    .sort((a, b) => length(b) - length(a))
    .map(({ section, subsection, name, value }) => {
      // The one boolean it reads as one: it refuses git's `0x0` and `1k`.
      const isBoolean = value !== undefined && section === 'core' && name === 'filemode';
      const said = isBoolean ? String(configBoolean(value) ?? value) : value;
      const setting = said === undefined ? name : settingText(name, said);
      return `${headerText(section, subsection)}\n\t${setting}\n`;
    })
    .join('');
}

/**
 * `author`: the last word on `user.name` and `user.email`; git's own must not reach the file.
 * `ownLineEnds`: rifty converts line ends itself (`line-ends.ts`); `core.autocrlf` is not shown.
 */
export function withShownConfig(
  fs: GitFs,
  dir: string,
  author?: StashAuthor,
  ownLineEnds = false,
): GitFs {
  const isConfig = async (path: string): Promise<boolean> => {
    if (!path?.endsWith('/config')) return false;
    // Without a question to the storage, whose failure would be lost here.
    if (normalizePath(path) === normalizePath(joinPath(dir, '.git/config'))) return true;
    const gitdir = await gitdirOf(fs, dir).catch(absentOnProbe);
    return gitdir !== false && normalizePath(path) === normalizePath(joinPath(gitdir, 'config'));
  };
  const line = (name: keyof StashAuthor) =>
    author ? `\t${settingText(name, author[name].replace(/[\r\n]/g, ''))}\n` : '';
  const user = author ? `[user]\n${line('name')}${line('email')}` : '';
  return {
    promises: {
      ...fs.promises,
      readFile: async (path, options) => {
        if (!(await isConfig(path))) return fs.promises.readFile(path, options);
        const read = fs.promises.readFile(path, 'utf8');
        const config = await (author || fs.commandConfig ? read.catch(absentOnProbe) : read);
        const text = shown(String(config || '') + (fs.commandConfig ?? ''), ownLineEnds) + user;
        return options === undefined ? new TextEncoder().encode(text) : text;
      },
      writeFile: async (path, data, options) => {
        if (await isConfig(path)) throw new Error(`isomorphic-git writes ${path}`);
        await fs.promises.writeFile(path, data, options);
      },
    },
  };
}
