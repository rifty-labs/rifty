/**
 * Twin preparation's absence in both Node realms (`./internal/no-coi/native-twins-absent-part`): each
 * half the `import()` of `no-coi-twins-absent.ts` where the part's module would be, refusing by name
 * where a package would need a twin.
 */
import type { NoCoiTwinsPart } from '@riftydev/runtime-js/internal';
import type { NoCoiTwinsModule } from './no-coi-owner-composition.ts';

export const nativeTwinsAbsent: NoCoiTwinsPart<() => Promise<NoCoiTwinsModule>> = {
  capability: 'native-twins',
  absent: true,
  owner: Object.assign(() => import('./no-coi-twins-absent.ts'), { absent: true } as const),
  launch: async () => (await import('./no-coi-twins-absent.ts')).twinsAbsent,
};
