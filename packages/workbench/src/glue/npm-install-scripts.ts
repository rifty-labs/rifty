/** Package install scripts of the built-in `npm install`: how they start, npm's `allowScripts`. */
import {
  InstallScriptError,
  type InstallScriptExit,
  type InstallScriptHost,
  type InstallScriptPackage,
} from '@riftydev/npm-client';
import type { CommandProcess, ForegroundSignals } from '@riftydev/shell';
import parseVersion from 'semver/functions/parse.js';
import { lifecycleEnv, scriptFailureReport } from './npm-lifecycle.ts';
import { type NpmOutput, npmLog } from './npm-log.ts';
import type { NpmSignalListener } from './shell-processes.ts';

/** What a host that starts processes brings. */
export interface PackageScriptStarter {
  /** `sh -c <line>`: its output captured, no terminal, its input at its end. */
  run(
    line: string,
    at: {
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
      readonly signal?: AbortSignal;
      /** The terminal's keys: they are the script's. */
      readonly foreground?: ForegroundSignals;
      /** The job the install is: the script is its child. */
      readonly process?: CommandProcess;
    },
  ): Promise<InstallScriptExit>;
  readonly rename: InstallScriptHost['rename'];
  readonly remove: InstallScriptHost['remove'];
  /** A directory as the script sees it. */
  toGuestPath(path: string): string;
  readonly during?: InstallScriptHost['during'];
  /** The first signal of the npm that is `npm` goes to `listener`, until the returned call. */
  onSignal?(npm: CommandProcess, listener: NpmSignalListener): () => void;
}

/** npm got a signal while packages' scripts ran: they end, then the install is undone. */
class InstallTerminated extends Error {
  constructor(readonly signal: string) {
    super('process terminated');
  }
}

export function installScriptHost(
  starter: PackageScriptStarter,
  options: {
    /** npm's own; its `env` is `npmCommandEnv`. */
    readonly context: NpmOutput;
    /** The project's `allowScripts`. */
    readonly allowScripts: unknown;
  },
): InstallScriptHost {
  const { context } = options;
  const policy = readPolicy(options.allowScripts).entries;
  /** The script that runs: `end` ends its `sh`. */
  let line: { diedOf?: string; end(): void } | undefined;
  return {
    async run({ event, command, path, manifest, env }) {
      const sh = new AbortController();
      const end = () => sh.abort(context.signal?.reason);
      const mine: typeof line = { end };
      line = mine;
      if (context.signal?.aborted) end();
      context.signal?.addEventListener('abort', end, { once: true });
      const exit = await starter
        .run(command, {
          cwd: path,
          env: {
            ...lifecycleEnv(context.env, {
              event,
              command,
              path: starter.toGuestPath(path),
              manifest,
            }),
            ...env,
          },
          signal: sh.signal,
          ...(context.foreground === undefined ? {} : { foreground: context.foreground }),
          ...(context.process === undefined ? {} : { process: context.process }),
        })
        .finally(() => {
          line = undefined;
          context.signal?.removeEventListener('abort', end);
        });
      return mine.diedOf === undefined ? exit : { ...exit, code: null, signal: mine.diedOf };
    },
    rename: starter.rename,
    remove: starter.remove,
    denies: (pkg) => allowed(pkg, policy) === false,
    async during(plan, work) {
      let terminated: string | undefined;
      const release =
        context.process &&
        starter.onSignal?.(context.process, (signal, sh) => {
          terminated = signal;
          if (!sh || line === undefined) return;
          line.diedOf = signal;
          line.end();
        });
      try {
        const done = await (starter.during ? starter.during(plan, work) : work());
        if (terminated !== undefined) throw new InstallTerminated(terminated);
        return done;
      } finally {
        release?.();
      }
    },
  };
}

const EXACT = /^=?v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;

interface Policy {
  readonly name: string;
  /** `null`: every one. */
  readonly versions: readonly string[] | null;
  readonly allowed: boolean;
}

/** npm's `allowScripts` (resolve-allow-scripts.js): names, exact versions; the rest it passes over. */
function readPolicy(allowScripts: unknown): { entries: Policy[]; warnings: string[] } {
  const entries: Policy[] = [];
  const warnings: string[] = [];
  if (allowScripts === null || typeof allowScripts !== 'object') return { entries, warnings };
  for (const [key, allowed] of Object.entries(allowScripts)) {
    const at = key.indexOf('@', 1);
    const name = at < 0 ? key : key.slice(0, at);
    const range = at < 0 ? '' : key.slice(at + 1).trim();
    const versions =
      range === '' || range === '*' ? null : range.split('||').map((version) => version.trim());
    if (versions?.some((version) => !EXACT.test(version))) {
      // A dist-tag is a word; a range names versions nobody has read.
      const reason = /^[a-z][\w.-]*$/i.test(range)
        ? 'dist-tag specs (@latest, @next, ...) are not allowed; use exact versions joined by "||", or the bare package name, instead'
        : 'semver ranges (^, ~, >=, <) are not allowed; use exact versions joined by "||" instead';
      warnings.push(`package.json: ignoring "${key}" — ${reason}`);
    } else if (typeof allowed === 'boolean') {
      entries.push({
        name,
        versions: versions?.map((version) => version.replace(/^=?v?|\+.*$/g, '')) ?? null,
        allowed,
      });
    }
  }
  return { entries, warnings };
}

/** npm's script-allowed.js: `false` wins; `null`, nobody has said. A version nobody can vouch for
 * a version's `false` names, its `true` not. */
function allowed(pkg: InstallScriptPackage, policy: readonly Policy[]): boolean | null {
  if (pkg.bundled) return null;
  const { name, version } = identity(pkg);
  const said = policy.filter(
    (entry) =>
      entry.name === name &&
      (entry.versions === null ||
        (version === null ? !entry.allowed : entry.versions.includes(version))),
  );
  if (said.length === 0) return null;
  return said.every((entry) => entry.allowed);
}

/** npm's getTrustedRegistryIdentity: what the archive URL says; else the name by the registry, no version.
 * A link has no archive: its own. */
function identity(pkg: InstallScriptPackage): { name: string; version: string | null } {
  if (pkg.resolved === undefined) return pkg;
  const said = archiveIdentity(pkg.resolved);
  return said?.name ? said : { name: pkg.name, version: null };
}

/** npm 11.21.3's @npmcli/arborist/lib/version-from-tgz.js, asked with no name. */
export function archiveIdentity(url: string): { name: string; version: string } | null {
  const path = url.replace(/\/+$/, '');
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (!base.endsWith('.tgz')) return null;
  if (url.startsWith('http:/') || url.startsWith('https:/')) {
    const split = new URL(url).pathname.slice(1).split('/-/');
    if (split.length > 1 && split.pop() === base) {
      const before = split.pop()!.split(/\/|%2f/i);
      const name = before.pop()!;
      return fromBase(base, before.pop(), name);
    }
  }
  return fromBase(base, undefined, '');
}

function fromBase(base: string, scope: string | undefined, name: string) {
  if (!base.startsWith(`${name}-`)) return null;
  const version = parseVersion(base.slice(name.length + 1, -4))?.version;
  if (version === undefined) return null;
  return { name: scope?.startsWith('@') ? `${scope}/${name}` : name, version };
}

/** npm's warning of the packages whose scripts the project has not named. */
export function unreviewedScripts(
  packages: readonly InstallScriptPackage[],
  allowScripts: unknown,
): string {
  const { entries, warnings } = readPolicy(allowScripts);
  const open = packages.filter((pkg) => !pkg.bundled && allowed(pkg, entries) === null);
  const lines = [...warnings];
  if (open.length > 0)
    lines.push(
      `${open.length} ${open.length === 1 ? 'package has' : 'packages have'} install scripts not yet covered by allowScripts:`,
      ...open.map((pkg) => {
        // npm's trustedDisplay: the URL's, else the registry's.
        const { name, version } = identity(pkg);
        const events = Object.entries(pkg.scripts).map(
          ([event, command]) => `${event}: ${command}`,
        );
        return `  ${name}@${version ?? pkg.version} (${events.join('; ')})`;
      }),
      '',
      'Run `npm install-scripts ls` to review, or `npm install-scripts approve <pkg>` to allow.',
    );
  return lines
    .flatMap((line) => line.split('\n'))
    .map((line) => `npm warn install-scripts${line && ' '}${line}\n`)
    .join('');
}

/** Failures that end as npm's: a package's script, `npm ci` over a lock it cannot install. The exit code. */
export function reportAsNpm(error: unknown, context: NpmOutput): number | undefined {
  if (error instanceof Error && (error as { code?: unknown }).code === 'EUSAGE') {
    const lines = ['code EUSAGE', '', ...error.message.split('\n')];
    npmLog(context).error(lines.map((line) => `npm error ${line}`.trimEnd().concat('\n')).join(''));
    return 1;
  }
  if (error instanceof InstallTerminated) {
    npmLog(context).error(`npm error ${error.message}\nnpm error signal ${error.signal}\n`);
    return 1;
  }
  if (!(error instanceof InstallScriptError)) return undefined;
  const { script, exit } = error;
  npmLog(context).error(scriptFailureReport(script, exit));
  if (/\b(?:node-(?:pre-)?gyp|prebuild-install)\b/.test(script.command))
    context.stderr.write(
      `npm: ${packageOf(script.path)} builds a native addon: there is no compiler here, and no .node file would load (docs/public/compat/incompatible-packages.md)\n`,
    );
  return exit.code ?? 1;
}

const packageOf = (path: string) => path.slice(path.lastIndexOf('/node_modules/') + 14);
