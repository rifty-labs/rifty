import { npmIgnoreScripts, takeIgnoreScripts } from './npm-config.ts';
import { atLogLevel, isNpmFailure, npmLog, takeLogLevel } from './npm-log.ts';
import {
  type ProjectPackageJson,
  installedSaveRange,
  parseSpec,
  readPackageJson,
  readPackageJsonScripts,
  serializeProjectPackageJson,
  writePackageJson,
} from './npm-package-json.ts';
import {
  UNINSTALL_ALIASES,
  UNINSTALL_SAVE_FLAG,
  assertUninstallArguments,
  uninstallReport,
  withoutPackages,
} from './npm-uninstall.ts';
/**
 * Shell npm commands use the existing installer and package mutation authority.
 * Without a registry, explicit install retains local replay; network misses fail.
 *
 * Script-only hosts share the dispatcher without owning package installation.
 * The package authority retains install admission through checked persistence.
 */

import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import {
  type EddyPrefetchHandle,
  type EddyRequestBody,
  type InstallOptions,
  type InstallResult,
  type RegistryClient,
  canonicalEddyRequestKey,
  eddyRequestFromPackageJson,
  install as realInstall,
} from '@riftydev/npm-client';
import {
  type ShadowSubstitutionPlan,
  planAppliedShadowSubstitutions,
} from '@riftydev/npm-client/internal';
import type { CommandContext, ShellCommand, ShellCommandResult } from '@riftydev/shell';
import type { PersistFailureReport, Vfs } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';
import intersects from 'semver/ranges/intersects.js';
import {
  type PackageAcquisitionAuthority,
  PackageAcquisitionError,
  type PackageInstallExecution,
} from '../workers/package-acquisition-authority.ts';
import { installArtifactIdentityForTier } from './install-artifact-identity.ts';
import type { InstallStampPromotionResult } from './install-stamp-authority.ts';
import { installStampPath, isStampedTreeDamage } from './install-stamp.ts';

/**
 * Signature of `@riftydev/npm-client.install`. Inlined so tests stub it without
 * importing another package's internals (the "no internal imports" rule).
 */
export type InstallFn = (
  arg1: string | InstallOptions,
  rootVersion?: string,
  dependenciesOrOpts?: Record<string, string> | InstallOptions,
  opts?: InstallOptions,
) => Promise<InstallResult>;

export interface NpmShellCommandDeps {
  /** VFS used by the installer to write `node_modules/` and the lockfile. */
  readonly vfs: Vfs;
  readonly runtimeTier?: InstallOptions['runtimeTier'];
  /** Playground wires one through `proxiedRegistryFetch()` so traffic stays on
   *  the proxy origin. */
  readonly registry?: RegistryClient;
  /** Test seam; defaults to `@riftydev/npm-client.install`. */
  readonly install?: InstallFn;
  /** Host-owned all-target namespace preflight, before the installer links bytes. */
  readonly assertPortablePaths?: InstallOptions['assertPortablePaths'];
  /** Translate a fully parsed terminal invocation into the owner's storage namespace. */
  readonly mapInvocationContext?: (context: CommandContext) => CommandContext;
  /** Reflect one exact invocation's generated Starter Git baseline outcome. */
  readonly observeInitialInstall?: (clean: boolean) => void;
  /** Pre-install tree preparation (e.g. the from-scratch clean-start
   *  clear/reseed) — runs INSIDE the owner acquisition FIFO, before any
   *  read or mutation of this install: a preparation that deletes/reseeds the
   *  tree outside the FIFO could raze it under ANOTHER terminal's in-flight
   *  exclusive install. `fullInstall` = bare `npm install` (no specs);
   *  `sessionInstallActivity` = THIS realm already ran an install on this
   *  tree (its owner-held background durability may still be in flight — a PENDING
   *  stamp seen now is ours, not a foreign/torn leftover). */
  readonly prepareInstall?: (
    ctx: CommandContext,
    info: {
      readonly fullInstall: boolean;
      readonly sessionInstallActivity: boolean;
      readonly priorSessionSlug?: string;
      readonly priorTrustedTree: boolean;
      readonly priorSlug?: string;
    },
  ) => Promise<void>;
  /** The installer's `beforeLink`: replaces a stale tree once nothing but writes is left. */
  readonly beforeLink?: InstallOptions['beforeLink'];
  /** Whether `beforeLink` will replace this tree. Read after `prepareEmptyInstall`. */
  readonly replacesTree?: () => boolean;
  /** Mark a prior tree for replacement under an exact empty manifest, inside the acquisition FIFO.
   * The real installer then materializes the canonical empty lock/tree shape. */
  readonly prepareEmptyInstall?: (ctx: CommandContext) => Promise<void>;
  /** Executes an `npm run <script>` command in the host shell/session. */
  readonly runScript?: (
    name: string,
    command: string,
    ctx: CommandContext,
  ) => Promise<ShellCommandResult>;
  /** Drains the VFS write-through during authority-owned background settlement
   *  (npm parity: real `npm install` exit does not fsync node_modules; a
   *  reload before the drain settles only costs a re-install, never a torn
   *  stamped tree). Returns the drain's persist-failure report (ADR-0187
   *  Corrected) — a dirty report gates the install stamp (never stamp a tree
   *  OPFS failed to hold); `undefined` means "no durability tier" (memory
   *  backend) and reads as clean. */
  readonly flush?: () => Promise<PersistFailureReport | undefined>;
  /** An install completed and storage kept it. */
  readonly onInstallKept?: (root: string) => void;
  /** Single owner-realm package mutation authority shared with boot/restore. */
  readonly packageAcquisitionAuthority: PackageAcquisitionAuthority;
  /** Root-aware project slug the install stamp is keyed on so the
   *  next boot's `installStampSatisfied(slug)` REUSES this tree instead of
   *  re-running its dependency arrival (which replaces node_modules, dropping the
   *  user install). The active preset can change; arbitrary cwd roots require a
   *  deterministic root-local identity. Defaults to the canonical cwd. */
  readonly projectSlug?: (root: string) => string;
  /** Opt-in eddy fast-install resolver URL (ADR-0182), env-config only (D-004),
   *  default OFF. When set, `install()` runs the fast path (with auto-fallback
   *  to the standard verifying install); the install line reports
   *  `via eddy (fast)` when the eddy path produced the tree. */
  readonly resolverUrl?: string;
  /** Pinned closure hash for the ACTIVE preset (ADR-0195, `VITE_RIFTY_EDDY_PINS`).
   *  A getter — the active preset can change. Inert without `resolverUrl`. */
  readonly resolverClosureHash?: () => string | undefined;
  /** CDN base for pinned bundle GETs (`VITE_RIFTY_EDDY_BUNDLE_URL`, ADR-0195);
   *  the edge won't proxy POST, so GETs may ride a separate hostname. */
  readonly resolverBundleBaseUrl?: string;
  /** Owner-boot bundle prefetch for the ACTIVE preset (ADR-0195). A getter;
   *  install() consumes the handle at most once and only on a canonical
   *  request match. Inert without `resolverUrl`. */
  readonly resolverPrefetch?: () => EddyPrefetchHandle | undefined;
  /** Learned pins (ADR-0194): `canonicalEddyRequestKey → closureHash`. Read on
   *  the post-merge key and PREFERRED over the coarse template env pin (a learned
   *  pin matches the EXACT dep set, the env pin only the pristine preset); written
   *  fire-and-forget after a successful eddy install so the NEXT identical dep set
   *  is a cacheable GET. A STALE lookup (SWR window, backlog
   *  eddy-stale-pin-revalidate) is still served but obligates the `as-of`
   *  honesty line + one background `revalidate` — and SKIPS the immediate
   *  write-back (refreshing `savedAt` without consulting the server would
   *  self-renew the pin past its hard 24h bound forever). Inert without
   *  `resolverUrl`. */
  readonly learnedPins?: {
    get(requestKey: string): Promise<LearnedPinLookup | undefined>;
    /** Persist a pin. `expectedCurrent` = the pin observed at install START
     *  (`null` = none) — the store writes compare-and-set against it, so a
     *  slower install adopting an OLDER resolution cannot roll back a newer
     *  pin written while it ran (the revalidate-CAS sibling). */
    set(requestKey: string, closureHash: string, expectedCurrent?: string | null): Promise<void>;
    /** Background revalidate of a STALE pin that was just served: POST the
     *  same canonical request, compare closure hashes, refresh/replace the
     *  pin. Rejection = one async terminal warning; the pin stays untouched
     *  and the next stale install retries. */
    revalidate(
      requestKey: string,
      request: EddyRequestBody,
      servedClosureHash: string,
    ): Promise<void>;
  };
}

type NpmInstallOperationDeps = Omit<NpmShellCommandDeps, 'packageAcquisitionAuthority'>;

/** One learned-pin lookup: `stale` = past the fresh TTL but inside the hard
 *  stale bound (see `eddy-learned-pins.ts`); structural on purpose — the seam
 *  stays stubbable without importing the pin store. */
export interface LearnedPinLookup {
  readonly closureHash: string;
  readonly stale: boolean;
}

function npmPrefixInvocation(
  args: readonly string[],
  context: CommandContext,
): {
  readonly args: readonly string[];
  readonly context: CommandContext;
  readonly explicitPrefix: boolean;
} | null {
  const first = args[0];
  if (first !== '--prefix' && !first?.startsWith('--prefix=')) {
    return { args, context, explicitPrefix: false };
  }
  const inline = first.startsWith('--prefix=');
  const prefix = inline ? first.slice('--prefix='.length) : args[1];
  if (prefix === undefined || prefix.length === 0 || prefix.includes('\0')) {
    context.stderr.write('npm: --prefix requires a non-empty path\n');
    return null;
  }
  const cwd = normalizePath(prefix.startsWith('/') ? prefix : `${context.cwd}/${prefix}`);
  return {
    args: args.slice(inline ? 1 : 2),
    context: { ...context, cwd },
    explicitPrefix: true,
  };
}

async function nearestNpmPrefix(vfs: Vfs, cwd: string): Promise<string> {
  const original = normalizePath(cwd);
  let nearest: string | null = null;
  let candidate = original;
  for (;;) {
    const base = candidate === '/' ? '' : candidate;
    const hasPackageJson = await npmPrefixMarker(vfs, `${base}/package.json`, 'file');
    if (hasPackageJson) await rejectNpmWorkspacesAt(vfs, candidate);
    if (
      nearest === null &&
      (hasPackageJson || (await npmPrefixMarker(vfs, `${base}/node_modules`, 'directory')))
    ) {
      nearest = candidate;
    }
    if (candidate === '/') return nearest ?? original;
    const separator = candidate.lastIndexOf('/');
    candidate = separator <= 0 ? '/' : candidate.slice(0, separator);
  }
}

async function rejectNpmWorkspacesAt(vfs: Vfs, root: string): Promise<void> {
  const base = root === '/' ? '' : root;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await vfs.readFileText(`${base}/package.json`)) as unknown;
  } catch {
    // npm ignores an unreadable/non-normalizable package.json during prefix discovery.
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const workspaces = (parsed as Record<string, unknown>).workspaces;
  if (!workspaces) return;

  assertNpmWorkspaceDeclaration(workspaces);
  throw new NotImplementedError(
    'npm.workspaces',
    'workspace-aware manifest, lockfile, and lifecycle routing is not implemented',
  );
}

function assertNpmWorkspaceDeclaration(workspaces: unknown): void {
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
    });
  }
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

/**
 * Build the `npm` shell command. The composition root (`App.tsx`) registers it
 * on a `ShellSession`; this factory stays Solid-free so unit tests can exercise
 * it with a plain `Shell` instance.
 */
export function createNpmShellCommand(deps: NpmShellCommandDeps): ShellCommand {
  return npmCommand(deps, (args, ctx, command) =>
    runInstall(
      command,
      args,
      ctx,
      deps,
      deps.packageAcquisitionAuthority,
      deps.observeInitialInstall,
    ),
  );
}

export type NpmInstallCommand = 'install' | 'uninstall';
export type NpmInstallHandler = (
  args: string[],
  ctx: CommandContext,
  command: NpmInstallCommand,
) => ShellCommandResult | Promise<ShellCommandResult>;

type NpmScriptCommandDeps = Pick<NpmShellCommandDeps, 'vfs' | 'runScript' | 'mapInvocationContext'>;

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

function npmCommand(deps: NpmScriptCommandDeps, install: NpmInstallHandler): ShellCommand {
  return async (rawArgs, rawContext) => {
    const { flag, rest } = takeLogLevel(rawArgs);
    const invocation = npmPrefixInvocation(rest, rawContext);
    if (invocation === null) return 1;
    const { args } = invocation;
    const mapped = deps.mapInvocationContext?.(invocation.context) ?? invocation.context;
    if (invocation.explicitPrefix) await rejectNpmWorkspacesAt(deps.vfs, mapped.cwd);
    const prefixed = invocation.explicitPrefix
      ? mapped
      : { ...mapped, cwd: await nearestNpmPrefix(deps.vfs, mapped.cwd) };
    const ctx = await atLogLevel(deps.vfs, prefixed, flag);
    if (ctx === null) return 1;
    const sub = args[0];
    // Bare `npm` and the help flags print the command list (one per line), but
    // keep npm's observable usage-exit contract: these forms return 1.
    if (!sub || sub === '-h' || sub === '--help') {
      printNpmHelp(ctx);
      return 1;
    }
    if (sub === 'help') {
      if (args.length === 1) {
        printNpmHelp(ctx);
        return 0;
      }
      throw new NotImplementedError(
        'npm.help.topic',
        `${args.slice(1).join(' ')} help is outside the browser npm subset`,
      );
    }
    const isUninstall = UNINSTALL_ALIASES.has(sub);
    if (isUninstall || sub === 'install' || sub === 'i' || sub === 'add') {
      try {
        return await install(args.slice(1), ctx, isUninstall ? 'uninstall' : 'install');
      } catch (error) {
        if (npmLog(ctx).silent && isNpmFailure(error)) return 1;
        throw error;
      }
    }
    if (sub === 'run' || sub === 'run-script') {
      return runPackageScript(args.slice(1), ctx, deps);
    }
    // Lifecycle aliases: real npm runs `npm test/start/stop/restart` as the
    // matching script (the `node server.js` default for `start` is out of scope).
    if (sub === 'test' || sub === 'start' || sub === 'stop' || sub === 'restart') {
      return runPackageScript([sub, ...args.slice(1)], ctx, deps);
    }
    ctx.stderr.write(
      `npm: unknown subcommand '${sub}' — run \`npm help\` for a list of commands\n`,
    );
    return 1;
  };
}

/** Supported subcommands, one row per help line. Aliases fold into the summary
 *  (no fake separate `i`/`add` commands) so the list stays honest. */
const NPM_COMMANDS: ReadonlyArray<{ usage: string; summary: string }> = [
  { usage: 'npm install [<pkg>…]', summary: 'install dependencies (aliases: i, add)' },
  { usage: 'npm uninstall <pkg>…', summary: 'remove dependencies (aliases: rm, remove, un, r)' },
  { usage: 'npm run <script>', summary: 'run a package.json script' },
  { usage: 'npm test', summary: 'run the "test" script' },
  { usage: 'npm start', summary: 'run the "start" script' },
  { usage: 'npm stop', summary: 'run the "stop" script' },
  { usage: 'npm restart', summary: 'run the "restart" script' },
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

/** Human-readable install duration: sub-second in ms, else seconds (1 decimal),
 *  matching real npm's `added N packages in 3s`. */
export function formatInstallDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

async function readPackageScripts(vfs: Vfs, cwd: string): Promise<Record<string, string>> {
  const path = `${cwd}/package.json`;
  if (!(await vfs.exists(path))) return {};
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
  return readPackageJsonScripts(parsed as Record<string, unknown>);
}

async function runPackageScript(
  rawArgs: string[],
  ctx: CommandContext,
  deps: NpmScriptCommandDeps,
): Promise<ShellCommandResult> {
  const { ignoreScripts, rest: args } = takeIgnoreScripts(rawArgs);
  const log = npmLog(ctx);
  const scriptName = args[0];
  let packageScripts: Record<string, string>;
  try {
    packageScripts = await readPackageScripts(deps.vfs, ctx.cwd);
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
  const { flags, operands } = scriptWords(args.slice(1));
  // Each would run the script in another directory, and the next word is its value.
  const refused = scriptName.startsWith('-')
    ? scriptName
    : flags.find((flag) => /^(?:--prefix|-C|--workspace|-w)(?:=|$)/.test(flag));
  if (refused !== undefined) {
    ctx.stderr.write(`npm: flag '${refused.split('=')[0]}' not supported for run\n`);
    return 1;
  }

  const command = packageScripts[scriptName];
  if (!command) {
    log.error(`npm: missing script '${scriptName}'\n`);
    return 1;
  }
  if (!deps.runScript) {
    ctx.stderr.write('npm: script execution is not available in this shell\n');
    return 1;
  }
  // npm: `ignore-scripts` still runs the named script, without its pre and post.
  const hooks = (await npmIgnoreScripts(deps.vfs, ctx, ignoreScripts)) ? {} : packageScripts;
  const scriptSteps = [
    [`pre${scriptName}`, hooks[`pre${scriptName}`]],
    [scriptName, appendScriptArguments(command, operands)],
    [`post${scriptName}`, hooks[`post${scriptName}`]],
  ].filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  let result: ShellCommandResult = 0;
  for (const [name, scriptCommand] of scriptSteps) {
    log.output(`> ${scriptCommand}\n`);
    result = await deps.runScript(name, scriptCommand, ctx);
    if (shellCommandExitCode(result) !== 0) return result;
  }
  return result;
}

/** npm keeps the flags before `--`; the script gets the other words, and all after it. */
function scriptWords(words: readonly string[]): { flags: string[]; operands: string[] } {
  const end = words.includes('--') ? words.indexOf('--') : words.length;
  const isFlag = (word: string) => word.startsWith('-') && word !== '-';
  const own = words.slice(0, end);
  return {
    flags: own.filter(isFlag),
    operands: [...own.filter((word) => !isFlag(word)), ...words.slice(end + 1)],
  };
}

function appendScriptArguments(command: string, args: readonly string[]): string {
  if (args.length === 0) return command;
  return `${command} ${args.map(quoteShellWord).join(' ')}`;
}

function quoteShellWord(value: string): string {
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Classify a leading-`-` install flag: which dep map it targets (or global),
 *  or the freshness escape hatch. */
function installFlagKind(
  flag: string,
): 'dev' | 'prod' | 'exact' | 'global' | 'prefer-online' | 'no-op' | 'unknown' {
  if (flag === '-D' || flag === '--save-dev') return 'dev';
  if (flag === '-S' || flag === '--save') return 'prod';
  if (flag === '-E' || flag === '--save-exact') return 'exact';
  if (flag === '-g' || flag === '--global') return 'global';
  // The stale-window escape hatch (ADR-0216): forces a fresh server-side
  // recompute AND bypasses pins/prefetch client-side (installer semantics).
  if (flag === '--prefer-online') return 'prefer-online';
  // They turn off reports this npm never prints.
  if (/^--(?:no-(?:audit|fund)|(?:audit|fund)=false)$/.test(flag)) return 'no-op';
  return 'unknown';
}

export interface ParsedNpmInstallRequest {
  /** `npm uninstall`: `packageSpecs` leave package.json. */
  readonly uninstall?: true;
  readonly ignoreScripts?: boolean;
  readonly target: 'dependencies' | 'devDependencies';
  readonly saveExact?: boolean;
  readonly prefer?: 'online';
  readonly packageSpecs: readonly string[];
}

export type ParsedNpmInstallResult =
  | { readonly status: 'ready'; readonly request: ParsedNpmInstallRequest }
  | { readonly status: 'rejected'; readonly message: string };

export function parseNpmInstallRequest(
  specs: readonly string[],
  command: NpmInstallCommand | undefined,
): ParsedNpmInstallResult {
  let target: 'dependencies' | 'devDependencies' = 'dependencies';
  let prefer: 'online' | undefined;
  let saveExact = false;
  const pkgSpecs: string[] = [];
  const { ignoreScripts, rest } = takeIgnoreScripts(specs);
  for (const spec of rest) {
    if (command === 'uninstall' && UNINSTALL_SAVE_FLAG.test(spec)) continue;
    if (spec.startsWith('-')) {
      const kind = installFlagKind(spec);
      if (kind === 'global') {
        return {
          status: 'rejected',
          message:
            "npm: global installs aren't supported in the browser sandbox — install into the project instead\n",
        };
      }
      if (kind === 'dev') target = 'devDependencies';
      else if (kind === 'prefer-online') prefer = 'online';
      else if (kind === 'exact') saveExact = true;
      else if (kind === 'unknown') {
        return {
          status: 'rejected',
          message: `npm: flag '${spec}' not supported (M9 scope)\n`,
        };
      }
      // -S/--save keeps npm's existing dependency section.
      continue;
    }
    pkgSpecs.push(spec);
  }
  if (command === 'uninstall') assertUninstallArguments(pkgSpecs);
  return {
    status: 'ready',
    request: {
      target,
      ...(saveExact ? { saveExact } : {}),
      ...(prefer ? { prefer } : {}),
      ...(ignoreScripts === undefined ? {} : { ignoreScripts }),
      ...(command === 'uninstall' ? { uninstall: true as const } : {}),
      packageSpecs: pkgSpecs,
    },
  };
}

async function runInstall(
  command: NpmInstallCommand,
  specs: string[],
  ctx: CommandContext,
  deps: NpmShellCommandDeps,
  packages: PackageAcquisitionAuthority,
  onInitialInstall?: (clean: boolean) => void,
): Promise<number> {
  const parsed = parseNpmInstallRequest(specs, command);
  if (parsed.status === 'rejected') {
    ctx.stderr.write(parsed.message);
    return 1;
  }

  const root = normalizePath(ctx.cwd);
  try {
    await packages.dispatch({
      type: 'terminal-install',
      project: () => {
        const slug = deps.projectSlug?.(root) ?? root;
        return {
          projectId: slug,
          root,
          slug,
          identity: installArtifactIdentityForTier(deps.runtimeTier),
        };
      },
      argv: specs,
      command,
      context: ctx,
      ...(onInitialInstall === undefined ? {} : { onInitialInstall }),
      onPromotion: (result) => {
        const reason = installNotKeptReason(result, ctx.cwd);
        if (reason !== undefined) ctx.stderr.write(`npm: WARNING: ${reason}\n`);
        if (result.status === 'trusted') deps.onInstallKept?.(root);
      },
    });
    return 0;
  } catch (error) {
    if (error instanceof PackageAcquisitionError && error.failure === 'claim') {
      const cause = error.cause;
      const detail = cause instanceof Error ? cause.message : String(cause);
      ctx.stderr.write(
        `npm: install aborted: ${detail} — cannot prove the previous install stamp was demoted; check browser storage (quota) and retry\n`,
      );
      return 1;
    }
    return reportInstallError(error instanceof PackageAcquisitionError ? error.cause : error, ctx);
  }
}

/** The only npm tree-mutation path. The package authority owns FIFO order,
 * demotion, session activity, and promotion; this operation owns npm behavior. */
export async function executeNpmInstallOperation(
  request: ParsedNpmInstallRequest,
  ctx: CommandContext,
  deps: NpmInstallOperationDeps,
  execution?: PackageInstallExecution,
): Promise<
  | {
      readonly status: 'noop';
      readonly packageJsonText: string | null;
      readonly shadowPlan: ShadowSubstitutionPlan;
    }
  | {
      readonly result: InstallResult;
      readonly packageJsonText: string | null;
    }
> {
  const { target, prefer, packageSpecs: pkgSpecs } = request;
  const log = npmLog(ctx);
  if (ctx.signal?.aborted) throw ctx.signal.reason;
  if (deps.registry === undefined && deps.resolverUrl !== undefined)
    throw new TypeError('Eddy acquisition requires a registry');

  // Tree preparation INSIDE the authority queue and AFTER the demote+proof: a
  // preparation that clears the tree (from-scratch clean-start) must not run
  // while OPFS could still hold a TRUSTED stamp — a clear whose rm never
  // persisted would erase the MIRROR copy while the durable one survived,
  // and the following install would skip the revocation proof. Before the
  // lock it could also raze the tree under another terminal's in-flight
  // exclusive install (see the seam doc).
  if (deps.prepareInstall) {
    if (execution === undefined)
      throw new Error('Install preparation requires its acquisition context');
    await deps.prepareInstall(ctx, {
      fullInstall: pkgSpecs.length === 0,
      sessionInstallActivity: execution.sessionInstallActivity,
      ...(execution.priorSessionSlug !== undefined
        ? { priorSessionSlug: execution.priorSessionSlug }
        : {}),
      priorTrustedTree: execution.priorTrustedTree,
      ...(execution.priorSlug ? { priorSlug: execution.priorSlug } : {}),
    });
  }

  const original = await readPackageJson(deps.vfs, ctx.cwd);
  const pkg = request.uninstall ? withoutPackages(original, pkgSpecs) : original;
  const packageJsonPath = `${ctx.cwd}/package.json`;
  const hadPackageJson = await deps.vfs.exists(packageJsonPath);
  const previousPackageJson = hadPackageJson ? await deps.vfs.readFile(packageJsonPath) : null;
  const dependencies = { ...pkg.dependencies };
  const devDependencies = { ...pkg.devDependencies };
  const optionalDependencies = { ...pkg.optionalDependencies };
  const maps = { dependencies, devDependencies, optionalDependencies };
  const additions: { name: string; range: string; section: keyof typeof maps }[] = [];
  // npm normalizes optional/prod duplicates when saving, never on a no-args install.
  if (pkgSpecs.length > 0) {
    for (const name of Object.keys(optionalDependencies)) delete dependencies[name];
  }
  for (const spec of request.uninstall ? [] : pkgSpecs) {
    const parsed = parseSpec(spec);
    const { name } = parsed;
    if (!name) throw new Error(`malformed package spec '${spec}'`);
    const section =
      target === 'devDependencies' || Object.hasOwn(devDependencies, name)
        ? 'devDependencies'
        : Object.hasOwn(optionalDependencies, name)
          ? 'optionalDependencies'
          : 'dependencies';
    const range = parsed.range === '*' ? (maps[section][name] ?? '*') : parsed.range;
    if (section === 'devDependencies') delete dependencies[name];
    maps[section][name] = range;
    additions.push({ name, range, section });
  }
  const changedPackage = (): ProjectPackageJson => {
    const raw = { ...pkg.raw };
    for (const [section, values] of Object.entries(maps)) {
      if (Object.keys(values).length > 0) raw[section] = values;
      else delete raw[section];
    }
    return { ...pkg, raw, ...maps };
  };

  const ignoreScripts = await npmIgnoreScripts(deps.vfs, ctx, request.ignoreScripts);
  const nothingToInstall =
    pkgSpecs.length === 0 &&
    Object.keys(dependencies).length === 0 &&
    Object.keys(devDependencies).length === 0 &&
    Object.keys(pkg.optionalDependencies).length === 0 &&
    (ignoreScripts || !hasRootLifecycleScript(pkg.scripts));
  if (nothingToInstall) {
    const packageJsonText = hadPackageJson ? await deps.vfs.readFileText(packageJsonPath) : null;
    if (packageJsonText === null) {
      log.output('npm: no dependencies to install\n');
      return {
        status: 'noop',
        packageJsonText,
        shadowPlan: planAppliedShadowSubstitutions([]),
      };
    }
    await deps.prepareEmptyInstall?.(ctx);
  }

  if (pkgSpecs.length > 0) await writePackageJson(deps.vfs, ctx.cwd, changedPackage());

  // The BYTE-EXACT identity of the request this install is fed — the stamp
  // guard compares text, never the flattened dep map: a section move
  // (dependencies↔devDependencies) or an `overrides` edit changes the real
  // installer request while the flat map stays identical.
  let packageJsonTextAtInstall = (await deps.vfs.exists(packageJsonPath))
    ? await deps.vfs.readFileText(packageJsonPath)
    : null;

  let intendedSave: string | undefined;
  const requested = pkgSpecs.length > 0 ? pkgSpecs.join(' ') : 'all from package.json';
  log.output(`npm: ${request.uninstall ? 'removing' : 'installing'} ${requested}…\n`);
  const start = performance.now();

  const installFn = deps.install ?? realInstall;
  // Documented inert without `resolverUrl` — so the getters must not even RUN
  // (a throwing/warning pin store or prefetch handle must not touch an
  // eddy-disabled install).
  const envPin = deps.resolverUrl ? deps.resolverClosureHash?.() : undefined;
  const prefetchCandidate = deps.resolverUrl ? deps.resolverPrefetch?.() : undefined;
  // Pin selection (ADR-0194). requestKey is the EXACT post-merge dep set —
  // computed AFTER the package.json write above, so `npm i kleur` keys {…+kleur},
  // not the stale file. A learned pin, keyed on that exact request, is the CORRECT
  // closure for this set, so it WINS over the coarse template env pin
  // (`VITE_RIFTY_EDDY_PINS`) — the env pin only matches the pristine preset; after
  // `npm install <pkg>` it no longer describes the request (it would just cost a
  // coverage-cancelled GET before POST). Env pin stays the fallback that seeds the
  // FIRST install of a set (no learned pin yet). This keeps the ADR-0194 promise:
  // a repeat of the same dep set — modified or not — rides a cacheable learned GET.
  const eddyRequest = deps.resolverUrl ? await installEddyRequest(deps.vfs, packageJsonPath) : null;
  const learnedPin =
    eddyRequest && deps.learnedPins
      ? await deps.learnedPins.get(eddyRequest.key).catch(() => undefined)
      : undefined;
  const resolverClosureHash = learnedPin?.closureHash ?? envPin;
  // A PINNED boot prefetch (handle carries a closureHash) is forwarded only
  // while that hash IS the current pin decision: the handle was primed at
  // boot, and a pin expired past 24h or replaced since must not ride in via
  // the buffered GET — it would serve the dropped closure with no as-of line
  // and no revalidate, silently past the stale bound. An UNPINNED prefetch
  // (no hash — a boot POST resolve) is a fresh server answer and passes.
  const resolverPrefetch =
    prefetchCandidate?.closureHash !== undefined &&
    prefetchCandidate.closureHash !== resolverClosureHash
      ? undefined
      : prefetchCandidate;
  try {
    const result = await installFn({
      vfs: deps.vfs,
      runtimeTier: deps.runtimeTier,
      cwd: ctx.cwd,
      registry: deps.registry,
      ...(additions.length ? { updateNames: additions.map(({ name }) => name) } : {}),
      ...(ignoreScripts ? { ignoreScripts } : {}),
      ...(request.uninstall ? { uninstall: pkgSpecs } : {}),
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(deps.assertPortablePaths ? { assertPortablePaths: deps.assertPortablePaths } : {}),
      ...(deps.beforeLink ? { beforeLink: deps.beforeLink } : {}),
      ...(deps.replacesTree?.() ? { replacesTree: true } : {}),
      ...(deps.resolverUrl ? { resolverUrl: deps.resolverUrl } : {}),
      ...(prefer ? { prefer } : {}),
      ...(resolverClosureHash ? { resolverClosureHash } : {}),
      ...(deps.resolverBundleBaseUrl ? { resolverBundleBaseUrl: deps.resolverBundleBaseUrl } : {}),
      ...(resolverPrefetch ? { resolverPrefetch } : {}),
      onPackage: (event) => {
        log.output(`npm: + ${event.name}@${event.version}${event.cacheHit ? ' (cached)' : ''}\n`);
      },
      // Shadow-registry provenance lines (ADR-0188) belong in the npm output,
      // not the worker devtools console.
      onSubstitution: (line) => {
        log.output(`${line}\n`);
      },
    });
    const elapsedMs = Math.round(performance.now() - start);

    if (ctx.signal?.aborted) throw ctx.signal.reason;
    if (
      additions.length > 0 &&
      (await deps.vfs.readFileText(packageJsonPath).catch(() => null)) === packageJsonTextAtInstall
    ) {
      for (const { name, range, section } of additions) {
        const skipped = result.skippedOptionalDependencies?.[name];
        const version =
          result.substitutedVersions?.[name] ??
          result.lockfile.packages[`node_modules/${name}`]?.version ??
          skipped?.version;
        if (!version && skipped !== null)
          throw new Error(`Installed package ${name} has no top-level lock version`);
        const savedRange = installedSaveRange(range, version, request.saveExact);
        const saved = skipped === null ? `npm:null@${savedRange}` : savedRange;
        maps[section][name] = saved;
        if (
          target !== 'devDependencies' &&
          section === 'devDependencies' &&
          Object.hasOwn(optionalDependencies, name) &&
          !intersects(saved, optionalDependencies[name]!)
        ) {
          optionalDependencies[name] = saved;
        }
      }
      const savedPackage = changedPackage();
      intendedSave = serializeProjectPackageJson(savedPackage);
      await writePackageJson(deps.vfs, ctx.cwd, savedPackage);
      const root = result.lockfile.packages[''];
      if (root === undefined) throw new Error('Installed lock has no project root');
      const lockMaps = { ...maps, dependencies: { ...dependencies } };
      // npm retains the compatibility prod edge only for named optional additions.
      for (const { name, section } of additions) {
        if (section === 'optionalDependencies')
          lockMaps.dependencies[name] = optionalDependencies[name]!;
      }
      for (const section of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
        if (Object.keys(lockMaps[section]).length > 0) root[section] = { ...lockMaps[section] };
        else delete root[section];
      }
      await deps.vfs.writeFile(
        `${ctx.cwd}/package-lock.json`,
        `${JSON.stringify(result.lockfile, null, 2)}\n`,
      );
      packageJsonTextAtInstall = intendedSave;
    }
    // A STALE pin actually served this install (SWR): the tree came from a
    // ≤24h-old cached resolution — say so loudly (`as-of` = the SERVED
    // manifest's resolvedAt, never the pin file's age) and refresh in
    // background via ONE manifest-only POST. The ordinary write-back is
    // SKIPPED here: rewriting savedAt on serve would self-renew the pin past
    // the 24h bound without ever consulting the server.
    const stalePinServed =
      learnedPin?.stale === true &&
      result.source === 'eddy' &&
      // 'prefetch'/'get' = a CACHE serve of the pinned closure; a POST that
      // recomputed the same hash is a FRESH resolution (no line, ordinary
      // re-learn) — hash equality alone cannot tell them apart.
      result.resolvedVia !== 'post' &&
      result.closureHash === learnedPin.closureHash;
    if (stalePinServed && eddyRequest && deps.learnedPins) {
      const { learnedPins } = deps;
      const servedHash = learnedPin.closureHash;
      log.output(
        `npm: eddy cached resolution (as-of ${result.resolvedAt ?? 'unknown'}), refreshing in background\n`,
      );
      void Promise.resolve()
        .then(() => learnedPins.revalidate(eddyRequest.key, eddyRequest.body, servedHash))
        .catch((err) => {
          // Async by design (the prompt already returned); the pin is
          // untouched — the next stale install retries the refresh.
          log.warn(
            `npm: WARNING: eddy pin refresh failed (${(err as Error).message}) — retrying on the next install\n`,
          );
        });
    } else if (
      result.source === 'eddy' &&
      // Only a POST re-vouches the resolution's age: writing savedAt on a
      // GET/prefetch cache serve would let repeat installs self-renew a pin
      // forever with zero server contact, voiding the 24h stale bound.
      result.resolvedVia === 'post' &&
      result.closureHash &&
      eddyRequest &&
      deps.learnedPins
    ) {
      // Fire-and-forget write-back: the pin is an optimization, never worth
      // blocking or failing the install line over. CAS baseline = the pin
      // this install READ at its start (null = absent): if the entry moved
      // meanwhile, a newer install already re-learned it — skip, never roll
      // it back.
      const { learnedPins } = deps;
      const closureHash = result.closureHash;
      void Promise.resolve()
        .then(() => learnedPins.set(eddyRequest.key, closureHash, learnedPin?.closureHash ?? null))
        .catch((err) => {
          const message = `npm: learned pin write failed: ${(err as Error).message}`;
          console.warn(message);
          log.warn(`${message}\n`);
        });
    }
    if (result.provenance.eddyFallback) {
      log.warn(
        `npm: fast install (eddy) unavailable, using standard install — ${result.provenance.eddyFallback.reason}\n`,
      );
    }
    const via = result.source === 'eddy' ? ' via eddy (fast)' : '';
    const done = request.uninstall
      ? uninstallReport(original, pkgSpecs, result.lockfile)
      : 'npm: installed';
    log.output(
      `${done} ${result.packages.length} package(s) in ${formatInstallDuration(elapsedMs)}${via}\n`,
    );
    return { result, packageJsonText: packageJsonTextAtInstall };
  } catch (err) {
    const currentManifest = await deps.vfs.readFileText(packageJsonPath).catch(() => null);
    if (
      pkgSpecs.length > 0 &&
      (currentManifest === packageJsonTextAtInstall || currentManifest === intendedSave)
    ) {
      if (previousPackageJson) {
        await deps.vfs.writeFile(packageJsonPath, previousPackageJson);
      } else {
        await deps.vfs.rm(packageJsonPath, { force: true });
      }
    }
    throw err;
  }
}

function hasRootLifecycleScript(scripts: Record<string, string>): boolean {
  return (
    scripts.preinstall !== undefined ||
    scripts.install !== undefined ||
    scripts.postinstall !== undefined ||
    scripts.prepare !== undefined
  );
}

/**
 * The canonical eddy request (body + key) for the package.json ON DISK
 * (post-merge). `null` when the file is missing or a shape the installer would
 * reject — then no pin can be looked up, learned, or revalidated (the install
 * itself surfaces any loud error).
 */
async function installEddyRequest(
  vfs: Vfs,
  packageJsonPath: string,
): Promise<{ key: string; body: EddyRequestBody } | null> {
  if (!(await vfs.exists(packageJsonPath))) return null;
  let text: string;
  try {
    text = await vfs.readFileText(packageJsonPath);
  } catch {
    return null;
  }
  const body = eddyRequestFromPackageJson(text);
  return body ? { key: canonicalEddyRequestKey(body), body } : null;
}

/** One terminal-readable line for a dirty drain: first failure + count. */
function persistFailureLine(report: PersistFailureReport): string {
  const first = report.failures[0];
  const sample = first ? ` (first: ${first.op} ${first.path}: ${first.message})` : '';
  return `${report.total} file(s) failed to persist to OPFS${sample}`;
}

/** Why an install that completed is not the next boot's, or undefined when nothing is lost.
 * The authority owns drain gates, epochs, identity, and every stamp write. */
export function installNotKeptReason(
  result: InstallStampPromotionResult,
  root: string,
): string | undefined {
  const notDurable = (cause: string): string =>
    `${cause} — the install works in this session but is NOT durable; skipping the install stamp (the next boot re-installs)`;
  if (result.status === 'trusted' || result.status === 'stale') return undefined;
  switch (result.reason) {
    case 'guarded-scope-not-durable': {
      const report = result.report;
      if (!report) return notDurable('node_modules failed to persist');
      const example = report.failures.find((failure) => isStampedTreeDamage(failure.path, root));
      return notDurable(
        persistFailureLine({ failures: example ? [example] : [], total: report.total }),
      );
    }
    case 'claim-not-durable': {
      const failed = result.report?.failures.find(({ path }) => path === installStampPath(root));
      return `the install stamp failed to persist${failed ? ` (${failed.message})` : ''} — the next boot re-installs`;
    }
    case 'identity-drift':
      return 'package.json changed during the install — install stamp skipped; the next boot re-installs';
    case 'tree-missing':
      return undefined;
    case 'claim-replaced':
    case 'write-failed':
      return `install stamp write failed (${result.error ?? result.reason}) — the next boot re-installs`;
    case 'flush-failed':
      return notDurable(`install flush failed: ${result.error ?? 'unknown durability error'}`);
    case 'revocation-not-durable':
      return 'trusted install stamp revocation failed after durability damage — browser storage must recover before reload';
  }
}

/**
 * Map known installer error codes to single-line stderr output. Unknown errors
 * fall through with the raw message so the operator still sees what happened.
 */
function reportInstallError(err: unknown, ctx: CommandContext): number {
  const e = err as Error & {
    code?: string;
    packageName?: string;
    firstVersion?: string;
    secondVersion?: string;
    expected?: string;
    actual?: string;
    reason?: string;
  };
  if (e.code === 'EVERSIONCONFLICT') {
    ctx.stderr.write(
      `npm: version conflict on ${e.packageName ?? '?'}: ${
        e.firstVersion ?? '?'
      } vs ${e.secondVersion ?? '?'} (nested install lands in M11)\n`,
    );
    return 1;
  }
  if (e.code === 'EINTEGRITY') {
    npmLog(ctx).error(
      `npm: integrity mismatch for ${e.packageName ?? '?'}: expected ${
        e.expected ?? '?'
      }, got ${e.actual ?? '?'}\n`,
    );
    return 1;
  }
  // A cold replay cache is not a broken lock; the installer message names cause and exits.
  if (e.code === 'EBROKENLOCK' && e.reason === 'shadow-replay-cache-miss') {
    ctx.stderr.write(`npm: ${e.message}\n`);
    return 1;
  }
  if (e.code === 'EBROKENLOCK') {
    ctx.stderr.write(
      `npm: lockfile is broken (${e.message}); delete package-lock.json and retry\n`,
    );
    return 1;
  }
  if (!npmLog(ctx).silent || !isNpmFailure(err))
    ctx.stderr.write(`npm: install failed: ${e.message}\n`);
  return 1;
}
