/**
 * Twin preparation's absence, the child's half (`./internal/no-coi/native-twins-absent-part`): each
 * launch's hook is the `import()` of `no-coi-twins-absent.ts`, refusing by name where a package would
 * need a twin. The owner's half: `no-coi-twins-absent-owner.ts`.
 */
import type { NoCoiTwinsPart } from '@riftydev/runtime-js/internal';

export const nativeTwinsAbsent: NoCoiTwinsPart = {
  capability: 'native-twins',
  absent: true,
  launch: async () => (await import('./no-coi-twins-absent.ts')).twinsAbsent,
};
