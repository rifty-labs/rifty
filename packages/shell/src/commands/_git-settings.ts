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
  core.abbrev core.autocrlf core.filemode core.hookspath core.ignorecase core.quotepath core.warnambiguousrefs
  advice.ignoredhook advice.nestedtag tag.gpgsign tag.forcesignannotated commit.cleanup i18n.commitencoding
  log.date log.decorate log.abbrevcommit diff.renames diff.renamelimit format.pretty status.showuntrackedfiles
  branch.autosetupmerge checkout.guess checkout.defaultremote extensions.worktreeconfig
  remote.pushdefault push.default push.autosetupremote push.followtags
  merge.ff pull.ff pull.rebase pull.autostash rebase.autostash`.split(/\s+/),
);
const NAMED =
  /^(?:pretty\.[^.]+|branch\..+\.(?:merge|remote|pushremote|rebase)|remote\..+\.(?:url|pushurl|push|fetch|mirror))$/s;

function supported(key: string, value?: string) {
  if (READ.has(key) || NAMED.test(key)) return true;
  if (key === 'core.pager') return value === 'cat';
  if (key === 'gc.auto') return value === '0';
  return (
    (key === 'color.ui' || key === 'commit.gpgsign' || key === 'maintenance.auto') &&
    value !== undefined &&
    configBoolean(value) === false
  );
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
    if (!supported(key, value)) throw new NotImplementedError(`git.c.${key}`);
    if (verb !== 'config') {
      if (
        value === undefined &&
        /^(core\.(abbrev|hookspath)|(user|author|committer)\.(name|email))$/.test(key)
      )
        bad(`missing value for '${key}'`, key);
      if (
        value !== undefined &&
        /^(core\.(filemode|autocrlf|ignorecase|quotepath|warnambiguousrefs)|advice\.(nestedtag|ignoredhook))$/.test(
          key,
        ) &&
        !(key === 'core.autocrlf' && value === 'input') &&
        configBoolean(value) === undefined
      )
        throw new GitUsageError(`bad boolean config value '${value}' for '${key}'`, 128);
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
