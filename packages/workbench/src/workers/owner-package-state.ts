import {
  planShadowSubstitutionsFromLockfile,
  shadowSubstitutionPlanForInstallResult,
} from '@riftydev/npm-client/internal';
import { readInstalledLock } from '@riftydev/shadow-registry/runtime/common';
import type { CommandContext } from '@riftydev/shell';
import { normalizePath } from '@riftydev/vfs/internal';
import {
  type DepSnapshot,
  fetchVerifiedDepSnapshot,
  prepareDepSnapshotRestore,
} from '../glue/dep-snapshot.ts';
import {
  learnedPinForPackageJsonSync,
  readLearnedPin,
  revalidateLearnedPin,
  writeLearnedPin,
} from '../glue/eddy-learned-pins.ts';
import { installArtifactIdentityForTier } from '../glue/install-artifact-identity.ts';
import { decideInstallPrefetch, startInstallPrefetch } from '../glue/install-prefetch.ts';
import { createInstallStampAuthority } from '../glue/install-stamp-authority.ts';
import { npmLog } from '../glue/npm-log.ts';
import {
  type NpmShellCommandDeps,
  createNpmShellCommand,
  executeNpmInstallOperation,
  installNotKeptReason,
  parseNpmInstallRequest,
} from '../glue/npm-shell-command.ts';
import {
  createPackageMutationExecutor,
  discoverPackageAcquisitionGuardTransitions,
} from '../glue/package-mutation-executor.ts';
import {
  clearInstalledTree,
  clearProjectTree,
  prepareProjectInstallTree,
  seedTemplateNodeModulesFiles,
  templateNodeModulesSeedMutationIntents,
} from '../glue/project-deps.ts';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import {
  type ProjectAcquisitionPlan,
  type ProjectSnapshotAdmission,
  normalizeProjectSnapshotApplication,
  packageRestoreFailure,
} from '../workbench/project-materialization.ts';
import { guestPrivateRoot } from './guest-layout.ts';
import { assertFreshSandbox, scriptsOfInstall } from './install-claim-guard.ts';
import {
  planOwnerSnapshotApplication,
  snapshotManifestConfig,
} from './owner-snapshot-application.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';
import {
  type AcquisitionProvenance,
  type PackageAcquisitionProject,
  createPackageAcquisitionAuthority,
} from './package-acquisition-authority.ts';
import { finalizePackageInstallFiles } from './package-install-finalizer.ts';

const enc = new TextEncoder();
const installArtifactIdentity = installArtifactIdentityForTier('coi');

import type {
  FirstMaterializationOwnerPackageConfig,
  OwnerChildPackageAdmission,
  OwnerChildPackageReservation,
  OwnerPackageConfig,
  OwnerPackageState,
  OwnerPackageStateOptions,
} from './owner-package-types.ts';
export * from './owner-package-types.ts';

function configKey(root: string, slug: string): string {
  return `${normalizePath(root)}\0${slug}`;
}

function packageProject(config: OwnerPackageConfig): PackageAcquisitionProject {
  return {
    projectId: config.slug,
    root: config.cfg.root,
    slug: config.slug,
    identity: installArtifactIdentity,
  };
}

function hasFirstMaterialization(
  config: OwnerPackageConfig,
): config is FirstMaterializationOwnerPackageConfig {
  return Object.hasOwn(config, 'firstMaterialization');
}

function decodeChunk(chunk: string | Uint8Array): string {
  return typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
}

function optionalFile(authority: OwnerVfsAuthority, path: string): Uint8Array | null {
  return authority.statSyncOrNull(path)?.isFile === true ? authority.readFileBytesSync(path) : null;
}

function lockValue(bytes: Uint8Array | null, root: string): unknown {
  if (bytes === null) return Object.freeze({ lockfileVersion: 3, packages: Object.freeze({}) });
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error(`package lock is not UTF-8 in ${root}`, { cause: error });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`package lock is not valid JSON in ${root}`, { cause: error });
  }
}

/** What an install would do to the file a link names is not judged: the open installs nothing. */
function assertInputsNotLinks(authority: OwnerVfsAuthority, root: string): void {
  for (const name of ['package.json', 'package-lock.json'])
    if (lstatOrNull(authority, `${root}/${name}`)?.isSymbolicLink)
      throw new Error(
        `${name} is a symbolic link; an open installs nothing then, npm install does`,
      );
}

/** npm reads both of these as "nothing to go by" and carries on; an open does not decide that. */
function assertRestorableInputs(authority: OwnerVfsAuthority, root: string): void {
  if (!authority.existsSync(`${root}/package.json`)) throw new Error('package.json is missing');
  try {
    lockValue(optionalFile(authority, `${root}/package-lock.json`), root);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw Object.assign(
      new Error(`package-lock.json cannot be used and was left as it is: ${reason}`, { cause }),
      { code: 'EBROKENLOCK' },
    );
  }
}

export function createOwnerPackageState(options: OwnerPackageStateOptions): OwnerPackageState {
  const registry = options.registry;
  const { RIFTY_NPM_IMAGE, RIFTY_NPM_IMAGE_MODE } = options.nodeWorkerRuntimeEnv;
  const originalNpm = !!RIFTY_NPM_IMAGE && RIFTY_NPM_IMAGE_MODE !== 'fallback';
  if (
    registry === undefined &&
    (options.resolverUrl || options.resolverBundleBaseUrl || options.resolverPin)
  )
    throw new TypeError('Eddy acquisition requires a registry capability');
  const configs = new Map<string, OwnerPackageConfig>();

  const templateNodeModulesFiles = (
    config: OwnerPackageConfig,
  ): Readonly<Record<string, string | Uint8Array>> =>
    config.templateNodeModulesFiles ?? config.cfg.seedFiles;
  let configured = options.initial;
  let activeProject = options.initial ? packageProject(options.initial) : null;
  /** Projects that opened without their packages; an install that storage kept takes them out. */
  const unrestored = new Set<string>();
  /** Trees the next install replaces at its `beforeLink`, not merges into: root → whose project's.
   * An install that fails before has used up the claim that says so. */
  const staleTrees = new Map<string, string>();
  const firstMaterializationPhases = new Map<string, 'preparing' | 'deferred' | 'consuming'>();
  if (options.initial) {
    configs.set(configKey(options.initial.cfg.root, options.initial.slug), options.initial);
  }

  const resolverUrl = options.resolverUrl;
  const resolverBundleBaseUrl = options.resolverBundleBaseUrl;
  const resolverPin = options.resolverPin;
  const stamps = createInstallStampAuthority({
    runtimeTier: 'coi',
    vfs: options.vfs,
    fsSync: options.fsSync,
    claimIo: options.installStampClaims,
  });
  let installPrefetch: ReturnType<typeof startInstallPrefetch>;
  let installPrefetchConfig: string | undefined;

  const configFor = (project: PackageAcquisitionProject): OwnerPackageConfig => {
    const found = configs.get(configKey(project.root, project.slug));
    if (!found) {
      throw new Error(`package acquisition config missing for ${project.slug} at ${project.root}`);
    }
    return found;
  };

  const primePrefetch = (config: OwnerPackageConfig): void => {
    if (registry === undefined || originalNpm) return;
    const url = resolverUrl?.();
    const identity = JSON.stringify([
      config.templateId,
      config.cfg.root,
      config.slug,
      config.cfg.packageJson,
    ]);
    const decision = decideInstallPrefetch({
      devFromScratch: config.fromScratch,
      resolverUrl: url,
      config: identity,
      hasHandle: installPrefetch !== undefined,
      prevConfig: installPrefetchConfig,
      isStamped: () => {
        const checked = stamps.checkSync({
          root: config.cfg.root,
          slug: config.slug,
          expectedPackageJsonText: config.cfg.packageJson,
        });
        return (
          checked.status === 'trusted' &&
          checked.stamp.installArtifactIdentity === installArtifactIdentity
        );
      },
      pinFor: () =>
        learnedPinForPackageJsonSync(options.fsSync, config.cfg.packageJson) ??
        resolverPin?.(config.templateId),
    });
    if (decision.kind === 'keep') return;
    if (decision.kind === 'clear') {
      installPrefetch = undefined;
      installPrefetchConfig = undefined;
      return;
    }
    installPrefetchConfig = decision.config;
    installPrefetch =
      decision.kind === 'start'
        ? startInstallPrefetch({
            packageJsonText: config.cfg.packageJson,
            resolverUrl: url as string,
            closureHash: decision.closureHash,
            bundleBaseUrl: resolverBundleBaseUrl?.(),
          })
        : undefined;
  };

  const baseNpmDeps: Omit<NpmShellCommandDeps, 'packageAcquisitionAuthority'> = {
    runtimeTier: 'coi',
    vfs: options.vfs,
    ...(registry === undefined ? {} : { registry }),
    ...(options.install ? { install: options.install } : {}),
    assertPortablePaths: (paths) => options.fsSync.assertPortablePaths(paths),
    flush: options.flush,
    projectSlug: (root) => {
      const normalized = normalizePath(root);
      return activeProject && normalized === normalizePath(activeProject.root)
        ? activeProject.slug
        : `root:${normalized}`;
    },
    ...(registry === undefined
      ? {}
      : {
          resolverUrl: resolverUrl?.(),
          resolverBundleBaseUrl: resolverBundleBaseUrl?.(),
          learnedPins: {
            get: (key) => readLearnedPin(options.vfs, key),
            set: async (key, hash, expectedCurrent) => {
              await writeLearnedPin(options.vfs, key, hash, undefined, expectedCurrent);
            },
            revalidate: async (_key, request, servedHash) => {
              const url = resolverUrl?.();
              if (!url) throw new Error('eddy resolver is not configured');
              await revalidateLearnedPin({
                vfs: options.vfs,
                resolverUrl: url,
                request,
                staleClosureHash: servedHash,
              });
            },
          },
        }),
  };

  const packages = createPackageAcquisitionAuthority({
    automaticFallback: registry === undefined ? 'snapshot-only' : 'install',
    stamps,
    stampTransition: { flush: options.flush },
    resolveTreeGuards: (root, knownProjects) =>
      discoverPackageAcquisitionGuardTransitions(options.fsSync, knownProjects, root),
    observe: (event) => {
      if (event.type === 'promotion-refused') {
        console.warn(
          `[shell-owner/worker] package stamp promotion refused for ${event.projectId}: ${event.reason}`,
        );
      }
    },
    adapter: {
      originalNpm,
      planSnapshotApplication: (input) => planOwnerSnapshotApplication(options, input),
      snapshotManifestApplied: (project, packageJsonText) => {
        const updated = snapshotManifestConfig(configFor(project), packageJsonText);
        configs.set(configKey(project.root, project.slug), updated);
        if (configured?.cfg.root === project.root && configured.slug === project.slug)
          configured = updated;
      },
      readPackageLock: async ({ root }) =>
        lockValue(
          readInstalledLock(root, (path) => optionalFile(options.fsSync, path)),
          root,
        ),
      writeFirstInstallLockfile: async ({ project, lockfile }) => {
        const path = normalizePath(`${project.root}/package-lock.json`);
        const bytes = enc.encode(lockfile);
        const fs = options.fsSync;
        // A retry before npm runs can reuse identical input. Never overwrite a saved lock or link.
        const prior = originalNpm && lstatOrNull(fs, path);
        if (originalNpm && lstatOrNull(fs, `${project.root}/node_modules/.package-lock.json`))
          throw new Error("The supplied lockfile applies only to a project's first install");
        if (prior) {
          const current = prior.isFile && fs.readFileBytesSync(path);
          if (
            !current ||
            current.length !== bytes.length ||
            !current.every((b, i) => b === bytes[i])
          )
            throw new Error(
              'A first install lockfile cannot replace an existing package-lock.json',
            );
        } else fs.writeFileSync(path, bytes);
        const report = await options.flush();
        if (report !== undefined && report.total > 0) {
          const detail = report.failures.map((failure) => failure.message).join('; ');
          throw new Error(`Supplied first-install lockfile is not durable: ${detail}`);
        }
      },
      prepareEnsure: async (command, execution) => {
        if (!command.replaceTreeOnMiss) return;
        const { root, slug } = command.project;
        if (execution.phase === 'snapshot-rejected') {
          clearProjectTree(options.fsSync, root);
          const manifest = enc.encode(command.packageJsonText);
          options.fsSync.writeFileSync(normalizePath(`${root}/package.json`), manifest);
          return;
        }
        if (command.fallback === 'install') {
          // An open: the project's files are the user's (ADR-0635); only the tree is replaced, later.
          assertInputsNotLinks(options.fsSync, root);
          staleTrees.set(root, execution.claim.priorSlug ?? staleTrees.get(root) ?? slug);
          assertRestorableInputs(options.fsSync, root);
          return;
        }
        prepareProjectInstallTree(options.fsSync, root, {
          packageJsonText: command.packageJsonText,
          currentSlug: slug,
          ...(execution.claim.priorSlug ? { priorSlug: execution.claim.priorSlug } : {}),
          priorTrustedTree: false,
        });
      },
      planSnapshotRestore: async ({ project, snapshot }) => {
        const payload = snapshot.payload as DepSnapshot | undefined;
        if (!payload) return { status: 'rejected', reason: 'snapshot-payload-missing' };
        try {
          // One replay-cache verification of the source, then the COI projection.
          const prepared = await prepareDepSnapshotRestore(options.fsSync, project.root, payload, {
            runtimeTier: 'coi',
          });
          const config = configFor(project);
          const lockfile =
            prepared.lockfile.length === 0
              ? { lockfileVersion: 3, packages: {} }
              : (JSON.parse(prepared.lockfile) as unknown);
          return {
            status: 'ready',
            packages: payload.packages,
            shadowPlan: planShadowSubstitutionsFromLockfile(lockfile),
            apply: async () => {
              if (prepared.applyCache) {
                prepared.applyCache();
                const report = await options.flush();
                if (report !== undefined && report.total > 0)
                  throw new Error('Snapshot replay cache persistence failed');
              }
              prepared.applyPayload();
              seedTemplateNodeModulesFiles(
                options.fsSync,
                config.cfg.root,
                templateNodeModulesFiles(config),
              );
              await finalizePackageInstallFiles({ root: project.root });
            },
          } as const;
        } catch (error) {
          return {
            status: 'rejected',
            reason: `snapshot-restore-plan-failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          } as const;
        }
      },
      install: async (request, execution) => {
        if (originalNpm) throw new Error('npm-client install is disabled with original npm');
        const parsed = parseNpmInstallRequest(
          request.type === 'terminal-install' ? request.argv : [],
          request.type === 'terminal-install' ? request.command : undefined,
        );
        if (parsed.status === 'rejected') throw new Error(parsed.message.trimEnd());
        const { root, slug } = request.project;
        const config = configs.get(configKey(root, slug));
        const isForeign = () => (staleTrees.get(root) ?? slug) !== slug;
        const scripts = request.type === 'terminal-install' ? request.scripts : undefined;
        const operationBase: NpmShellCommandDeps = {
          ...baseNpmDeps,
          prepareEmptyInstall: async () => void staleTrees.set(root, staleTrees.get(root) ?? slug),
          replacesTree: () => staleTrees.has(root),
          foreignTree: isForeign,
          beforeLink: () => {
            const foreign = isForeign();
            if (staleTrees.delete(root)) clearInstalledTree(options.fsSync, root, foreign);
          },
          packageAcquisitionAuthority: packages,
          ...(scripts && {
            packageScripts: scriptsOfInstall(scripts, execution, options.fsSync),
          }),
        };
        const operationDeps: NpmShellCommandDeps = config
          ? {
              ...operationBase,
              prepareInstall: async (ctx, info) => {
                // At an open `prepareEnsure` has done this, without the user's files.
                if (request.type === 'ensure' || !config.fromScratch || !info.fullInstall) return;
                if (normalizePath(ctx.cwd) !== normalizePath(request.project.root)) return;
                const session = info.priorSessionSlug;
                if (info.priorTrustedTree || session === slug) return;
                const manifestIsForeign = (session ?? info.priorSlug ?? slug) !== slug;
                const treeOf = info.priorSlug ?? staleTrees.get(root) ?? session ?? slug;
                // npm's record of this project's tree still holds (ADR-0649).
                const record = `${root}/node_modules/.package-lock.json`;
                const isOwn = !manifestIsForeign && treeOf === slug;
                if (execution.keptTree && isOwn && options.fsSync.existsSync(record)) return;
                staleTrees.set(root, treeOf);
                prepareProjectInstallTree(options.fsSync, request.project.root, {
                  keepTree: true,
                  ...(manifestIsForeign ? { packageJsonText: config.cfg.packageJson } : {}),
                  currentSlug: request.project.slug,
                  ...(info.priorSlug ? { priorSlug: info.priorSlug } : {}),
                  priorTrustedTree: info.priorTrustedTree,
                });
              },
              ...(registry === undefined
                ? {}
                : {
                    resolverClosureHash: () => resolverPin?.(config.templateId),
                    resolverPrefetch: () =>
                      configured !== undefined &&
                      configKey(configured.cfg.root, configured.slug) ===
                        configKey(request.project.root, request.project.slug)
                        ? installPrefetch
                        : undefined,
                  }),
            }
          : operationBase;
        const sink = {
          write: (chunk: string | Uint8Array): void => options.log(decodeChunk(chunk)),
        };
        const context: CommandContext =
          request.type === 'terminal-install'
            ? (request.context ??
              (() => {
                throw new Error('terminal package acquisition requires its shell context');
              })())
            : {
                cwd: request.project.root,
                env: { ...options.nodeWorkerRuntimeEnv },
                stdout: sink,
                stderr: sink,
              };
        if (
          request.type === 'terminal-install' &&
          config !== undefined &&
          hasFirstMaterialization(config)
        ) {
          const packageSpecs = request.argv.length === 0 ? '' : ` ${request.argv.join(' ')}`;
          npmLog(context).output(`$ npm ${request.command ?? 'install'}${packageSpecs}\n`);
        }
        const firstMaterializationKey =
          config !== undefined && hasFirstMaterialization(config)
            ? configKey(config.cfg.root, config.slug)
            : null;
        const consumesFirstMaterialization =
          firstMaterializationKey !== null &&
          firstMaterializationPhases.get(firstMaterializationKey) === 'deferred';
        const initialInstall =
          consumesFirstMaterialization && config !== undefined
            ? {
                kind: request.type,
                root: request.project.root,
                packageSpecs: parsed.request.packageSpecs,
                initialPackageJson: config.cfg.packageJson,
                priorPackageLock: optionalFile(
                  options.fsSync,
                  `${request.project.root}/package-lock.json`,
                ),
                priorPackageJson: optionalFile(
                  options.fsSync,
                  `${request.project.root}/package.json`,
                ),
              }
            : undefined;
        if (consumesFirstMaterialization) {
          firstMaterializationPhases.set(firstMaterializationKey, 'consuming');
        }
        try {
          const installed = await executeNpmInstallOperation(
            parsed.request,
            context,
            operationDeps,
            execution,
          );
          if (request.type === 'terminal-install' && unrestored.has(root)) {
            // Storage may have refused this very lock; the installer does not rewrite an equal one.
            const lockPath = `${root}/package-lock.json`;
            const lock = optionalFile(options.fsSync, lockPath);
            if (lock !== null) options.fsSync.writeFileSync(lockPath, lock);
          }
          if (!('status' in installed) || installed.packageJsonText !== null) {
            await finalizePackageInstallFiles({
              root: request.project.root,
              ...(config
                ? {
                    seedTemplateFiles: () =>
                      seedTemplateNodeModulesFiles(
                        options.fsSync,
                        config.cfg.root,
                        templateNodeModulesFiles(config),
                      ),
                  }
                : {}),
            });
          }
          if (consumesFirstMaterialization) {
            const generatedLockfile = optionalFile(
              options.fsSync,
              `${request.project.root}/package-lock.json`,
            );
            const finalized =
              initialInstall !== undefined &&
              generatedLockfile !== null &&
              (await options.finalizeFirstInstall?.({
                ...initialInstall,
                lockfile: generatedLockfile,
              })) === true;
            if (request.type === 'terminal-install') request.onInitialInstall?.(finalized);
            firstMaterializationPhases.delete(firstMaterializationKey);
          }
          if ('status' in installed) return installed;
          return {
            ...installed,
            shadowPlan: shadowSubstitutionPlanForInstallResult(installed.result),
          };
        } catch (error) {
          if (consumesFirstMaterialization) {
            firstMaterializationPhases.set(firstMaterializationKey, 'deferred');
          }
          throw error;
        }
      },
      reset: async (command) => clearProjectTree(options.fsSync, command.target.root),
      switchProject: async (command) => {
        activeProject = command.to;
      },
    },
  });

  const reserveChildAdmission = async (root: string): Promise<OwnerChildPackageReservation> => {
    const canonicalRoot = normalizePath(root);
    const assertProjectOpen = options.captureChildAdmission?.();
    const reservation = await packages.reserveChildAdmission(canonicalRoot);
    const snapshot: OwnerChildPackageAdmission = Object.freeze({
      root: reservation.snapshot.root,
      runtimeBindings: reservation.snapshot.runtimeBindings,
    });
    return Object.freeze({ ...reservation, snapshot, assertProjectOpen });
  };

  const mutations = createPackageMutationExecutor({
    packages,
    fs: options.fsSync,
    assertPortablePaths: (paths) => options.fsSync.assertPortablePaths(paths),
    activeProject: () => {
      if (!activeProject) throw new Error('package acquisition project is not active');
      return activeProject;
    },
  });

  const reassertTemplateNodeModules = async (config: OwnerPackageConfig): Promise<void> => {
    let intents: ReturnType<typeof templateNodeModulesSeedMutationIntents> = [];
    await mutations.guardedMutation(
      () => intents,
      async () =>
        seedTemplateNodeModulesFiles(
          options.fsSync,
          config.cfg.root,
          templateNodeModulesFiles(config),
        ),
      async () => {
        intents = templateNodeModulesSeedMutationIntents(
          options.fsSync,
          config.cfg.root,
          templateNodeModulesFiles(config),
        );
        return intents.length === 0 ? { status: 'noop', value: undefined } : { status: 'ready' };
      },
    );
  };

  const configure = (config: OwnerPackageConfig): void => {
    configured = config;
    configs.set(configKey(config.cfg.root, config.slug), config);
    primePrefetch(config);
  };

  const registerActivation = (
    config: OwnerPackageConfig,
    snapshotAdmission = false,
  ): { readonly manifestChanged: boolean; readonly restore?: () => void } => {
    if (originalNpm) {
      // Before the package FIFO writes any first-install inputs, even for saved projects.
      assertFreshSandbox(options.fsSync, config.cfg.root);
      assertFreshSandbox(options.fsSync, guestPrivateRoot(config.cfg.root));
    }
    const key = configKey(config.cfg.root, config.slug);
    const previous = configs.get(key);
    const priorConfigured = configured;
    const priorProject = activeProject;
    if (snapshotAdmission) {
      configured = config;
      configs.set(key, config);
    } else configure(config);
    return {
      manifestChanged:
        previous !== undefined && previous.cfg.packageJson !== config.cfg.packageJson,
      ...(snapshotAdmission
        ? {
            restore: () => {
              if (previous === undefined) configs.delete(key);
              else configs.set(key, previous);
              configured = priorConfigured;
              activeProject = priorProject;
            },
          }
        : {}),
    };
  };

  function activateAndEnsure(
    config: FirstMaterializationOwnerPackageConfig,
    snapshotAdmission?: ProjectSnapshotAdmission,
  ): Promise<ProjectAcquisitionPlan>;
  function activateAndEnsure(
    config: OwnerPackageConfig,
  ): Promise<AcquisitionProvenance | ProjectAcquisitionPlan>;
  function activateAndEnsure(
    config: OwnerPackageConfig,
    snapshotAdmission?: ProjectSnapshotAdmission,
  ): Promise<ProjectAcquisitionPlan | AcquisitionProvenance> {
    if (!hasFirstMaterialization(config)) {
      const { root } = config.cfg;
      let notKept: string | undefined;
      return packages
        .dispatch({
          type: 'activate-and-ensure',
          register: () => registerActivation(config),
          from: () => activeProject,
          to: packageProject(config),
          packageJsonText: config.cfg.packageJson,
          replaceTreeOnMiss: true,
          onPromotion: (result) => {
            notKept = installNotKeptReason(result, root)?.replaceAll(root, '');
          },
        })
        .then((acquired) => {
          const outcome =
            notKept === undefined
              ? acquired
              : Object.freeze({
                  kind: 'install' as const,
                  snapshotFailures: Object.freeze([]),
                  failure: `Packages were not saved: ${notKept}. In the terminal: npm install, once that is fixed.`,
                });
          if (packageRestoreFailure(outcome) === undefined) unrestored.delete(root);
          else unrestored.add(root);
          return outcome;
        });
    }

    const materialization = config.firstMaterialization;
    // A saved project ignores its descriptor. Applying it would commit a client claim before open.
    if (originalNpm && materialization.kind === 'snapshot' && snapshotAdmission?.mode !== 'saved')
      return Promise.reject(new Error('Original npm cannot apply an npm-client snapshot'));
    const application =
      materialization.kind === 'snapshot'
        ? normalizeProjectSnapshotApplication(materialization.application)
        : undefined;
    const key = configKey(config.cfg.root, config.slug);
    firstMaterializationPhases.set(key, 'preparing');
    const prepared = packages.dispatch({
      type: 'prepare-first-materialization',
      register: () => registerActivation(config, snapshotAdmission !== undefined),
      from: () => activeProject,
      to: packageProject(config),
      packageJsonText: config.cfg.packageJson,
      materialization:
        materialization.kind === 'install'
          ? materialization
          : {
              kind: 'snapshot',
              ...(application?.mode === 'apply-snapshot' ? { conflict: application.conflict } : {}),
              source: {
                snapshotId: materialization.snapshot.snapshotId,
                resolve: async () => {
                  const verified = await fetchVerifiedDepSnapshot(
                    materialization.snapshot.assetUrl,
                    materialization.snapshot.snapshotId,
                  );
                  if (verified.status === 'mismatch') {
                    return { status: 'rejected' as const, reason: 'snapshot-id-mismatch' };
                  }
                  const snapshot = verified.snapshot;
                  if (snapshot.templateId !== materialization.snapshot.templateId) {
                    return { status: 'rejected' as const, reason: 'snapshot-template-mismatch' };
                  }
                  return {
                    status: 'candidate' as const,
                    snapshot: {
                      snapshotId: materialization.snapshot.snapshotId,
                      // Candidate compatibility; restore/apply preflight still verifies and projects bytes.
                      identity:
                        snapshot.installArtifactIdentity ===
                        installArtifactIdentityForTier('no-coi')
                          ? installArtifactIdentity
                          : snapshot.installArtifactIdentity,
                      packageJsonText: snapshot.packageJsonText,
                      payload: snapshot,
                    },
                  };
                },
              },
            },
      replaceTreeOnMiss: true,
      ...(snapshotAdmission === undefined ? {} : { snapshotAdmission }),
    });
    void prepared.then(
      (plan) => {
        if (plan.kind === 'install') firstMaterializationPhases.set(key, 'deferred');
        else firstMaterializationPhases.delete(key);
      },
      () => firstMaterializationPhases.delete(key),
    );
    return prepared;
  }

  if (options.primeInitialPrefetch) {
    if (!options.initial) throw new Error('initial package config required to prime prefetch');
    primePrefetch(options.initial);
  }

  return {
    mutations,
    prepareNpmImage: (signal, mount) =>
      packages.dispatch({
        type: 'guarded-mutation',
        context: { signal },
        resolveTransitions: () => [],
        mutate: mount,
      }),
    activateAndEnsure,
    quiesce: () => packages.quiesce(),
    projectSave: (input, operation) => packages.projectSave(input, operation),
    reserveChildAdmission,
    reassertTemplateNodeModules,
    createNpmCommand: (runScript, { mapInvocationContext, observeOperation, ...npm } = {}) => {
      return async (args, context) => {
        let initialInstallFinalized = false;
        const command = createNpmShellCommand({
          ...baseNpmDeps,
          packageAcquisitionAuthority: packages,
          runScript,
          onInstallKept: (root) => {
            if (unrestored.delete(root)) options.onPackagesRestored?.();
          },
          ...npm,
          ...(mapInvocationContext === undefined ? {} : { mapInvocationContext }),
          observeInitialInstall: (finalized) => {
            initialInstallFinalized = finalized;
          },
        });
        const config = configured;
        const execute = () => Promise.resolve(command(args, context));
        if (observeOperation === undefined) return execute();
        return observeOperation({
          args,
          cwd: (mapInvocationContext?.(context) ?? context).cwd,
          ...(config === undefined
            ? {}
            : { project: { root: config.cfg.root, packageJson: config.cfg.packageJson } }),
          firstMaterialization:
            config !== undefined &&
            firstMaterializationPhases.has(configKey(config.cfg.root, config.slug)),
          initialInstallFinalized: () => initialInstallFinalized,
          execute,
        });
      };
    },
  };
}
