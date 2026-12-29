/**
 * `native-twins`, the child's half (`./internal/no-coi/native-twins-part`): each child launch's
 * substitution, which asks the owner. The owner's half is its composition's `twins`.
 */
import { realmHeld } from '@riftydev/net/internal/builtins';
import type { NoCoiTwinsPart } from '@riftydev/runtime-js/internal';
import type { PreparedTwins } from './no-coi-twin-rules.ts';

export const nativeTwins: NoCoiTwinsPart = {
  capability: 'native-twins',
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
