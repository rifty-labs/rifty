/**
 * `@riftydev/runtime-js/internal/twin-substitution`: the twin hook a node worker builds (#890). Apart
 * from `./internal`, which every no-COI owner and child imports at start: it carries `semver`.
 */
export {
  type TwinSubstitution,
  createTwinSubstitutionHook,
} from './module-loader/twin-substitution.ts';
