/**
 * `npm config get <key>…` as npm 11.21.3 prints it, for the settings rifty's npm has. Any other
 * setting, flag or `npm config` command is refused by name.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import {
  NPM_REGISTRY,
  type NpmContext,
  isBoolean,
  readNpmConfig,
  withoutKey,
} from './npm-config.ts';
import { npmLog } from './npm-log.ts';
import { NPM_FLAGS, NPM_TEXT_OPTIONS, NPM_VALUE_OPTIONS } from './npm-names.ts';

const DEFAULTS: Readonly<Record<string, string>> = {
  'https-proxy': 'null',
  loglevel: 'notice',
  proxy: 'null',
  registry: NPM_REGISTRY,
};
const NPM_SETTINGS = [...NPM_FLAGS, ...NPM_TEXT_OPTIONS, ...NPM_VALUE_OPTIONS];
/** `lib/commands/config.js`: keys and, by @npmcli/redact, values with a secret in them. */
const SECRET_KEY =
  /^_|^(?:.*:)?(?:auth|authToken|certfile|email|keyfile|password|username)$|^\/\/.*:_/;
const SECRET_VALUE = /:\/\/[^/@]*:[^/@]*@|\bnpms?_[a-z0-9]{36}/i;

export async function npmConfigGet(
  args: readonly string[],
  vfs: Vfs,
  ctx: NpmContext,
  flags: Readonly<Record<string, string>>,
): Promise<number> {
  const [command, ...words] = args;
  const sub = command === 'get' ? command : words.shift();
  if (sub !== 'get') throw new NotImplementedError(`npm.config.${sub ?? 'help'}`);
  const keys = words.filter((word) => !word.startsWith('-'));
  const refused = words.find(
    (word) =>
      word.startsWith('-') &&
      !/^--(?:no-workspaces|workspaces=false|include-workspace-root)$/.test(word),
  );
  if (refused) throw new NotImplementedError('npm.config.get.flag', withoutKey(refused));
  if (keys.length === 0) throw new NotImplementedError('npm.config.list');
  const config = await readNpmConfig(vfs, ctx);
  const { connectedRegistry } = await import('./connected-registry.ts');
  const log = npmLog(ctx);
  const values: string[] = [];
  for (const key of keys) {
    const known = Object.hasOwn(DEFAULTS, key) || isBoolean(key);
    if (!known && NPM_SETTINGS.includes(key) && !SECRET_KEY.test(key))
      throw new NotImplementedError('npm.config.get.key', key);
    const connected = key === 'registry' ? connectedRegistry() : undefined;
    const flag = flags[key] || undefined;
    // npm rewrites the address of the flag alone.
    const typed = key === 'registry' && URL.canParse(flag ?? '') ? new URL(flag!).href : flag;
    const unset = isBoolean(key) ? 'false' : DEFAULTS[key];
    const value = typed ?? config.get(key)?.value ?? connected ?? unset;
    if (SECRET_KEY.test(key) || SECRET_VALUE.test(value ?? '')) {
      log.error(`npm: the ${key} option is protected, and cannot be retrieved in this way\n`);
      return 1;
    }
    values.push(keys.length > 1 ? `${key}=${value}` : String(value));
  }
  // At `silent` too.
  ctx.stdout.write(`${values.join('\n')}\n`);
  return 0;
}
