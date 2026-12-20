import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmSource } from '../../../../../tools/publishing/npm-image.mjs';

/**
 * What a built-in `npm run` script's `sh -c` line sees of the login + terminal baseline
 * (ADR-0624), per variable: inherited, `env -u VAR npm run x`, `VAR= npm run x`.
 * Oracle: rifty's pinned npm 11.21.3 (the vendored tarball the npm image is built from) under
 * Node 24.16.0, live; stock Node 24.16.0 bundles 11.13.0.
 */
export const NPM_SCRIPT_ENV_VARS = [
  'HOME',
  'USER',
  'SHELL',
  'PATH',
  'TERM',
  'COLORTERM',
  'LANG',
] as const;
type Var = (typeof NPM_SCRIPT_ENV_VARS)[number];
type Case = 'inherited' | 'unset' | 'empty';
export type NpmScriptEnvTable = Record<Var, Record<Case, string>>;

// `env`: what is exported (no line: unset); `sh PATH`: the line's own PATH (dash's default).
export const NPM_SCRIPT_ENV_PACKAGE = `${JSON.stringify({
  name: 'env',
  version: '1.0.0',
  scripts: { x: 'env; echo "sh PATH=$PATH"' },
})}\n`;

export const npmScriptEnvLines = (name: Var): Record<Case, string> => ({
  inherited: 'npm run x',
  unset: `env -u ${name} npm run x`,
  empty: `${name}= npm run x`,
});

const DASH_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

/**
 * Node's readings: `inherited` = the baseline's value, `home` = the account's, `∅` = not
 * exported, `dash default` = not exported, dash's own PATH for the line.
 */
export const NPM_SCRIPT_ENV: NpmScriptEnvTable = {
  HOME: { inherited: 'inherited', unset: 'home', empty: '' },
  USER: { inherited: 'inherited', unset: '∅', empty: '' },
  SHELL: { inherited: 'inherited', unset: '∅', empty: '' },
  PATH: {
    inherited: '<npm .bin prefix>:inherited',
    unset: 'dash default',
    empty: '<npm: spawn sh ENOENT>',
  },
  TERM: { inherited: 'inherited', unset: '∅', empty: '' },
  COLORTERM: { inherited: 'inherited', unset: '∅', empty: '' },
  LANG: { inherited: 'inherited', unset: '∅', empty: '' },
};

/**
 * Declared (`backlog/shell/shell-state-environment-profile.md` item 5, npm-run overlays): npm
 * prefixes PATH with every upward `node_modules/.bin` and node-gyp-bin; an empty PATH leaves it
 * that prefix alone, so npm's own `sh` spawn fails. The built-in npm finds bins without PATH.
 */
export const NPM_SCRIPT_ENV_RIFTY: NpmScriptEnvTable = {
  ...NPM_SCRIPT_ENV,
  PATH: { ...NPM_SCRIPT_ENV.PATH, inherited: 'inherited', empty: '' },
};

/** A script's output as a table cell, the baseline and account home named. */
export function npmScriptEnvCells(
  name: Var,
  output: string,
  baseline: Readonly<Record<string, string>>,
  home: string,
): string {
  const lines = output.split('\n');
  const sh = lines.find((text) => text.startsWith('sh PATH='))?.slice('sh PATH='.length);
  if (sh === undefined) return output.trim();
  const value = lines.find((text) => text.startsWith(`${name}=`))?.slice(name.length + 1);
  if (value === undefined) return name === 'PATH' && sh === DASH_PATH ? 'dash default' : '∅';
  const prefix = /^(?:[^:]*\/node_modules\/\.bin:|[^:]*\/node-gyp-bin:)+/u;
  const cell = (text: string) =>
    text === baseline[name] ? 'inherited' : name === 'HOME' && text === home ? 'home' : text;
  return name === 'PATH' && prefix.test(value)
    ? `<npm .bin prefix>:${cell(value.replace(prefix, ''))}`
    : cell(value);
}

/** Runs each line through `run` and tabulates. */
export async function npmScriptEnvTable(
  run: (line: string) => Promise<string>,
  baseline: Readonly<Record<string, string>>,
  home: string,
): Promise<NpmScriptEnvTable> {
  const table = {} as NpmScriptEnvTable;
  for (const name of NPM_SCRIPT_ENV_VARS) {
    const lines = npmScriptEnvLines(name);
    table[name] = {
      inherited: npmScriptEnvCells(name, await run(lines.inherited), baseline, home),
      unset: npmScriptEnvCells(name, await run(lines.unset), baseline, home),
      empty: npmScriptEnvCells(name, await run(lines.empty), baseline, home),
    };
  }
  return table;
}

/** The table under real npm 11.21.3, with the env built as `env -u` / `VAR=` would. */
export async function npmScriptEnvOracle(): Promise<NpmScriptEnvTable> {
  if (process.version !== 'v24.16.0') throw new Error(`npm oracle: Node ${process.version}`);
  const archive = readFileSync(
    fileURLToPath(new URL(`../../../../../${npmSource}`, import.meta.url)),
  );
  const sha512 = createHash('sha512').update(archive).digest('base64');
  if (
    sha512 !==
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg=='
  )
    throw new Error(`npm oracle: ${npmSource} sha512 ${sha512}`);
  const dir = mkdtempSync(join(tmpdir(), 'rifty-npm-script-env-'));
  try {
    execFileSync('tar', ['-xzf', '-', '-C', dir], { input: archive });
    const npmCli = join(dir, 'package', 'bin', 'npm-cli.js');
    const version = JSON.parse(readFileSync(join(dir, 'package', 'package.json'), 'utf8')).version;
    if (version !== '11.21.3') throw new Error(`npm oracle: npm ${version}, not 11.21.3`);
    const app = join(dir, 'app');
    mkdirSync(app);
    writeFileSync(join(app, 'package.json'), NPM_SCRIPT_ENV_PACKAGE);
    const baseline = {
      HOME: join(dir, 'home'),
      USER: 'oracle',
      SHELL: '/bin/sh',
      PATH: '/usr/bin:/bin',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'en_US.UTF-8',
    };
    // npm's cache and logs stay in `dir` whatever HOME is; npm_config_* are not table rows.
    const own = {
      npm_config_cache: join(dir, 'cache'),
      npm_config_logs_dir: join(dir, 'logs'),
      npm_config_update_notifier: 'false',
      npm_config_loglevel: 'error',
    };
    const run = async (line: string): Promise<string> => {
      const env: Record<string, string> = { ...baseline, ...own };
      const unset = /^env -u (\w+) /u.exec(line)?.[1];
      const empty = /^(\w+)= /u.exec(line)?.[1];
      if (unset !== undefined) delete env[unset];
      if (empty !== undefined) env[empty] = '';
      const result = spawnSync(process.execPath, [npmCli, 'run', 'x'], {
        cwd: app,
        env,
        encoding: 'utf8',
      });
      if (result.status === 0) return result.stdout;
      if (/spawn sh ENOENT/u.test(result.stderr)) return '<npm: spawn sh ENOENT>';
      throw new Error(`npm oracle: ${line}: ${result.stderr}`);
    };
    return await npmScriptEnvTable(run, baseline, userInfo().homedir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
