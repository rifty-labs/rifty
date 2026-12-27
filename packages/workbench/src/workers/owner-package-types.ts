import type { RegistryClient } from '@riftydev/npm-client';
import type { CommandContext, ShellCommand, ShellCommandResult } from '@riftydev/shell';
import type { PersistFailureReport, Vfs } from '@riftydev/vfs';
import type { InstallStampClaimIo } from '../glue/install-stamp-authority.ts';
import type { InstallFn, NpmShellCommandDeps } from '../glue/npm-shell-command.ts';
import type { PackageMutationExecutor } from '../glue/package-mutation-executor.ts';
import type { ProjectPackageConfig } from '../workbench/internal/project-package-config.ts';
import type {
  ProjectAcquisitionPlan,
  ProjectFirstMaterialization,
  ProjectSnapshotAdmission,
} from '../workbench/project-materialization.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';
import type {
  AcquisitionProvenance,
  PackageAcquisitionAuthority,
  PackageFifoReservation,
} from './package-acquisition-authority.ts';

export interface OwnerInitialInstall {
  readonly kind: 'terminal-install' | 'ensure';
  readonly root: string;
  readonly packageSpecs: readonly string[];
  readonly initialPackageJson: string;
  readonly priorPackageJson: Uint8Array | null;
  readonly priorPackageLock: Uint8Array | null;
  readonly lockfile: Uint8Array;
}

export interface OwnerNpmOperation {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly project?: { readonly root: string; readonly packageJson: string };
  readonly firstMaterialization: boolean;
  initialInstallFinalized(): boolean;
  execute(): Promise<ShellCommandResult>;
}

export interface OwnerNpmCommandOptions
  extends Pick<NpmShellCommandDeps, 'packageScripts' | 'toGuestPath' | 'relayed'> {
  /** Only the project terminal can complete a deferred install (ADR-0695). */
  readonly shellOrigin?: 'terminal' | 'npm-script';
  readonly observeOperation?: (operation: OwnerNpmOperation) => Promise<ShellCommandResult>;
  readonly mapInvocationContext?: (context: CommandContext) => CommandContext;
}

export interface OwnerPackageConfig {
  readonly cfg: ProjectPackageConfig;
  readonly templateId: string;
  readonly slug: string;
  readonly fromScratch: boolean;
  /** Explicit baseline files restored after package acquisition replaces node_modules. */
  readonly templateNodeModulesFiles?: Readonly<Record<string, string | Uint8Array>>;
}

export interface FirstMaterializationOwnerPackageConfig extends OwnerPackageConfig {
  readonly firstMaterialization: ProjectFirstMaterialization;
}

export interface OwnerPackageStateOptions {
  readonly captureChildAdmission?: () => () => void;
  readonly initial?: OwnerPackageConfig;
  readonly primeInitialPrefetch?: boolean;
  readonly vfs: Vfs;
  readonly fsSync: OwnerVfsAuthority;
  /** Where a project's programs see it (ADR-0531). */
  readonly publicRoot?: string;
  readonly installStampClaims: InstallStampClaimIo;
  readonly flush: () => Promise<PersistFailureReport | undefined>;
  readonly nodeWorkerRuntimeEnv: Readonly<Record<string, string>>;
  readonly log: (line: string) => void;
  readonly registry?: RegistryClient;
  /** Test seam at the external registry/install boundary. */
  readonly install?: InstallFn;
  /** Storage kept an install in a project that opened without its packages (ADR-0635). */
  readonly onPackagesRestored?: () => void;
  /** A deferred install can run from memory before storage settles (ADR-0695). */
  readonly onInstallPending?: (pending: boolean) => void;
  /** Optional consumer finalization, settled within the first installation. */
  readonly finalizeFirstInstall?: (input: OwnerInitialInstall) => Promise<boolean>;
  readonly resolverUrl?: () => string | undefined;
  readonly resolverBundleBaseUrl?: () => string | undefined;
  readonly resolverPin?: (templateId: string) => string | undefined;
}

export interface OwnerPackageState {
  readonly mutations: PackageMutationExecutor;
  prepareNpmImage(signal: AbortSignal, mount: () => Promise<void>): Promise<void>;
  /** Register, activate, and install/reuse one exact project through one FIFO admission. */
  activateAndEnsure(
    config: FirstMaterializationOwnerPackageConfig,
    snapshotAdmission?: ProjectSnapshotAdmission,
  ): Promise<ProjectAcquisitionPlan>;
  activateAndEnsure(
    config: OwnerPackageConfig,
  ): Promise<AcquisitionProvenance | ProjectAcquisitionPlan>;
  /** Settle package commands and durability work admitted before this call. */
  quiesce(): Promise<void>;
  /** Hold the package FIFO across claim-free project Save and trust publication. */
  projectSave: PackageAcquisitionAuthority['projectSave'];
  /** Freeze the exact installed-tree shadow facts across synchronous child spawn. */
  reserveChildAdmission(root: string): Promise<OwnerChildPackageReservation>;
  /** Reassert missing template-owned node_modules files under the package FIFO. */
  reassertTemplateNodeModules(config: OwnerPackageConfig): Promise<void>;
  /** The npm command already bound to the same acquisition/stamp authority. */
  createNpmCommand(
    runScript: (name: string, command: string, ctx: CommandContext) => Promise<ShellCommandResult>,
    options?: OwnerNpmCommandOptions,
  ): ShellCommand;
}

export interface OwnerChildPackageAdmission {
  readonly root: string;
  readonly runtimeBindings: readonly Readonly<{ adapterId: string; packagePath: string }>[];
}

export interface OwnerChildPackageReservation
  extends PackageFifoReservation<OwnerChildPackageAdmission> {
  readonly assertProjectOpen?: () => void;
}
