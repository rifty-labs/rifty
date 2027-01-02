import { isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import type { InstallStampPromotionResult } from '../glue/install-stamp-authority.ts';
import {
  type AcquisitionProvenance,
  PackageAcquisitionError,
  type PackageAcquisitionProject,
  type PackageMutationTransition,
} from './package-acquisition-types.ts';

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A tree an open left as it stands, with no install record that vouches for it: no count is known. */
export const keptTreeProvenance = (project: PackageAcquisitionProject): AcquisitionProvenance =>
  Object.freeze({ outcome: 'existing', identity: project.identity, packages: 0 });

/** What the user reads when a project opens without its packages (ADR-0635). */
export function restoreFailureText(error: unknown, root: string): string {
  const cause =
    error instanceof PackageAcquisitionError && error.failure !== 'snapshot-unavailable'
      ? error.cause
      : error;
  const detail = (cause instanceof AggregateError ? cause.errors : [cause])
    .map(reasonOf)
    .join('; ')
    .replaceAll(root, '');
  const what =
    error instanceof PackageAcquisitionError && error.failure === 'claim'
      ? `Storage did not take the install record: ${detail}`
      : detail;
  // npm install over a refused lock is refused again. A lock fault without a code names both ways,
  // and so does a lock that only misses a download: it is sound.
  const { code, reason, feature } = (cause ?? {}) as Readonly<Record<string, unknown>>;
  const reresolve = 'rm -f package-lock.json && npm install (installed versions may change)';
  const command =
    (code === 'EBROKENLOCK' && reason !== 'shadow-replay-cache-miss') ||
    feature === 'npm-client.lockfile.earlier-rifty'
      ? reresolve
      : `npm install, once that is fixed. If package-lock.json is at fault: ${reresolve}`;
  return `${what.replace(/\.$/, '')}. In the terminal: ${command}.`;
}

export function promotionReason(result: InstallStampPromotionResult): string {
  if (result.status === 'stale') return 'stamp-promotion-stale';
  if (result.status === 'refused') return `stamp-promotion-${result.reason}`;
  return 'stamp-identity-mismatch';
}

export function normalizeSchedulingRoot(root: string): string {
  if (!isAbsolute(root)) {
    throw new Error(`package acquisition scheduling root must be absolute; got: '${root}'`);
  }
  return normalizePath(root);
}

/** One transition per root, outermost first: a revoke covers a demote, as do two slugs. */
export function canonicalTransitions(
  rawTransitions: readonly PackageMutationTransition[],
  remember: (project: PackageAcquisitionProject) => void,
): PackageMutationTransition[] {
  const canonicalTransitions = rawTransitions.map((raw): PackageMutationTransition => {
    const root = normalizeSchedulingRoot(raw.mode === 'revoke' ? raw.root : raw.project.root);
    return raw.mode === 'revoke'
      ? { ...raw, root }
      : { mode: 'demote', project: { ...raw.project, root } };
  });
  const byRoot = new Map<string, PackageMutationTransition>();
  for (const transition of canonicalTransitions) {
    const root = transition.mode === 'revoke' ? transition.root : transition.project.root;
    if (transition.mode === 'demote') remember(transition.project);
    const existing = byRoot.get(root);
    if (!existing) {
      byRoot.set(root, transition);
      continue;
    }
    if (existing.mode === 'revoke' || transition.mode === 'revoke') {
      // A program's own removal of the claim in the batch keeps it for that removal.
      const inPlace = [existing, transition].some((t) => t.mode === 'revoke' && t.inPlace);
      byRoot.set(root, { mode: 'revoke', root, ...(inPlace ? { inPlace: true as const } : {}) });
      continue;
    }
    if (existing.project.slug !== transition.project.slug) {
      byRoot.set(root, { mode: 'revoke', root });
    }
  }
  const transitions = [...byRoot.values()].sort((left, right) => {
    const leftRoot = left.mode === 'revoke' ? left.root : left.project.root;
    const rightRoot = right.mode === 'revoke' ? right.root : right.project.root;
    if (leftRoot.length !== rightRoot.length) return leftRoot.length - rightRoot.length;
    return leftRoot < rightRoot ? -1 : leftRoot > rightRoot ? 1 : 0;
  });
  return transitions;
}
