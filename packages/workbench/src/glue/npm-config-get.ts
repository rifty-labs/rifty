/**
 * `npm config get <key>…` as npm 11.21.3 prints it. Any other flag or `npm config` command is refused
 * by name.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { NpmContext, NpmSettings } from './npm-config.ts';
import { npmLog } from './npm-log.ts';
import { withoutKey } from './npm-without-key.ts';

/** npm takes their defaults from the terminal and the environment. */
const NOT_KNOWN = ['color', 'omit', 'progress', 'shell', 'unicode', 'user-agent'];
/** What npm calls protected; `npm-registry-settings.parity.test.ts`. */
const SECRET_KEY =
  /^_|^(?:.*:)?(?:auth|authToken|certfile|email|keyfile|password|username)$|^\/\/.*:_/;

export function npmConfigGet(
  args: readonly string[],
  ctx: NpmContext & { readonly config: NpmSettings },
): number {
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
  const values: string[] = [];
  for (const key of keys) {
    if (NOT_KNOWN.includes(key)) throw new NotImplementedError('npm.config.get.key', key);
    const value = ctx.config.get(key);
    if (SECRET_KEY.test(key) || ctx.config.npm.redact(value) !== value) {
      npmLog(ctx).error(
        `npm: the ${key} option is protected, and cannot be retrieved in this way\n`,
      );
      return 1;
    }
    values.push(keys.length > 1 ? `${key}=${value}` : String(value));
  }
  // At `silent` too.
  ctx.stdout.write(`${values.join('\n')}\n`);
  return 0;
}
