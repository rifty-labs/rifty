/**
 * npm's commands that run a project's scripts, and the entry of the built-in npm: what a host
 * without the installer, and a `npm` started by a program, need of it.
 */
import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import { matchesGlob } from '@riftydev/runtime-js/builtins/path';
import type { CommandContext, ShellCommand, ShellCommandResult } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';
import {
  type NpmContext,
  type NpmSettings,
  type NpmWords,
  npmSettings,
  npmWords,
  validateSettings,
} from './npm-config.ts';
import { GLOBAL_ROOT, NPM_VERSION } from './npm-entry.ts';
import { lifecycleEnv, npmCommandEnv, npmError, scriptFailureReport } from './npm-lifecycle.ts';
import { type NpmLog, isNpmFailure, npmLog, validateLogLevel } from './npm-log.ts';
import { readPackageJsonScripts } from './npm-package-json.ts';
import { globalInstall, npmCommandName } from './npm-route.ts';
import { appendScriptArguments } from './npm-script-arguments.ts';
import type { NpmShellCommandDeps } from './npm-shell-command.ts';

export type NpmInstallCommand = 'install' | 'ci' | 'uninstall';
const isInstall = (command: string | undefined): command is NpmInstallCommand =>
  command === 'install' || command === 'ci' || command === 'uninstall';
/** `args`: the options, then the operands. */
export type NpmInstallHandler = (
  args: readonly string[],
  ctx: NpmContext,
  command: NpmInstallCommand,
) => ShellCommandResult | Promise<ShellCommandResult>;

export type NpmScriptCommandDeps = Pick<
  NpmShellCommandDeps,
  'vfs' | 'runScript' | 'mapInvocationContext' | 'toGuestPath' | 'relayed' | 'onProjectInstalled'
>;

/** Existing npm parsing/lifecycles for hosts whose installation has a separate owner. */
export function createNpmScriptShellCommand(
  deps: NpmScriptCommandDeps,
  install?: NpmInstallHandler,
): ShellCommand {
  return npmCommand(
    deps,
    install ??
      (() => {
        throw new NotImplementedError('sandbox.project.npm-install', 'use toolchain.install');
      }),
  );
}

/**
 * The one reading of an `npm …`: its words, its environment and the files they name. A typed npm, a
 * program's and the install of an opened project all begin here, with what they were given.
 */
export async function readNpm(
  deps: Pick<NpmScriptCommandDeps, 'vfs' | 'mapInvocationContext' | 'toGuestPath'>,
  typed: readonly string[],
  given: CommandContext,
  /** The connected registry, where the realm does not know it yet. */
  registry?: string,
): Promise<{ readonly words: NpmWords; readonly ctx: NpmContext }> {
  const at = (cwd: string) => {
    const context = { ...given, cwd };
    return deps.mapInvocationContext?.(context) ?? context;
  };
  let mapped = given;
  let member: string | undefined;
  const config = await npmSettings(deps.vfs, {
    cwd: given.cwd,
    env: given.env,
    args: typed,
    registry,
    toOwner(path) {
      try {
        return at(path).cwd;
      } catch {
        // No program can write there.
        return null;
      }
    },
    async findPrefix(named) {
      mapped = at(named ?? given.cwd);
      if (named === undefined) {
        const project = await npmProject(deps.vfs, mapped.cwd);
        member = project.member;
        mapped = { ...mapped, cwd: project.prefix };
      }
      return deps.toGuestPath?.(mapped.cwd) ?? mapped.cwd;
    },
  });
  validateLogLevel(config);
  const calledFrom = at(given.cwd).cwd;
  const cwd = member ?? mapped.cwd;
  const isMember = member !== undefined;
  return {
    words: npmWords(config),
    ctx: { ...mapped, cwd, isMember, env: { ...config.env }, config, calledFrom },
  };
}

/** npm's own answer: an environment's `0` is its `false` once npm has validated it. */
function isGlobalInstall(config: NpmSettings): boolean {
  if (!isInstall(npmCommandName(config.parsedArgv.remain[0] ?? ''))) return false;
  try {
    validateSettings(config);
  } catch {
    // Refused by it later (`checkSettings`).
  }
  return !!config.get('global') || config.get('location') === 'global';
}

/** What npm says of its settings, then its refusal of them. */
export function checkSettings({ config }: NpmContext, log: NpmLog): void {
  try {
    validateSettings(config);
    config.logWarnings();
  } finally {
    for (const { level, text } of config.said) log[level](text);
  }
}

/** The `npm install` nobody typed: as from a shell in `cwd` that has `login`. */
export async function untypedInstall(
  deps: Parameters<typeof readNpm>[0],
  cwd: string,
  login: Readonly<Record<string, string>>,
  say: (text: string | Uint8Array) => void,
  registry?: string,
): Promise<NpmContext> {
  const stdout = { write: say };
  const shell = { cwd, env: { ...login, PWD: cwd }, stdout, stderr: stdout };
  const { ctx } = await readNpm(deps, ['install'], shell, registry);
  refuseMember(ctx);
  refuseOtherPackages(ctx, 'install');
  checkSettings(ctx, npmLog(ctx));
  return ctx;
}

export function npmCommand(deps: NpmScriptCommandDeps, install: NpmInstallHandler): ShellCommand {
  return async (typed, given) => {
    const { words, ctx } = await readNpm(deps, typed, given);
    const { config } = ctx;
    // A program's npm has said it.
    const log = deps.relayed ? { ...npmLog(ctx), warn() {}, error() {} } : npmLog(ctx);
    const asNpm = (command: string) => ({
      ...ctx,
      env: npmCommandEnv(ctx.env, command, ctx.isMember),
    });
    if (config.get('version', 'cli')) {
      ctx.stdout.write(`${NPM_VERSION}\n`);
      return 0;
    }
    const [name] = config.parsedArgv.remain;
    // Bare `npm` and the help flags print the command list (one per line), but
    // keep npm's observable usage-exit contract: these forms return 1.
    if (!name) {
      printNpmHelp(ctx);
      return 1;
    }
    const command = npmCommandName(name);
    if (command === 'help' && words.operands.length === 0) {
      printNpmHelp(ctx);
      return 0;
    }
    if (command === 'help' || config.get('usage'))
      throw new NotImplementedError(
        'npm.help.topic',
        `${command === 'help' ? words.operands.join(' ') : command} help is outside the browser npm subset`,
      );
    if (command === 'config' || command === 'get') {
      const { npmConfigGet } = await import('./npm-config-get.ts');
      config.logWarnings();
      for (const { level, text } of config.said) log[level](text);
      return npmConfigGet(command, words.operands, ctx);
    }
    if (isInstall(command)) {
      const path = `${deps.toGuestPath?.(ctx.cwd) ?? ctx.cwd}/`;
      if (isGlobalInstall(config)) {
        if (command === 'install' && words.operands.some((spec) => /^npm(?:@|$)/.test(spec)))
          throw new NotImplementedError('npm.install.npm', `npm here is always ${NPM_VERSION}`);
        throw globalInstall();
      }
      // A global package's own script installs there.
      if (path.startsWith(`${GLOBAL_ROOT}/`)) throw globalInstall();
    }
    try {
      if (ctx.isMember && (await deps.vfs.exists(`${ctx.cwd}/.npmrc`)))
        log.warn(`npm warn config ignoring workspace config at ${guestPath(deps, ctx)}/.npmrc\n`);
      checkSettings(ctx, log);
    } catch (error) {
      if (log.silent) return 1;
      throw error;
    }
    if (isInstall(command)) {
      try {
        return await installProject(words, asNpm(command), deps, install, command);
      } catch (error) {
        if (log.silent && isNpmFailure(error)) return 1;
        throw error;
      }
    }
    if (command === 'run') return runPackageScript(words, asNpm('run'), deps);
    // Lifecycle aliases: real npm runs `npm test/start/stop/restart` as the
    // matching script (the `node server.js` default for `start` is out of scope).
    if (command === 'test' || command === 'start' || command === 'stop' || command === 'restart') {
      const operands = [command, ...words.operands];
      return runPackageScript({ ...words, operands }, asNpm(command), deps);
    }
    ctx.stderr.write(
      `npm: unknown subcommand '${config.npm.redactLog(name)}' — run \`npm help\` for a list of commands\n`,
    );
    return 1;
  };
}

/** Supported subcommands, one row per help line. Aliases fold into the summary
 *  (no fake separate `i`/`add` commands) so the list stays honest. */
const NPM_COMMANDS: ReadonlyArray<{ usage: string; summary: string }> = [
  { usage: 'npm install [<pkg>…]', summary: 'install dependencies (aliases: i, add)' },
  { usage: 'npm ci', summary: 'install what package-lock.json says (alias: clean-install)' },
  { usage: 'npm uninstall <pkg>…', summary: 'remove dependencies (aliases: rm, remove, un, r)' },
  { usage: 'npm run <script>', summary: 'run a package.json script' },
  { usage: 'npm test', summary: 'run the "test" script' },
  { usage: 'npm start', summary: 'run the "start" script' },
  { usage: 'npm stop', summary: 'run the "stop" script' },
  { usage: 'npm restart', summary: 'run the "restart" script' },
  { usage: 'npm config get <key>…', summary: 'print a setting' },
  { usage: 'npm help', summary: 'show this help' },
];

/** Print the supported command list, one command per line (stdout). */
function printNpmHelp(ctx: CommandContext): void {
  const width = Math.max(...NPM_COMMANDS.map((c) => c.usage.length));
  const lines = [
    'npm <command> — a browser-native subset of npm',
    '',
    'Commands:',
    ...NPM_COMMANDS.map((c) => `  ${c.usage.padEnd(width)}  ${c.summary}`),
  ];
  ctx.stdout.write(`${lines.join('\n')}\n`);
}

type Manifest = Readonly<Record<string, unknown>>;

async function readManifest(vfs: Vfs, cwd: string): Promise<Manifest> {
  if (!(await vfs.exists(`${cwd}/package.json`))) return {};
  return readManifestFile(vfs, cwd);
}

export async function readManifestFile(vfs: Vfs, cwd: string): Promise<Manifest> {
  const path = `${cwd === '/' ? '' : cwd}/package.json`;
  const text = await vfs.readFileText(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`npm: package.json at ${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`npm: package.json at ${path} must be an object`);
  }
  return parsed as Manifest;
}

/** The project's own scripts, which npm runs after an install of the whole project. */
const PROJECT_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
];

async function installProject(
  words: NpmWords,
  ctx: NpmContext,
  deps: NpmScriptCommandDeps,
  install: NpmInstallHandler,
  command: NpmInstallCommand,
): Promise<ShellCommandResult> {
  refuseMember(ctx);
  refuseOtherPackages(ctx, command);
  const installed = await install([...words.flags, ...words.operands], ctx, command);
  if (deps.relayed || command === 'uninstall' || shellCommandExitCode(installed) !== 0)
    return installed;
  if (command === 'install' && words.operands.length > 0) return installed;
  const ignored = ctx.config.get('ignore-scripts');
  const log = npmLog(ctx);
  for (const event of ignored ? [] : PROJECT_SCRIPTS) {
    // npm reads it before each: a script may have changed it.
    const manifest = await readManifest(deps.vfs, ctx.cwd);
    const line = await projectScript(deps.vfs, ctx.cwd, manifest, event);
    if (line === undefined) continue;
    log.output(scriptBanner(manifest, event, line));
    const { result, path } = await startScript(event, line, line, manifest, ctx, deps);
    const exit = typeof result === 'number' ? { code: result, signal: null } : result;
    // npm ends by the script's signal before it reports.
    if (exit.signal !== null) return result;
    if (exit.code !== 0) {
      log.error(scriptFailureReport({ command: line, path }, exit));
      return exit.code;
    }
  }
  deps.onProjectInstalled?.(normalizePath(ctx.cwd));
  return installed;
}

async function projectScript(
  vfs: Vfs,
  cwd: string,
  manifest: Manifest,
  event: string,
): Promise<string | undefined> {
  const scripts = readPackageJsonScripts(manifest as Record<string, unknown>);
  if (scripts[event]) return scripts[event];
  const builds =
    event === 'install' &&
    !scripts.preinstall &&
    manifest.gypfile !== false &&
    (await vfs.exists(`${cwd}/binding.gyp`));
  return builds ? 'node-gyp rebuild' : undefined;
}

/** What npm prints before a script: `@npmcli/run-script` `run-script-pkg.js`, the words as given. */
function scriptBanner(
  { name, version }: Manifest,
  event: string,
  command: string,
  words: readonly string[] = [],
): string {
  const id = name && version ? `${name}@${version} ` : '';
  const line = [command.trim().replaceAll('\n', '\n> '), ...words].join(' ');
  return `\n> ${id}${event}\n> ${line}\n\n`;
}

/** `line`: the script's `command` with the arguments of `npm run`. */
async function startScript(
  event: string,
  command: string,
  line: string,
  manifest: Manifest,
  ctx: CommandContext,
  deps: NpmScriptCommandDeps,
): Promise<{ readonly result: ShellCommandResult; readonly path: string }> {
  const path = guestPath(deps, ctx);
  if (!deps.runScript) {
    ctx.stderr.write('npm: script execution is not available in this shell\n');
    return { result: 1, path };
  }
  const env = lifecycleEnv(ctx.env, { event, command, path, manifest });
  return { result: await deps.runScript(event, line, { ...ctx, env }), path };
}

/** Other packages than the one npm is asked in: rifty would run or install that one. */
function refuseOtherPackages(ctx: NpmContext, command: string): void {
  const chosen = otherPackages(ctx);
  if (chosen)
    throw new NotImplementedError(
      `npm.${command}.${chosen}`,
      'rifty takes the package it is asked in, and chooses no others by a setting',
    );
}

/** npm `cmdExec`: the setting that chooses them. */
function otherPackages({ config, isMember }: NpmContext): string | undefined {
  if ((config.get('workspace') as readonly string[]).length > 0) return 'workspace';
  const all = config.get('workspaces');
  // Off, it is refused in a member by npm too.
  if (all || (isMember && all === false)) return 'workspaces';
  return isMember && config.get('include-workspace-root') ? 'include-workspace-root' : undefined;
}

async function runPackageScript(
  { operands: [scriptName, ...operands], flags }: NpmWords,
  ctx: NpmContext,
  deps: NpmScriptCommandDeps,
): Promise<ShellCommandResult> {
  const log = npmLog(ctx);
  let manifest: Manifest;
  let packageScripts: Record<string, string>;
  try {
    manifest = await readManifest(deps.vfs, ctx.cwd);
    packageScripts = readPackageJsonScripts(manifest as Record<string, unknown>);
  } catch (error) {
    if (log.silent) return 1;
    throw error;
  }
  if (!scriptName) {
    // npm lists the scripts here, and lists nothing at this level.
    if (log.silent && (await deps.vfs.exists(`${ctx.cwd}/package.json`))) return 0;
    ctx.stderr.write('npm: missing script name (try `npm run dev`)\n');
    return 1;
  }
  // It would run the script in another directory.
  if (flags.some((flag) => flag.startsWith('--workspace'))) {
    ctx.stderr.write("npm: flag '--workspace' not supported for run\n");
    return 1;
  }
  refuseOtherPackages(ctx, 'run');

  const command = packageScripts[scriptName];
  const { name, version } = manifest;
  const workspace = name && version ? `${name}@${version}` : String(name);
  if (!command) {
    log.error(
      ctx.isMember
        ? npmError(
            `Lifecycle script \`${scriptName}\` failed with error:`,
            `workspace ${workspace}`,
            `location ${guestPath(deps, ctx)}`,
            `Missing script: "${scriptName}"`,
            '',
            'To see a list of scripts, run:',
            `  npm run --workspace=${workspace}`,
          )
        : `npm: missing script '${scriptName}'\n`,
    );
    return 1;
  }
  // npm: `ignore-scripts` still runs the named script, without its pre and post.
  const hooks = ctx.config.get('ignore-scripts') ? {} : packageScripts;
  // With `--json` stdout is the script's alone.
  const print = flags.includes('--json') ? log.error : log.output;
  const steps: readonly (readonly [event: string, command?: string, words?: string[]])[] = [
    [`pre${scriptName}`, hooks[`pre${scriptName}`]],
    [scriptName, command, operands],
    [`post${scriptName}`, hooks[`post${scriptName}`]],
  ];
  let result: ShellCommandResult = 0;
  for (const [event, script, words = []] of steps) {
    if (script === undefined) continue;
    print(scriptBanner(manifest, event, script, words));
    const line = appendScriptArguments(script, words);
    let path: string;
    ({ result, path } = await startScript(event, script, line, manifest, ctx, deps));
    if (shellCommandExitCode(result) === 0) continue;
    const exit = typeof result === 'number' ? { code: result, signal: null } : result;
    // npm says so of a member alone; it ends by the script's signal before.
    if (ctx.isMember && exit.signal === null) {
      log.error(npmError(`Lifecycle script \`${scriptName}\` failed with error:`));
      log.error(scriptFailureReport({ command: line, path, workspace }, exit));
    }
    return result;
  }
  return result;
}

const guestPath = (deps: Pick<NpmScriptCommandDeps, 'toGuestPath'>, { cwd }: CommandContext) =>
  deps.toGuestPath?.(cwd) ?? cwd;

export interface NpmProject {
  /** npm's local prefix: the settings, the tree and the lock are there. */
  readonly prefix: string;
  /** The package npm was asked in, which the `workspaces` of the prefix name. */
  readonly member?: string;
  /** The prefix's, where it has a `member`. */
  readonly manifest?: Manifest;
}

/** `@npmcli/config` `loadLocalPrefix`: the nearest package, or the root above it that names it a member. */
export async function npmProject(vfs: Vfs, cwd: string): Promise<NpmProject> {
  const original = normalizePath(cwd);
  let nearest: string | null = null;
  let candidate = original;
  for (;;) {
    const base = candidate === '/' ? '' : candidate;
    const hasPackageJson = await npmPrefixMarker(vfs, `${base}/package.json`, 'file');
    if (nearest === null) {
      if (hasPackageJson || (await npmPrefixMarker(vfs, `${base}/node_modules`, 'directory')))
        nearest = candidate;
    } else if (hasPackageJson) {
      const root = await workspaceAt(vfs, candidate);
      if (root && includesWorkspace(nearest.slice(base.length + 1), root.patterns))
        return { prefix: candidate, member: nearest, manifest: root.manifest };
    }
    if (candidate === '/') return { prefix: nearest ?? original };
    const separator = candidate.lastIndexOf('/');
    candidate = separator <= 0 ? '/' : candidate.slice(0, separator);
  }
}

// A broad inclusion does not undo an exclusion. A later pattern named by the exclusion does.
function includesWorkspace(relative: string, patterns: readonly string[]): boolean {
  let member = false;
  let excluded: string[] = [];
  for (const raw of patterns) {
    const pattern = raw.replace(/^!?(?:\.\/|\/)?/, '').replace(/\/$/, '');
    if (raw.startsWith('!')) excluded.push(pattern);
    else {
      excluded = excluded.filter((negative) => !matchesGlob(pattern, negative));
      // As npm's glob is asked, for directories: `dir/**` names `dir` itself too.
      if (matchesGlob(`${relative}/`, `${pattern}/`)) member = true;
    }
  }
  return member && !excluded.some((pattern) => matchesGlob(`${relative}/`, pattern));
}

interface WorkspaceRoot {
  readonly manifest: Manifest;
  readonly patterns: readonly string[];
}

async function workspaceAt(vfs: Vfs, root: string): Promise<WorkspaceRoot | undefined> {
  // npm ignores an unreadable/non-normalizable package.json during prefix discovery.
  const manifest = await readManifestFile(vfs, root).catch(() => undefined);
  if (!manifest?.workspaces) return;
  return { manifest, patterns: npmWorkspaceDeclaration(manifest.workspaces) };
}

/** npm installs for the member alone, in the tree and the lock of the root. */
function refuseMember({ isMember }: NpmContext): void {
  if (isMember)
    throw new NotImplementedError(
      'npm.workspaces',
      "rifty installs a project with workspaces from its root, not from a member's directory",
    );
}

function npmWorkspaceDeclaration(workspaces: unknown): readonly string[] {
  const declaration =
    workspaces !== null &&
    typeof workspaces === 'object' &&
    !Array.isArray(workspaces) &&
    Array.isArray((workspaces as Record<string, unknown>).packages)
      ? (workspaces as { readonly packages: readonly unknown[] }).packages
      : workspaces;
  if (!Array.isArray(declaration) || declaration.some((pattern) => typeof pattern !== 'string')) {
    throw Object.assign(new TypeError('EWORKSPACESCONFIG: workspaces config expects an Array'), {
      code: 'EWORKSPACESCONFIG' as const,
      cause: Array.isArray(declaration)
        ? 'pattern.match is not a function'
        : 'workspaces config expects an Array',
    });
  }
  return declaration;
}

async function npmPrefixMarker(
  vfs: Vfs,
  path: string,
  kind: 'file' | 'directory',
): Promise<boolean> {
  try {
    const stat = await vfs.stat(path);
    return kind === 'file' ? stat.isFile : stat.isDirectory;
  } catch {
    // npm 11.17 treats every marker stat failure as a miss and keeps walking.
    return false;
  }
}
