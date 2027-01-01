import type { FsSync, VfsMutationIntent, VfsPathPreflight } from '@riftydev/vfs';
import { VfsError, basename, dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { linkView, walkPath } from '@riftydev/vfs/internal';
import {
  InstallClaimGuard,
  claimIngressPaths,
  directoryOutcome,
} from '../workers/install-claim-guard.ts';
import { type MaybeSync, chain, later } from '../workers/maybe-sync.ts';
import type { OwnerVfsAuthority } from '../workers/owner-vfs-authority.ts';
import type {
  PackageAcquisitionAuthority,
  PackageAcquisitionProject,
  PackageMutationTransition,
} from '../workers/package-acquisition-authority.ts';
import {
  installStampPath,
  installTreeDir,
  isInstallStampPath,
  readInstallStampSync,
} from './install-stamp.ts';
import type { HostCommitAck, HostCommitRequest } from './owner-vfs-protocol.ts';
import { lstatOrNull, replacedParent } from './vfs-entries.ts';

export interface PackageMutationTarget {
  readonly root: string;
}

export type PackageMutation = () => Promise<void>;
export type PackageMutationIntents =
  | readonly VfsMutationIntent[]
  | (() => readonly VfsMutationIntent[]);
export type PackageResetPlan =
  | { readonly status: 'noop' }
  | {
      readonly status: 'ready';
      /** Supplies the sole acquisition-adapter tree reset inside the mutation scope. */
      readonly resetDependencyTree?: true;
      readonly mutate: (resetDependencyTree?: PackageMutation) => Promise<void>;
    };
export type PackageResetPreparation = () => Promise<PackageResetPlan>;
export type PackageEditPreflight<T> = () => MaybeSync<
  { readonly status: 'ready' } | { readonly status: 'noop'; readonly value: T }
>;

/** Composition seam: named package mutations execute inside the owner FIFO. */
export interface PackageMutationExecutor {
  /** Every writer enters the package FIFO; claim discovery runs at its head. */
  guardedMutation<T>(
    intents: PackageMutationIntents,
    mutate: (preflight?: VfsPathPreflight) => Promise<T>,
    preflight?: PackageEditPreflight<T>,
    /** Told that a running install keeps it waiting; `preflight` ends that. */
    waits?: () => void,
  ): Promise<T>;
  /** The same FIFO slot; answered in this turn when every step answers in it (ADR-0667). */
  guardedMutationNow<T>(
    intents: PackageMutationIntents,
    mutate: (preflight?: VfsPathPreflight) => MaybeSync<T>,
    preflight?: PackageEditPreflight<T>,
    waits?: () => void,
  ): MaybeSync<T>;
  reset(
    target: PackageMutationTarget,
    prepare: PackageResetPreparation,
    /** As of `guardedMutation`; `prepare` ends that. */
    waits?: () => void,
  ): Promise<void>;
  packageJsonEdit<T>(
    target: PackageMutationTarget,
    mutate: () => Promise<T>,
    preflight?: PackageEditPreflight<T>,
  ): Promise<T>;
}

export interface PackageMutationExecutorOptions {
  readonly packages: PackageAcquisitionAuthority;
  readonly fs: OwnerVfsAuthority;
  readonly assertPortablePaths: (paths: readonly string[]) => void;
  readonly activeProject: () => PackageAcquisitionProject;
}

/** One adapter from every owner writer into the package-acquisition FIFO. */
export function createPackageMutationExecutor(
  options: PackageMutationExecutorOptions,
): PackageMutationExecutor {
  const transitions = (
    intents: readonly VfsMutationIntent[],
    entries?: ReadonlySet<string>,
    /** Given, the batch's own removals of claims revoke them: no ingress (ADR-0261 correction). */
    removed?: readonly string[],
  ): PackageMutationTransition[] => {
    const ingress = removed ? intents.filter((i) => !removesClaim(i)) : intents;
    assertPortableVfsMutationIntents(options.assertPortablePaths, ingress);
    // A replaced parent already covers the claim. Never scan into its old link target.
    const reachable = entries
      ? intents.filter((i) => i.kind !== 'replace' || !replacedParent(options.fs, i.path, entries))
      : intents;
    const found = discoverPackageMutationTransitions(
      options.fs,
      options.packages.knownProjects?.() ?? [],
      reachable,
    );
    // A claim removed itself is revoked, whatever else the batch does there.
    const revoked = new Set((removed ?? []).map((claim) => dirname(dirname(claim))));
    return sortTransitions([
      ...found.filter((transition) => !revoked.has(transitionRoot(transition))),
      // In place: the program's own removal takes it, as a call that looks first expects.
      ...[...revoked].map((root) => ({ mode: 'revoke' as const, root, inPlace: true as const })),
    ]);
  };
  const preflightNow = <T>(run: PackageEditPreflight<T>, settle: (value: T) => void) =>
    chain(run, (result) => {
      if (result.status === 'ready') return true;
      settle(result.value);
      return false;
    });
  const settledNow = <T>(
    execute: (settle: (value: T) => void) => MaybeSync<void>,
    failure: string,
  ): MaybeSync<T> => {
    let completed = false;
    let value!: T;
    return chain(
      () =>
        execute((next) => {
          value = next;
          completed = true;
        }),
      () => {
        if (!completed) throw new Error(failure);
        return value;
      },
    );
  };

  const guardedMutationNow = <T>(
    intents: PackageMutationIntents,
    mutate: (preflight?: VfsPathPreflight) => MaybeSync<T>,
    check?: PackageEditPreflight<T>,
    waits?: () => void,
  ): MaybeSync<T> =>
    settledNow<T>((settle) => {
      let scope: Extract<VfsMutationIntent, { kind: 'replace-contents' }> | undefined;
      let removed: readonly string[] = [];
      return options.packages.dispatchNow({
        type: 'guarded-mutation',
        ...(check ? { preflightNow: () => preflightNow(check, settle) } : {}),
        ...(waits ? { waits } : {}),
        staysOutOf: (root) =>
          typeof intents !== 'function' && staysOutOfInstall(options.fs, intents, root),
        resolveTransitions: () => {
          const batch = typeof intents === 'function' ? intents() : intents;
          const scopes = batch.filter((i) => i.kind === 'replace-contents');
          if (scopes.length > 1) throw new Error('multiple contents scopes in one mutation');
          scope = scopes[0];
          if (!scope) {
            removed = removedClaims(options.fs, batch);
            return transitions(batch, undefined, removed);
          }
          // Pathspecs are journal candidates. Only the resolved batch can change claims.
          assertPortableVfsMutationIntents(options.assertPortablePaths, batch);
          return [];
        },
        mutateNow: (admit) =>
          scope
            ? scoped(scope, admit)
            : chain(() => options.fs.withRevokedClaimsNow(removed, () => mutate()), settle),
      });
      async function scoped(
        scope: Extract<VfsMutationIntent, { kind: 'replace-contents' }>,
        admit: (transitions: readonly PackageMutationTransition[]) => Promise<void>,
      ): Promise<void> {
        settle(
          await options.fs.withPathPreflight(
            options.activeProject().root,
            scope,
            async (paths) => {
              const targets = paths.map((path): VfsMutationIntent => ({ kind: 'replace', path }));
              await admit(transitions(targets, new Set(paths)));
            },
            async (check) => mutate(check),
          ),
        );
      }
    }, 'guarded package mutation did not settle');

  return {
    guardedMutationNow,
    guardedMutation: (intents, mutate, check, waits) =>
      later(() => guardedMutationNow(intents, mutate, check, waits)),
    reset: (target, prepare, waits) =>
      options.packages.dispatch({
        type: 'reset',
        target,
        prepare,
        ...(waits ? { waits } : {}),
        resolveTransitions: () => transitions([{ kind: 'rm', path: target.root }]),
      }),
    packageJsonEdit: <T>(
      target: PackageMutationTarget,
      mutate: () => Promise<T>,
      check?: PackageEditPreflight<T>,
    ) =>
      later(() =>
        settledNow<T>(
          (settle) =>
            options.packages.dispatch({
              type: 'package-json-edit',
              project: () => {
                const active = options.activeProject();
                if (normalizePath(target.root) !== normalizePath(active.root)) {
                  throw new Error(
                    `package.json edit target ${target.root} is not the active package root ${active.root}`,
                  );
                }
                return active;
              },
              ...(check ? { preflight: () => later(() => preflightNow(check, settle)) } : {}),
              mutate: async () => settle(await mutate()),
            }),
          `package.json edit did not run for ${target.root}`,
        ),
      ),
  };
}

export type PackageMutationImpact = 'none' | 'manifest' | 'tree';

function containsPath(container: string, path: string): boolean {
  const normalizedContainer = normalizePath(container);
  const normalizedPath = normalizePath(path);
  return (
    normalizedContainer === normalizedPath || normalizedPath.startsWith(`${normalizedContainer}/`)
  );
}

export function packageMutationImpactForPath(path: string, root: string): PackageMutationImpact {
  const normalized = normalizePath(path);
  const packageJson = normalizePath(`${root}/package.json`);
  const nodeModules = normalizePath(`${root}/node_modules`);
  if (normalized === packageJson) return 'manifest';
  if (normalized === nodeModules) return 'tree';
  // ADR-0307: a write STRICTLY INSIDE the tree is extraneous — real npm never
  // invalidates on it (the reserved claim path is EPERM-guarded at ingress,
  // not here). Destroying/moving the tree itself or an ancestor stays 'tree'.
  if (containsPath(nodeModules, normalized)) return 'none';
  if (containsPath(normalized, packageJson) || containsPath(normalized, nodeModules)) return 'tree';
  return 'none';
}

export function combinePackageMutationImpact(
  left: PackageMutationImpact,
  right: PackageMutationImpact,
): PackageMutationImpact {
  if (left === 'tree' || right === 'tree') return 'tree';
  if (left === 'manifest' || right === 'manifest') return 'manifest';
  return 'none';
}

export function classifyVfsMutationIntentsPackageImpact(
  intents: readonly VfsMutationIntent[],
  root: string,
): PackageMutationImpact {
  return intents.reduce<PackageMutationImpact>((impact, intent) => {
    // Permission bits change neither package.json nor what is installed.
    if (intent.kind === 'chmod') return impact;
    let next: PackageMutationImpact;
    if ('path' in intent) {
      next = packageMutationImpactForPath(intent.path, root);
    } else if (intent.kind === 'rename') {
      next =
        normalizePath(intent.sourcePath) === normalizePath(intent.targetPath)
          ? 'none'
          : combinePackageMutationImpact(
              packageMutationImpactForPath(intent.sourcePath, root),
              packageMutationImpactForPath(intent.targetPath, root),
            );
    } else {
      next = packageMutationImpactForPath(intent.targetPath, root);
    }
    return combinePackageMutationImpact(impact, next);
  }, 'none');
}

function transitionRoot(transition: PackageMutationTransition): string {
  return transition.mode === 'revoke' ? transition.root : transition.project.root;
}

function sortTransitions(
  transitions: readonly PackageMutationTransition[],
): PackageMutationTransition[] {
  return [...transitions].sort((left, right) => {
    const leftRoot = transitionRoot(left);
    const rightRoot = transitionRoot(right);
    if (leftRoot.length !== rightRoot.length) return leftRoot.length - rightRoot.length;
    return leftRoot < rightRoot ? -1 : leftRoot > rightRoot ? 1 : 0;
  });
}

export function packageMutationTransitionsForProjects(
  intents: readonly VfsMutationIntent[],
  projects: readonly PackageAcquisitionProject[],
): PackageMutationTransition[] {
  const byRoot = new Map<string, PackageAcquisitionProject>();
  for (const project of projects) {
    const root = normalizePath(project.root);
    byRoot.set(root, { ...project, root });
  }
  const transitions: PackageMutationTransition[] = [];
  for (const project of byRoot.values()) {
    const impact = classifyVfsMutationIntentsPackageImpact(intents, project.root);
    if (impact === 'manifest') transitions.push({ mode: 'demote', project });
    else if (impact === 'tree') transitions.push({ mode: 'revoke', root: project.root });
  }
  return sortTransitions(transitions);
}

const INSTALL_STAMP_BASENAME = basename(installStampPath('/'));

function stampedProjectAt(
  fs: Pick<FsSync, 'existsSync' | 'readFileBytesSync'>,
  root: string,
): PackageAcquisitionProject | null {
  const normalizedRoot = normalizePath(root);
  const stamp = readInstallStampSync(fs, normalizedRoot);
  if (!stamp) return null;
  return {
    projectId: stamp.slug || normalizedRoot,
    root: normalizedRoot,
    slug: stamp.slug,
    identity: stamp.installArtifactIdentity,
  };
}

function addPathDerivedStampRoots(path: string, roots: Set<string>): void {
  const normalized = normalizePath(path);
  const segments = normalized.split('/').filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index] !== 'node_modules') continue;
    roots.add(index === 0 ? '/' : `/${segments.slice(0, index).join('/')}`);
  }
  if (basename(normalized) === 'package.json') roots.add(dirname(normalized));
}

function scanStampRoots(fs: FsSync, path: string, roots: Set<string>): void {
  const normalized = normalizePath(path);
  // The entry itself: a link (to a package dir, say) is never walked into (ADR-0596).
  const stat = lstatOrNull(fs, normalized);
  if (!stat || stat.isSymbolicLink === true) return;
  const parent = dirname(normalized);
  if (basename(normalized) === INSTALL_STAMP_BASENAME && basename(parent) === 'node_modules') {
    roots.add(dirname(parent));
    return;
  }
  if (stat.isFile) {
    return;
  }
  if (!stat.isDirectory) return;
  for (const entry of fs.readdirSync(normalized)) {
    const child = joinPath(normalized, entry.name);
    if (entry.isFile) {
      if (entry.name === INSTALL_STAMP_BASENAME && basename(normalized) === 'node_modules') {
        roots.add(dirname(normalized));
      }
    } else if (entry.isDirectory) {
      scanStampRoots(fs, child, roots);
    }
  }
}

function physicalStampRoots(
  fs: Pick<FsSync, 'existsSync'>,
  candidates: ReadonlySet<string>,
): Set<string> {
  const roots = new Set<string>();
  for (const root of candidates) {
    if (fs.existsSync(installStampPath(root))) roots.add(root);
  }
  return roots;
}

function mutationPaths(intent: VfsMutationIntent): readonly string[] {
  if ('path' in intent) return [intent.path];
  return intent.kind === 'copy' ? [intent.targetPath] : [intent.sourcePath, intent.targetPath];
}

/** Every path `intent` names, a copy's source too. */
export function vfsMutationIntentPaths(intent: VfsMutationIntent): readonly string[] {
  if ('path' in intent) return [intent.path];
  return [intent.sourcePath, intent.targetPath];
}

/** A claim's own removal; a move to another mount is a rename of it, not one. */
const removesClaim = (intent: VfsMutationIntent): intent is VfsMutationIntent & { path: string } =>
  intent.kind === 'rm' && !('crossMount' in intent) && isInstallStampPath(intent.path);

export function assertPortableVfsMutationIntents(
  assertPaths: (paths: readonly string[]) => void,
  intents: readonly VfsMutationIntent[],
): void {
  assertPaths(intents.filter(({ kind }) => kind !== 'chmod').flatMap(claimIngressPaths));
}

/** The claims `intents` remove themselves, where they are (links walked): the FIFO head revokes them. */
function removedClaims(fs: FsSync, intents: readonly VfsMutationIntent[]): string[] {
  const guard = new InstallClaimGuard(fs);
  return intents.flatMap((intent) => {
    const actual = intent.kind === 'rm' ? physicalIntent(fs, intent) : null;
    if (!actual || !removesClaim(actual)) return [];
    return guard.revokedBy(actual.path, false).length > 0 ? [actual.path] : [];
  });
}

function mutationScanPaths(intent: VfsMutationIntent): readonly string[] {
  if ('path' in intent) {
    return intent.kind === 'rm' ||
      intent.kind === 'write' ||
      intent.kind === 'replace' ||
      intent.kind === 'symlink'
      ? [intent.path]
      : [];
  }
  return intent.kind === 'copy' ? [intent.targetPath] : [intent.sourcePath, intent.targetPath];
}

/**
 * The entry a mutation of `path` reaches: links before its final name followed and a `..` after
 * a name taken physically (ADR-0596), so claims are found where the bytes live (`node_modules/y/x`
 * with `y` a pnpm link); the final link too for `follow` (a write(2) opens through it). A missing
 * name the call creates stays as written; a walk that fails (dangling, loop, a file as a
 * directory) is `null`: the call fails the same, nothing to route.
 */
function physicalPath(fs: FsSync, path: string, follow: boolean): string | null {
  if (normalizePath(path) === '/') return '/';
  try {
    // `fs`'s own walk (a guest's link read where it was written, ADR-0596 §2).
    return linkView(fs).canonical(walkPath(path), follow, true);
  } catch (error) {
    if (error instanceof VfsError && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code))
      return null;
    throw error;
  }
}

/** Intent kinds whose call follows a final link (open/utimes/chmod/copy onto it). */
const FOLLOWS_FINAL: ReadonlySet<VfsMutationIntent['kind']> = new Set([
  'write',
  'utimes',
  'chmod',
  'copy',
]);

/** `intent` at the entries it reaches, or `null` when a path's walk fails. */
function physicalIntent(fs: FsSync, intent: VfsMutationIntent): VfsMutationIntent | null {
  const follow = FOLLOWS_FINAL.has(intent.kind);
  if ('path' in intent) {
    const path = physicalPath(fs, intent.path, follow);
    return path === null ? null : { ...intent, path };
  }
  // A copy reads its source through a final link; a rename moves the link itself.
  const sourcePath = physicalPath(fs, intent.sourcePath, follow);
  const targetPath = physicalPath(fs, intent.targetPath, follow);
  return sourcePath === null || targetPath === null ? null : { ...intent, sourcePath, targetPath };
}

/**
 * Whether none of `intents` changes what an install in `root` writes. Links are not traced: a path
 * with one on its way, on either side, does not stay out, nor does one that leads nowhere. Neither
 * does what may write through links inside: a tree written onto a directory that is there; nor a
 * move to or from another mount, whose other side may lead back here.
 */
export function staysOutOfInstall(
  fs: FsSync,
  intents: readonly VfsMutationIntent[],
  root: string,
): boolean {
  const written = ['package.json', 'package-lock.json', 'node_modules'].map((name) =>
    joinPath(root, name),
  );
  const isPlain = (path: string) => physicalPath(fs, path, true) === normalizePath(path);
  return (
    written.every(isPlain) &&
    intents.every(
      (intent) =>
        // Its paths are known only when it runs.
        intent.kind !== 'replace-contents' &&
        !('crossMount' in intent) &&
        mutationPaths(intent).every((path) => {
          const own = normalizePath(path);
          const fills = ['write', 'replace', 'copy'].includes(intent.kind);
          return (
            isPlain(path) &&
            !(fills && lstatOrNull(fs, own)?.isDirectory) &&
            !written.some((other) => containsPath(own, other) || containsPath(other, own))
          );
        }),
    )
  );
}

// A canonical path unchanged by the walk has no linked parent. mkdir and rm
// may still name a final link. Only a creation can lack its last entry.
function plainPath(fs: FsSync, op: VfsMutationIntent, actual?: VfsMutationIntent) {
  if (!('path' in op) || !actual || !('path' in actual)) return;
  const { kind, path } = op;
  if (path !== actual.path || path !== normalizePath(path) || path === '/') return;
  if (!['write', 'mkdir', 'chmod', 'utimes', 'rm'].includes(kind)) return;
  try {
    const entry = lstatOrNull(fs, path);
    if (entry) return !entry.isSymbolicLink && (kind !== 'rm' || entry.isFile) ? path : undefined;
    if ((kind === 'write' || kind === 'mkdir') && fs.lstatSync(dirname(path)).isDirectory)
      return path;
  } catch {
    // An inconclusive probe keeps full discovery.
  }
}

/** Discover current claims from known live projects plus markers in affected scopes. */
export function discoverPackageMutationTransitions(
  fs: FsSync,
  knownProjects: readonly PackageAcquisitionProject[],
  requested: readonly VfsMutationIntent[],
): PackageMutationTransition[] {
  const projects = new Map<string, PackageAcquisitionProject>();
  const candidateRoots = new Set<string>();
  for (const project of knownProjects) {
    const root = normalizePath(project.root);
    projects.set(root, { ...project, root });
    candidateRoots.add(root);
  }
  const intents = requested
    .map((intent) => physicalIntent(fs, intent))
    .filter((intent): intent is VfsMutationIntent => intent !== null)
    // A rename beside other intents may meet what they left: its outcome is not known yet.
    .filter(
      (intent, _, { length }) =>
        (intent.kind === 'rename' && length > 1) || directoryOutcome(fs, intent) === null,
    );
  for (const intent of intents) {
    for (const path of mutationPaths(intent)) addPathDerivedStampRoots(path, candidateRoots);
    for (const path of mutationScanPaths(intent)) scanStampRoots(fs, path, candidateRoots);
  }
  const only = requested.length === 1 && requested[0];
  const path = only && plainPath(fs, only, intents[0]);
  if (path) {
    for (const root of candidateRoots) {
      if (packageMutationImpactForPath(path, root) === 'none') candidateRoots.delete(root);
    }
  }
  const physicalRoots = physicalStampRoots(fs, candidateRoots);
  const invalidRoots = new Set<string>();
  for (const root of candidateRoots) {
    const stamped = stampedProjectAt(fs, root);
    if (stamped) projects.set(root, stamped);
    else if (physicalRoots.has(root)) {
      projects.delete(root);
      invalidRoots.add(root);
    }
  }
  const transitions = packageMutationTransitionsForProjects(intents, [...projects.values()]);
  const transitionedRoots = new Set(transitions.map(transitionRoot));
  for (const root of invalidRoots) {
    if (
      !transitionedRoots.has(root) &&
      classifyVfsMutationIntentsPackageImpact(intents, root) !== 'none'
    ) {
      transitions.push({ mode: 'revoke', root });
    }
  }
  return sortTransitions(transitions);
}

/** Acquisition owns its actual claim separately: ancestors demote, descendants revoke. */
export function discoverPackageAcquisitionGuardTransitions(
  fs: FsSync,
  knownProjects: readonly PackageAcquisitionProject[],
  actualProject: string | Pick<PackageAcquisitionProject, 'root'>,
): PackageMutationTransition[] {
  const actualRoot = normalizePath(
    typeof actualProject === 'string' ? actualProject : actualProject.root,
  );
  const projects = new Map<string, PackageAcquisitionProject>();
  const candidateRoots = new Set<string>();
  for (const project of knownProjects) {
    const root = normalizePath(project.root);
    projects.set(root, { ...project, root });
    candidateRoots.add(root);
  }
  addPathDerivedStampRoots(actualRoot, candidateRoots);
  scanStampRoots(fs, installTreeDir(actualRoot), candidateRoots);
  const physicalRoots = physicalStampRoots(fs, candidateRoots);
  const invalidRoots = new Set<string>();
  for (const root of candidateRoots) {
    const stamped = stampedProjectAt(fs, root);
    if (stamped) projects.set(root, stamped);
    else if (physicalRoots.has(root)) {
      projects.delete(root);
      invalidRoots.add(root);
    }
  }

  const transitions: PackageMutationTransition[] = [];
  for (const project of projects.values()) {
    if (project.root === actualRoot) continue;
    if (containsPath(installTreeDir(project.root), actualRoot)) {
      transitions.push({ mode: 'demote', project });
    } else if (containsPath(installTreeDir(actualRoot), project.root)) {
      transitions.push({ mode: 'revoke', root: project.root });
    }
  }
  for (const root of invalidRoots) {
    if (root === actualRoot) continue;
    if (
      containsPath(installTreeDir(root), actualRoot) ||
      containsPath(installTreeDir(actualRoot), root)
    ) {
      transitions.push({ mode: 'revoke', root });
    }
  }
  return sortTransitions(transitions);
}

export function applyPackageAwareVfsMutations<T>(
  mutations: PackageMutationExecutor,
  // Legacy bootstrap compatibility; Workbench maps paths before this adapter.
  _root: string,
  intents: readonly VfsMutationIntent[],
  apply: () => T | Promise<T>,
): T | Promise<T> {
  return mutations.guardedMutation(intents, async () => apply());
}

export function classifyHostCommitPackageImpact(
  request: HostCommitRequest,
  root: string,
): PackageMutationImpact {
  return classifyVfsMutationIntentsPackageImpact([hostCommitMutationIntent(request)], root);
}

export function hostCommitMutationIntent(request: HostCommitRequest): VfsMutationIntent {
  return request.kind === 'rename'
    ? {
        kind: 'rename',
        sourcePath: request.sourcePath,
        targetPath: request.targetPath,
      }
    : {
        kind: request.kind === 'remove' ? 'rm' : request.kind,
        path: request.path,
      };
}

export function hostCommitTouchesPath(request: HostCommitRequest, path: string): boolean {
  const target = normalizePath(path);
  const affects = (candidate: string): boolean => {
    const normalized = normalizePath(candidate);
    return normalized === target || containsPath(normalized, target);
  };
  if (request.kind === 'rename') {
    return affects(request.sourcePath) || affects(request.targetPath);
  }
  return affects(request.path);
}

export interface PackageAwareHostCommitAuthority {
  validateHostCommit(request: HostCommitRequest): void;
  applyHostCommit(request: HostCommitRequest): HostCommitAck | Promise<HostCommitAck>;
}

/** Synchronous preflight preserves exact CAS errors before stamp transition. */
export async function applyPackageAwareHostCommit(
  owner: PackageAwareHostCommitAuthority,
  mutations: PackageMutationExecutor,
  _root: string,
  request: HostCommitRequest,
): Promise<HostCommitAck> {
  owner.validateHostCommit(request);
  const preflight: PackageEditPreflight<HostCommitAck> = async () => {
    owner.validateHostCommit(request);
    return { status: 'ready' };
  };
  return mutations.guardedMutation(
    [hostCommitMutationIntent(request)],
    async () => owner.applyHostCommit(request),
    preflight,
  );
}
