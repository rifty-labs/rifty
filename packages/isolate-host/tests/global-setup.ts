import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { GlobalSetupContext } from 'vitest/node';
import {
  type LocalRegistry,
  startRegistryServer,
} from '../../../tools/registry/src/registry-server.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Lock mode: the lane route admitting only the locks named below; live: absent. */
    consumerRegistry?: string;
  }
}

/**
 * Tests run the package's real build outputs (child entry + guest bundle). Lock mode (ADR-0586):
 * the route of the packed consumer and dd-trace starts here, at lane start: a registry outage fails the lane,
 * never a test.
 */
export default async function setup({ provide }: GlobalSetupContext): Promise<() => Promise<void>> {
  execFileSync('pnpm', ['run', 'build'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: 'inherit',
  });
  let registry: LocalRegistry | undefined;
  if (process.env.RIFTY_REGISTRY === 'lock') {
    // Only these scenarios' tarballs: nothing else is admitted, nothing else prefetched.
    const lockRoots = ['isolate-host-consumer', 'e2e-dd-trace'].map((scenario) =>
      fileURLToPath(new URL(`../../../tests/registry-locks/${scenario}/`, import.meta.url)),
    );
    registry = await startRegistryServer(process.env, { lockRoots });
    provide('consumerRegistry', registry.url);
  }
  return async () => {
    await registry?.close();
  };
}
