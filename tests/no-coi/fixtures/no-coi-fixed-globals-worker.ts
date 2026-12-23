/// <reference lib="webworker" />
/** The stock owner in a realm with globals nobody can take away, as `gc` is under `--expose-gc`. */
export {};
Object.defineProperty(globalThis, 'fixedHidden', { value: 'there' });
Object.defineProperty(globalThis, 'fixedEmpty', { value: undefined, enumerable: true });
await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
