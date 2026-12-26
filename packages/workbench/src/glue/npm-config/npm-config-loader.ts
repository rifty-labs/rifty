/**
 * npm 11.21.3's own reading of its settings (`@npmcli/config`), over the project's files. A program's
 * paths throughout: `toOwner` says where the file is. Loaded by a command that is npm.
 */
import { Buffer, NotImplementedError } from '@riftydev/io';
import { connectedRegistry } from '@riftydev/net';
import { NODE_PROCESS_IDENTITY, RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';
import type { Vfs } from '@riftydev/vfs';
import type { NpmConfigSource, NpmSettings } from '../npm-config.ts';
import { NPM_ROOT, NPM_VERSION } from '../npm-entry.ts';
import { withoutKey } from '../npm-without-key.ts';
import createNpmConfig from './generated/npm-config.js';

const NODE_GYP = `${NPM_ROOT}/node_modules/node-gyp/bin/node-gyp.js`;

/** npm's own `npmrc`, as the npm of the image has it: under any other source. */
const builtin = () => {
  const registry = connectedRegistry();
  return registry && `registry=${registry.replace(/\/?$/, '/')}\n`;
};

/** What nopt's `url` reads of `url.parse`; the login as that writes it. */
function parseUrl(text: string): { readonly host?: string; readonly href: string } {
  if (!/^[a-z][\w+.-]*:\/\//i.test(text) || !URL.canParse(text)) return { href: text };
  const { host, href, username, password } = new URL(text);
  if (!username) return { host, href };
  const login = decodeURIComponent(password ? `${username}:${password}` : username);
  const written = encodeURIComponent(login).replace(/%3A/i, ':');
  return { host, href: href.replace(/\/\/[^@/]*@/, () => `//${written}@`) };
}

export async function loadNpmConfig(vfs: Vfs, source: NpmConfigSource): Promise<NpmSettings> {
  const {
    cwd,
    prefix = cwd,
    isGlobalPrefix,
    env = {},
    args = [],
    toOwner = (path) => path,
  } = source;
  const readFile = async (path: string): Promise<string> => {
    const text = path === `${NPM_ROOT}/npmrc` ? builtin() : undefined;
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
          said.push({ level, text: `npm ${level} ${withoutKey(words.join(' '))}\n` });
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
    flatten: () => {},
    npmPath: NPM_ROOT,
    // A shell says where it is.
    env: Object.assign(Object.create({ PWD: cwd }), env),
    argv: ['node', 'npm', ...(isGlobalPrefix ? [`--prefix=${prefix}`] : []), ...args],
    platform: 'linux',
    execPath: NODE_PROCESS_IDENTITY.execPath,
    cwd,
    warn: false,
  });
  config.loadLocalPrefix = async () => {
    config.localPrefix = prefix;
    config.localPackage = true;
  };
  await config.load();
  if (config.get('force'))
    said.push({
      level: 'warn',
      text: 'npm warn using --force Recommended protections disabled.\n',
    });
  config.logWarnings();
  return Object.assign(config, { args, npm, said });
}
