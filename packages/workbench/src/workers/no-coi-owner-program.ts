/**
 * Stock's program module: the program core, over stock's one Node list (`no-coi-child-entry.ts`).
 * States no capability. The owner fetches it from its start, beside opening (ADR-0620, ADR-0622).
 */
import { composition } from './no-coi-child-entry.ts';
import { check, install } from './no-coi-program-core.ts';

export { check, install };
export const list = composition;
