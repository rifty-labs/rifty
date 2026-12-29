import { installCorsProxy } from '@riftydev/io';
import { setKernelWorkerUrl } from '@riftydev/kernel';
import { installHttpRegistry } from '@riftydev/net';
import {
  type NodeEntryProjectRoots,
  configureNodeEntryWorker,
} from '@riftydev/runtime-js/builtins/node-entry-url';
import { type NpmImageMode, validateNpmImageMode } from '../glue/npm-image-mode.ts';
import type { WorkbenchOwnerBootConfig } from '../workbench/owner-protocol.ts';

export interface NodeWorkerRuntimeConfig {
  readonly kernelWorkerUrl: string;
  readonly nodeEntryWorkerUrl: string;
  readonly sqliteWasmUrl?: string;
  readonly httpRegistry?: string | undefined;
  readonly npmImageUrl?: string;
  readonly npmImageMode?: NpmImageMode;
}

function objectRecord(value: unknown, owner: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${owner} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactFields(
  value: Record<string, unknown>,
  expected: readonly string[],
  owner: string,
): void {
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== expected.length ||
    expected.some((key) => !Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new TypeError(`${owner} must contain exactly ${expected.join(', ')}`);
  }
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

/** Validate and detach an entry-scoped recursive-worker host snapshot. */
export function snapshotNodeWorkerRuntimeConfig(
  value: unknown,
  owner: string,
): NodeWorkerRuntimeConfig {
  const record = objectRecord(value, owner);
  exactFields(
    record,
    [
      'kernelWorkerUrl',
      'nodeEntryWorkerUrl',
      ...(Object.hasOwn(record, 'npmImageUrl') ? ['npmImageUrl'] : []),
      ...(Object.hasOwn(record, 'npmImageMode') ? ['npmImageMode'] : []),
      ...(Object.hasOwn(record, 'httpRegistry') ? ['httpRegistry'] : []),
      ...(Object.prototype.hasOwnProperty.call(record, 'sqliteWasmUrl') ? ['sqliteWasmUrl'] : []),
    ],
    owner,
  );
  return Object.freeze({
    kernelWorkerUrl: nonEmptyString(record.kernelWorkerUrl, `${owner}.kernelWorkerUrl`),
    nodeEntryWorkerUrl: nonEmptyString(record.nodeEntryWorkerUrl, `${owner}.nodeEntryWorkerUrl`),
    ...(record.npmImageUrl === undefined
      ? {}
      : { npmImageUrl: nonEmptyString(record.npmImageUrl, `${owner}.npmImageUrl`) }),
    ...(record.npmImageMode === undefined
      ? {}
      : {
          npmImageMode: validateNpmImageMode(record.npmImageMode, record.npmImageUrl !== undefined),
        }),
    ...(record.httpRegistry === undefined
      ? {}
      : { httpRegistry: nonEmptyString(record.httpRegistry, `${owner}.httpRegistry`) }),
    ...(record.sqliteWasmUrl === undefined
      ? {}
      : { sqliteWasmUrl: nonEmptyString(record.sqliteWasmUrl, `${owner}.sqliteWasmUrl`) }),
  });
}

function required(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  owner: string,
): string {
  const value = env[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${owner}: missing required node worker runtime env ${key}`);
  }
  return value;
}

/** One serializer for every node-capable child realm. */
export function buildNodeWorkerRuntimeEnv(
  config: NodeWorkerRuntimeConfig,
): Readonly<Record<string, string>> {
  const snapshot = snapshotNodeWorkerRuntimeConfig(config, 'node-worker-runtime-config');
  const env = {
    RIFTY_KERNEL_WORKER_URL: snapshot.kernelWorkerUrl,
    RIFTY_NODE_ENTRY_WORKER_URL: snapshot.nodeEntryWorkerUrl,
    ...(snapshot.npmImageUrl && { RIFTY_NPM_IMAGE: snapshot.npmImageUrl }),
    ...(snapshot.npmImageMode && { RIFTY_NPM_IMAGE_MODE: snapshot.npmImageMode }),
    ...(snapshot.httpRegistry === undefined ? {} : { RIFTY_HTTP_REGISTRY: snapshot.httpRegistry }),
    ...(snapshot.sqliteWasmUrl === undefined
      ? {}
      : { RIFTY_SQLITE_WASM_URL: snapshot.sqliteWasmUrl }),
  };
  readNodeWorkerRuntimeConfig(env, 'node-worker-runtime-config');
  return Object.freeze(env);
}

/** Parse the opaque host snapshot carried by a kernel process spec. */
export function readNodeWorkerRuntimeConfig(
  env: Readonly<Record<string, string | undefined>>,
  owner: string,
): NodeWorkerRuntimeConfig {
  return {
    kernelWorkerUrl: required(env, 'RIFTY_KERNEL_WORKER_URL', owner),
    nodeEntryWorkerUrl: required(env, 'RIFTY_NODE_ENTRY_WORKER_URL', owner),
    ...(env.RIFTY_NPM_IMAGE && { npmImageUrl: env.RIFTY_NPM_IMAGE }),
    ...(env.RIFTY_NPM_IMAGE_MODE && {
      npmImageMode: validateNpmImageMode(env.RIFTY_NPM_IMAGE_MODE, !!env.RIFTY_NPM_IMAGE),
    }),
    ...(env.RIFTY_HTTP_REGISTRY === undefined
      ? {}
      : { httpRegistry: required(env, 'RIFTY_HTTP_REGISTRY', owner) }),
    ...(env.RIFTY_SQLITE_WASM_URL === undefined
      ? {}
      : { sqliteWasmUrl: required(env, 'RIFTY_SQLITE_WASM_URL', owner) }),
  };
}

/** Keep Vite from replacing a direct `globalThis.process.env` read with `{}`. */
export function readNodeWorkerRuntimeConfigFromProcess(
  proc: Pick<NodeJS.Process, 'env'>,
  owner: string,
): NodeWorkerRuntimeConfig {
  return readNodeWorkerRuntimeConfig(proc.env, owner);
}

/** The registry and the proxy a host names, as its realms install them. */
export function hostRoutes({
  packageAcquisition: acquisition,
  corsProxy,
}: Pick<WorkbenchOwnerBootConfig, 'packageAcquisition' | 'corsProxy'>): string | undefined {
  const registry =
    acquisition.mode === 'registry' && acquisition.registryOrigin
      ? { origin: acquisition.registryOrigin, base: acquisition.registryUrl }
      : undefined;
  return registry || corsProxy ? JSON.stringify({ ...registry, corsProxy }) : undefined;
}

/** Validate once, then atomically install both recursive-worker seams. */
export function installNodeWorkerRuntimeConfig(
  config: NodeWorkerRuntimeConfig,
  projectRoots?: NodeEntryProjectRoots,
): Readonly<Record<string, string>> {
  const snapshot = snapshotNodeWorkerRuntimeConfig(config, 'node-worker-runtime-config');
  const runtimeEnv = buildNodeWorkerRuntimeEnv(snapshot);
  installHttpRegistry(snapshot.httpRegistry);
  installCorsProxy(snapshot.httpRegistry);
  setKernelWorkerUrl(snapshot.kernelWorkerUrl);
  configureNodeEntryWorker(snapshot.nodeEntryWorkerUrl, runtimeEnv, projectRoots);
  return runtimeEnv;
}
