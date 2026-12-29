import { type CorsProxy, normalizePreviewPrefix, validateGuestMaxCpus } from '@riftydev/io';
import { corsProxyOption } from '@riftydev/net';
import { type NpmImageMode, validateNpmImageMode } from '../glue/npm-image-mode.ts';
import type { PtyPreview, PtyPreviewReq } from '../glue/pty-protocol.ts';
import { assertPublicProjectRoot } from '../workers/guest-layout.ts';
import {
  type OwnerStorageConfig,
  type OwnerStorageSnapshot,
  validateOwnerStorageNamespace,
} from '../workers/owner-storage.ts';
import {
  type SerializedWorkbenchOwnerError,
  inspectSerializedWorkbenchOwnerError as inspectSerializedError,
} from './errors.ts';
import {
  type NormalizedWorkbenchPackageAcquisition,
  inspectNormalizedWorkbenchPackageAcquisition,
} from './internal/workbench-package-acquisition.ts';
import {
  absoluteHttpUrl,
  exact,
  exactMatch,
  invalid,
  nativeTimerDelay,
  nonEmptyString,
  optionalKeys,
  own,
  port,
  progressCount,
  record,
  string,
} from './owner-protocol-inspect.ts';
import {
  type OwnerProjectPtyFrame,
  type PageProjectPtyFrame,
  inspectOwnerPtyFrame,
  inspectPagePtyFrame,
} from './owner-protocol-pty.ts';
import {
  type ProjectDefinitionWire,
  inspectProjectDefinitionWire,
  projectDefinitionWire,
} from './project-definition.ts';
import {
  type OwnerProjectVfsFrame,
  type PageProjectVfsFrame,
  inspectOwnerProjectVfsFrame,
  inspectPageProjectVfsFrame,
} from './project-vfs-protocol.ts';

declare const ownerProjectTokenBrand: unique symbol;

/** Owner-minted lifecycle correlation; not auth, never host/env configuration. */
export type OwnerProjectToken = string & { readonly [ownerProjectTokenBrand]: true };

/** Clone-safe owner boot input; the physical owner script URL/SW stay page-side. */
export interface WorkbenchOwnerBootConfig {
  readonly deployment: {
    readonly workers: {
      readonly kernel: string;
      readonly node: string;
      readonly devServer: string;
      readonly typescript?: string;
    };
    readonly wasm: { readonly sqlite?: string };
    readonly previewProbeTimeoutMs: number;
    readonly previewPrefix?: string;
    readonly ownerStartupTimeoutMs?: number;
    readonly ioReportTimeoutMs?: number;
  };
  readonly packageAcquisition: NormalizedWorkbenchPackageAcquisition;
  readonly storage: OwnerStorageConfig;
  readonly legacyWorkspacePrefix?: string;
  /** Guest mount point of the active project (ADR-0531); omission = `/home/project`. */
  readonly publicProjectRoot?: string;
  /** Provisional. Serve original npm and npx from the matching same-origin asset. */
  readonly npmImageUrl?: string;
  readonly npmImageMode?: NpmImageMode;
  readonly corsProxy?: CorsProxy;
  /** Guests see min(host logical cores, this); omission = 4 (ADR-0629). */
  readonly maxCpus?: number;
  readonly playgroundUrlContext?: {
    readonly apiBaseUrl: string;
    readonly clientUrl: string;
  };
}

export type PageToWorkbenchOwnerMessage =
  | { readonly type: 'workbench:initialize'; readonly config: WorkbenchOwnerBootConfig }
  | {
      readonly type: 'workbench:open-project';
      readonly opId: string;
      readonly definition: ProjectDefinitionWire;
    }
  | {
      readonly type: 'workbench:project-pty';
      readonly projectToken: OwnerProjectToken;
      readonly frame: PageProjectPtyFrame;
    }
  | {
      readonly type: 'workbench:project-preview';
      readonly projectToken: OwnerProjectToken;
      readonly frame: PtyPreviewReq;
    }
  | {
      readonly type: 'workbench:project-vfs';
      readonly projectToken: OwnerProjectToken;
      readonly frame: PageProjectVfsFrame;
    }
  | {
      readonly type: 'workbench:close-project';
      readonly opId: string;
      readonly projectToken: OwnerProjectToken;
    }
  | { readonly type: 'workbench:delete-project'; readonly opId: string; readonly id: string }
  | { readonly type: 'workbench:shutdown' };

export type WorkbenchOwnerFailure =
  | {
      readonly type: 'workbench:failure';
      readonly opId: string;
      readonly error: SerializedWorkbenchOwnerError;
    }
  | {
      readonly type: 'workbench:failure';
      readonly error: SerializedWorkbenchOwnerError;
    };

export type WorkbenchOwnerToPageMessage =
  | {
      readonly type: 'workbench:owner-ready';
      readonly storage: OwnerStorageSnapshot;
      readonly storageLayout?: string;
    }
  | {
      readonly type: 'workbench:project-opened';
      readonly opId: string;
      readonly projectToken: OwnerProjectToken;
      /** Owner-born cwd; page must not reproduce the private project layout. */
      readonly projectRoot: string;
      /** The project opened without its packages; why, for the user (ADR-0635). */
      readonly packageFailure?: string;
      readonly installPending?: true;
    }
  | {
      readonly type: 'workbench:project-install-pending';
      readonly projectToken: OwnerProjectToken;
      readonly pending: boolean;
    }
  /** Storage kept an install in a project opened with a package failure. */
  | {
      readonly type: 'workbench:project-packages-restored';
      readonly projectToken: OwnerProjectToken;
    }
  | {
      readonly type: 'workbench:project-pty';
      readonly projectToken: OwnerProjectToken;
      readonly frame: OwnerProjectPtyFrame;
    }
  | {
      readonly type: 'workbench:project-preview';
      readonly projectToken: OwnerProjectToken;
      readonly frame: PtyPreview;
    }
  | {
      readonly type: 'workbench:project-vfs';
      readonly projectToken: OwnerProjectToken;
      readonly frame: OwnerProjectVfsFrame;
    }
  | {
      readonly type: 'workbench:project-closed';
      readonly opId: string;
      readonly projectToken: OwnerProjectToken;
    }
  | { readonly type: 'workbench:project-deleted'; readonly opId: string; readonly id: string }
  /** ADR-0359 (corrected 2026-08-16): owner-LEVEL drain progress — durability
   * is owner-scoped and the first-open drain predates any project token. */
  | {
      readonly type: 'workbench:durability-progress';
      readonly opId?: string;
      readonly persisted: number;
      readonly total: number;
    }
  | WorkbenchOwnerFailure;

export function createOwnerProjectToken(generate: () => string): OwnerProjectToken {
  return ownerProjectToken(generate());
}

export function inspectPageToWorkbenchOwnerMessage(value: unknown): PageToWorkbenchOwnerMessage {
  const message = record(value, 'page-to-owner message');
  switch (message.type) {
    case 'workbench:initialize': {
      exact(message, ['type', 'config'], 'initialize message');
      return Object.freeze({ type: message.type, config: inspectBootConfig(message.config) });
    }
    case 'workbench:open-project': {
      exact(message, ['type', 'opId', 'definition'], 'open-project message');
      const opId = nonEmptyString(message.opId, 'open-project opId');
      const definition = projectDefinitionWire(inspectProjectDefinitionWire(message.definition));
      return Object.freeze({ type: message.type, opId, definition });
    }
    case 'workbench:project-pty': {
      exact(message, ['type', 'projectToken', 'frame'], 'project-pty message');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        frame: inspectPagePtyFrame(message.frame),
      });
    }
    case 'workbench:project-preview': {
      exact(message, ['type', 'projectToken', 'frame'], 'project-preview request');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        frame: inspectPreviewRequest(message.frame),
      });
    }
    case 'workbench:project-vfs': {
      exact(message, ['type', 'projectToken', 'frame'], 'project-vfs message');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        frame: inspectPageProjectVfsFrame(message.frame),
      });
    }
    case 'workbench:close-project': {
      exact(message, ['type', 'opId', 'projectToken'], 'close-project message');
      return Object.freeze({
        type: message.type,
        opId: nonEmptyString(message.opId, 'close-project opId'),
        projectToken: ownerProjectToken(message.projectToken),
      });
    }
    case 'workbench:delete-project': {
      exact(message, ['type', 'opId', 'id'], 'delete-project message');
      return Object.freeze({
        type: message.type,
        opId: nonEmptyString(message.opId, 'delete-project opId'),
        id: nonEmptyString(message.id, 'delete-project id'),
      });
    }
    case 'workbench:shutdown':
      exact(message, ['type'], 'shutdown message');
      return Object.freeze({ type: message.type });
    default:
      throw invalid('page-to-owner message');
  }
}

function inspectBootConfig(value: unknown): WorkbenchOwnerBootConfig {
  const config = record(value, 'owner boot config');
  exact(
    config,
    optionalKeys(
      config,
      ['deployment', 'packageAcquisition', 'storage'],
      [
        'legacyWorkspacePrefix',
        'publicProjectRoot',
        'npmImageUrl',
        'npmImageMode',
        'corsProxy',
        'maxCpus',
        'playgroundUrlContext',
      ],
    ),
    'owner boot config',
  );

  const deployment = record(config.deployment, 'owner boot deployment');
  exact(
    deployment,
    optionalKeys(
      deployment,
      ['workers', 'previewProbeTimeoutMs'],
      ['wasm', 'previewPrefix', 'ownerStartupTimeoutMs', 'ioReportTimeoutMs'],
    ),
    'owner boot deployment',
  );
  const rawPrefix = deployment.previewPrefix;
  const previewPrefix = rawPrefix === undefined ? undefined : normalizePreviewPrefix(rawPrefix);
  if (previewPrefix !== rawPrefix) {
    throw invalid('owner boot previewPrefix');
  }
  const workers = record(deployment.workers, 'owner boot workers');
  exact(
    workers,
    optionalKeys(workers, ['kernel', 'node', 'devServer'], ['typescript']),
    'owner boot workers',
  );
  const wasm = deployment.wasm === undefined ? {} : record(deployment.wasm, 'owner boot wasm');
  exact(wasm, optionalKeys(wasm, [], ['sqlite']), 'owner boot wasm');
  const previewProbeTimeoutMs = nativeTimerDelay(
    deployment.previewProbeTimeoutMs,
    'owner boot preview proof timeout',
  );

  const ownerStartupTimeoutMs = own(deployment, 'ownerStartupTimeoutMs')
    ? nativeTimerDelay(deployment.ownerStartupTimeoutMs, 'owner boot startup timeout')
    : undefined;
  const ioReportTimeoutMs = own(deployment, 'ioReportTimeoutMs')
    ? nativeTimerDelay(deployment.ioReportTimeoutMs, 'owner boot IO report timeout')
    : undefined;

  const packageAcquisition = inspectNormalizedWorkbenchPackageAcquisition(
    config.packageAcquisition,
  );

  const storage = record(config.storage, 'owner boot storage policy');
  exact(
    storage,
    optionalKeys(storage, ['persistence'], ['namespace']),
    'owner boot storage policy',
  );
  if (
    storage.persistence !== 'required' &&
    storage.persistence !== 'preferred' &&
    storage.persistence !== 'ephemeral'
  ) {
    throw invalid('owner boot storage policy');
  }
  const namespace = validateOwnerStorageNamespace(storage.namespace);

  const frozenDeployment = Object.freeze({
    workers: Object.freeze({
      kernel: nonEmptyString(workers.kernel, 'owner boot kernel worker'),
      node: nonEmptyString(workers.node, 'owner boot node worker'),
      devServer: nonEmptyString(workers.devServer, 'owner boot dev-server worker'),
      ...(own(workers, 'typescript')
        ? { typescript: nonEmptyString(workers.typescript, 'owner boot TypeScript worker') }
        : {}),
    }),
    wasm: Object.freeze({
      ...(wasm.sqlite === undefined
        ? {}
        : { sqlite: nonEmptyString(wasm.sqlite, 'owner boot sqlite wasm') }),
    }),
    previewProbeTimeoutMs,
    ...(previewPrefix === undefined ? {} : { previewPrefix }),
    ...(ownerStartupTimeoutMs === undefined ? {} : { ownerStartupTimeoutMs }),
    ...(ioReportTimeoutMs === undefined ? {} : { ioReportTimeoutMs }),
  });
  let legacyWorkspacePrefix: string | undefined;
  if (own(config, 'legacyWorkspacePrefix')) {
    const candidate = nonEmptyString(
      config.legacyWorkspacePrefix,
      'owner boot legacy workspace prefix',
    );
    if (!/^\/workspaces\/[A-Za-z0-9._-]+$/.test(candidate)) {
      throw invalid('owner boot legacy workspace prefix');
    }
    legacyWorkspacePrefix = candidate;
  }
  const publicProjectRoot = own(config, 'publicProjectRoot')
    ? assertPublicProjectRoot(config.publicProjectRoot, own(config, 'npmImageUrl'))
    : undefined;
  let playgroundUrlContext: WorkbenchOwnerBootConfig['playgroundUrlContext'];
  if (own(config, 'playgroundUrlContext')) {
    const context = record(config.playgroundUrlContext, 'owner boot Playground URL context');
    exact(context, ['apiBaseUrl', 'clientUrl'], 'owner boot Playground URL context');
    const apiBaseUrl = absoluteHttpUrl(context.apiBaseUrl, 'owner boot Playground API base URL');
    const clientUrl = absoluteHttpUrl(context.clientUrl, 'owner boot Playground client URL');
    playgroundUrlContext = Object.freeze({ apiBaseUrl, clientUrl });
  }
  return Object.freeze({
    deployment: frozenDeployment,
    packageAcquisition,
    storage: Object.freeze({
      persistence: storage.persistence,
      ...(namespace === undefined ? {} : { namespace }),
    }),
    ...(legacyWorkspacePrefix === undefined ? {} : { legacyWorkspacePrefix }),
    ...(own(config, 'npmImageUrl')
      ? { npmImageUrl: absoluteHttpUrl(config.npmImageUrl, 'owner npm image URL') }
      : {}),
    ...(own(config, 'npmImageMode')
      ? { npmImageMode: validateNpmImageMode(config.npmImageMode, own(config, 'npmImageUrl')) }
      : {}),
    ...(own(config, 'corsProxy')
      ? { corsProxy: corsProxyOption(config.corsProxy, undefined) }
      : {}),
    ...(own(config, 'maxCpus')
      ? { maxCpus: validateGuestMaxCpus(config.maxCpus, 'owner boot maxCpus') }
      : {}),
    ...(publicProjectRoot === undefined ? {} : { publicProjectRoot }),
    ...(playgroundUrlContext === undefined ? {} : { playgroundUrlContext }),
  });
}

export function inspectWorkbenchOwnerToPageMessage(value: unknown): WorkbenchOwnerToPageMessage {
  const message = record(value, 'owner-to-page message');
  switch (message.type) {
    case 'workbench:owner-ready': {
      exact(
        message,
        optionalKeys(message, ['type', 'storage'], ['storageLayout']),
        'owner-ready message',
      );
      const storageLayout = own(message, 'storageLayout')
        ? nonEmptyString(message.storageLayout, 'owner storage layout')
        : undefined;
      if (storageLayout?.trim() === '') throw invalid('owner storage layout');
      return Object.freeze({
        type: message.type,
        storage: inspectStorage(message.storage),
        ...(storageLayout === undefined ? {} : { storageLayout }),
      });
    }
    case 'workbench:project-opened': {
      exact(
        message,
        optionalKeys(
          message,
          ['type', 'opId', 'projectToken', 'projectRoot'],
          ['packageFailure', 'installPending'],
        ),
        'project-opened message',
      );
      const pending = own(message, 'installPending');
      if (pending && (message.installPending !== true || own(message, 'packageFailure')))
        throw invalid('pending install');
      return Object.freeze({
        type: message.type,
        ...(pending ? { installPending: true as const } : {}),
        opId: nonEmptyString(message.opId, 'project-opened opId'),
        projectToken: ownerProjectToken(message.projectToken),
        projectRoot: absoluteProjectRoot(message.projectRoot),
        ...(own(message, 'packageFailure')
          ? { packageFailure: nonEmptyString(message.packageFailure, 'project package failure') }
          : {}),
      });
    }
    case 'workbench:project-install-pending': {
      exact(message, ['type', 'projectToken', 'pending'], 'project-install-pending message');
      if (typeof message.pending !== 'boolean') throw invalid('pending install');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        pending: message.pending,
      });
    }
    case 'workbench:project-packages-restored': {
      exact(message, ['type', 'projectToken'], 'project-packages-restored message');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
      });
    }
    case 'workbench:project-pty': {
      exact(message, ['type', 'projectToken', 'frame'], 'project-pty message');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        frame: inspectOwnerPtyFrame(message.frame),
      });
    }
    case 'workbench:project-preview': {
      exact(message, ['type', 'projectToken', 'frame'], 'project-preview snapshot');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        frame: inspectPreviewSnapshot(message.frame),
      });
    }
    case 'workbench:project-vfs': {
      exact(message, ['type', 'projectToken', 'frame'], 'project-vfs message');
      return Object.freeze({
        type: message.type,
        projectToken: ownerProjectToken(message.projectToken),
        frame: inspectOwnerProjectVfsFrame(message.frame),
      });
    }
    case 'workbench:project-closed': {
      exact(message, ['type', 'opId', 'projectToken'], 'project-closed message');
      return Object.freeze({
        type: message.type,
        opId: nonEmptyString(message.opId, 'project-closed opId'),
        projectToken: ownerProjectToken(message.projectToken),
      });
    }
    case 'workbench:project-deleted': {
      exact(message, ['type', 'opId', 'id'], 'project-deleted message');
      return Object.freeze({
        type: message.type,
        opId: nonEmptyString(message.opId, 'project-deleted opId'),
        id: nonEmptyString(message.id, 'project-deleted id'),
      });
    }
    case 'workbench:durability-progress': {
      exact(
        message,
        optionalKeys(message, ['type', 'persisted', 'total'], ['opId']),
        'durability-progress message',
      );
      const persisted = progressCount(message.persisted, 'durability-progress persisted');
      const total = progressCount(message.total, 'durability-progress total');
      if (persisted > total) throw invalid('durability-progress counts');
      return Object.freeze({
        type: message.type,
        persisted,
        total,
        ...(own(message, 'opId')
          ? { opId: nonEmptyString(message.opId, 'durability-progress opId') }
          : {}),
      });
    }
    case 'workbench:failure': {
      exact(message, optionalKeys(message, ['type', 'error'], ['opId']), 'failure message');
      const error = inspectSerializedError(message.error);
      if (!own(message, 'opId')) return Object.freeze({ type: message.type, error });
      return Object.freeze({
        type: message.type,
        opId: nonEmptyString(message.opId, 'failure opId'),
        error,
      });
    }
    default:
      throw invalid('owner-to-page message');
  }
}

function inspectPreviewRequest(value: unknown): PtyPreviewReq {
  const frame = record(value, 'preview request frame');
  exact(frame, ['type'], 'preview request frame');
  if (frame.type !== 'pty:preview-req') throw invalid('preview request frame');
  return Object.freeze({ type: frame.type });
}

function inspectPreviewSnapshot(value: unknown): PtyPreview {
  const frame = record(value, 'preview snapshot frame');
  exact(frame, ['type', 'ports'], 'preview snapshot frame');
  if (frame.type !== 'pty:preview' || !Array.isArray(frame.ports)) {
    throw invalid('preview snapshot frame');
  }
  const ports = frame.ports.map(inspectPreviewEntry);
  return Object.freeze({ type: frame.type, ports });
}

function inspectPreviewEntry(value: unknown) {
  const entry = record(value, 'preview entry');
  const hasPtySid = own(entry, 'ptySid');
  const hasPtyRid = own(entry, 'ptyRid');
  if (hasPtySid !== hasPtyRid) throw invalid('preview PTY provenance');
  const keys = optionalKeys(
    entry,
    ['port', 'url', 'label', 'source', 'sid'],
    ['previewScope', 'ptySid', 'ptyRid'],
  );
  exact(entry, keys, 'preview entry');
  port(entry.port, 'preview port');
  nonEmptyString(entry.url, 'preview url');
  nonEmptyString(entry.label, 'preview label');
  if (entry.source !== 'dev-server' && entry.source !== 'preview' && entry.source !== 'node') {
    throw invalid('preview source');
  }
  nonEmptyString(entry.sid, 'preview sid');
  if (own(entry, 'previewScope')) {
    nonEmptyString(entry.previewScope, 'preview scope');
  }
  if (hasPtySid) {
    nonEmptyString(entry.ptySid, 'preview ptySid');
    nonEmptyString(entry.ptyRid, 'preview ptyRid');
  }
  return Object.freeze(entry) as unknown as PtyPreview['ports'][number];
}

function inspectStorage(value: unknown): OwnerStorageSnapshot {
  const storage = record(value, 'owner storage snapshot');
  if (
    exactMatch(storage, ['policy', 'backend', 'durability']) &&
    storage.policy === 'required' &&
    storage.backend === 'opfs' &&
    storage.durability === 'durable'
  ) {
    return Object.freeze({
      policy: storage.policy,
      backend: storage.backend,
      durability: storage.durability,
    });
  }
  if (
    exactMatch(storage, ['policy', 'backend', 'durability']) &&
    storage.policy === 'preferred' &&
    storage.backend === 'opfs' &&
    storage.durability === 'durable'
  ) {
    return Object.freeze({
      policy: storage.policy,
      backend: storage.backend,
      durability: storage.durability,
    });
  }
  if (
    exactMatch(storage, ['policy', 'backend', 'durability']) &&
    storage.policy === 'ephemeral' &&
    storage.backend === 'memory' &&
    storage.durability === 'ephemeral'
  ) {
    return Object.freeze({
      policy: storage.policy,
      backend: storage.backend,
      durability: storage.durability,
    });
  }
  if (
    exactMatch(storage, ['policy', 'backend', 'durability', 'fallback']) &&
    storage.policy === 'preferred' &&
    storage.backend === 'memory' &&
    storage.durability === 'ephemeral'
  ) {
    const fallback = record(storage.fallback, 'owner storage fallback');
    exact(fallback, ['reason'], 'owner storage fallback');
    return Object.freeze({
      policy: storage.policy,
      backend: storage.backend,
      durability: storage.durability,
      fallback: Object.freeze({ reason: string(fallback.reason, 'owner storage fallback reason') }),
    });
  }
  throw invalid('owner storage snapshot');
}

function ownerProjectToken(value: unknown): OwnerProjectToken {
  return nonEmptyString(value, 'owner project token') as OwnerProjectToken;
}

function absoluteProjectRoot(value: unknown): string {
  const root = nonEmptyString(value, 'owner project root');
  if (!root.startsWith('/') || root === '/' || root.includes('\0')) {
    throw invalid('owner project root');
  }
  const segments = root.slice(1).split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw invalid('owner project root');
  }
  return root;
}
