import { NotImplementedError } from '@riftydev/io/internal/primitives';

/** The refusal of a dependency. An address in it is a word of its own: so npm's `redactLog` knows its password. */
export const nonRegistrySpec = (feature: string, spec: string, what = 'dependency') =>
  new NotImplementedError(
    `npm-client.dependency-spec.${feature}`,
    `${what} ${spec.replace(/(?<=[@:])(?=[a-z][a-z\d+.-]*:\/\/)/i, ' ')} is outside registry semver/tag installs`,
  );
