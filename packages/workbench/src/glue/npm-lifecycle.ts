/**
 * How the built-in npm starts a script (@npmcli/run-script, @npmcli/config set-envs, 11.21.3): its
 * environment, and what npm prints when it fails. For `npm run`, the project's own install scripts
 * and those of packages.
 */
import { NODE_PROCESS_IDENTITY, RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { NPM_CLI, NPM_ROOT } from './npm-route.ts';

type Env = Readonly<Record<string, string>>;

const NPM_VERSION = '11.21.3';
/** npm is in `/usr/local/lib/node_modules`: its global prefix. */
const GLOBAL_PREFIX = '/usr/local';
const NODE_GYP = `${NPM_ROOT}/node_modules/node-gyp/bin/node-gyp.js`;
const NODE_GYP_BIN = `${NPM_ROOT}/node_modules/@npmcli/run-script/lib/node-gyp-bin`;

/** What npm adds to its own environment for one command, before any script. */
export function npmCommandEnv(
  env: Env,
  npm: {
    readonly command: string;
    /** Where npm was started. */
    readonly cwd: string;
    /** The project. */
    readonly prefix: string;
    /** `--prefix`: npm takes it for the global one too. */
    readonly explicitPrefix: boolean;
    /** `npm_config_*` of npm's settings. */
    readonly settings: Env;
  },
): Record<string, string> {
  const home = env.HOME ?? RIFTY_ACCOUNT.homedir;
  const { execPath, version, platform, arch } = NODE_PROCESS_IDENTITY;
  const globalPrefix = npm.explicitPrefix ? npm.prefix : env.npm_config_prefix || GLOBAL_PREFIX;
  return {
    npm_config_cache: joinPath(home, '.npm'),
    npm_config_globalconfig: `${globalPrefix}/etc/npmrc`,
    npm_config_init_module: joinPath(home, '.npm-init.js'),
    npm_config_noproxy: '',
    npm_config_userconfig: joinPath(home, '.npmrc'),
    ...env,
    COLOR: '0',
    EDITOR: env.EDITOR || env.VISUAL || 'vi',
    HOME: home,
    INIT_CWD: npm.cwd,
    NODE: execPath,
    npm_command: npm.command,
    npm_config_global_prefix: globalPrefix,
    npm_config_local_prefix: npm.prefix,
    npm_config_node_gyp: NODE_GYP,
    npm_config_npm_version: NPM_VERSION,
    npm_config_prefix: globalPrefix,
    ...npm.settings,
    npm_config_user_agent: `npm/${NPM_VERSION} node/${version} ${platform} ${arch} workspaces/false`,
    npm_execpath: NPM_CLI,
    npm_node_execpath: execPath,
  };
}

/** One script's environment; `env` is npm's own, `path` the directory of the package. */
export function lifecycleEnv(
  env: Env,
  script: {
    readonly event: string;
    readonly command: string;
    readonly path: string;
    readonly manifest: Readonly<Record<string, unknown>>;
  },
): Record<string, string> {
  const { event, command, path, manifest } = script;
  const { name, version, config, engines } = manifest;
  const result: Record<string, string> = {
    ...env,
    ...packageEnv({ name, version, config, engines, bin: binOf(manifest) }, 'npm_package_'),
    npm_package_json: joinPath(path, 'package.json'),
    npm_lifecycle_event: event,
    npm_lifecycle_script: command,
  };
  // npm sets no PATH where the caller has none: `sh` takes its default.
  if (env.PATH !== undefined)
    result.PATH = [...binDirectories(path), NODE_GYP_BIN, ...unique(env.PATH.split(':'))].join(':');
  return result;
}

const unique = (paths: readonly string[]) => [...new Set(paths)];

function binDirectories(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  return [...parts.keys(), parts.length]
    .reverse()
    .map((count) => `/${[...parts.slice(0, count), 'node_modules', '.bin'].join('/')}`);
}

/** npm-normalize-package-bin. */
function binOf({ name, bin }: Readonly<Record<string, unknown>>): Record<string, string> {
  const declared: Record<string, unknown> =
    typeof bin === 'string'
      ? typeof name === 'string'
        ? { [name]: bin }
        : {}
      : Array.isArray(bin)
        ? Object.fromEntries(bin.map((path) => [String(path), path]))
        : bin && typeof bin === 'object'
          ? (bin as Record<string, unknown>)
          : {};
  const rooted = (path: string) => normalizePath(`/${path.replaceAll('\\', '/')}`).slice(1);
  return Object.fromEntries(
    Object.entries(declared).flatMap(([key, target]) => {
      const command = rooted(key.replaceAll(':', '/')).split('/').at(-1);
      const path = typeof target === 'string' ? rooted(target) : '';
      return command && path ? [[command, path]] : [];
    }),
  );
}

/** run-script `package-envs.js`. */
function packageEnv(
  values: Readonly<Record<string, unknown>>,
  prefix: string,
  env: Record<string, string> = {},
): Record<string, string> {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (value === null || value === false) env[`${prefix}${key}`] = '';
    else if (Array.isArray(value))
      for (const [index, item] of value.entries())
        packageEnv({ [`${key}_${index}`]: item }, prefix, env);
    else if (typeof value === 'object')
      packageEnv(value as Record<string, unknown>, `${prefix}${key}_`, env);
    else env[`${prefix}${key}`] = String(value);
  }
  return env;
}

/** npm's report of a failed script, without its last line: rifty keeps no debug log. */
export function scriptFailureReport(
  { command, path }: { readonly command: string; readonly path: string },
  exit: {
    readonly code: number | null;
    readonly signal: string | null;
    readonly stdout?: string;
    readonly stderr?: string;
  },
): string {
  const lines = [
    ...(exit.signal === null ? [`code ${exit.code}`] : []),
    `path ${path}`,
    'command failed',
    ...(exit.signal === null ? [] : [`signal ${exit.signal}`]),
    `command sh -c ${command}`,
    ...[exit.stdout, exit.stderr].flatMap((text) => (text?.trim() ? text.trim().split('\n') : [])),
  ];
  return lines.map((line) => `npm error ${line}\n`).join('');
}
