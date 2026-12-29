/**
 * The owner core as a part (`./internal/no-coi/owner`): `startNoCoiOwner` and its composition's types.
 * A file of its own: stock's owner chunk holds the core's source text, so an export added there
 * renames that chunk (ADR-0622 2026-12-28). Types named: the d.ts bundler turns `export type *` into value exports.
 */
export { startNoCoiOwner } from './no-coi-owner-core.ts';
export type {
  NoCoiCapability,
  NoCoiOwnerComposition,
  NoCoiProgramModule,
  NoCoiTwins,
} from './no-coi-owner-composition.ts';
