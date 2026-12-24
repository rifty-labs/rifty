import { NODE_PROCESS_IDENTITY } from './machine-identity.ts';

export { NODE_PROCESS_IDENTITY };

const NODE_PROCESS_RELEASE_IDENTITY = NODE_PROCESS_IDENTITY.release;

export type NodeProcessRelease = {
  readonly [Key in keyof typeof NODE_PROCESS_RELEASE_IDENTITY]: (typeof NODE_PROCESS_RELEASE_IDENTITY)[Key];
};

export function createNodeProcessRelease(): NodeProcessRelease {
  const release = {};
  for (const [key, value] of Object.entries(NODE_PROCESS_RELEASE_IDENTITY)) {
    Object.defineProperty(release, key, {
      value,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  }
  return release as NodeProcessRelease;
}
