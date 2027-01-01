/**
 * npm 11.21.3's own reading of its settings (`@npmcli/config`), over the project's files. A program's
 * paths throughout: `toOwner` says where the file is. Loaded by a command that is npm.
 */
import { Buffer, NotImplementedError, loadBuiltin } from '@riftydev/io';
import { connectedRegistry } from '@riftydev/net';
import { NODE_PROCESS_IDENTITY, RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';
import type { Vfs } from '@riftydev/vfs';
import type { NpmConfigSource, NpmOmitted, NpmSettings } from '../npm-config.ts';
import { NPM_ROOT, NPM_VERSION } from '../npm-entry.ts';
import createNpmConfig, { type NpmConfig } from './generated/npm-config.js';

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

const OMIT_SETTINGS = ['omit', 'include', 'only', 'production', 'also', 'dev', 'optional'];
/** An install of npm's looks for no other in `omit`. */
const OMITTED_TYPES = ['dev', 'optional', 'peer'];

/**
 * `buildOmitList` of npm's `definitions.js`, which the bundle has not. npm works it out at each source
 * that has one of these, from the weakest up, and the next inherits the result: `include` below a
 * `production` above still puts back, and `NODE_ENV` stays set.
 */
function omitted(config: NpmConfig): NpmOmitted {
  let keys = new Map<string, string>();
  let include: string[] = [];
  let production = false;
  for (const { data } of config.data.values()) {
    if (!OMIT_SETTINGS.some((key) => Object.hasOwn(data, key))) continue;
    // `null` and `false` are no list, and no error to npm.
    if (Object.hasOwn(data, 'omit')) {
      const own = (data.omit || []) as string[];
      keys = new Map(
        OMITTED_TYPES.filter((type) => own.includes(type)).map((type) => [type, 'omit']),
      );
    }
    if (Object.hasOwn(data, 'include')) include = [...((data.include || []) as string[])];
    const isOnly = /^prod(uction)?$/.test(String(data.only));
    if (isOnly || data.production) keys.set('dev', isOnly ? 'only' : 'production');
    else if (data.production === false) include.push('dev');
    if (/^dev/.test(String(data.also)) || data.dev) include.push('dev');
    if (data.optional === false) keys.set('optional', 'optional');
    else if (data.optional === true) include.push('optional');
    for (const type of include) keys.delete(type);
    production ||= keys.has('dev');
  }
  return { keys, production };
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
    // It adds to it.
    env: { ...env },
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
  const leftOut = omitted(config);
  const scope = config.get('scope') as string | undefined;
  if (scope && !scope.startsWith('@')) config.set('scope', `@${scope}`, config.find('scope')!);
  if (config.get('force'))
    said.push({
      level: 'warn',
      text: 'npm warn using --force Recommended protections disabled.\n',
    });
  return Object.assign(config, { npm, said, omitted: leftOut });
}
