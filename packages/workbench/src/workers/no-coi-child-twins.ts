import type { installNoCoiChildWorker } from '@riftydev/runtime-js/internal';
import type { PreparedTwins } from './no-coi-twin-rules.ts';

/**
 * The child's half of twin preparation (capability `native-twins`, ADR-0622): at each launch its rules
 * module, whose hook asks the owner (`twin.prepare`) when a package needs a twin. One piece for every
 * child module that composes it; a child without it hands the absence (`no-coi-twins-absent.ts`).
 */
export const childTwins: NonNullable<Parameters<typeof installNoCoiChildWorker>[2]> = async (
  call,
  cwd,
  entry,
) => {
  const { invocationTwins } = await import('./no-coi-twin-rules.ts');
  return invocationTwins((name, version) => {
    let request: unknown = { cwd, entry, name, version };
    for (;;) {
      const reply = call('twin.prepare', request) as PreparedTwins | number;
      if (typeof reply !== 'number') return reply;
      request = reply;
    }
  });
};
