/**
 * npm 11.21.3's own reading of its settings (`@npmcli/config`), over the project's files. A program's
 * paths throughout: `toOwner` says where the file is. Loaded by a command that is npm.
 */
import { Buffer, NotImplementedError, loadBuiltin } from '@riftydev/io';
import { connectedRegistry } from '@riftydev/net';
import { NODE_PROCESS_IDENTITY, RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';
import type { Vfs } from '@riftydev/vfs';
import type { NpmConfigSource, NpmSettings } from '../npm-config.ts';
import { NPM_ROOT, NPM_VERSION } from '../npm-entry.ts';
import createNpmConfig from './generated/npm-config.js';

const NODE_GYP = `${NPM_ROOT}/node_modules/node-gyp/bin/node-gyp.js`;

/** npm's own `npmrc`, as the npm of the image has it: under any other source. */
const builtin = (registry: string | undefined) =>
  registry && `registry=${registry.replace(/\/?$/, '/')}\n`;

/** Asked only when a setting is an address. */
function parseUrl(text: string): object {
  const url = loadBuiltin('url') as { parse(text: string): object } | null;
  if (url === null) throw new Error("npm's settings need node:url, which has not loaded");
  try {
    return url.parse(text);
  } catch {
    // Not Node's own words: they quote the text.
    throw new Error("an address in npm's settings is not a URL");
  }
}

export async function loadNpmConfig(vfs: Vfs, source: NpmConfigSource): Promise<NpmSettings> {
  const {
    cwd,
    env = {},
    args = [],
    toOwner = (path) => path,
    findPrefix = async (named) => named ?? cwd,
    registry = connectedRegistry(),
  } = source;
  const readFile = async (path: string): Promise<string> => {
    const text = path === `${NPM_ROOT}/npmrc` ? builtin(registry) : undefined;
    if (text) return text;
    const file = toOwner(path);
    if (file !== null && (await vfs.exists(file))) return await vfs.readFileText(file);
    throw Object.assign(new Error(`no such file: ${path}`), { code: 'ENOENT' });
  };
  const readFileSync = (path: string) => {
    throw new NotImplementedError('npm.config.certfile', path);
  };
  const host: Readonly<Record<string, object>> = {
    buffer: { Buffer },
    fs: { readFileSync },
    'fs/promises': { readFile },
    os: { homedir: () => env.HOME ?? RIFTY_ACCOUNT.homedir },
    url: { URL, parse: parseUrl },
    [`${NPM_ROOT}/package.json`]: { version: NPM_VERSION },
  };
  const said: NpmSettings['said'][number][] = [];
  const npm = createNpmConfig(
    (name) => {
      const module = host[name];
      if (module === undefined) throw new Error(`npm's config asked for ${name}`);
      return module;
    },
    {
      ...{ env: {}, platform: 'linux', cwd: () => cwd },
      emit(event: string, level: string, ...words: readonly unknown[]) {
        if (event === 'log' && (level === 'warn' || level === 'error'))
          said.push({ level, text: npm.redactLog(`npm ${level} ${words.join(' ')}\n`) });
      },
    },
  );
  const { definitions } = npm.settings;
  const withDefault = (key: string, value: string) => ({ ...definitions[key], default: value });
  const config = new npm.Config({
    ...npm.settings,
    definitions: {
      ...definitions,
      editor: withDefault('editor', env.EDITOR || env.VISUAL || 'vi'),
      'node-gyp': withDefault('node-gyp', NODE_GYP),
    },
    // By npm's names of the options, not Arborist's.
    flatten: (data: Readonly<Record<string, unknown>>, flat: Record<string, unknown>) => {
      for (const key of Object.keys(data))
        if (key in definitions || /@.*:registry$/i.test(key) || key.startsWith('//'))
          flat[key] = data[key];
    },
    npmPath: NPM_ROOT,
    // A shell says where it is.
    env: Object.assign(Object.create({ PWD: cwd }), env),
    argv: ['node', 'npm', ...args],
    platform: 'linux',
    execPath: NODE_PROCESS_IDENTITY.execPath,
    cwd,
    warn: false,
  });
  config.loadLocalPrefix = async () => {
    // Its own: each source inherits from the one below.
    const { prefix } = { ...config.data.get('cli')?.data } as { prefix?: string };
    config.localPrefix = await findPrefix(prefix || undefined);
    config.localPackage = true;
  };
  await config.load();
  // npm's display asks for them here, so a value `validate` drops still counts, bar the next line.
  void config.flat;
  const scope = config.get('scope') as string | undefined;
  if (scope && !scope.startsWith('@')) config.set('scope', `@${scope}`, config.find('scope')!);
  if (config.get('force'))
    said.push({
      level: 'warn',
      text: 'npm warn using --force Recommended protections disabled.\n',
    });
  config.logWarnings();
  return Object.assign(config, { npm, said });
}
