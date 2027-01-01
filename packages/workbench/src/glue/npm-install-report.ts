/** What a finished or failed `npm install` tells the terminal. */
import type { PersistFailureReport } from '@riftydev/vfs';
import type { InstallStampPromotionResult } from './install-stamp-authority.ts';
import { installStampPath, isStampedTreeDamage, reportHasFailure } from './install-stamp.ts';
import { reportAsNpm } from './npm-install-scripts.ts';
import { type NpmOutput, isNpmFailure, npmLog } from './npm-log.ts';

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
      const example =
        report.failures.find((failure) => isStampedTreeDamage(failure.path, root)) ??
        // One that answers for every path; else `/` failed alone, its own mode or times.
        (reportHasFailure(report, () => false)
          ? report.failures.find(({ path }) => path === '/')
          : undefined);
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
export function reportInstallError(err: unknown, ctx: NpmOutput): number {
  const exit = reportAsNpm(err, ctx);
  if (exit !== undefined) return exit;
  // An abort with no reason of its own is a signal: a killed npm says nothing.
  if (err === ctx.signal?.reason && (err as Error).name === 'AbortError') return 1;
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
