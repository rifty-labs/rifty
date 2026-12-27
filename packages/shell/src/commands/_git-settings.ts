/** Command-line configuration, including what git passed through a hook. */
import { abbrevOf, configBoolean, headerText, keyName, settingText } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { GitUsageError } from './_git-options.ts';

type Entry = [key: string, value?: string];
function split(text: string): Entry {
  const at = text.indexOf('=');
  return at < 0 ? [text] : [text.slice(0, at), text.slice(at + 1)];
}

// Git quotes even !, and distinguishes a bare key from an empty value.
const quote = (s: string) => `'${s.replace(/['!]/g, "'\\$&'")}'`;
const unquote = (s: string) => s.slice(1, -1).replace(/'\\(['!])'/g, '$1');

function bad(reason: string, key?: string): never {
  const what = key ? `'${key}' from ` : '';
  throw new GitUsageError(
    `error: ${reason}\nfatal: unable to parse ${what}command-line config`,
    128,
  );
}

function inherited(env: Record<string, string>): Entry[] {
  const entries: Entry[] = [];
  const count = env.GIT_CONFIG_COUNT || '0';
  if (!/^\+?\d+$/.test(count) || Number(count) > 0x7fffffff) bad('bogus count in GIT_CONFIG_COUNT');
  for (let i = 0; i < Number(count); i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`];
    const value = env[`GIT_CONFIG_VALUE_${i}`];
    if (key === undefined) bad(`missing config key GIT_CONFIG_KEY_${i}`);
    if (value === undefined) bad(`missing config value GIT_CONFIG_VALUE_${i}`);
    entries.push([key, value]);
  }
  const text = env.GIT_CONFIG_PARAMETERS?.trim() ?? '';
  // Also accept the older 'key=value' spelling. Never evaluate shell text.
  const pair = /('(?:[^']|'\\['!]')*')(?:(=)('(?:[^']|'\\['!]')*')?)?(?:\s+|$)/y;
  for (let at = 0; at < text.length; at = pair.lastIndex) {
    pair.lastIndex = at;
    const parts = pair.exec(text);
    if (!parts) bad('bogus format in GIT_CONFIG_PARAMETERS');
    const key = unquote(parts[1]!);
    entries.push(!parts[2] ? split(key) : parts[3] ? [key, unquote(parts[3])] : [key]);
  }
  return entries;
}

/** Settings read by rifty. submodule.recurse stays out until stash recovery works. */
const READ = new Set(
  `user.name user.email author.name author.email committer.name committer.email
  core.abbrev core.hookspath core.quotepath core.warnambiguousrefs init.defaultbranch
  advice.detachedhead advice.ignoredhook advice.nestedtag commit.cleanup i18n.commitencoding
  log.date log.decorate log.abbrevcommit diff.renames diff.renamelimit status.showuntrackedfiles
  checkout.guess checkout.defaultremote extensions.worktreeconfig
  remote.pushdefault push.default push.autosetupremote push.followtags
  merge.ff pull.ff pull.rebase pull.autostash rebase.autostash`.split(/\s+/),
);
/** Not `remote.<name>.*` and what a branch follows: git adds those to the file's, and writes the file by the file alone. */
const NAMED = /^(?:pretty\.[^.]+|branch\..+\.(?:pushremote|rebase))$/s;
/** Any value of these changes nothing here: no other owner of files, no Windows paths. */
const IDLE = /^(?:safe\.directory|core\.longpaths)$/;
/** The value that asks for what rifty does anyway. */
const ONLY: Readonly<Record<string, boolean | RegExp>> = {
  'color.ui': /^(?:never|auto|false|no|off|0|)$/i,
  'branch.autosetupmerge': /^(?:simple|true|yes|on|1|false|no|off|0|)$/i,
  'core.autocrlf': false,
  'core.filemode': true,
  'core.fsmonitor': false,
  'core.ignorecase': false,
  'core.pager': /^(?:cat|)$/,
  'credential.helper': /^$/,
  'commit.gpgsign': false,
  'gc.auto': /^0$/,
  'maintenance.auto': false,
  'tag.gpgsign': false,
  'tag.forcesignannotated': false,
};

/** git reads these for any command and stops at another word. */
const BOOLEAN =
  /^(?:core\.(?:filemode|ignorecase|quotepath|warnambiguousrefs)|advice\.(?:detachedhead|nestedtag|ignoredhook))$/;

/** A new one needs its row in `git-accepted-settings.integration.test.ts`. */
export const ACCEPTED: readonly string[] = [...READ, ...Object.keys(ONLY)];

function supported(key: string, value = 'true') {
  if (READ.has(key) || NAMED.test(key) || IDLE.test(key)) return true;
  const only = Object.hasOwn(ONLY, key) ? ONLY[key] : undefined;
  return only instanceof RegExp ? only.test(value) : only === (configBoolean(value) ?? 'bad');
}

export function commandSettings(env: Record<string, string>, options: string[], verb?: string) {
  const entries = inherited(env);
  let parameters = env.GIT_CONFIG_PARAMETERS ?? '';
  for (const option of options) {
    const pair = split(option);
    entries.push(pair);
    const [key, value] = pair;
    parameters += `${(parameters ? ' ' : '') + quote(key)}=${value === undefined ? '' : quote(value)}`;
  }
  let commandConfig = '';
  for (const [raw, value] of entries) {
    if (!raw.includes('.')) bad(`key does not contain a section: ${raw}`);
    const parts = /^([a-z\d-]+)\.(?:(.*)\.)?([a-z][a-z\d-]*)$/i.exec(raw);
    if (!parts) bad(`invalid key: ${raw}`);
    const key = keyName(raw);
    if (verb !== 'config' && BOOLEAN.test(key) && value && configBoolean(value) === undefined)
      throw new GitUsageError(`bad boolean config value '${value}' for '${key}'`, 128);
    if (!supported(key, value)) throw new NotImplementedError(`git.c.${key}`);
    if (verb !== 'config') {
      if (
        value === undefined &&
        /^(core\.(abbrev|hookspath)|(user|author|committer)\.(name|email))$/.test(key)
      )
        bad(`missing value for '${key}'`, key);
      if (key === 'core.abbrev') {
        try {
          abbrevOf(value);
        } catch (e) {
          if (!(e instanceof Error)) throw e;
          if (e.message.startsWith('abbrev length')) bad(e.message, key);
          throw new GitUsageError(e.message.replace(' in file .git/config:', ':'), 128);
        }
      }
    }
    const name = parts[3]!;
    commandConfig += `\n${headerText(parts[1]!, parts[2])}\n\t${value === undefined ? name : settingText(name, value)}\n`;
  }
  return {
    commandConfig,
    env: options.length ? { ...env, GIT_CONFIG_PARAMETERS: parameters } : env,
  };
}
