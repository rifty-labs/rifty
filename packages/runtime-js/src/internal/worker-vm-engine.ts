import type { VmEngineName } from '../protocol.ts';

const PREFIX = 'rifty-vm-engine=';
const QUICKJS_NAME = `${PREFIX}quickjs`;
const HOST_NAME = `${PREFIX}host`;

/** Native construction metadata, available even before a Blob entry imports runtime. */
export function vmEngineWorkerName(engine: VmEngineName | undefined): string | undefined {
  if (engine === undefined) return undefined;
  if (engine === 'quickjs') return QUICKJS_NAME;
  if (engine === 'host') return HOST_NAME;
  throw unsupportedVmEngine(engine);
}

export function unsupportedVmEngine(name: unknown): TypeError {
  return new TypeError(
    `Unsupported node:vm engine '${String(name)}': use 'host' (default) or 'quickjs'`,
  );
}

export function vmEngineFromWorkerName(name: string): VmEngineName | undefined {
  if (name === QUICKJS_NAME) return 'quickjs';
  if (name === HOST_NAME) return 'host';
  if (name.startsWith(PREFIX)) throw unsupportedVmEngine(name.slice(PREFIX.length));
  return undefined;
}
