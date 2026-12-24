/** What the npm image answers (`npmImageMode`): every command, or those rifty's own npm lacks. */
export type NpmImageMode = 'replace' | 'fallback';

export function validateNpmImageMode(value: unknown, image: boolean): NpmImageMode | undefined {
  if (value === undefined) return undefined;
  if (value !== 'replace' && value !== 'fallback')
    throw new TypeError("npmImageMode must be 'replace' or 'fallback'");
  if (!image) throw new TypeError('npmImageMode requires npmImageUrl');
  return value;
}
