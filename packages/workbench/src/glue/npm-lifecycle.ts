/**
 * How the built-in npm starts a script (@npmcli/run-script, @npmcli/config set-envs, 11.21.3): its
 * environment, and what npm prints when it fails. For `npm run`, the project's own install scripts
 * and those of packages.
 */
import { NODE_PROCESS_IDENTITY } from '@riftydev/runtime-js/internal';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { type NpmSettings, setsProduction } from './npm-config.ts';
import { NPM_ROOT, NPM_VERSION } from './npm-entry.ts';

type Env = Readonly<Record<string, string>>;

const NODE_GYP_BIN = `${NPM_ROOT}/node_modules/@npmcli/run-script/lib/node-gyp-bin`;

/** npm's own environment for one command, before any script: its settings' `env`, and what they say. */
export function npmCommandEnv(
  config: NpmSettings,
  command: string,
  workspace = false,
): Record<string, string> {
  const { version, platform, arch } = NODE_PROCESS_IDENTITY;
  return {
    ...config.env,
    ...(setsProduction(config) && { NODE_ENV: 'production' }),
    COLOR: '0',
    npm_command: command,
    npm_config_user_agent: `npm/${NPM_VERSION} node/${version} ${platform} ${arch} workspaces/${workspace}`,
  };
}

/** One script's environment; `env` is npm's own, `path` the directory of the package. */
export function lifecycleEnv(
  env: Env,
  script: {
    readonly binDir?: string;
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
    result.PATH = [
      ...(script.binDir ? [script.binDir] : []),
      ...binDirectories(path),
      NODE_GYP_BIN,
      env.PATH,
    ].join(':');
  return result;
}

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
  {
    command,
    path,
    workspace,
  }: { readonly command: string; readonly path: string; readonly workspace?: string },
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
    ...(workspace === undefined ? [] : [`workspace ${workspace}`, `location ${path}`]),
    'command failed',
    ...(exit.signal === null ? [] : [`signal ${exit.signal}`]),
    `command sh -c ${command}`,
    ...[exit.stdout, exit.stderr].flatMap((text) => (text?.trim() ? text.trim().split('\n') : [])),
  ];
  return npmError(...lines);
}

export const npmError = (...lines: readonly string[]): string =>
  lines.map((line) => `npm error${line && ` ${line}`}\n`).join('');
