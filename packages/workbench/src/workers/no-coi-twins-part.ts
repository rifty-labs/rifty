/**
 * `native-twins` in both Node realms (`./internal/no-coi/native-twins-part`): the owner's twin
 * preparation (`no-coi-twin-preparation.ts`, fetched at the first launch) and each child launch's
 * substitution, which asks the owner. One value: the owner's half and the child's come together.
 */
import { realmHeld } from '@riftydev/net/internal/builtins';
import type { NoCoiTwinsPart } from '@riftydev/runtime-js/internal';
import type { NoCoiTwinsModule } from './no-coi-owner-composition.ts';
import type { PreparedTwins } from './no-coi-twin-rules.ts';

export const nativeTwins: NoCoiTwinsPart<() => Promise<NoCoiTwinsModule>> = {
  capability: 'native-twins',
  owner: () => import('./no-coi-twin-preparation.ts'),
  launch: async (call, cwd, entry) => {
    const [{ invocationTwins }] = await Promise.all([
      import('./no-coi-twin-rules.ts'),
      realmHeld(),
    ]);
    return invocationTwins((name, version) => {
      let request: unknown = { cwd, entry, name, version };
      for (;;) {
        const reply = call('twin.prepare', request) as PreparedTwins | number;
        if (typeof reply !== 'number') return reply;
        request = reply;
      }
    });
  },
};
