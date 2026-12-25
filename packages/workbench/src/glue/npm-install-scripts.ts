/** Package install scripts of the built-in `npm install`: how they start, npm's `allowScripts`. */
import {
  InstallScriptError,
  type InstallScriptExit,
  type InstallScriptHost,
  type InstallScriptPackage,
} from '@riftydev/npm-client';
import type { CommandContext, CommandProcess, ForegroundSignals } from '@riftydev/shell';
import { lifecycleEnv, scriptFailureReport } from './npm-lifecycle.ts';
import { npmLog } from './npm-log.ts';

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
}

export function installScriptHost(
  starter: PackageScriptStarter,
  options: {
    /** npm's own; its `env` is `npmCommandEnv`. */
    readonly context: CommandContext;
    /** The project's `allowScripts`. */
    readonly allowScripts: unknown;
  },
): InstallScriptHost {
  const { context } = options;
  const policy = readPolicy(options.allowScripts).entries;
  return {
    run: ({ event, command, path, manifest, env }) =>
      starter.run(command, {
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
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        ...(context.foreground === undefined ? {} : { foreground: context.foreground }),
        ...(context.process === undefined ? {} : { process: context.process }),
      }),
    rename: starter.rename,
    remove: starter.remove,
    denies: (pkg) => allowed(pkg, policy) === false,
    ...(starter.during === undefined ? {} : { during: starter.during }),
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

/** npm's script-allowed.js: `false` wins; `null`, nobody has said. */
function allowed(pkg: InstallScriptPackage, policy: readonly Policy[]): boolean | null {
  if (pkg.bundled) return null;
  const said = policy.filter(
    ({ name, versions }) => name === pkg.name && (versions?.includes(pkg.version) ?? true),
  );
  if (said.length === 0) return null;
  return said.every((entry) => entry.allowed);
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
      ...open.map(({ name, version, scripts }) => {
        const events = Object.entries(scripts).map(([event, command]) => `${event}: ${command}`);
        return `  ${name}@${version} (${events.join('; ')})`;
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
export function reportAsNpm(error: unknown, context: CommandContext): number | undefined {
  if (error instanceof Error && (error as { code?: unknown }).code === 'EUSAGE') {
    const lines = ['code EUSAGE', '', ...error.message.split('\n')];
    npmLog(context).error(lines.map((line) => `npm error ${line}`.trimEnd().concat('\n')).join(''));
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
