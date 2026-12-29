import { SeveralValuesError, configOutput, keyName, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { renderCheckoutError } from './_git-checkout.ts';
import { GitUsageError } from './_git-options.ts';
import { globalFile, writeGlobal } from './_git-user-config.ts';
import { PatternError, parsePattern } from './_posix-regex.ts';
import { lineMatcher } from './_regex-match.ts';

type Git = ReturnType<typeof makeGit>;
type Action = 'get' | 'get-all' | 'get-regexp' | 'list' | 'add' | 'set';

// Git stops parsing options at the key. A value like "--get" is data.
function parseConfig(args: string[]) {
  let local = false;
  let global = false;
  let nul = false;
  let origin = false;
  let action: Action | undefined;
  const select = (next: Action) => {
    if (action && action !== next)
      throw new GitUsageError(`options '--${next}' and '--${action}' cannot be used together`);
    action = next;
  };
  let at = 1;
  for (; at < args.length; at++) {
    const arg = args[at]!;
    if (!arg.startsWith('-') || arg === '-') break;
    if (arg === '--') {
      at++;
      break;
    }
    if (arg === '--local') local = true;
    else if (arg === '--global') global = true;
    else if (arg === '--null') nul = true;
    else if (arg === '--show-origin') origin = true;
    else if (/^-[lz]+$/.test(arg)) {
      if (arg.includes('l')) select('list');
      if (arg.includes('z')) nul = true;
    } else if (
      arg === '--get' ||
      arg === '--get-all' ||
      arg === '--get-regexp' ||
      arg === '--list' ||
      arg === '--add'
    )
      select(arg.slice(2) as Action);
    else throw new NotImplementedError(`git.config.${arg.replace(/^-+/, '').split('=')[0]}`);
  }
  if (local && global) throw new GitUsageError('only one config file at a time');
  const count = args.length - at;
  const key = args[at] ?? '';
  if (
    at === 1 &&
    ['get', 'set', 'list', 'unset', 'rename-section', 'remove-section', 'edit'].includes(key)
  )
    throw new NotImplementedError(`git.config.${key}`);
  if (!action && !count) throw new NotImplementedError('git.config', 'no key');
  action ??= count === 1 ? 'get' : 'set';
  const write = action === 'set' || action === 'add';
  if (origin && write)
    throw new GitUsageError(
      '--show-origin is only applicable to --get, --get-all, --get-regexp, and --list',
    );
  if (action === 'list' && count) throw new GitUsageError('wrong number of arguments, should be 0');
  if (action === 'add' && count !== 2)
    throw new GitUsageError('wrong number of arguments, should be 2');
  if (action !== 'list' && !count)
    throw new GitUsageError('wrong number of arguments, should be from 1 to 2');
  if (count > (write ? 2 : 1)) throw new NotImplementedError('git.config.value-pattern');
  return { action, local, global, nul, origin, key, write, value: args[at + 1] };
}

export function configWrites(args: string[]): boolean {
  try {
    const plan = parseConfig(args);
    return plan.write && !plan.global;
  } catch {
    return false; // The command reports the parse error.
  }
}

function keyError(key: string) {
  if (key.indexOf('.') <= 0) return 'key does not contain a section';
  if (key.endsWith('.')) return 'key does not contain variable name';
  if (!/^[a-z\d-]+\.(?:.*\.)?[a-z][a-z\d-]*$/i.test(key)) return 'invalid key';
  return undefined;
}

// As for a key, fold only before the first and after the last dot.
function keyPattern(pattern: string) {
  const folded = pattern.replace(/^[^.]+|[^.]+$/g, (part) =>
    part.replace(/[A-Z]/g, (c) => c.toLowerCase()),
  );
  const { node, warnings } = parsePattern(folded, true, false);
  if (warnings.length) throw new PatternError();
  return lineMatcher([node]).test;
}

export async function doConfig(
  g: Git,
  args: string[],
  ctx: CommandContext,
  repo = true,
): Promise<number> {
  try {
    const { action, local, global, nul, origin, key, write, value } = parseConfig(args);
    if (ctx.env.GIT_CONFIG !== undefined) throw new NotImplementedError('git.GIT_CONFIG');
    if (!repo && local)
      throw new GitUsageError('--local can only be used inside a git repository', 128);
    if (!repo && !global && write) throw new GitUsageError('not in a git directory', 128);
    const keyed = action === 'get' || action === 'get-all' || write;
    const error = keyed && keyError(key);
    if (error) {
      ctx.stderr.write(`error: ${error}: ${key}\n`);
      return write && error !== 'invalid key' ? 2 : 1;
    }
    const file = global ? globalFile(ctx) : '.git/config';
    if (write) {
      const save = (path?: string) => g.setConfig(key, value!, action === 'add', path);
      if (global && !file) {
        ctx.stderr.write('error: could not write config file : Directory not empty\n');
        return 4;
      }
      if (global) {
        if (!repo) await g.listConfig('global');
        await writeGlobal(ctx, save);
      } else await save();
      return 0;
    }
    const name = keyName(key);
    const matches = action === 'get-regexp' ? keyPattern(key) : (k: string) => !keyed || k === name;
    const entries = await g.listConfig(
      global ? 'global' : !repo ? 'outside' : local ? 'local' : 'all',
    );
    if (!entries) {
      if (action === 'list')
        throw new GitUsageError(
          `unable to read config file '${file}': No such file or directory`,
          128,
        );
      return 1;
    }
    const found = entries.filter((entry) => matches(entry.key));
    // Unscoped queries follow includes in Git. Never report a partial list.
    if (
      !local &&
      !global &&
      (action !== 'get' || origin || !found.length) &&
      entries.some(({ key }) => /^(include\.path|includeif\..*\.path)$/.test(key))
    )
      throw new NotImplementedError('git.config.include');
    if (action !== 'list' && !found.length) return 1;
    const separator = nul ? '\n' : action === 'list' ? '=' : ' ';
    for (const entry of action === 'get' ? found.slice(-1) : found) {
      const source = origin ? entry.origin + (nul ? '\0' : '\t') : '';
      const label = keyed ? '' : entry.key + (entry.value === undefined ? '' : separator);
      ctx.stdout.write(configOutput(source + label + (entry.value ?? '') + (nul ? '\0' : '\n')));
    }
    return 0;
  } catch (e) {
    if (e instanceof PatternError) {
      ctx.stderr.write(`error: invalid key pattern: ${args.at(-1)}\n`);
      return 6;
    }
    if (e instanceof SeveralValuesError) {
      const advice = `Use a regexp, --add or --replace-all to change ${e.key}.`;
      ctx.stderr.write(`warning: ${e.keyName} has multiple values\n`);
      ctx.stderr.write(`error: ${e.message}\n       ${advice}\n`);
      return 5;
    }
    return renderCheckoutError(e, ctx);
  }
}
