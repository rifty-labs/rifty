// JavaScript with its types beside it: other packages' tests import it, from outside their rootDir.
interface TwinPackument {
  readonly name: string;
  readonly 'dist-tags'?: Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, object>>;
}
interface TriggerManifest {
  name: string;
  version: string;
  bin?: Record<string, string>;
  dist: { tarball: string; integrity: string };
}
export function triggerPackument(
  name: string,
  twin: TwinPackument,
): {
  name: string;
  'dist-tags'?: Record<string, string>;
  versions: Record<string, TriggerManifest>;
};
export function twinOf(name: string): string | undefined;
